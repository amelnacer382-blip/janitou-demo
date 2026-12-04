#!/bin/sh
set -eu

if [ -n "${DATABASE_URL:-}" ]; then
  echo "[ENTRYPOINT] Applying Prisma migrations..."
  RETRIES=0
  MAX_RETRIES="${DB_MIGRATE_MAX_RETRIES:-30}"
  until bun run --cwd packages/database db:migrate; do
    RETRIES=$((RETRIES + 1))
    if [ "$RETRIES" -ge "$MAX_RETRIES" ]; then
      echo "[ENTRYPOINT] ERROR: Database unreachable after ${MAX_RETRIES} attempts. Exiting." >&2
      exit 1
    fi
    echo "[ENTRYPOINT] Database not ready (attempt ${RETRIES}/${MAX_RETRIES}), retrying in 2s..."
    sleep 2
  done
fi

exec bun apps/api/src/server.ts
