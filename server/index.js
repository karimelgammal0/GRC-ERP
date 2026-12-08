import 'express-async-errors';
import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { get, AppError, initSchema, MODE } from './db.js';
import { isEmpty, seedAll, ensureBaseData } from './lib/seed.js';
import { loadOpeningStockSeed } from './lib/opening-seed.js';
import { authRoutes, systemRouter } from './routes/system.js';
import { masterRouter } from './routes/masters.js';
import { docRouter, helperRouter } from './routes/docs.js';
import { reportRouter } from './routes/reports.js';
import { accountsRouter } from './routes/accounts.js';
import { costsRouter } from './routes/costs.js';
import { phase3Router } from './routes/phase3.js';
import { writeQueue } from './lib/queue.js';

const here = path.dirname(fileURLToPath(import.meta.url));
await initSchema();
{ // زمن الذهاب والإياب لقاعدة البيانات (لو كبير: السيرفر وقاعدة البيانات في مناطق بعيدة)
  const t = []; for (let i = 0; i < 3; i++) { const s0 = performance.now(); await get('SELECT 1 AS ok'); t.push(Math.round(performance.now() - s0)); }
  console.log(`زمن استعلام قاعدة البيانات (ms): ${t.join(' / ')}`);
}
await ensureBaseData();
if (await isEmpty()) { await seedAll(); console.log('تمت تهيئة قاعدة البيانات بالبيانات الأساسية. المستخدم: admin / admin123'); }
await loadOpeningStockSeed();
try { const { backfillProductionStock } = await import('./lib/phase3.js'); const n = await backfillProductionStock(); if (n) console.log(`إدخال كميات الإنتاج التام للمخزن: ${n} سجل`); } catch (e) { console.error('إدخال كميات الإنتاج للمخزن تعذّر:', e.message); }
// استيراد تسليمات المشروعات الثلاثة (ما قبل 15/11) — مرة واحدة؛ لو فشل جزء بيتعاد في التشغيل الجاي (آمن للتكرار)
try {
  const { getSetting, setSetting } = await import('./lib/core.js');
  if (process.env.NO_LISTEN !== '1' && await getSetting('delivery_import_v1', '0') !== '1') {
    const { importDeliveries } = await import('./lib/delivery-import.js');
    const admin = await get(`SELECT id, username FROM users WHERE role='admin' AND active=1 ORDER BY id LIMIT 1`);
    const rep = await importDeliveries(admin);
    console.log('استيراد التسليمات:', JSON.stringify(rep));
    const ok = !rep.aborted && !rep.failed.length;
    await setSetting('delivery_import_status', ok ? '' : JSON.stringify({ errors: rep.errors || [], failed: rep.failed.map((f) => `${f.project} إذن ${f.no}: ${f.error}`).slice(0, 10) }));
    if (!rep.aborted && !rep.failed.length) await setSetting('delivery_import_v1', '1');
  }
} catch (e) {
  console.error('استيراد التسليمات تعذّر:', e.message);
  try { const { setSetting } = await import('./lib/core.js'); await setSetting('delivery_import_status', JSON.stringify({ errors: [e.message], failed: [] })); } catch { /* مش حرج */ }
}
// أذون التسليم من 15/11 كمسودات (غير معتمدة) — مرة واحدة؛ لو فيه إذن اتعذّر بيتعاد في التشغيل الجاي
try {
  const { getSetting, setSetting } = await import('./lib/core.js');
  if (process.env.NO_LISTEN !== '1' && await getSetting('delivery_drafts_v1', '0') !== '1') {
    const { importDeliveryDrafts } = await import('./lib/delivery-drafts.js');
    const rep = await importDeliveryDrafts();
    console.log('مسودات أذون التسليم:', JSON.stringify(rep));
    if (!rep.errors.length) await setSetting('delivery_drafts_v1', '1');
    let st = {}; try { st = JSON.parse(await getSetting('delivery_import_status', '') || '{}'); } catch { st = {}; }
    st.errors = [...(st.errors || []), ...rep.errors]; st.failed = st.failed || [];
    await setSetting('delivery_import_status', st.errors.length || st.failed.length ? JSON.stringify(st) : '');
  }
} catch (e) { console.error('مسودات أذون التسليم تعذّرت:', e.message); }

