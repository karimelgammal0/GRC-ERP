import { Router } from 'express';
import { can } from '../lib/perms.js';
import { AppError } from '../db.js';
import { all, get } from '../db.js';
import * as P3 from '../lib/phase3.js';

// استيراد مرة واحدة لسجلات إنتاج الشلالات من شيت المتابعة اليومي (نوفمبر 2026) — كل سجل بيتسجل «مسودة»
// (مش داخل حسابات الإنتاج) لحد ما مدير المصنع يعتمده يدوياً من شاشة «سجل الإنتاج التام».
// ملحوظة: الراوت ده مؤقت لغرض الاستيراد ده بس، ومفروض يتشال بعد ما يتأكد إن الاستيراد نجح.
const SHALALAT_IMPORT = {
  projectNameLike: 'الشلالات',
  dates: ['2026-11-14', '2026-11-16', '2026-11-17', '2026-11-19', '2026-11-21', '2026-11-23', '2026-11-25'],
  // اسم البند زي ما هو في الشيت → الكمية في كل تاريخ (بنفس ترتيب dates)
  items: {
    'سفل السور طول 1.5 ارتفاع 95 سم': [6, null, 3, 3, 3, 9, 8],
    'عامود السور 60*60 ارتفاع 3.55 بعرنوس': [2, 3, 2, 2, 2, 2, 2],
    'عامود السور 60*60 ارتفاع 3.55 بدون عرنوس': [2, 3, 2, 2, 2, 2, 2],
    'عامود لطش 3.55 رواجع 10 سم جزء علوى': [4, 4, 1, 3, 1, 1, 2],
    'عامود لطش 3.55 رواجع 10 سم جزء سفلى': [4, 4, 1, 3, 1, 1, 2],
    'صندوق اعلى العامود 31.5+4': [2, null, 2, 2, 2, 2, 2],
    'جلسة علاء': [2, 3, null, 5, 1, 2, 1],
    'غطاء الصندوق': [1, null, 3, 2, 1, 2, 2],
    'كابولى': [null, 5, 3, null, null, null, null],
  },
};

/** مساعدات شاشات المرحلة 3 (قراءة فقط): كميات الإنتاج، الرصيد المتاح للتسليم، بنود التسليم المتاحة للمستخلص */
export function phase3Router() {
  const r = Router();
  const need = (req, ...keys) => { if (!can(req.user, keys)) throw new AppError('ليس لديك صلاحية', 403); };
  r.get('/production', async (req, res) => { need(req, 'production.quantities', 'production.log', 'costs.projects-cost'); res.json(await P3.monthProduction(String(req.query.month || ''), Number(req.query.project_id) || null)); });
  r.get('/availability', async (req, res) => { need(req, 'sales.deliveries', 'production.fg-stock'); res.json(await P3.fgAvailability(Number(req.query.project_id), req.query.date || null)); });
  r.get('/certifiable', async (req, res) => { need(req, 'sales.certificates'); res.json(await P3.certifiableLines(Number(req.query.project_id), { from: req.query.from, to: req.query.to, certId: req.query.cert_id })); });
  r.get('/deduction-defaults', async (req, res) => { need(req, 'sales.certificates'); res.json({ profit_pct: await P3.profitPct() }); });
  r.post('/import-shalalat-nov', async (req, res) => {
    if (req.user.role !== 'admin') throw new AppError('للمدير فقط', 403);
    const projects = await all('SELECT id, name FROM projects WHERE name LIKE ? AND active<>0', `%${SHALALAT_IMPORT.projectNameLike}%`);
    if (projects.length !== 1) throw new AppError(projects.length ? `فيه أكتر من مشروع بالاسم ده: ${projects.map((p) => p.name).join('، ')} — حدد المشروع المطلوب` : 'مفيش مشروع اسمه فيه «الشلالات»');
    const project = projects[0];
    const itemIds = {}; const missing = []; const noArea = [];
    for (const name of Object.keys(SHALALAT_IMPORT.items)) {
      const it = await get('SELECT id, area_m2 FROM project_items WHERE project_id=? AND TRIM(name)=TRIM(?) AND active=1', project.id, name);
      if (!it) { missing.push(name); continue; }
      if (!(Number(it.area_m2) > 0)) noArea.push(name);
      itemIds[name] = it.id;
    }
    if (missing.length) throw new AppError(`البنود دي مش موجودة في بنود المشروع «${project.name}» (تأكد من الاسم في الإعدادات ← بنود المشروعات): ${missing.join('، ')}`);
    if (noArea.length) throw new AppError(`لازم تحدد المتر المسطح (area_m2) للبنود دي الأول في الإعدادات ← بنود المشروعات: ${noArea.join('، ')}`);
    const created = []; const skipped = [];
    for (let di = 0; di < SHALALAT_IMPORT.dates.length; di++) {
      const date = SHALALAT_IMPORT.dates[di];
      // حماية من التكرار لو اتضغط الزرار أكتر من مرة بالغلط: لو فيه سجل إنتاج (مش ملغي) على نفس المشروع والتاريخ، نتخطاه
      if (await get(`SELECT 1 FROM production_logs WHERE project_id=? AND date=? AND status<>'void'`, project.id, date)) { skipped.push(date); continue; }
      const lines = Object.entries(SHALALAT_IMPORT.items).filter(([, qs]) => Number(qs[di]) > 0).map(([name, qs]) => ({ item_id: itemIds[name], qty: Number(qs[di]) }));
      if (!lines.length) continue;
      const doc = await P3.saveDraftProductionLog({ date, project_id: project.id, notes: 'مستورد من شيت متابعة الإنتاج اليومي — في انتظار اعتماد مدير المصنع', lines }, req.user);
      created.push({ no: doc.no, date, lines: lines.length, qty: lines.reduce((s, l) => s + l.qty, 0) });
    }
    res.json({ project: project.name, created, skipped });
  });
  return r;
}
