// ============================================================
//  مراقبة التكاليف (Cost Control) — عرض ومقارنة فقط
//  مفيش أي كتابة هنا: لا قيود ولا أسطر تكلفة ولا تعديل في أسعار المتر. كله قراءة من الشيت والإنتاج التام.
//  السؤال: معدل الفرد المُدخل (م² / شيكارة، أو كجم / م² للـ GRP) سليم ولا لأ؟ والمفروض يبقى كام لكل نوع؟
//    الفرد المفروض = المتر التام المسجّل ÷ كمية الأساس المصروفة (GRP: العكس)
//    المتر المحسوب   = كمية الأساس × الفرد المُدخل (ده اللي بيتقسم عليه سعر المتر)
//    فرق الامتصاص    = (المحسوب − المسجّل) × سعر المتر = اللي هيتقيّد «فروق إنتاج» عند الاعتماد
// ============================================================
import { AppError, all, r2, r4, num } from '../db.js';
import { MONTH_RE, basisOf, getSheet, computeLive, productKinds, systemBags } from './costing.js';
import { monthProduction } from './phase3.js';

export const TOLERANCE_PCT = 5;   // حد القبول: أقل من أو يساوي = سليم
export const WARN_PCT = 10;       // لحد هنا «راجع»، فوقه «انحراف كبير»

const MAX_MONTHS = 36;
const monthsBetween = (from, to) => {
  const out = []; let [y, m] = from.split('-').map(Number); const [ty, tm] = to.split('-').map(Number);
  while ((y < ty || (y === ty && m <= tm)) && out.length < MAX_MONTHS) { out.push(`${y}-${String(m).padStart(2, '0')}`); m++; if (m > 12) { m = 1; y++; } }
  return out;
};
const pct = (a, b) => (b > 0 ? r2((a - b) / b * 100) : null);
const level = (p) => (p === null ? 'na' : Math.abs(p) <= TOLERANCE_PCT ? 'ok' : Math.abs(p) <= WARN_PCT ? 'warn' : 'bad');
/** الفرد الفعلي: م²/شيكارة = متر ÷ كمية، وللـ GRP كجم/م² = كمية ÷ متر */
const impliedRate = (kind, qty, meters) => (basisOf(kind).divide ? (meters > 0 ? r4(qty / meters) : null) : (qty > 0 ? r4(meters / qty) : null));

/** صف لكل شهر × نوع منتج تام فيه استهلاك أساس أو إنتاج مسجّل */
export async function costControl({ from, to, kind } = {}) {
  if (!MONTH_RE.test(from || '') || !MONTH_RE.test(to || '')) throw new AppError('اختر الفترة (من شهر / إلى شهر)');
  if (from > to) throw new AppError('«من شهر» لازم يكون قبل «إلى شهر»');
  const months = monthsBetween(from, to);
  const kinds = (await productKinds()).filter((k) => !kind || k.toUpperCase() === String(kind).toUpperCase());
  const rows = [];
  for (const month of months) {
    const prod = await monthProduction(month);
    for (const k of kinds) {
      const mine = prod.filter((r) => String(r.kind || 'GRC').toUpperCase() === k.toUpperCase());
      const recorded = r4(mine.reduce((t, r) => t + num(r.meters), 0)), pieces = r4(mine.reduce((t, r) => t + num(r.qty), 0));
      const s = await getSheet(month, 0, k);
      const qty = num(s.inputs.bags), spread = num(s.inputs.spread_rate), computed = num(s.inputs.area);
      if (!(qty > 0) && !(recorded > 0)) continue;
      const pool = num(s.pool_total), price = s.unit_cost.total === null || s.unit_cost.total === undefined ? null : num(s.unit_cost.total);
      const implied = impliedRate(k, qty, recorded);
      const devPct = spread > 0 ? pct(computed, recorded) : null;   // + معناها المتر المحسوب أكبر من المسجّل (سعر المتر طالع أقل من الحقيقي)
      const problems = [];
      if (!(spread > 0)) problems.push('معدل الفرد لسه ما اتدخلش');
      if (qty > 0 && !(recorded > 0)) problems.push('في استهلاك أساس ومفيش إنتاج تام مسجّل');
      if (recorded > 0 && !(qty > 0)) problems.push('في إنتاج تام ومفيش استهلاك أساس مصروف');
      rows.push({ month, kind: k, status: s.status, qty, unit_short: basisOf(k).unit_short, spread, implied, rate_unit: basisOf(k).per_unit,
        computed, recorded, pieces, meters_diff: spread > 0 ? r2(computed - recorded) : null, dev_pct: devPct, level: spread > 0 ? level(devPct) : 'na',
        pool, price, price_if_implied: recorded > 0 ? r2(pool / recorded) : null,
        absorption: spread > 0 && recorded > 0 && price !== null ? r2(pool - recorded * price) : null, problems });
    }
  }
  // الفرد المقترح لكل نوع: متوسط مرجّح لآخر 3 شهور فيها استهلاك وإنتاج (مجموع ÷ مجموع، مش متوسط نسب)
  const suggestions = [];
  for (const k of kinds) {
    const last = rows.filter((r) => r.kind === k && r.qty > 0 && r.recorded > 0).slice(-3);
    if (!last.length) continue;
    const q = last.reduce((t, r) => t + r.qty, 0), m = last.reduce((t, r) => t + r.recorded, 0);
    const cur = [...rows].reverse().find((r) => r.kind === k && r.spread > 0);
    const suggested = impliedRate(k, q, m);
    suggestions.push({ kind: k, suggested, months: last.map((r) => r.month), current: cur?.spread ?? null, current_month: cur?.month ?? null, rate_unit: basisOf(k).per_unit,
      diff_pct: cur && suggested ? pct(suggested, cur.spread) : null });
  }
  const rates = rows.filter((r) => r.absorption !== null);
  return { from, to, tolerance: TOLERANCE_PCT, warn: WARN_PCT, kinds, rows, suggestions,
    totals: { absorption: r2(rates.reduce((t, r) => t + r.absorption, 0)), bad: rows.filter((r) => r.level === 'bad').length, warn: rows.filter((r) => r.level === 'warn').length, ok: rows.filter((r) => r.level === 'ok').length, problems: rows.filter((r) => r.problems.length).length } };
}

