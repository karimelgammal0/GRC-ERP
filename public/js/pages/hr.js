import { h, GET, POST, L, META, fmt, fq, today, yearStart, table, filterBar, pageHead, card, kpi, badge, nameOf, byId, labelOf, statusBadge, toast, guard, modal, fieldInput, CLASS_OPTS, leafStage, printSheet } from '../core.js';
import { docScreen, dateF, notesF, total } from '../docs-ui.js';

const empCol = { k: 'employee_id', l: 'العامل', t: 'fk', ref: 'employees', req: 1, combo: true, w: '24%' };
const classOf = (id) => byId('employees', id)?.cost_class;

// ---------------- كشف يومية العمالة ----------------
// يومية العمالة: قيمة الأساسي = أيام الأساسي × اليومية، قيمة السهرات = أيام السهرات × اليومية
const lbBasic = (l) => Math.round(((Number(l.days) || 0) * (Number(l.rate) || 0)) * 100) / 100;
const lbOt = (l) => Math.round(((Number(l.ot_days) || 0) * (Number(l.rate) || 0)) * 100) / 100;
const lbNet = (l) => Math.round((lbBasic(l) + lbOt(l) + (Number(l.other_additions) || 0) - (Number(l.other_deductions) || 0) - (Number(l.advance) || 0) - (Number(l.ext_advance) || 0)) * 100) / 100;

// زر «سلف خارجية»: يملا عمود السلفة الخارجية بقسط كل موظف (من بياناته في الإعدادات) بما لا يجاوز رصيد سلفته
const fillExtInstallments = async (ctx) => {
  const rows = await GET('/helpers/external-advances/balances'); const bal = new Map(rows.map((r) => [Number(r.employee_id), Number(r.balance) || 0]));
  const own = (id) => (ctx.doc?.lines || []).filter((x) => Number(x.employee_id) === id).reduce((a, x) => a + (Number(x.ext_advance) || 0), 0);   // كشف معتمد اتفتح للتعديل: خصمه القديم راجع للرصيد
  const done = new Set(); let n = 0, total = 0;
  ctx.lines.forEach((l) => {
    if (!l.employee_id) return; const id = Number(l.employee_id);
    if (done.has(id)) { l.ext_advance = 0; return; } done.add(id);
    const inst = Number(byId('employees', id)?.ext_installment) || 0; const v = Math.max(0, Math.min(inst, (bal.get(id) || 0) + own(id)));
    l.ext_advance = v; if (v > 0) { n++; total += v; }
  });
  ctx.setLines(ctx.lines); toast(n ? `تم خصم قسط السلفة الخارجية لـ ${n} موظف بإجمالي ${fmt(total)}` : 'لا يوجد موظفين عليهم رصيد سلفة خارجية وقسط');
};
// العامل الواحد ممكن يشتغل في أكتر من مرحلة: سطر لكل مرحلة، والأسطر المتجاورة لنفس العامل (نفس _g) بتتدمج في الاسم والمسلسل والأجر والسلفة والصافي
let gSeq = 0;
const gKey = (l) => (l.employee_id ? (l._g ??= ++gSeq) : null);
const grpOf = (ctx, l) => (l.employee_id ? ctx.lines.filter((x) => x.employee_id && x._g === l._g) : [l]);
// المرحلة الافتراضية للعامل: لو ليها مراحل فرعية بيختار المستخدم الفرعية بنفسه، ولو مالهاش بتتحط زي ما هي
const mainStageOf = (id) => { const st = byId('stages', id); return st && leafStage(st) ? st.id : null; };
// السلفة بتتسجل على أول سطر للعامل بس
const zeroNonFirst = (lines) => { const seen = new Set(); lines.forEach((l) => { if (!l.employee_id) return; const k = gKey(l); if (seen.has(k)) l.advance = l.other_additions = l.other_deductions = l.ext_advance = 0; else seen.add(k); }); };
// تجميع أسطر كشف قديم/محمّل: كل عامل أسطره ورا بعض، والسلفة مجمّعة على أول سطر
const groupLines = (lines) => {
  const order = []; const m = new Map();
  lines.forEach((l, i) => { const k = l.employee_id ? `e${l.employee_id}` : `x${i}`; if (!m.has(k)) { m.set(k, []); order.push(k); } m.get(k).push(l); });
  const out = [];
  for (const k of order) { const g = ++gSeq; const ls = m.get(k); const sum = (k) => Math.round(ls.reduce((a, l) => a + (Number(l[k]) || 0), 0) * 100) / 100; const adv = sum('advance'), add = sum('other_additions'), ded = sum('other_deductions'), xad = sum('ext_advance');
    ls.forEach((l, i) => { l._g = g; l.rate = ls[0].rate; l.advance = i === 0 ? adv : 0; l.other_additions = i === 0 ? add : 0; l.other_deductions = i === 0 ? ded : 0; l.ext_advance = i === 0 ? xad : 0; out.push(l); }); }
  return out;
};
const lbGross = (l) => lbBasic(l) + lbOt(l) + (Number(l.other_additions) || 0) - (Number(l.other_deductions) || 0);   // الإجمالي = أساسي + سهرات + إضافات − خصومات
const lbAdv = (l) => (Number(l.advance) || 0) + (Number(l.ext_advance) || 0);   // السلف = سلفة المدة + السلفة الخارجية
const grpGross = (l, ctx) => Math.round(grpOf(ctx, l).reduce((a, x) => a + lbGross(x), 0) * 100) / 100;
const grpAdv = (l, ctx) => Math.round(grpOf(ctx, l).reduce((a, x) => a + lbAdv(x), 0) * 100) / 100;
const grpNet = (l, ctx) => Math.round(grpOf(ctx, l).reduce((a, x) => a + lbNet(x), 0));
// إجمالي صافي المنصرف = مجموع صافي كل عامل بعد التقريب لأقرب رقم صحيح
const sumNets = (lines) => { const g = new Map(); lines.forEach((l) => { if (l.employee_id) g.set(l._g ?? `e${l.employee_id}`, (g.get(l._g ?? `e${l.employee_id}`) || 0) + lbNet(l)); }); let t = 0; g.forEach((v) => { t += Math.round(v); }); return t; };