export const app = express();
app.set('trust proxy', 1);          // Railway بيمرّر الطلب عبر proxy (للـ IP وSecure)
app.use(express.json({ limit: '5mb' }));
app.use('/api', (req, res, next) => { // تسجيل الطلبات البطيئة في لوج Railway
  const s0 = performance.now();
  res.on('finish', () => { const ms = Math.round(performance.now() - s0); if (ms > 700 && req.path !== '/health') console.log(`[slow] ${req.method} ${req.originalUrl.split('?')[0]} ${ms}ms`); });
  next();
});
app.use(express.static(path.join(here, '..', 'public'), { setHeaders: (res, f) => { if (/manifest\.webmanifest$|sw\.js$|index\.html$/.test(f)) res.setHeader('Cache-Control', 'no-cache'); } }));

// تنفيذ طلبات التعديل واحد تلو الآخر (إعادة التقييم بالمتوسط المرجح لازم تكون متسلسلة)
// فحص الصحة: بيلمس قاعدة البيانات (بيستخدمه Railway للـ Healthcheck)
app.get('/api/health', async (req, res) => { await get('SELECT 1 AS ok'); res.json({ ok: true, t: new Date().toISOString() }); });
app.use('/api', writeQueue());

const cookies = (req) => Object.fromEntries((req.headers.cookie || '').split(';').map((c) => c.trim().split('=')).filter((x) => x[0]));
const wrap = (router) => {  // الأخطاء المتزامنة بتتحول لرد JSON
  return router;
};
app.use('/api', await authRoutes());
app.use('/api', async (req, res, next) => {
  const token = cookies(req).sid;
  const u = token && await get(`SELECT u.*, e.name employee_name, s.admin_id FROM sessions s JOIN users u ON u.id=s.user_id LEFT JOIN employees e ON e.id=u.employee_id WHERE s.token=? AND u.active=1`, token);
  if (!u) return res.status(401).json({ error: 'سجّل الدخول أولاً' });
  req.user = u; req.token = token; req.impersonating = !!u.admin_id;
  // تغيير كلمة المرور الإجباري بيتفرض هنا في السيرفر مش في الواجهة بس (مش وقت المعاينة — المدير بيبقى عايز يشوف الشاشات مش يغيّر كلمة مرور حد تاني)
  if (u.must_change && !u.admin_id && !['/me', '/change-password', '/logout'].includes(req.path)) return res.status(403).json({ error: 'لازم تغيّر كلمة المرور أولاً', must_change: true });
  next();
});

app.use('/api', await systemRouter());
app.use('/api/m', await masterRouter());           // قراءة التكويد متاحة للكل؛ التعديل لصاحب الإعدادات
app.use('/api/doc', await docRouter());
app.use('/api/helpers', helperRouter());
app.use('/api/reports', reportRouter());
app.use('/api/acc', await accountsRouter());
app.use('/api/costs', costsRouter());
app.use('/api/p3', phase3Router());

app.use('/api', (req, res) => res.status(404).json({ error: 'غير موجود' }));
app.use((err, req, res, next) => {
  if (err instanceof AppError) return res.status(err.status).json({ error: err.message });
  const m = String(err.message || err);
  if (err.code === '23505' || /UNIQUE constraint/.test(m)) return res.status(400).json({ error: 'القيمة مستخدمة من قبل (كود/رقم مكرر)' });
  if (err.code === '23503' || /FOREIGN KEY/.test(m)) return res.status(400).json({ error: 'السجل مرتبط ببيانات أخرى' });
  console.error(err);
  res.status(500).json({ error: 'خطأ داخلي: ' + m });
});

const PORT = process.env.PORT || 3000;
if (process.env.NO_LISTEN !== '1') app.listen(PORT, () => console.log(`نظام المصنع يعمل على http://localhost:${PORT} — قاعدة البيانات: ${MODE === 'postgres' ? 'Postgres (Supabase)' : 'Postgres محلي مضمّن'}`));

process.on('unhandledRejection', (e) => console.error('[unhandledRejection]', e));
process.on('uncaughtException', (e) => console.error('[uncaughtException]', e));
