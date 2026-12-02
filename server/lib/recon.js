// تسوية الأستاذ مع سطور التكلفة: لكل مستند (مصدر) بنقارن صافي سطور cost_lines بصافي حركة حسابات التكلفة (إنتاج تحت التشغيل 1223–1225 + مصروفات 5xxx/6xxx) في قيده.
// أي فرق = المصدرين اتفرّقوا (تعديل مستقبلي أو بيانات قديمة) ولازم يتراجع.
import { all } from '../db.js';

const COST_ACC = `(a.code IN ('1223','1224','1225') OR a.code LIKE '5%' OR a.code LIKE '6%')`;
export async function costGlRecon({ from, to } = {}) {
  const dw = []; const p = [];
  if (from) { dw.push('date>=?'); p.push(from); } if (to) { dw.push('date<=?'); p.push(to); }
  const dcl = dw.length ? 'AND ' + dw.join(' AND ') : '';
  const cl = await all(`SELECT source_type, source_id, ROUND(SUM(amount)::numeric,2) amt FROM cost_lines WHERE source_id IS NOT NULL ${dcl} GROUP BY source_type, source_id`, ...p);
  const jl = await all(`SELECT je.source_type, je.source_id, ROUND(SUM(jl.debit-jl.credit)::numeric,2) amt FROM journal_entries je JOIN journal_lines jl ON jl.entry_id=je.id JOIN accounts a ON a.id=jl.account_id
    WHERE ${COST_ACC} AND je.source_id IS NOT NULL ${dcl.replace(/date/g, 'je.date')} AND je.source_type IN ('issue','labor','payroll','voucher','adjustment') GROUP BY je.source_type, je.source_id`, ...p);
  const key = (r) => `${r.source_type}:${r.source_id}`; const m = new Map();
  for (const r of cl) m.set(key(r), { source_type: r.source_type, source_id: r.source_id, cost: Number(r.amt), gl: 0 });
  for (const r of jl) { const k = key(r); const o = m.get(k) || { source_type: r.source_type, source_id: r.source_id, cost: 0, gl: 0 }; o.gl = Number(r.amt); m.set(k, o); }
  const rows = [...m.values()].map((o) => ({ ...o, diff: Math.round((o.cost - o.gl) * 100) / 100 }));
  const bad = rows.filter((r) => Math.abs(r.diff) > 0.01);
  const byType = {};
  for (const r of rows) { const t = byType[r.source_type] ||= { source_type: r.source_type, docs: 0, cost: 0, gl: 0, diff: 0 }; t.docs++; t.cost += r.cost; t.gl += r.gl; t.diff += r.diff; }
  return { by_type: Object.values(byType).map((t) => ({ ...t, cost: Math.round(t.cost * 100) / 100, gl: Math.round(t.gl * 100) / 100, diff: Math.round(t.diff * 100) / 100 })), mismatches: bad };
}
