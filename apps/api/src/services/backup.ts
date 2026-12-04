import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { JanitouStore } from './store.js';

const DEFAULT_BACKUP_DIR = resolve(process.cwd(), 'data/backups');
const DEFAULT_RETENTION = 14;

export interface BackupIntegrity {
  algorithm: 'sha256';
  sha256: string;
}

export interface BackupPayload {
  timestamp: string;
  version: string;
  integrity?: BackupIntegrity;
  data: Record<string, unknown>;
}

export interface EncryptedBackupEnvelope {
  format: 'janitou-encrypted-backup-v1';
  alg: 'aes-256-gcm';
  timestamp: string;
  version: string;
  sha256: string;
  iv: string;
  tag: string;
  ciphertext: string;
}

export interface BackupFileMetadata {
  fileName: string;
  createdAt: string;
  sizeBytes: number;
  encrypted: boolean;
  sha256?: string;
  integrityOk: boolean;
}

export function computeBackupChecksum(data: Record<string, unknown>): string {
  return createHash('sha256').update(JSON.stringify(data)).digest('hex');
}

export function attachBackupIntegrity(backup: BackupPayload): BackupPayload {
  return {
    ...backup,
    integrity: {
      algorithm: 'sha256',
      sha256: computeBackupChecksum(backup.data),
    },
  };
}

export function verifyBackupChecksum(backup: BackupPayload): boolean {
  if (!backup.integrity) return true;
  if (backup.integrity.algorithm !== 'sha256' || typeof backup.integrity.sha256 !== 'string') {
    return false;
  }
  return computeBackupChecksum(backup.data) === backup.integrity.sha256;
}

function deriveAesKey(secret: string): Buffer {
  return createHash('sha256').update(secret, 'utf8').digest();
}

export function isEncryptedBackupEnvelope(value: unknown): value is EncryptedBackupEnvelope {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const obj = value as Record<string, unknown>;
  return (
    obj.format === 'janitou-encrypted-backup-v1' &&
    obj.alg === 'aes-256-gcm' &&
    typeof obj.iv === 'string' &&
    typeof obj.tag === 'string' &&
    typeof obj.ciphertext === 'string' &&
    typeof obj.sha256 === 'string'
  );
}

export function encryptBackupPayload(
  backup: BackupPayload,
  encryptionKey: string
): EncryptedBackupEnvelope {
  if (!encryptionKey || encryptionKey.trim().length < 8) {
    throw new Error('BACKUP_ENCRYPTION_KEY_TOO_SHORT');
  }
  const withIntegrity = attachBackupIntegrity(backup);
  const key = deriveAesKey(encryptionKey);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const plaintext = Buffer.from(JSON.stringify(withIntegrity), 'utf8');
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    format: 'janitou-encrypted-backup-v1',
    alg: 'aes-256-gcm',
    timestamp: withIntegrity.timestamp,
    version: withIntegrity.version,
    sha256: withIntegrity.integrity!.sha256,
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    ciphertext: ciphertext.toString('base64'),
  };
}

export function decryptBackupPayload(
  envelope: EncryptedBackupEnvelope,
  encryptionKey: string
): BackupPayload {
  if (!encryptionKey || encryptionKey.trim().length === 0) {
    throw new Error('BACKUP_ENCRYPTION_KEY_REQUIRED');
  }
  const key = deriveAesKey(encryptionKey);
  const iv = Buffer.from(envelope.iv, 'base64');
  const tag = Buffer.from(envelope.tag, 'base64');
  const ciphertext = Buffer.from(envelope.ciphertext, 'base64');
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  const parsed = JSON.parse(plaintext) as BackupPayload;
  if (!parsed || typeof parsed !== 'object' || !parsed.data || typeof parsed.data !== 'object') {
    throw new Error('BACKUP_PAYLOAD_INVALID');
  }
  if (computeBackupChecksum(parsed.data) !== envelope.sha256 || !verifyBackupChecksum(parsed)) {
    throw new Error('BACKUP_INTEGRITY_MISMATCH');
  }
  return parsed;
}