// سلف عمال يومية → عمود «سلفة المدة»: مجموع سلف العامل المصروفة داخل مدة الكشف
async function pullAdvances(ctx, overwrite = true) {
  const { period_from: f, period_to: t } = ctx.header; if (!f || !t || f > t) return;
  let r; try { r = await GET(`/helpers/labor-advances?from=${f}&to=${t}`); } catch { return; }
  ctx.advMap = Object.fromEntries(r.rows.map((x) => [x.employee_id, x.amount]));
  if (overwrite && !ctx.advManual) { ctx.lines.forEach((l) => { if (l.employee_id) l.advance = ctx.advMap[l.employee_id] || 0; }); zeroNonFirst(ctx.lines); ctx.setLines(ctx.lines); }
}
// زرار «استيراد العمال والسلف من كشوف السلف»: اختيار كشوف سلف سابقة → إضافة عمالها للكشف (لو مش موجودين) وتحديث «سلفة المدة» بمجموع سلفهم
async function importAdvanceSheets(ctx) {
  const sheets = await GET('/helpers/labor-advance-sheets');
  if (!sheets.length) { toast('لا توجد كشوف سلف معتمدة', 'err'); return; }
  const { period_from: f, period_to: t } = ctx.header;
  const inPeriod = (s) => f && t && s.date >= f && s.date <= t;
  const checks = sheets.map((s) => ({ s, cb: h('input', { type: 'checkbox', checked: inPeriod(s) }) }));
  const body = h('div', h('p.muted', f && t ? `الكشوف المحددة تلقائياً: اللي تاريخها داخل مدة الكشف (${f} → ${t}). تقدر تغيّر الاختيار.` : 'اختر كشوف السلف اللي عايز تستورد منها.'),
    h('table.lines', h('thead', h('tr', ['', 'الرقم', 'التاريخ', 'عدد العاملين', 'الإجمالي'].map((x) => h('th', x)))),
      h('tbody', checks.map(({ s, cb }) => h('tr', h('td', cb), h('td', h('b', s.no)), h('td', s.date), h('td.num', fq(s.lines.length)), h('td.num', fmt(s.total)))))));
  modal({ title: 'استيراد العمال والسلف من كشوف السلف', body, wide: true, buttons: [
    { label: 'استيراد', cls: 'primary', onClick: () => {
      const chosen = checks.filter((x) => x.cb.checked).map((x) => x.s);
      if (!chosen.length) { toast('اختر كشف سلف واحد على الأقل', 'err'); return false; }
      const adv = {}; chosen.forEach((s) => s.lines.forEach((l) => { adv[l.employee_id] = Math.round(((adv[l.employee_id] || 0) + l.amount) * 100) / 100; }));
      let lines = ctx.lines.filter((l) => l.employee_id); let added = 0, updated = 0;
      for (const [empId, amount] of Object.entries(adv)) {
        const id = Number(empId); const ex = lines.find((l) => Number(l.employee_id) === id);
        if (ex) { ex.advance = amount; updated++; continue; }
        const e = byId('employees', id); if (!e) continue;
        lines.push({ days: 1, _g: ++gSeq, employee_id: id, rate: e.daily_rate, stage_id: e.cost_class === 'direct' ? mainStageOf(e.default_stage_id) : null, advance: amount }); added++;
      }
      lines.forEach((l) => { if (l.employee_id && !(Number(l.employee_id) in adv)) l.advance = 0; }); zeroNonFirst(lines);
      ctx.advMap = adv; ctx.advManual = true; ctx.setLines(lines);
      toast(`تم الاستيراد من ${chosen.length} كشف: ${added} عامل جديد، ${updated} عامل موجود اتحدثت سلفته`);
    } }, { label: 'إلغاء' }] });
}
// ملخص الكشف حسب المرحلة: العامل بدون مرحلة = تكلفة غير مباشرة (سطر لوحده، مش «غير محدد»)
const INDIRECT = 'تكاليف غير مباشرة';
const stageSummary = (lines) => {
  const m = new Map();
  for (const l of lines) {
    if (!l.employee_id) continue;
    const k = l.stage_id ? nameOf('stages', l.stage_id) : INDIRECT; const r = m.get(k) || { name: k, days: 0, ot: 0, basic: 0, otv: 0, wages: 0 };
    r.days += Number(l.days) || 0; r.ot += Number(l.ot_days) || 0; r.basic += lbBasic(l); r.otv += lbOt(l); r.wages += lbBasic(l) + lbOt(l); m.set(k, r);
  }
  const rows = [...m.values()].sort((a, b) => (a.name === INDIRECT) - (b.name === INDIRECT) || a.name.localeCompare(b.name, 'ar'));
  const sum = (k) => rows.reduce((t, r) => t + r[k], 0);
  return { rows, tot: { days: sum('days'), ot: sum('ot'), basic: sum('basic'), otv: sum('otv'), wages: sum('wages') } };
};
const stageTable = (lines) => {
  const { rows, tot } = stageSummary(lines);
  return h('table.lines', h('thead', h('tr', ['المرحلة', 'أيام أساسي', 'أيام سهرات', 'قيمة الأساسي', 'قيمة السهرات', 'إجمالي الأجور'].map((x) => h('th', x)))),
    h('tbody', rows.map((r) => h('tr', h('td', h('b', r.name)), h('td.num', fq(r.days)), h('td.num', fq(r.ot)), h('td.num', fmt(r.basic)), h('td.num', fmt(r.otv)), h('td.num', fmt(r.wages)))),
      h('tr.tot', h('td', h('b', 'الإجمالي')), h('td.num', fq(tot.days)), h('td.num', fq(tot.ot)), h('td.num', fmt(tot.basic)), h('td.num', fmt(tot.otv)), h('td.num', fmt(tot.wages)))));
};
// طباعة الكشف: صفحة أفقية واحدة، كل الأعمدة + سطر إجماليات + ملخص + ملخص المراحل + التوقيعات
const printLabor = (doc) => {
  const lines = groupLines(doc.lines.map((l) => ({ ...l }))); const first = new Set(); const grp = {};
  lines.forEach((l) => { (grp[l._g] ||= []).push(l); });
  const grpSum = (l, f) => grp[l._g].reduce((a, x) => a + f(x), 0);
  const rows = lines.map((l) => { const isFirst = !first.has(l._g); first.add(l._g); const n = isFirst ? Math.round(grpSum(l, lbNet)) : ''; return [nameOf('employees', l.employee_id), fq(l.days), fq(l.ot_days), fmt(l.rate), fmt(lbBasic(l)), fmt(lbOt(l)), fmt(l.ext_advance), fmt(lbBasic(l) + lbOt(l)),
    fmt(l.other_additions), fmt(l.other_deductions), fmt(l.advance), isFirst ? fmt(grpSum(l, lbGross)) : '', isFirst ? fmt(grpSum(l, lbAdv)) : '', n === '' ? '' : fmt(n, 0), nameOf('projects', l.project_id), nameOf('project_items', l.item_id), l.stage_id ? nameOf('stages', l.stage_id) : INDIRECT]; });
  const T = (f) => lines.reduce((a, l) => a + (Number(f(l)) || 0), 0); const emps = new Set(lines.map((l) => l.employee_id)).size;
  const wages = T((l) => lbBasic(l) + lbOt(l)), add = T((l) => l.other_additions), ded = T((l) => l.other_deductions), adv = T((l) => l.advance), netT = sumNets(lines);
  const { rows: sr, tot } = stageSummary(lines);
  printSheet({ title: 'كشف يومية العمالة', no: doc.no, date: doc.date, landscape: true,
    meta: [['المدة', `${doc.period_from} → ${doc.period_to}`], ['اسم المدة', doc.period_name], ['عدد العاملين', fq(emps)]],
    cols: ['العامل', 'أيام أساسي', 'أيام سهرات', 'اليومية', 'قيمة الأساسي', 'قيمة السهرات', 'سلفة خارجية', 'إجمالي الأجر', 'إضافات', 'خصومات', 'سلفة', 'الإجمالي', 'السلف', 'الصافي', 'المشروع', 'البند', 'المرحلة'], rows,
    foot: ['الإجمالي', fq(T((l) => l.days)), fq(T((l) => l.ot_days)), '', fmt(T(lbBasic)), fmt(T(lbOt)), fmt(T((l) => l.ext_advance)), fmt(wages), fmt(add), fmt(ded), fmt(adv), fmt(T(lbGross)), fmt(T(lbAdv)), fmt(netT, 0), '', '', ''],
    totals: [['عدد العاملين', fq(emps)], ['إجمالي الأجور', fmt(wages)], ['الإضافات', fmt(add)], ['الخصومات', fmt(ded)], ['السلف', fmt(adv)], ['صافي المنصرف', fmt(netT, 0)]],
    sections: [{ title: 'ملخص حسب المرحلة', cols: ['المرحلة', 'أيام أساسي', 'أيام سهرات', 'قيمة الأساسي', 'قيمة السهرات', 'إجمالي الأجور'], rows: sr.map((r) => [r.name, fq(r.days), fq(r.ot), fmt(r.basic), fmt(r.otv), fmt(r.wages)]),
      foot: ['الإجمالي', fq(tot.days), fq(tot.ot), fmt(tot.basic), fmt(tot.otv), fmt(tot.wages)] }],
    notes: doc.notes, module: 'hr', by: doc.created_by_name, sign: ['معدّ الكشف', 'مسؤول الموارد البشرية', 'المدير المالي', 'المدير العام'] });
};
export const laborSheetsPage = docScreen({ perm: 'hr.labor', lockable: true, print: printLabor, printScreenOrder: true,
  type: 'labor_sheet', title: 'يوميات العمالة', noun: 'كشف يومية', newLabel: 'كشف يومية جديد',
  note: 'سجّل العمالة اليومية: كل عامل بأيامه وأجره، ولو اشتغل في أكتر من مرحلة في نفس المدة اضغط ＋ جنب اسمه لإضافة سطر لمرحلة تانية (الاسم والأجر والسلفة والصافي بيتدمجوا). المشروع اختياري، والمراحل المعروضة هي الرئيسية بس. العمالة المباشرة بتتحمّل على مرحلة التصنيع، وغير المباشرة والإدارية على حساباتها بدون مشروع.',
  listCols: [{ k: 'no', l: 'الرقم', render: (r) => h('b', r.no) }, { k: 'period_name', l: 'المدة' }, { k: 'period_from', l: 'من' }, { k: 'period_to', l: 'إلى' }, { k: 'date', l: 'التاريخ' }, { k: 'n_lines', l: 'عدد العاملين', num: true }, { k: 'total', l: 'الصافي', num: true, fmt: (v) => fmt(v, 0) },
    { k: 'paid_amount', l: 'المدفوع', num: true, fmt: (v) => fmt(v) }, { k: 'rem', l: 'المتبقي', num: true, text: (r) => (r.status === 'void' ? '' : fmt(r.total - r.paid_amount)) }, { k: 'status', l: 'الحالة', render: (r) => statusBadge(r.status) }],
  listFoot: (c, rows) => (c.k === 'total' ? fmt(total(rows.filter((r) => r.status !== 'void'), (r) => r.total), 0) : c.k === 'no' ? 'الإجمالي' : ''),
  editor: {
    onOpen: async (ctx) => {
      if (ctx.doc) { ctx.lines.splice(0, ctx.lines.length, ...groupLines(ctx.lines)); ctx.setLines(ctx.lines); return; }
      try { const r = await GET('/helpers/labor-advances'); if (r.next_from) { ctx.setHeader('period_from', r.next_from); const d = new Date(r.next_from + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + 13); ctx.setHeader('period_to', d.toISOString().slice(0, 10)); } } catch {}
    },
    // كشف جديد: آخر يوم في المدة = أول يوم + 13 (مدة 14 يوم) — وبيتحدّث لو غيّرت أول يوم
    onHeader: (k, v, ctx) => {
      if (k === 'period_from' && v && !ctx.doc) { const d = new Date(v + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + 13); ctx.setHeader('period_to', d.toISOString().slice(0, 10)); }
      if (k === 'period_from' || k === 'period_to') pullAdvances(ctx);
    },
    cols: 3, header: [dateF, { k: 'period_from', l: 'مدة الأجور: من تاريخ', t: 'date', req: 1 }, { k: 'period_to', l: 'إلى تاريخ', t: 'date', req: 1 }, { k: 'period_name', l: 'اسم المدة', t: 'text', readonly: true, ph: 'يتولّد تلقائياً عند الحفظ (YYYY/01)' }, { ...notesF, wide: false }],
    tools: [{ label: '⇩ استيراد العمال والسلف من كشوف السلف', run: importAdvanceSheets }, { label: 'سلف خارجية', run: fillExtInstallments }],
    lines: { title: 'العاملين', scrollX: true, sortable: true, addLabel: '＋ عامل جديد', blank: () => ({ days: 1, _g: ++gSeq }), groupKey: gKey,
      onDelete: (l, i, ctx) => { if (l.employee_id) { const nx = ctx.lines.find((x, j) => j !== i && x.employee_id && x._g === l._g); if (nx) for (const k of ['advance', 'other_additions', 'other_deductions']) nx[k] = Math.round(((Number(nx[k]) || 0) + (Number(l[k]) || 0)) * 100) / 100; } },
      cols: [
      { l: 'م', serial: true, merge: true, w: '38px' },
      { ...empCol, w: '300px', minW: '300px', merge: true, filter: (x) => x.emp_type === 'daily', onChange: (v, l, ctx) => { const e = byId('employees', v); if (!e) return;
        grpOf(ctx, l).forEach((x) => { x.employee_id = v; x.rate = e.daily_rate; if (e.cost_class !== 'direct') x.stage_id = null; });
        l.stage_id = e.cost_class === 'direct' ? mainStageOf(e.default_stage_id) : null; l.advance = ctx.advMap ? (ctx.advMap[v] || 0) : 0; if (!ctx.advMap) pullAdvances(ctx); ctx.setLines(ctx.lines); } },
      { l: '', merge: true, w: '40px', render: (l, ctx, readonly) => (readonly || !l.employee_id ? h('span') : h('button.btn.sm', { title: 'إضافة سطر لنفس العامل على مرحلة تانية', onclick: () => {
        const g = grpOf(ctx, l); const last = ctx.lines.indexOf(g[g.length - 1]);
        ctx.lines.splice(last + 1, 0, { days: 1, _g: l._g, employee_id: l.employee_id, rate: l.rate, advance: 0, project_id: g[g.length - 1].project_id || null }); ctx.setLines(ctx.lines); } }, '＋')) },
      { k: 'days', l: 'أيام أساسي', t: 'number', w: '75px', step: '0.25', blankZero: true }, { k: 'ot_days', l: 'أيام سهرات', t: 'number', w: '75px', step: '0.25', blankZero: true },
      { k: 'rate', l: 'اليومية', t: 'number', w: '120px', minW: '120px', merge: true, readonly: true, onChange: (v, l, ctx) => { grpOf(ctx, l).forEach((x) => { x.rate = v; }); } },
      { l: 'قيمة الأساسي', calc: (l) => lbBasic(l), fmt: (v) => fmt(v), w: '90px' }, { l: 'قيمة السهرات', calc: (l) => lbOt(l), fmt: (v) => fmt(v), w: '90px' },
      { k: 'ext_advance', l: 'سلفة خارجية', t: 'number', w: '100px', minW: '100px', blankZero: true, merge: true },
      { k: 'other_additions', l: 'إضافات أخرى', t: 'number', w: '100px', minW: '100px', blankZero: true, merge: true }, { k: 'other_deductions', l: 'خصومات أخرى', t: 'number', w: '100px', minW: '100px', blankZero: true, merge: true },
      { k: 'advance', l: 'سلفة المدة', t: 'number', w: '100px', minW: '100px', blankZero: true, merge: true, readonly: true },
      { l: 'الإجمالي', calc: (l, ctx) => grpGross(l, ctx), fmt: (v) => fmt(v), w: '100px', merge: true }, { l: 'السلف', calc: (l, ctx) => grpAdv(l, ctx), fmt: (v) => fmt(v), w: '100px', merge: true },
      { l: 'صافي المنصرف', calc: (l, ctx) => grpNet(l, ctx), fmt: (v) => fmt(v, 0), w: '100px', merge: true },
      { k: 'project_id', l: 'المشروع (اختياري)', t: 'fk', ref: 'projects', combo: true, w: '15%', onChange: (v, l, ctx) => { const it = byId('project_items', l.item_id); if (it && it.project_id !== v) { l.item_id = null; ctx.setLines(ctx.lines); } } },
      { k: 'item_id', l: 'البند', t: 'fk', ref: 'project_items', combo: true, w: '15%', filter: (x, l) => !l.project_id || x.project_id === l.project_id },
      { k: 'stage_id', l: 'المرحلة', t: 'fk', ref: 'stages', filter: leafStage, w: '240px', minW: '240px' }] },
    extraTitle: 'ملخص حسب المرحلة', extraLive: true, extra: (ctx) => (ctx.lines.some((l) => l.employee_id) ? stageTable(ctx.lines) : null),
    totals: (ctx) => [['إجمالي أيام الأساسي', fq(total(ctx.lines, (l) => l.days))], ['إجمالي أيام السهرات', fq(total(ctx.lines, (l) => l.ot_days))], ['إجمالي الأجور', fmt(total(ctx.lines, (l) => lbBasic(l) + lbOt(l)))], ['صافي المنصرف', fmt(sumNets(ctx.lines), 0), 'ok']],
  },
});

