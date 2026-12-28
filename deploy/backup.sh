#!/bin/sh
# Nightly backup: run from cron, e.g.  0 2 * * * /path/to/deploy/backup.sh
# Keeps 14 daily dumps. Copy the folder off this machine too (rclone to Google Drive, for example).
set -eu
cd "$(dirname "$0")"
. ./.env
mkdir -p backups
FILE="backups/warehouse-$(date +%Y%m%d-%H%M).sql.gz"
docker compose exec -T db pg_dump -U "$POSTGRES_USER" "$POSTGRES_DB" | gzip > "$FILE"
ls -1t backups/warehouse-*.sql.gz | tail -n +15 | xargs -r rm --
echo "saved $FILE"
# Restore test (on a spare machine):  gunzip -c FILE | docker compose exec -T db psql -U USER DB