export async function verifyBackupFileOnDisk(
  filePath: string,
  encryptionKey = process.env.BACKUP_ENCRYPTION_KEY || ''
): Promise<{ ok: boolean; encrypted: boolean; sha256?: string }> {
  try {
    const raw = await readFile(filePath, 'utf-8');
    const parsed: unknown = JSON.parse(raw);
    if (isEncryptedBackupEnvelope(parsed)) {
      if (!encryptionKey) {
        return { ok: false, encrypted: true, sha256: parsed.sha256 };
      }
      decryptBackupPayload(parsed, encryptionKey);
      return { ok: true, encrypted: true, sha256: parsed.sha256 };
    }
    if (!parsed || typeof parsed !== 'object' || !('data' in parsed)) {
      return { ok: false, encrypted: false };
    }
    const payload = parsed as BackupPayload;
    return {
      ok: verifyBackupChecksum(payload),
      encrypted: false,
      sha256: payload.integrity?.sha256,
    };
  } catch {
    return { ok: false, encrypted: false };
  }
}

export async function listBackupFiles(
  directory = DEFAULT_BACKUP_DIR,
  encryptionKey = process.env.BACKUP_ENCRYPTION_KEY || ''
): Promise<BackupFileMetadata[]> {
  let entries: string[];
  try {
    entries = (await readdir(directory))
      .filter((file) => file.startsWith('backup-') && file.endsWith('.json'))
      .sort()
      .reverse();
  } catch {
    return [];
  }
  const results: BackupFileMetadata[] = [];
  for (const fileName of entries) {
    const fullPath = join(directory, fileName);
    const info = await stat(fullPath);
    const verified = await verifyBackupFileOnDisk(fullPath, encryptionKey);
    results.push({
      fileName,
      createdAt: info.mtime.toISOString(),
      sizeBytes: info.size,
      encrypted: verified.encrypted,
      sha256: verified.sha256,
      integrityOk: verified.ok,
    });
  }
  return results;
}

export async function createBackupFile(
  store: JanitouStore,
  directory = DEFAULT_BACKUP_DIR,
  retentionCount = DEFAULT_RETENTION,
  encryptionKey = process.env.BACKUP_ENCRYPTION_KEY || ''
): Promise<string> {
  const backup = attachBackupIntegrity(store.createDatabaseBackup());
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const stamp = backup.timestamp.replace(/[:.]/g, '-');
  const filePath = join(directory, `backup-${stamp}.json`);
  const serialized = encryptionKey
    ? JSON.stringify(encryptBackupPayload(backup, encryptionKey), null, 2)
    : JSON.stringify(backup, null, 2);
  await writeFile(filePath, serialized, { encoding: 'utf-8', mode: 0o600 });

  const verification = await verifyBackupFileOnDisk(filePath, encryptionKey);
  if (!verification.ok) {
    store.recordBackupAlert('BACKUP_CORRUPTED', { filePath, encrypted: encryptionKey ? 'true' : 'false' });
    throw new Error('BACKUP_VERIFICATION_FAILED');
  }

  await pruneBackups(directory, retentionCount);
  return filePath;
}

async function pruneBackups(directory: string, retentionCount: number): Promise<void> {
  if (retentionCount <= 0) return;
  const files = (await readdir(directory))
    .filter((file) => file.startsWith('backup-') && file.endsWith('.json'))
    .sort();
  const stale = files.slice(0, Math.max(0, files.length - retentionCount));
  await Promise.all(stale.map((file) => rm(join(directory, file), { force: true })));
}

export function startBackupScheduler(store: JanitouStore): void {
  const intervalHours = Number(process.env.BACKUP_INTERVAL_HOURS ?? '24');
  if (!Number.isFinite(intervalHours) || intervalHours <= 0) return;
  const retention = Number(process.env.BACKUP_RETENTION ?? String(DEFAULT_RETENTION));

  const run = (): void => {
    void createBackupFile(store, DEFAULT_BACKUP_DIR, retention)
      .then((file) => console.log(`[BACKUP] ${file}`))
      .catch((error) => {
        console.error('[BACKUP] Failed:', error);
        store.recordBackupAlert('BACKUP_FAILED', {
          reason: error instanceof Error ? error.message : 'UNKNOWN_ERROR',
        });
      });
  };

  run();
  const timer = setInterval(run, intervalHours * 60 * 60 * 1000);
  timer.unref();
}