// ---------------- سلف عمال يومية ----------------
export const laborAdvancesPage = docScreen({ perm: 'hr.labor-advances', lockable: true,
  type: 'labor_advance', title: 'سلف عمال يومية', noun: 'كشف سلف', newLabel: 'كشف سلف جديد',
  note: 'صرف مبلغ لكل عامل يومية في نصف المدة. المبالغ دي بتترحّل تلقائياً لعمود «سلفة المدة» في كشف اليومية اللي مدته بتشمل تاريخ الصرف.',
  listCols: [{ k: 'no', l: 'الرقم', render: (r) => h('b', r.no) }, { k: 'date', l: 'التاريخ' }, { k: 'n_lines', l: 'عدد العاملين', num: true },
    { k: 'total', l: 'الإجمالي', num: true, fmt: (v) => fmt(v) }, { k: 'src', l: 'من', text: (r) => r.treasury_name || r.custodian_name || '' }, { k: 'status', l: 'الحالة', render: (r) => statusBadge(r.status) }],
  listFoot: (c, rows) => (c.k === 'total' ? fmt(total(rows.filter((r) => r.status !== 'void'), (r) => r.total)) : c.k === 'no' ? 'الإجمالي' : ''),
  editor: {
    cols: 3, header: [dateF,
      { k: 'treasury_id', l: 'الدفع من خزينة/بنك', t: 'fk', ref: 'treasuries', help: 'خزينة أو عهدة — واحد فقط', onChange: (v, c) => { if (v) c.setHeader('custodian_id', null); } },
      { k: 'custodian_id', l: 'أو الدفع من عهدة', t: 'fk', ref: 'custodians', onChange: (v, c) => { if (v) c.setHeader('treasury_id', null); } }, { ...notesF, wide: true }],
    lines: { addLabel: '＋ جديد', blank: () => ({}), cols: [
      { ...empCol, w: '45%', filter: (x) => x.emp_type === 'daily' },
      { k: 'amount', l: 'مبلغ السلفة', t: 'number', w: '140px', req: 1 }, { k: 'notes', l: 'ملاحظات', t: 'text' }] },
    totals: (ctx) => [['عدد العاملين', fq(ctx.lines.filter((l) => l.employee_id).length)], ['إجمالي السلف', fmt(total(ctx.lines, (l) => Number(l.amount) || 0)), 'ok']],
  },
});

