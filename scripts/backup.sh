#!/usr/bin/env bash
# نسخة احتياطية من قاعدة بيانات المصنع (Postgres).  الاستخدام:
#   DATABASE_URL="postgres://..." ./scripts/backup.sh [مجلد_النسخ] [عدد_الأيام_المحفوظة]
# بيعمل ملف مضغوط باسم التاريخ ويمسح النسخ الأقدم من المدة (الافتراضي 30 يوم). جدولته: cron يومي (مثال في docs/BACKUP.md).
set -euo pipefail
: "${DATABASE_URL:?لازم تحدد DATABASE_URL}"
DIR="${1:-./backups}"; KEEP="${2:-30}"
mkdir -p "$DIR"
OUT="$DIR/grc-$(date +%Y-%m-%d_%H%M).sql.gz"
pg_dump --no-owner --no-privileges "$DATABASE_URL" | gzip -9 > "$OUT"
[ -s "$OUT" ] || { echo "النسخة فاضية — فشل" >&2; rm -f "$OUT"; exit 1; }
find "$DIR" -name 'grc-*.sql.gz' -mtime +"$KEEP" -delete
echo "تمت النسخة: $OUT ($(du -h "$OUT" | cut -f1))"
