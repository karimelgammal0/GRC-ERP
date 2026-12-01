// ============================================================
//  اعتماد شهر التكاليف — نقطة واحدة (V2)
//  بتنفّذ الخطوات الموجودة بترتيبها في معاملة واحدة (لو خطوة فشلت كله بيرجع): توزيع غير المباشر ← سعر متر كل نوع فيه إنتاج ← تكلفة كل مشروع.
//  إعادة الفتح بتلغي الكل بالعكس. الشاشات القديمة للقراءة فقط (أزرار الاعتماد اتشالت منها).
// ============================================================
import { AppError, tx, r2, r4, num, val, get } from '../db.js';
import { acc } from './core.js';
import { replaceJournal, deleteJournals } from './gl.js';
import { MONTH_RE, productKinds, getPeriod, getSheet, approvePeriod, reopenPeriod } from './costing.js';
import { getAlloc, approveAlloc, reopenAlloc } from './alloc.js';
import { monthProduction, monthOverview, getRun, approveRun, reopenRun } from './phase3.js';

export const prodVarSource = (month) => Number(String(month).replace('-', ''));
const monthEnd = (m) => { const [y, mo] = m.split('-').map(Number); return `${m}-${String(new Date(Date.UTC(y, mo, 0)).getUTCDate()).padStart(2, '0')}`; };
const stageAcc = (id) => val('SELECT COALESCE(s.account_id, p.account_id) FROM stages s LEFT JOIN stages p ON p.id=s.parent_id WHERE s.id=?', id);

/** فرق الامتصاص: سعر المتر بيتقسم على المتر المحسوب (كمية الأساس × معدل الفرد) والتام بيتقيّم بالمتر المسجّل، فبيفضل فرق على إنتاج تحت التشغيل
 *  (تكلفة مرحلة النوع − قيمة أمتاره المسجّلة بسعر المتر). بيتقيّد عند اعتماد الشهر: مدين «فروق إنتاج» / دائن إنتاج تحت التشغيل (والعكس لو سالب) فتتصفّر المرحلة. */
export async function postProdVariance(month, kinds) {
  const varAcc = await acc('acc_prod_var'); const lines = [];
  for (const k of kinds) {
    const sh = await getSheet(month, 0, k.kind); if (sh.status !== 'approved') continue;
    let absorbed = 0;
    for (const r of await monthOverview(month)) { const run = await getRun(month, r.project_id); absorbed += (run.items || []).filter((i) => String(i.kind).toUpperCase() === k.kind.toUpperCase()).reduce((t, i) => t + num(i.pool), 0); }
    const v = r2(num(sh.pool_total) - absorbed); if (Math.abs(v) < 0.005) continue;
    const cT = num(sh.cast?.total), fT = num(sh.finish?.total); const parts = [];   // GRC: الفرق على الصب والتشطيب بنسبة تكلفتهم؛ GRP/GRG: مرحلة واحدة
    if (fT > 0 && cT + fT > 0) { const c = r2(v * cT / (cT + fT)); parts.push([sh.stage_ids.cast[0], c], [sh.stage_ids.finish[0], r2(v - c)]); } else parts.push([sh.stage_ids.cast[0], v]);
    for (const [sid, amt] of parts) { if (!sid || !amt) continue; const wip = await stageAcc(sid); if (!wip) throw new AppError('مرحلة النوع غير مربوطة بحساب إنتاج تحت التشغيل'); lines.push(amt > 0 ? { account_id: wip, debit: 0, credit: amt, stage_id: sid } : { account_id: wip, debit: -amt, credit: 0, stage_id: sid }, amt > 0 ? { account_id: varAcc, debit: amt, credit: 0 } : { account_id: varAcc, debit: 0, credit: -amt }); }
  }
  if (lines.length) await replaceJournal({ date: monthEnd(month), source_type: 'prodvar', source_id: prodVarSource(month), description: `فروق إنتاج (فرق الامتصاص) ${month}`, lines });
}

export async function monthState(month) {
  if (!MONTH_RE.test(month || '')) throw new AppError('الشهر غير صحيح (YYYY-MM)');
  const al = await getAlloc(month); const needAlloc = !!(al.pool?.length || al.reclass?.length);
  const prod = await monthProduction(month); const projects = await monthOverview(month);
  const kinds = [];
  for (const k of await productKinds()) {
    const mine = prod.filter((r) => String(r.kind || 'GRC').toUpperCase() === k.toUpperCase());
    const meters = r4(mine.reduce((t, r) => t + num(r.meters), 0)); const per = await getPeriod(month, 0, k);
    if (!(meters > 0) && per?.status !== 'approved') continue;   // نوع مفيش عليه إنتاج في الشهر بيتخطّى
    kinds.push({ kind: k, meters, status: per?.status || 'new', spread: num(per?.spread_rate) });
  }
  const problems = [];
  if (!projects.length) problems.push('لا يوجد إنتاج تام مسجّل في الشهر ده');
  for (const k of kinds) if (k.status !== 'approved' && !(k.spread > 0)) problems.push(`أدخل معدل الفرد لنوع ${k.kind} من «تكلفة المتر»`);
  const alloc = { status: al.status, needed: needAlloc, total: al.total || 0 };
  const done = (alloc.status === 'approved' || !needAlloc) && kinds.every((k) => k.status === 'approved') && projects.every((p) => p.status === 'approved');
  const any = alloc.status === 'approved' || kinds.some((k) => k.status === 'approved') || projects.some((p) => p.status === 'approved');
  return { month, state: projects.length && done ? 'closed' : any ? 'partial' : 'open', alloc, kinds, projects, problems };
}

/** all_recorded لازم true (إجابة «نعم» على سؤال: هل تم تسجيل جميع المنتجات التامة خلال الشهر؟) */
export async function approveMonth(month, user, { all_recorded } = {}) {
  if (all_recorded !== true) throw new AppError('لا يتم الاعتماد قبل تسجيل جميع المنتجات التامة خلال الشهر');
  const s0 = await monthState(month);
  if (s0.state === 'closed') throw new AppError('الشهر معتمد بالفعل');
  if (!s0.projects.length) throw new AppError('لا يوجد إنتاج تام مسجّل في الشهر ده');
  await tx(async () => {
    if (s0.alloc.needed && s0.alloc.status !== 'approved') await approveAlloc(month, user);
    for (const k of s0.kinds) if (k.status !== 'approved') await approvePeriod(month, 0, user, k.kind);
    for (const p of (await monthOverview(month))) if (p.status !== 'approved') await approveRun(month, p.project_id, user);
    await postProdVariance(month, (await monthState(month)).kinds);
  });
  return await monthState(month);
}

export async function reopenMonth(month) {
  const s0 = await monthState(month);
  if (s0.state === 'open') throw new AppError('الشهر غير معتمد');
  await tx(async () => {
    await deleteJournals('prodvar', prodVarSource(month));
    for (const p of s0.projects) if (p.status === 'approved') await reopenRun(month, p.project_id);
    for (const k of s0.kinds) if (k.status === 'approved') await reopenPeriod(month, 0, k.kind);
    if (s0.alloc.status === 'approved') await reopenAlloc(month);
  });
  return await monthState(month);
}
