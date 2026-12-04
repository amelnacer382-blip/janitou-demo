import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { handleRequest } from '../src/router.js';
import { janitouStore } from '../src/services/store.js';
import { createBackupFile, listBackupFiles } from '../src/services/backup.js';

async function startServer(): Promise<{ base: string; close: () => void }> {
  const server = http.createServer((req, res) => {
    void handleRequest(req, res);
  });
  const { promise, resolve } = Promise.withResolvers<void>();
  server.listen(0, '127.0.0.1', () => resolve());
  await promise;
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  return {
    base: `http://127.0.0.1:${address.port}`,
    close: () => server.close(),
  };
}

async function loginStaff(base: string, email: string, password: string): Promise<string> {
  const res = await fetch(`${base}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  assert.equal(res.status, 200);
  const body = (await res.json()) as { token: string };
  return body.token;
}

function isoToday(): string {
  const now = new Date();
  const pad = (v: number) => String(v).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

test('Dossier compliance — pending alternatives, encrypted backups, READ_ONLY role & idle timeout', async (t) => {
  const { base, close } = await startServer();
  const backupDir = mkdtempSync(join(tmpdir(), 'janitou-bak-'));
  const prevEncKey = process.env.BACKUP_ENCRYPTION_KEY;
  const prevIdle = process.env.SESSION_IDLE_TIMEOUT_MINUTES;

  t.after(() => {
    close();
    rmSync(backupDir, { recursive: true, force: true });
    if (prevEncKey === undefined) delete process.env.BACKUP_ENCRYPTION_KEY;
    else process.env.BACKUP_ENCRYPTION_KEY = prevEncKey;
    if (prevIdle === undefined) delete process.env.SESSION_IDLE_TIMEOUT_MINUTES;
    else process.env.SESSION_IDLE_TIMEOUT_MINUTES = prevIdle;
    janitouStore.resetToDefaults();
  });

  const adminToken = await loginStaff(base, 'admin@janitou.dz', 'Admin@2026');

  // 1. BR-001 / ADR-012: Guest pending orders must NOT decrement limited alternatives before admin approval
  {
    const altRes = await fetch(`${base}/api/v1/alternatives`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ recipeId: 'rec-4', type: 'LIMITED', price: 350, maxPortions: 5 }),
    });
    assert.equal(altRes.status, 201);
    const { alternative } = (await altRes.json()) as { alternative: { id: string } };

    const guestPhone = '0558 44 55 66';
    const guestOrderRes = await fetch(`${base}/api/v1/client/guest-orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contactName: 'Invité Alternative',
        phone: guestPhone,
        deliveryAddress: '20 Rue Test, Alger',
        date: isoToday(),
        serviceTime: 'LUNCH',
        packaging: 'INDIVIDUAL',
        items: [{ dishId: 'rec-4', portions: 2 }],
        extras: [],
      }),
    });
    assert.equal(guestOrderRes.status, 201);
    const guestOrderBody = (await guestOrderRes.json()) as { order: { pending: boolean; status: string } };
    assert.equal(guestOrderBody.order.pending, true);
    assert.equal(guestOrderBody.order.status, 'DRAFT');

    // Remaining portions must STILL be 5 while order is pending
    assert.equal(
      janitouStore.getAlternatives().find((a) => a.id === alternative.id)?.remainingPortions,
      5
    );

    const customer = janitouStore.getCustomerByPhone(guestPhone);
    assert.ok(customer);

    // Approve client -> confirms pending order -> consumes 2 portions -> 3 remaining
    const approveRes = await fetch(`${base}/api/v1/simple/clients/${customer.id}/status`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ accountStatus: 'ACTIVE' }),
    });
    assert.equal(approveRes.status, 200);
    assert.equal(
      janitouStore.getAlternatives().find((a) => a.id === alternative.id)?.remainingPortions,
      3
    );
  }

  // 2. DOC-25: Encrypted AES-256-GCM backups, SHA-256 verification & tamper rejection
  {
    process.env.BACKUP_ENCRYPTION_KEY = 'super-secret-janitou-key-2026';
    const filePath = await createBackupFile(janitouStore, backupDir, 14, process.env.BACKUP_ENCRYPTION_KEY);
    const rawDisk = JSON.parse(readFileSync(filePath, 'utf8')) as Record<string, unknown>;
    assert.equal(rawDisk.format, 'janitou-encrypted-backup-v1');
    assert.equal(rawDisk.alg, 'aes-256-gcm');
    assert.equal(typeof rawDisk.ciphertext, 'string');

    const listed = await listBackupFiles(backupDir, process.env.BACKUP_ENCRYPTION_KEY);
    assert.equal(listed.length, 1);
    assert.equal(listed[0].encrypted, true);
    assert.equal(listed[0].integrityOk, true);
    assert.ok(listed[0].sizeBytes > 0);
    assert.equal(typeof listed[0].sha256, 'string');

    const exportRes = await fetch(`${base}/api/v1/system/backup`, {
      headers: { Authorization: `Bearer ${adminToken}`, 'X-Reauth-Password': 'Admin@2026' },
    });
    assert.equal(exportRes.status, 200);
    const exportedEnvelope = (await exportRes.json()) as Record<string, unknown>;
    assert.equal(exportedEnvelope.format, 'janitou-encrypted-backup-v1');

    // Tampered encrypted payload must be rejected with 400
    const tampered = { ...exportedEnvelope, ciphertext: 'AAAA' + String(exportedEnvelope.ciphertext).slice(4) };
    const tamperedRes = await fetch(`${base}/api/v1/system/restore`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${adminToken}`,
        'Content-Type': 'application/json',
        'X-Reauth-Password': 'Admin@2026',
      },
      body: JSON.stringify(tampered),
    });
    assert.equal(tamperedRes.status, 400);

    // Valid encrypted backup restores cleanly
    const okRestore = await fetch(`${base}/api/v1/system/restore`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${adminToken}`,
        'Content-Type': 'application/json',
        'X-Reauth-Password': 'Admin@2026',
      },
      body: JSON.stringify(exportedEnvelope),
    });
    assert.equal(okRestore.status, 200);

    // Tampered plain backup checksum must be rejected
    delete process.env.BACKUP_ENCRYPTION_KEY;
    const plainRes = await fetch(`${base}/api/v1/system/backup`, {
      headers: { Authorization: `Bearer ${adminToken}`, 'X-Reauth-Password': 'Admin@2026' },
    });
    assert.equal(plainRes.status, 200);
    const plainBackup = (await plainRes.json()) as {
      timestamp: string;
      version: string;
      integrity: { algorithm: string; sha256: string };
      data: Record<string, unknown>;
    };
    assert.equal(plainBackup.integrity.algorithm, 'sha256');
    const tamperedPlain = {
      ...plainBackup,
      data: { ...plainBackup.data, suppliers: [] },
    };
    const tamperedPlainRes = await fetch(`${base}/api/v1/system/restore`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${adminToken}`,
        'Content-Type': 'application/json',
        'X-Reauth-Password': 'Admin@2026',
      },
      body: JSON.stringify(tamperedPlain),
    });
    assert.equal(tamperedPlainRes.status, 400);
  }

  // 3. DOC-22: READ_ONLY role can read across modules but cannot mutate
  {
    const roEmail = `readonly-${Date.now()}@janitou.dz`;
    const createRo = await fetch(`${base}/api/v1/simple/users`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: roEmail,
        fullName: 'Auditeur Lecture Seule',
        role: 'READ_ONLY',
        password: 'ReadOnly@2026',
      }),
    });
    assert.equal(createRo.status, 201);
    const roToken = await loginStaff(base, roEmail, 'ReadOnly@2026');

    for (const path of [
      '/api/v1/customers',
      '/api/v1/orders',
      '/api/v1/recipes',
      '/api/v1/audit/logs',
      '/api/v1/reports',
      '/api/v1/simple/dishes',
    ]) {
      const r = await fetch(`${base}${path}`, { headers: { Authorization: `Bearer ${roToken}` } });
      assert.equal(r.status, 200, `READ_ONLY should read ${path}`);
    }

    const finRes = await fetch(`${base}/api/v1/analytics/financials`, {
      headers: { Authorization: `Bearer ${roToken}` },
    });
    assert.equal(finRes.status, 403);

    const writeSimple = await fetch(`${base}/api/v1/simple/dishes`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${roToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Test', price: 500 }),
    });
    assert.equal(writeSimple.status, 403);

    const writeLegacy = await fetch(`${base}/api/v1/orders`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${roToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(writeLegacy.status, 403);

    const backupAttempt = await fetch(`${base}/api/v1/system/backup`, {
      headers: { Authorization: `Bearer ${roToken}` },
    });
    assert.equal(backupAttempt.status, 403);
  }

  // 4. Decision 011: Session expires after inactivity timeout even before max TTL
  {
    process.env.SESSION_IDLE_TIMEOUT_MINUTES = '5';
    const opsToken = await loginStaff(base, 'ops@janitou.dz', 'Ops@2026');
    const meOk = await fetch(`${base}/api/v1/auth/me`, {
      headers: { Authorization: `Bearer ${opsToken}` },
    });
    assert.equal(meOk.status, 200);

    // Backdate lastActivityAt by 10 minutes (> 5 min idle limit)
    const opsSession = janitouStore.staffSessions.find((s) => s.userId === 'staff-ops');
    assert.ok(opsSession);
    opsSession.lastActivityAt = new Date(Date.now() - 10 * 60 * 1000).toISOString();

    const meExpired = await fetch(`${base}/api/v1/auth/me`, {
      headers: { Authorization: `Bearer ${opsToken}` },
    });
    assert.equal(meExpired.status, 401);
  }
});