export const externalAdvancesDocs = docScreen({ perm: 'hr.external-advances', lockable: true, hideList: true, beforeTable: () => balHost,
  type: 'external_advance', title: 'سلف خارجية', noun: 'سلفة', newLabel: 'سلفة جديدة', newDocTitle: 'سلفة خارجية جديدة',
  note: 'سلفة جديدة لأي موظف أو عامل (يومية أو شهري) من خزينة أو عهدة. السلفة بتتسجل مدينة على الموظف وبتظهر في جدول الأرصدة.',
  listCols: [{ k: 'no', l: 'الرقم', render: (r) => h('b', r.no) }, { k: 'date', l: 'التاريخ' }, { k: 'n_lines', l: 'عدد العاملين', num: true },
    { k: 'total', l: 'الإجمالي', num: true, fmt: (v) => fmt(v) }, { k: 'src', l: 'من', text: (r) => r.treasury_name || r.custodian_name || '' }, { k: 'status', l: 'الحالة', render: (r) => statusBadge(r.status) }],
  listFoot: (c, rows) => (c.k === 'total' ? fmt(total(rows.filter((r) => r.status !== 'void'), (r) => r.total)) : c.k === 'no' ? 'الإجمالي' : ''),
  editor: {
    cols: 3, header: [dateF,
      { k: 'treasury_id', l: 'الدفع من خزينة/بنك', t: 'fk', ref: 'treasuries', help: 'خزينة أو عهدة — واحد فقط', onChange: (v, c) => { if (v) c.setHeader('custodian_id', null); } },
      { k: 'custodian_id', l: 'أو الدفع من عهدة', t: 'fk', ref: 'custodians', onChange: (v, c) => { if (v) c.setHeader('treasury_id', null); } }, { ...notesF, wide: true }],
    lines: { addLabel: '＋ جديد', blank: () => ({}), cols: [
      { ...empCol, w: '45%' },
      { k: 'amount', l: 'مبلغ السلفة', t: 'number', w: '140px', req: 1 }, { l: 'رصيد سلفة', calc: (l) => extBal[l.employee_id] || 0, fmt: (v) => fmt(v), w: '130px' }, { k: 'notes', l: 'ملاحظات', t: 'text' }] },
    totals: (ctx) => [['عدد العاملين', fq(ctx.lines.filter((l) => l.employee_id).length)], ['إجمالي السلف', fmt(total(ctx.lines, (l) => Number(l.amount) || 0)), 'ok']],
  },
});

