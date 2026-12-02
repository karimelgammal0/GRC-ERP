# النسخ الاحتياطي والاسترجاع

## النسخ
```bash
DATABASE_URL="postgres://user:pass@host:5432/db" ./scripts/backup.sh /path/to/backups 30
```
بيعمل `grc-YYYY-MM-DD_HHMM.sql.gz` ويحذف الأقدم من 30 يوم.

**جدولة يومية (cron، الساعة 2 صباحاً):**
```
0 2 * * * cd /path/to/grc-erp && DATABASE_URL="..." ./scripts/backup.sh /path/to/backups 30 >> /path/to/backups/backup.log 2>&1
```
احتفظ بنسخة كمان خارج السيرفر (Drive أو تخزين سحابي). لو القاعدة على Supabase/Railway فعّل كمان النسخ التلقائي بتاعهم.

## الاسترجاع (جرّبه مرة على قاعدة تجريبية قبل ما تحتاجه)
```bash
createdb grc_restore_test
gunzip -c backups/grc-2026-12-02_0200.sql.gz | psql "postgres://.../grc_restore_test"
DATABASE_URL="postgres://.../grc_restore_test" npm start     # وافتح النظام وتأكد من ميزان المراجعة
```
## تحقق بعد الاسترجاع
ميزان المراجعة = صفر، وأرصدة المخزون = حساب 1221، ومراقبة التكاليف ← «تسوية الأستاذ مع سطور التكلفة» متطابقة.
