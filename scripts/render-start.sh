#!/bin/bash
# Render free plan (the Dockerfile's `render` target): one container sets up the database, then runs
# the worker and the website side by side. 512 MB in all, so the setup runs first, on its own.
set -e
prisma migrate deploy
tsx prisma/seed.ts --if-empty
# First admin from ADMIN_EMAIL / ADMIN_PASSWORD (Render env vars); skipped once the account exists.
if [ -n "${ADMIN_EMAIL:-}" ]; then
  printf '%s\n' "${ADMIN_PASSWORD:-}" | tsx scripts/staff.ts create --if-missing --email "$ADMIN_EMAIL" --name "${ADMIN_NAME:-Admin}" --role ADMIN
fi
set +e

# Database backups: deploy/backup/backup.sh dumps, test-restores, copies off-site and records the result
# for the daily check. This instance sleeps when idle, so there is no nightly time: 5 minutes after each
# start, then hourly, it takes one if the newest good one is over 23 hours old. Off only without a backup
# bucket: the container's disk is wiped at every restart, so an off-site copy is the only real one.
if [ -n "${BACKUP_S3_BUCKET:-}" ]; then
  (
    # PG* variables for the backup script, from DATABASE_URL (each value single-quoted for eval).
    eval "$(node -e 'const u = new URL(process.env.DATABASE_URL), q = (s) => "\x27" + s.replaceAll("\x27", "\x27\\\x27\x27") + "\x27";
      console.log(`export PGHOST=${q(u.hostname)} PGPORT=${q(u.port || "5432")} PGUSER=${q(decodeURIComponent(u.username))} PGPASSWORD=${q(decodeURIComponent(u.password))} PGDATABASE=${q(decodeURIComponent(u.pathname.slice(1)))} PGSSLMODE=${q(u.searchParams.get("sslmode") ?? "prefer")}`)')"
    [ -n "${NODE_EXTRA_CA_CERTS:-}" ] && export PGSSLROOTCERT="$NODE_EXTRA_CA_CERTS"
    while sleep 300; do
      due=$(psql -XAtc "SELECT NOT EXISTS (SELECT 1 FROM \"BackupRun\" WHERE ok AND \"finishedAt\" > timezone('UTC', now()) - interval '23 hours')")
      [ "$due" = t ] && sh deploy/backup/backup.sh
      sleep 3300
    done
  ) &
else
  echo "Database backups are off: set BACKUP_S3_* (deploy/RENDER.md)."
fi

# NODE_OPTIONS is for the worker only: the website does not start with it.
NODE_OPTIONS=--conditions=react-server node --import tsx src/worker.ts &
node web/server.js &
# If either one stops, stop the other and the container, so Render restarts it and the log shows why.
# Render stops the container with SIGTERM; as the container's first process bash ignores it unless trapped.
trap 'kill $(jobs -p) 2>/dev/null' TERM INT
wait -n
kill $(jobs -p) 2>/dev/null
wait
exit 1