// صفحة «سلف خارجية»: أرصدة السلف السابقة للموظفين والعمال فوق، وتحتها بيان السلف الصادرة وإضافة سلفة جديدة
const balHost = h('div'); let extBal = {};
export const externalAdvancesPage = async (root) => {
  const body = h('div'); root.replaceChildren(body); root.classList.add('ctr-tbl');
  let rows = []; let q = '';
  const T = (list, k) => list.reduce((a, r) => a + (Number(r[k]) || 0), 0);
  const draw = () => {
    const list = rows.filter((r) => !q || `${r.code} ${r.name}`.toLowerCase().includes(q));
    balHost.replaceChildren(card('أرصدة سلف الموظفين والعمال', rows.length ? h('div',
      h('div.tbl-bar', h('input.search', { type: 'search', placeholder: 'بحث بالاسم أو الكود…', value: q, oninput: (e) => { q = e.target.value.trim().toLowerCase(); draw(); const el = balHost.querySelector('input.search'); el.focus(); el.setSelectionRange(q.length, q.length); } }), h('span.grow'), h('span', `${list.length} موظف`)),
      h('div.tbl-wrap', h('table.tbl.compact',
        h('thead', h('tr', ['الكود', 'الموظف / العامل', 'النوع', 'القسط', 'رصيد أول المدة', 'سلف خارجية صادرة', 'المخصوم', 'الرصيد الحالي'].map((x) => h('th', x)))),
        h('tbody', list.length ? list.map((r) => h('tr', h('td', r.code), h('td', r.name), h('td', r.emp_type === 'daily' ? 'يومية' : 'شهري'), h('td.num', fmt(r.installment)), h('td.num', fmt(r.opening)), h('td.num', fmt(r.external)), h('td.num', fmt(r.deducted)), h('td.num', h('b', fmt(r.balance))))) : [h('tr', h('td', { colSpan: 8 }, 'لا توجد نتائج'))]),
        h('tfoot', h('tr.tot', h('td', ''), h('td', h('b', 'الإجمالي')), h('td', ''), h('td', ''), h('td.num', fmt(T(list, 'opening'))), h('td.num', fmt(T(list, 'external'))), h('td.num', fmt(T(list, 'deducted'))), h('td.num', h('b', fmt(T(list, 'balance'))))))))) : h('div.note', 'لا توجد أرصدة سلف — الأرصدة السابقة بتتسجّل من الأرصدة الافتتاحية ← السلف الخارجية.')));
  };
  const load = async () => { rows = await GET('/helpers/external-advances/balances'); extBal = Object.fromEntries(rows.map((r) => [r.employee_id, Number(r.balance) || 0])); draw(); };
  await externalAdvancesDocs(body); await load();
  root.addEventListener('click', (e) => { if (e.target.closest('button')) setTimeout(() => { load().catch(() => {}); }, 1200); });
};