/** تفصيل شهر ونوع على المشروعات: مين بيستهلك أساس أكتر من اللي أمتاره المسجّلة بتبرره بالفرد المُدخل */
export async function costControlProjects(month, kind) {
  if (!MONTH_RE.test(month || '')) throw new AppError('الشهر غير صحيح (YYYY-MM)');
  const kinds = await productKinds(); const k = kinds.find((x) => x.toUpperCase() === String(kind || '').toUpperCase());
  if (!k) throw new AppError('اختر نوع المنتج التام');
  const s = await getSheet(month, 0, k); const spread = num(s.inputs.spread_rate); const bs = basisOf(k);
  const live = await computeLive(month, 0, null, k); const castIds = live.stage_ids.cast;
  const prod = (await monthProduction(month)).filter((r) => String(r.kind || 'GRC').toUpperCase() === k.toUpperCase());
  const meters = new Map(); const pieces = new Map();
  for (const r of prod) { meters.set(r.project_id, r4((meters.get(r.project_id) || 0) + num(r.meters))); pieces.set(r.project_id, r4((pieces.get(r.project_id) || 0) + num(r.qty))); }
  const withCost = (await all(`SELECT DISTINCT project_id FROM cost_lines WHERE substr(date,1,7)=? AND cost_type='material' AND project_id IS NOT NULL`, month)).map((r) => r.project_id);
  const ids = [...new Set([...meters.keys(), ...withCost])].filter(Boolean);
  const names = new Map((await all('SELECT id, name FROM projects')).map((p) => [p.id, p.name]));
  const out = []; let assigned = 0;
  for (const pid of ids) {
    const qty = num((await systemBags(live.config, k, castIds, month, pid)).bags); const m = num(meters.get(pid));
    if (!(qty > 0) && !(m > 0)) continue;
    assigned += qty;
    const expected = spread > 0 ? (bs.divide ? r4(m * spread) : r4(m / spread)) : null;   // كمية الأساس اللي أمتاره المسجّلة تبررها بالفرد المُدخل
    const implied = impliedRate(k, qty, m);
    out.push({ project_id: pid, project_name: names.get(pid) || `#${pid}`, qty, pieces: num(pieces.get(pid)), recorded: m, implied, expected, excess: expected === null ? null : r4(qty - expected), excess_pct: expected > 0 ? pct(qty, expected) : null });
  }
  const unassigned = r4(num(s.inputs.bags) - assigned);
  if (unassigned > 0.0001) out.push({ project_id: 0, project_name: 'مصروف بدون مشروع', qty: unassigned, pieces: 0, recorded: 0, implied: null, expected: null, excess: null, excess_pct: null });
  out.sort((a, b) => num(b.excess) - num(a.excess));
  return { month, kind: k, spread, month_implied: impliedRate(k, num(s.inputs.bags), r4(prod.reduce((t, r) => t + num(r.meters), 0))), unit_short: bs.unit_short, rate_unit: bs.per_unit, rows: out };
}
