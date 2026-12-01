// ============================================================
//  اعتماد شهر التكاليف — نقطة واحدة (V2)
//  بتنفّذ الخطوات الموجودة بترتيبها في معاملة واحدة (لو خطوة فشلت كله بيرجع): توزيع غير المباشر ← سعر متر كل نوع فيه إنتاج ← تكلفة كل مشروع.
//  إعادة الفتح بتلغي الكل بالعكس. الشاشات القديمة للقراءة فقط (أزرار الاعتماد اتشالت منها).
// ============================================================
import { AppError, tx, r4, num } from '../db.js';
import { MONTH_RE, productKinds, getPeriod, approvePeriod, reopenPeriod } from './costing.js';
import { getAlloc, approveAlloc, reopenAlloc } from './alloc.js';
import { monthProduction, monthOverview, approveRun, reopenRun } from './phase3.js';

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
  });
  return await monthState(month);
}

export async function reopenMonth(month) {
  const s0 = await monthState(month);
  if (s0.state === 'open') throw new AppError('الشهر غير معتمد');
  await tx(async () => {
    for (const p of s0.projects) if (p.status === 'approved') await reopenRun(month, p.project_id);
    for (const k of s0.kinds) if (k.status === 'approved') await reopenPeriod(month, 0, k.kind);
    if (s0.alloc.status === 'approved') await reopenAlloc(month);
  });
  return await monthState(month);
}