// ---------------- كشف الرواتب الشهرية ----------------
const leafDefault = (l) => { const id = byId('employees', l.employee_id)?.default_stage_id; const st = byId('stages', id); return st && leafStage(st) ? id : null; };
function allocLabel(l) {
  if (classOf(l.employee_id) !== 'direct') return h('span.tag', 'لا يحتاج');
  const a = l.allocations;
  if (!a?.length) return h('span', { style: { color: 'var(--ink2)' } }, (leafDefault(l) ? `100% — ${nameOf('stages', leafDefault(l))}` : 'اختر المرحلة (توزيع)'));
  return h('span', a.map((x) => `${x.percent}% ${nameOf('stages', x.stage_id)}${x.project_id ? ' / ' + nameOf('projects', x.project_id) : ''}`).join('، '));
}
// حساب الكشف: أجر اليوم = المرتب ÷ 30، وقيمة الإضافات/الاستقطاعات = أجر اليوم × الأيام
const rd2 = (x) => Math.round(x * 100) / 100;
const pAdd = (l) => rd2(((Number(l.base) || 0) / 30) * (Number(l.additions_days) || 0));
const pDed = (l) => rd2(((Number(l.base) || 0) / 30) * (Number(l.deductions_days) || 0));
const pNet = (l) => Math.round((Number(l.base) || 0) + pAdd(l) - pDed(l) + (Number(l.other_additions) || 0) - (Number(l.other_deductions) || 0) - (Number(l.ext_advance) || 0));
// طباعة كشف الرواتب بنفس ترتيب الجدول على الشاشة (بعد الترتيب بالضغط على عنوان العمود)
const printPayroll = (doc) => {
  const ls = doc.lines.filter((l) => l.employee_id); const T = (f) => ls.reduce((a, l) => a + (Number(f(l)) || 0), 0);
  const gross = T((l) => (Number(l.base) || 0) + pAdd(l) + (Number(l.other_additions) || 0)), ded = T((l) => pDed(l) + (Number(l.other_deductions) || 0)), netT = T(pNet);
  printSheet({ title: 'كشف الرواتب الشهرية', no: doc.no, date: doc.date, landscape: true, meta: [['الشهر', doc.month], ['عدد العاملين', fq(ls.length)]],
    cols: ['م', 'العامل', 'المرتب الأساسي', 'أيام الإضافات', 'قيمة الإضافات', 'أيام الاستقطاعات', 'قيمة الاستقطاعات', 'سلفة خارجية', 'إضافات أخرى', 'خصومات أخرى', 'الصافي'],
    rows: ls.map((l, i) => [String(i + 1), nameOf('employees', l.employee_id), fmt(l.base), fq(l.additions_days), fmt(pAdd(l)), fq(l.deductions_days), fmt(pDed(l)), fmt(l.ext_advance), fmt(l.other_additions), fmt(l.other_deductions), fmt(pNet(l), 0)]),
    foot: ['', 'الإجمالي', fmt(T((l) => l.base)), '', fmt(T(pAdd)), '', fmt(T(pDed)), fmt(T((l) => l.ext_advance)), fmt(T((l) => l.other_additions)), fmt(T((l) => l.other_deductions)), fmt(netT, 0)],
    totals: [['الإجمالي', fmt(gross)], ['الاستقطاعات', fmt(ded)], ['سلف خارجية', fmt(T((l) => l.ext_advance))], ['صافي المستحق', fmt(netT, 0)]],
    notes: doc.notes, module: 'hr', by: doc.created_by_name, sign: ['معدّ الكشف', 'مسؤول الموارد البشرية', 'المدير المالي', 'المدير العام'] });
};
export const payrollPage = docScreen({ perm: 'hr.payroll', lockable: true, print: printPayroll, printScreenOrder: true,
  type: 'payroll', title: 'الرواتب الشهرية', noun: 'كشف رواتب', newLabel: 'كشف شهري جديد',
  note: 'المرتب الشهري للعامل المباشر بيتوزّع على المشروعات والمراحل بنسب (زر «توزيع») — والغير مباشر والإداري بيروحوا لحساباتهم.',
  listCols: [{ k: 'no', l: 'الرقم', render: (r) => h('b', r.no) }, { k: 'month', l: 'الشهر' }, { k: 'date', l: 'التاريخ' }, { k: 'n_lines', l: 'العاملين', num: true }, { k: 'gross', l: 'الإجمالي', num: true, fmt: (v) => fmt(v) }, { k: 'deductions', l: 'الاستقطاعات', num: true, fmt: (v) => fmt(v) }, { k: 'net', l: 'الصافي', num: true, fmt: (v) => fmt(v, 0) }, { k: 'paid_amount', l: 'المدفوع', num: true, fmt: (v) => fmt(v) }, { k: 'status', l: 'الحالة', render: (r) => statusBadge(r.status) }],
  editor: {
    cols: 3, defaults: () => ({ month: today().slice(0, 7), date: today() }), header: [{ k: 'month', l: 'الشهر', t: 'month', req: 1 }, dateF, { ...notesF, wide: false }],
    lines: { sortable: true, movable: true, addLabel: '＋ جديد', blank: () => ({ additions_days: 0, deductions_days: 0, other_additions: 0, other_deductions: 0 }), cols: [
      { ...empCol, filter: (x) => x.emp_type === 'monthly', onChange: (v, l, ctx) => { const e = byId('employees', v); if (e) { l.base = e.monthly_salary; l.allocations = []; ctx.setLines(ctx.lines); } } },
      { k: 'base', l: 'المرتب الأساسي', t: 'number', w: '120px', readonly: true },
      { k: 'additions_days', blankZero: true, l: 'أيام الإضافات', t: 'number', w: '90px' }, { l: 'قيمة الإضافات', calc: (l) => pAdd(l), fmt: (v) => fmt(v), w: '100px' },
      { k: 'deductions_days', blankZero: true, l: 'أيام الاستقطاعات', t: 'number', w: '90px' }, { l: 'قيمة الاستقطاعات', calc: (l) => pDed(l), fmt: (v) => fmt(v), w: '100px' },
      { k: 'ext_advance', blankZero: true, l: 'سلفة خارجية', t: 'number', w: '100px' },
      { k: 'other_additions', blankZero: true, l: 'إضافات أخرى', t: 'number', w: '100px' }, { k: 'other_deductions', blankZero: true, l: 'خصومات أخرى', t: 'number', w: '100px' },
      { l: 'الصافي', calc: (l) => pNet(l), fmt: (v) => fmt(v, 0), w: '110px' },
      { l: 'توزيع التكلفة', sortVal: (l) => allocLabel(l).textContent, render: (l, ctx, ro) => {
        const box = h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '6px', alignItems: 'center' } }); const lab = h('span', allocLabel(l)); box.append(lab);
        if (!ro && classOf(l.employee_id) === 'direct') box.append(h('button.btn.sm', { onclick: () => allocModal(l, () => { lab.replaceChildren(allocLabel(l)); }) }, 'توزيع'));
        return box; } }] },
    tools: [{ label: 'سلف خارجية', run: fillExtInstallments }, { label: 'تحميل كل الشهريين', run: (ctx) => {
      const rows = L.employees.filter((e) => e.active && e.emp_type === 'monthly'); if (!rows.length) throw new Error('لا يوجد عاملين شهريين — أضفهم من الإعدادات ← العاملين');
      ctx.setLines(rows.map((e) => ({ employee_id: e.id, base: e.monthly_salary, additions_days: 0, deductions_days: 0, other_additions: 0, other_deductions: 0, ext_advance: 0, allocations: [] })));
    } }],
    totals: (ctx) => [['الإجمالي', fmt(total(ctx.lines, (l) => (Number(l.base) || 0) + pAdd(l) + (Number(l.other_additions) || 0)))], ['الاستقطاعات', fmt(total(ctx.lines, (l) => pDed(l) + (Number(l.other_deductions) || 0)))], ['صافي المستحق', fmt(total(ctx.lines, (l) => pNet(l)), 0), 'ok']],
  },
});
function allocModal(l, done) {
  let rows = (l.allocations?.length ? l.allocations : [{ stage_id: leafDefault(l), percent: 100 }]).map((x) => ({ ...x }));
  const body = h('div'); const sumEl = h('b');
  const draw = () => {
    body.replaceChildren(h('table.lines', h('thead', h('tr', ['المشروع', 'البند', 'المرحلة', 'النسبة %', ''].map((x) => h('th', x)))),
      h('tbody', rows.map((r, i) => h('tr',
        h('td', fieldInput({ t: 'fk', ref: 'projects', combo: true, onChange: (v) => { r.project_id = v; r.item_id = null; draw(); } }, r.project_id)),
        h('td', fieldInput({ t: 'fk', ref: 'project_items', combo: true, filter: (x) => !r.project_id || x.project_id === r.project_id, onChange: (v) => { r.item_id = v; } }, r.item_id)),
        h('td', fieldInput({ t: 'fk', ref: 'stages', filter: leafStage, req: 1, onChange: (v) => { r.stage_id = v; } }, r.stage_id)),
        h('td', fieldInput({ t: 'number', onChange: (v) => { r.percent = v; upd(); } }, r.percent)),
        h('td', h('button.del', { onclick: () => { rows.splice(i, 1); draw(); } }, '×')))))),
      h('div.actions', h('button.btn.sm', { onclick: () => { rows.push({ percent: 0 }); draw(); } }, '＋ سطر'), h('span.grow'), h('span', 'المجموع: ', sumEl, '%'))); upd();
  };
  const upd = () => { const s = rows.reduce((a, r) => a + (Number(r.percent) || 0), 0); sumEl.textContent = fq(s); sumEl.style.color = Math.abs(s - 100) < 0.01 ? 'var(--ok)' : 'var(--bad)'; };
  draw();
  modal({ title: 'توزيع تكلفة المرتب على المشروعات والمراحل', wide: true, body, buttons: [{ label: 'تطبيق', cls: 'primary', onClick: () => {
    if (Math.abs(rows.reduce((a, r) => a + (Number(r.percent) || 0), 0) - 100) > 0.01) throw new Error('مجموع النسب لازم يساوي 100%');
    if (rows.some((r) => !r.stage_id)) throw new Error('حدد المرحلة في كل سطر');
    l.allocations = rows.map((r) => ({ project_id: r.project_id || null, item_id: r.item_id || null, stage_id: r.stage_id, percent: Number(r.percent) })); done(); } }] });
}
