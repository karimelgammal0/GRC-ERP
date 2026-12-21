// ============================================================
//  المرحلة 3: الإنتاج التام ← التسليم للعميل ← المستخلص
// ============================================================
import { h, GET, POST, PUT, fieldInput, badge, labelOf, toast, guard, confirmBox, modal, formGrid, loadLookups, L, fmt, fq, table, filterBar, pageHead, kpi, nameOf, byId, statusBadge, printSheet, META, can, payStatus } from '../core.js';
import { docScreen, dateF, notesF, total } from '../docs-ui.js';

const itemOf = (id) => byId('project_items', id);
const unitOfItem = (id) => nameOf('units', itemOf(id)?.unit_id);
const prjF = { k: 'project_id', l: 'المشروع', t: 'fk', ref: 'projects', combo: true, req: 1, lockOnEdit: true };
const itemsOfPrj = (ctx) => (x) => x.active !== 0 && Number(x.project_id) === Number(ctx.header.project_id);
const sitesOf = (projectId) => (L.sites || []).filter((x) => x.active !== 0 && projectId && Number(x.project_id) === Number(projectId));
const pct = () => Number(META.settings?.profit_pct) || 0;

// ---------------- سجل الإنتاج التام (كميات فقط) ----------------
// إضافة بند مشروع جديد من شاشة سجل الإنتاج نفسها (نفس تكويد «بنود المشروعات» في الإعدادات بس من غير الخروج من الشاشة)
const quickAddItem = (ctx) => {
  const pid = ctx.header.project_id;
  if (!pid) { toast('اختر المشروع الأول', 'err'); return; }
  if (!can('settings.project-items.create')) { toast('ليس لديك صلاحية إضافة بنود المشروعات', 'err'); return; }
  const kinds = (L.finished_types || []).filter((x) => x.active).map((x) => [x.name, x.name]);
  const fg = formGrid([
    { k: 'name', l: 'اسم البند', t: 'text', req: 1 },
    { k: 'unit_id', l: 'الوحدة', t: 'fk', ref: 'units' },
    { k: 'area_m2', l: 'المتر المسطح للقطعة الواحدة (م²)', t: 'number', req: 1, help: 'مطلوب علشان يتسجّل له إنتاج' },
    { k: 'kind', l: 'نوع المنتج التام', t: 'select', options: kinds, req: 1 },
  ], { kind: kinds[0]?.[0] }, 2);
  const inContract = can('sales.contracts.edit');
  const sites = sitesOf(pid);
  // حقول «كمية العقد» (مخفية لحد ما تدوس زرار «إضافة البند في العقد»)
  const cg = formGrid([
    ...(sites.length ? [{ k: 'site_id', l: 'الموقع (في العقد)', t: 'fk', ref: 'sites', combo: true, req: 1, filter: (x) => Number(x.project_id) === Number(pid) }] : []),
    { k: 'contract_qty', l: 'كمية العقد', t: 'number', req: 1, min: 0 },
  ], { site_id: ctx.header.site_id || (sites.length === 1 ? sites[0].id : null) }, 2);
  const cbox = h('div', { style: { display: 'none', marginTop: '12px', paddingTop: '10px', borderTop: '1px dashed var(--line, #ccd)' } }, h('small', 'اكتب كمية العقد واضغط «إضافة البند في العقد» تاني علشان يتحفظ البند ويتضاف لعقد المشروع.'), cg.el);
  // إنشاء البند وإضافته للسجل (مشترك بين الزرارين)
  const createItem = async () => {
    const v = fg.values();
    if (!String(v.name || '').trim()) throw new Error('اكتب اسم البند');
    if (!(Number(v.area_m2) > 0)) throw new Error('حدد المتر المسطح للقطعة (أكبر من صفر)');
    const created = await POST('/m/project_items', { ...v, project_id: pid });
    await loadLookups();
    const blank = ctx.lines.findIndex((l) => !l.item_id); const next = [...ctx.lines];
    if (blank >= 0) next[blank] = { ...next[blank], item_id: created.id }; else next.push({ item_id: created.id });
    ctx.setLines(next); return created;
  };
  const buttons = [{ label: 'حفظ وإضافة للسجل', cls: 'primary', onClick: async () => { const created = await createItem(); toast(`تمت إضافة البند «${created.name}»`); } }];
  if (inContract) buttons.push({ label: 'إضافة البند في العقد', end: true, onClick: async () => {
    if (cbox.style.display === 'none') { cbox.style.display = 'block'; cbox.querySelector('input')?.focus(); return false; }
    const cv = cg.values();
    if (cv.contract_qty === '' || cv.contract_qty === null || cv.contract_qty === undefined || !(Number(cv.contract_qty) >= 0)) throw new Error('اكتب كمية العقد');
    if (sites.length && !cv.site_id) throw new Error('اختر الموقع');
    const created = await createItem();
    await POST('/p3/contracts/item', { project_id: pid, item_id: created.id, site_id: cv.site_id || null, qty: Number(cv.contract_qty) });
    toast(`تمت إضافة البند «${created.name}» للسجل وللعقد (${fq(Number(cv.contract_qty))})`);
  } });
  modal({ title: `بند جديد — ${nameOf('projects', pid)}`, body: h('div', fg.el, cbox), buttons });
};
// الباقي للتصنيع لكل بند (قبل السجل الحالي) — بيتحمّل من السيرفر عند اختيار المشروع أو فتح السجل
const loadRemaining = async (ctx) => {
  const pid = ctx.header.project_id; ctx.remaining = null;
  if (pid) { try { ctx.remaining = await GET('/doc/production_log/remaining', { project_id: pid, site_id: ctx.header.site_id || '', exclude: ctx.doc?.id || '' }); } catch { ctx.remaining = null; } }
  if (Number(ctx.header.project_id) === Number(pid)) ctx.setLines(ctx.lines);
};
export const productionLogPage = docScreen({ perm: 'production.log', lockable: true, type: 'production_log', title: 'سجل الإنتاج التام', noun: 'سجل إنتاج', newLabel: 'تسجيل إنتاج جديد', nextNoKey: 'production_log',
  note: 'سجّل هنا كميات المنتج التام اللي خلصت في اليوم. القيمة مش بتتحدد هنا — بتتحدد في آخر الشهر من «تكاليف مشروعات» (سعر المتر + قوالب + مباشر + غير مباشر) وبعدها بيدخل مخزن المنتجات التامة. السجل اللي حالته «مسودة» (مثلاً مستورد من شيت متابعة) لسه مش داخل في حسابات الإنتاج لحد ما يُعتمد.',
  filters: [{ k: 'project_id', l: 'المشروع', t: 'fk', ref: 'projects', combo: true }],
  statuses: [['draft', 'مسودة']],
  rowActions: (r, reload) => (r.status === 'draft' && can('production.log.approve') ? h('button.btn.sm.primary', { title: 'اعتماد', onclick: guard(async (ev) => { ev.stopPropagation(); if (!(await confirmBox(`اعتماد سجل الإنتاج ${r.no}؟ هيدخل كميات ومرحّل الشهر فوراً.`, 'اعتماد'))) return; await POST(`/doc/production_log/${r.id}/approve`); toast('تم الاعتماد'); reload(); }) }, '✅ اعتماد') : null),
  print: (doc) => printSheet({ title: 'سجل إنتاج تام', no: doc.no, date: doc.date, meta: [['المشروع', doc.project_name], ...(doc.site_id ? [['الموقع', nameOf('sites', doc.site_id)]] : [])],
    cols: ['البند', 'الوحدة', 'الكمية', 'م² للقطعة', 'الأمتار'], rows: doc.lines.map((l) => [nameOf('project_items', l.item_id), unitOfItem(l.item_id), fq(l.qty), fq(l.area_m2), fq(Number(l.qty) * Number(l.area_m2))]),
    totals: [['إجمالي الأمتار', fq(total(doc.lines, (l) => l.qty * l.area_m2))]], notes: doc.notes, module: 'production', by: doc.created_by_name, sign: ['مسؤول الإنتاج', 'مراقب الجودة', 'مدير المصنع'] }),
  listCols: [{ k: 'no', l: 'الرقم', render: (r) => h('b', r.no) }, { k: 'date', l: 'التاريخ' }, { k: 'project_name', l: 'المشروع' }, { k: 'site_name', l: 'الموقع' }, { k: 'n_lines', l: 'عدد البنود', num: true },
    { k: 'qty', l: 'إجمالي القطع', num: true, fmt: (v) => fq(v) }, { k: 'meters', l: 'الأمتار', num: true, fmt: (v) => fq(v) }, { k: 'status', l: 'الحالة', render: (r) => statusBadge(r.status) }],
  editor: {
    cols: 3, rebuildOn: ['project_id'],
    header: (ctx) => [dateF, prjF, sitesOf(ctx.header.project_id).length > 0 && { k: 'site_id', l: 'الموقع', t: 'fk', ref: 'sites', combo: true, req: 1, filter: (x) => Number(x.project_id) === Number(ctx.header.project_id) }, { ...notesF }].filter(Boolean),
    onHeader: (k, v, ctx) => { if (k === 'project_id') { const ss = sitesOf(v); ctx.header.site_id = ss.length === 1 ? ss[0].id : null; ctx.setLines([{}]); loadRemaining(ctx); } else if (k === 'site_id') loadRemaining(ctx); },
    onOpen: (ctx) => loadRemaining(ctx),
    tools: [{ label: '＋ بند جديد في المشروع', run: quickAddItem }],
    lines: { blank: () => ({}), cols: [
      { k: 'item_id', l: 'البند', t: 'fk', ref: 'project_items', req: 1, combo: true, w: '40%', filter: (x, l, ctx) => itemsOfPrj(ctx)(x), onChange: (v, l, ctx) => ctx.setLines(ctx.lines) },
      { l: 'الوحدة', calc: (l) => unitOfItem(l.item_id), w: '80px' },
      { l: 'الباقي للتصنيع', calc: (l, ctx) => (l.item_id && ctx.remaining ? (ctx.remaining[l.item_id] ?? 0) : ''), fmt: (v) => (v === '' ? '' : fq(v)), w: '130px' },
      { k: 'qty', l: 'الكمية (قطعة)', t: 'number', w: '130px' },
      { l: 'م² للقطعة', calc: (l) => (itemOf(l.item_id)?.area_m2 ? fq(itemOf(l.item_id).area_m2) : '⚠ حدّد المتر في بنود المشروعات'), w: '150px' },
      { l: 'الأمتار', calc: (l) => Number(l.qty || 0) * Number(itemOf(l.item_id)?.area_m2 || 0), fmt: (v) => fq(v), w: '110px' }] },
    totals: (ctx) => [['إجمالي القطع', fq(total(ctx.lines, (l) => l.qty))], ['إجمالي الأمتار', fq(total(ctx.lines, (l) => Number(l.qty || 0) * Number(itemOf(l.item_id)?.area_m2 || 0)))]],
  },
});

// ---------------- إذن تسليم للعميل ----------------
const loadAvail = async (ctx) => {
  const p = ctx.header.project_id; if (!p) { ctx.st.av = {}; ctx.setLines(ctx.lines); return; }
  const rows = await GET('/p3/availability', { project_id: p, date: ctx.header.date || '' });
  ctx.st.av = Object.fromEntries(rows.map((r) => [r.item_id, r])); ctx.setLines(ctx.lines);
};
// دورة اعتماد إذن التسليم = وظائف موديول المبيعات بترتيبها؛ الإذن بيبدأ من وظيفة منشئه وكل وظيفة بعدها خطوة اعتماد فعلي
const dnChain = () => (META.jobs_order?.sales || []);
const dnState = (r) => { const done = String(r.approvals || '').split('|').filter(Boolean).map((x) => { const i = x.indexOf(':'); return [x.slice(0, i), x.slice(i + 1)]; }); const d = new Set(done.map((x) => x[0])); const ch = dnChain(); const si = Math.max(ch.indexOf(r.start_job), 0); return { done, pending: ch.slice(si + 1).filter((j) => !d.has(j)) }; };
const dnSigned = (doc) => ({ [doc.start_job || dnChain()[0]]: doc.created_by_name || '', ...(Number(doc.legacy_ok) ? {} : Object.fromEntries((doc.approvals || []).map((a) => [a.job_name, a.user_name]))) });
export const deliveriesPage = docScreen({ perm: 'sales.deliveries', type: 'delivery_note', title: 'إذونات التسليم للعملاء', noun: 'إذن تسليم', newLabel: 'إذن تسليم جديد', nextNoKey: 'delivery_note',
  note: 'إذن التسليم بيخرّج المنتج من مخزن المنتجات التامة وبيسجّل الكمية اللي استلمها العميل بس. السعر والقيمة بيتحسبوا في «مستخلصات العملاء». تقدر تعمل أكتر من إذن لنفس المشروع في اليوم.',
  filters: [{ k: 'project_id', l: 'المشروع', t: 'fk', ref: 'projects', combo: true }, { k: 'client_id', l: 'العميل', t: 'fk', ref: 'clients', combo: true }],
  // ملخص المسودة في تاب «مسودات»: رقم الإذن اليدوي — المشروع — التاريخ — عدد البنود — حالة رصيد التام (بيتحدّث مع كل تعديل)
  draftSummary: (ctx, n) => {
    const hd = ctx.header; const need = {}; ctx.lines.filter((l) => l.item_id && Number(l.qty) > 0).forEach((l) => { need[l.item_id] = (need[l.item_id] || 0) + Number(l.qty); });
    const short = ctx.st.av ? Object.entries(need).filter(([id, q]) => q > Number(ctx.st.av[id]?.qty || 0) + 1e-9).length : null;
    return [hd.manual_no ? `إذن ${hd.manual_no}` : '', hd.project_id ? nameOf('projects', hd.project_id) : '', hd.date, n ? `${n} بند` : '',
      short === null || !n ? '' : short ? `⚠ رصيد التام ناقص (${short} بند)` : '✔ الرصيد كافي', hd.notes || ''].filter(Boolean).join(' — ');
  },
  print: (doc) => printSheet({ title: 'إذن تسليم', no: doc.no, date: doc.date, meta: [['العميل', doc.client_name], ['المشروع', doc.project_name], ...(doc.site_id ? [['الموقع', nameOf('sites', doc.site_id)]] : []), ...(doc.manual_no ? [['رقم الإذن اليدوي', doc.manual_no]] : []), ...(doc.vehicle_no ? [['رقم السيارة', doc.vehicle_no]] : []), ...(doc.driver_name ? [['السائق', doc.driver_name]] : [])],
    cols: doc.lines.some((l) => l.notes) ? ['البند', 'الوحدة', 'الكمية', 'ملاحظات'] : ['البند', 'الوحدة', 'الكمية'],
    rows: doc.lines.map((l) => [nameOf('project_items', l.item_id), unitOfItem(l.item_id), fq(l.qty), ...(doc.lines.some((x) => x.notes) ? [l.notes || ''] : [])]),
    totals: [['إجمالي القطع', fq(total(doc.lines, (l) => l.qty))]], notes: doc.notes, module: 'sales', by: doc.created_by_name, actual: dnSigned(doc), sign: [] }),
  listCols: [{ k: 'no', l: 'الرقم', render: (r) => h('b', r.no) }, { k: 'manual_no', l: 'الإذن اليدوي' }, { k: 'date', l: 'التاريخ' }, { k: 'client_name', l: 'العميل' }, { k: 'project_name', l: 'المشروع' }, { k: 'site_name', l: 'الموقع' },
    { k: 'status', l: 'الحالة', render: (r) => statusBadge(r.status) },
    { k: 'approvals', l: 'الاعتماد', render: (r) => { if (r.status === 'void') return '—'; if (r.legacy_ok) return h('span.muted', 'تاريخي'); const st = dnState(r); return st.pending.length ? h('span.muted', `بانتظار ${st.pending[0]}`) : h('span', '✔ معتمد'); } }],
  rowActions: (r, refresh) => { if (r.status === 'void' || r.legacy_ok) return []; const st = dnState(r); const mine = (j) => META.me.role === 'admin' || (META.me.my_jobs || []).includes(`sales:${j}`); const out = [];
    if (st.pending.length && mine(st.pending[0])) out.push(h('button.btn.sm.primary', { onclick: guard(async (ev) => { ev.stopPropagation(); await POST(`/doc/delivery_note/${r.id}/approve`); toast(`تم الاعتماد (${st.pending[0]})`); refresh(); }) }, `اعتماد (${st.pending[0]})`));
    if (st.done.length && mine(st.done[st.done.length - 1][0])) out.push(h('button.btn.sm', { onclick: guard(async (ev) => { ev.stopPropagation(); if (!(await confirmBox(`سحب اعتماد «${st.done[st.done.length - 1][0]}»؟`, 'سحب الاعتماد', true))) return; await POST(`/doc/delivery_note/${r.id}/unapprove`); toast('تم سحب الاعتماد'); refresh(); }) }, 'سحب آخر اعتماد'));
    return out; },
  editor: {
    cols: 3, rebuildOn: ['project_id'],
    header: (ctx) => [dateF, prjF, sitesOf(ctx.header.project_id).length > 0 && { k: 'site_id', l: 'الموقع', t: 'fk', ref: 'sites', combo: true, req: 1, filter: (x) => Number(x.project_id) === Number(ctx.header.project_id) },
      { k: 'manual_no', l: 'رقم الإذن اليدوي', t: 'text' }, { k: 'vehicle_no', l: 'رقم السيارة', t: 'text' }, { k: 'driver_name', l: 'اسم السائق', t: 'text' }, { ...notesF }].filter(Boolean),
    onHeader: (k, v, ctx) => { if (k === 'project_id') { ctx.header.client_id = byId('projects', v)?.client_id || null; const ss = sitesOf(v); ctx.header.site_id = ss.length === 1 ? ss[0].id : null; ctx.setLines([{}]); } if (k === 'project_id' || k === 'date') loadAvail(ctx); },
    afterOpen: loadAvail,
    lines: { blank: () => ({}), cols: [
      { k: 'item_id', l: 'البند', t: 'fk', ref: 'project_items', req: 1, combo: true, w: '36%', filter: (x, l, ctx) => itemsOfPrj(ctx)(x) && (!ctx.st.av || ctx.st.av[x.id]), onChange: (v, l, ctx) => ctx.setLines(ctx.lines) },
      { l: 'الوحدة', calc: (l) => unitOfItem(l.item_id), w: '80px' },
      { k: 'qty', l: 'الكمية', t: 'number', w: '120px' },
      { l: 'المتاح بالمخزن', calc: (l, ctx) => (l.item_id && ctx.st.av?.[l.item_id] ? fq(ctx.st.av[l.item_id].qty) : ''), w: '120px' },
      { k: 'notes', l: 'ملاحظات', t: 'text', w: '24%' }] },
    totals: (ctx) => [['إجمالي القطع', fq(total(ctx.lines, (l) => l.qty)), 'big']],
  },
});

// ---------------- مرتجعات المبيعات (مرتجع من بنود إذن تسليم) ----------------
// المرتجع بيتعمل على إذن تسليم واحد: اختار الإذن وبنوده بتتحمّل لوحدها بالكميات المتاحة للإرجاع (المسلّم − المرتجع سابقاً)
const loadReturnRows = async (ctx) => {
  const p = ctx.header.project_id;
  ctx.st.rows = p ? await GET('/p3/returnable', { project_id: p, return_id: ctx.doc?.id || '' }) : [];
  ctx.rebuildHeader();
};
const pickReturnNote = (ctx, noteId) => {
  const rows = (ctx.st.rows || []).filter((r) => Number(r.note_id) === Number(noteId));
  ctx.setLines(rows.length ? rows.map((r) => ({ ...r, qty: '' })) : [{}]);
};
const returnNotes = (ctx) => { const seen = new Map(); (ctx.st.rows || []).forEach((r) => { if (!seen.has(r.note_id)) seen.set(r.note_id, `${r.note_no} — ${r.note_date}`); });
  if (ctx.header.note_id && !seen.has(Number(ctx.header.note_id)) && ctx.doc?.note_no) seen.set(Number(ctx.header.note_id), ctx.doc.note_no); return [...seen]; };
export const deliveryReturnsPage = docScreen({ perm: 'sales.delivery-returns', type: 'delivery_return', title: 'مرتجعات المبيعات', noun: 'مرتجع مبيعات', newLabel: 'مرتجع مبيعات جديد', nextNoKey: 'delivery_return',
  note: 'اختار المشروع ثم إذن التسليم، واكتب الكمية المرتجعة للبنود المطلوبة بس (لا تزيد عن المسلّم في الإذن). المرتجع بيرجّع الكمية لمخزن المنتجات التامة بنفس تكلفتها الأصلية، وبيخصم قيمتها من العميل والإيراد، وبيتخصم تلقائياً من أول مستخلص جديد للمشروع.',
  filters: [{ k: 'project_id', l: 'المشروع', t: 'fk', ref: 'projects', combo: true }, { k: 'client_id', l: 'العميل', t: 'fk', ref: 'clients', combo: true }],
  print: (doc) => printSheet({ title: 'مرتجع مبيعات', no: doc.no, date: doc.date, meta: [['العميل', doc.client_name], ['المشروع', doc.project_name], ['إذن التسليم', doc.note_no], ...(doc.site_id ? [['الموقع', nameOf('sites', doc.site_id)]] : []), ...(doc.manual_no ? [['رقم المستند اليدوي', doc.manual_no]] : [])],
    cols: ['إذن التسليم الأصلي', 'البند', 'الوحدة', 'الكمية المرتجعة', 'ملاحظات'], rows: doc.lines.map((l) => [l.note_no, l.item_name, l.unit_name || '', fq(l.qty), l.notes || '']),
    totals: [['إجمالي القطع المرتجعة', fq(total(doc.lines, (l) => l.qty))]], notes: doc.notes, module: 'sales', by: doc.created_by_name, sign: [] }),
  listCols: [{ k: 'no', l: 'الرقم', render: (r) => h('b', r.no) }, { k: 'manual_no', l: 'المستند اليدوي' }, { k: 'date', l: 'التاريخ' }, { k: 'note_no', l: 'إذن التسليم' }, { k: 'client_name', l: 'العميل' }, { k: 'project_name', l: 'المشروع' }, { k: 'site_name', l: 'الموقع' },
    { k: 'status', l: 'الحالة', render: (r) => statusBadge(r.status) }],
  editor: {
    cols: 3,
    header: (ctx) => [dateF, prjF, { k: 'note_id', l: 'إذن التسليم', t: 'select', req: 1, lockOnEdit: true, options: [['', 'اختر إذن التسليم'], ...returnNotes(ctx)] },
      sitesOf(ctx.header.project_id).length > 0 && { k: 'site_id', l: 'الموقع', t: 'fk', ref: 'sites', combo: true, filter: (x) => Number(x.project_id) === Number(ctx.header.project_id) },
      { k: 'manual_no', l: 'رقم المستند اليدوي', t: 'text' }, { ...notesF }].filter(Boolean),
    onHeader: (k, v, ctx) => { if (k === 'project_id') { ctx.header.client_id = byId('projects', v)?.client_id || null; ctx.header.site_id = null; ctx.header.note_id = null; ctx.setLines([{}]); loadReturnRows(ctx); } if (k === 'note_id') pickReturnNote(ctx, v); },
    afterOpen: loadReturnRows,
    lines: { blank: () => ({}), cols: [
      { l: 'إذن التسليم', calc: (l) => l.note_no || '', w: '110px' }, { l: 'التاريخ', calc: (l) => l.note_date || '', w: '110px' }, { l: 'البند', calc: (l) => l.item_name || '' },
      { l: 'الوحدة', calc: (l) => l.unit_name || '', w: '80px' }, { l: 'المسلّم', calc: (l) => (l.delivered_qty ? fq(l.delivered_qty) : ''), w: '90px' },
      { l: 'مرتجع سابق', calc: (l) => (l.returned_other ? fq(l.returned_other) : ''), w: '90px' }, { l: 'المتاح للإرجاع', calc: (l) => (l.avail !== undefined && l.avail !== null ? fq(l.avail) : ''), w: '100px' },
      { k: 'qty', l: 'كمية المرتجع', t: 'number', w: '120px' }, { k: 'notes', l: 'ملاحظات', t: 'text', w: '20%' }] },
    totals: (ctx) => [['إجمالي القطع المرتجعة', fq(total(ctx.lines, (l) => l.qty)), 'big']],
  },
});

// ---------------- مستخلص العميل ----------------
const adjAmount = (a, gross) => (a.method === 'percent' ? gross * Number(a.rate || 0) / 100 : Number(a.rate || 0));
const certNums = (ctx) => {
  const gross = total(ctx.lines, (l) => l.amount) + (Number(ctx.header.mold_amount) || 0); const adj = (ctx.header.adjustments || []).map((a) => ({ ...a, amount: adjAmount(a, gross) }));
  const ded = total(adj.filter((a) => a.kind === 'deduction'), (a) => a.amount), add = total(adj.filter((a) => a.kind === 'addition'), (a) => a.amount);
  return { gross, adj, ded, add, net: gross - ded + add };
};
const adjEditor = (ctx) => {
  const readonly = ctx.doc?.status === 'void'; const cur = ctx.header.adjustments ||= [];
  const types = (L.deduction_types || []).filter((t) => t.active !== 0);
  if (!types.length) return h('div.note.keep', 'مفيش خصومات أو إضافات متكوّدة — كوّدها من الإعدادات ← الخصومات والإضافات.');
  const n = certNums(ctx); const gross = n.gross;
  return h('table.lines', h('thead', h('tr', ['', 'البند', 'النوع', 'الطريقة', 'القيمة', 'المبلغ'].map((t) => h('th', t)))),
    h('tbody', types.map((t) => {
      const a = cur.find((x) => Number(x.type_id) === t.id);
      const box = h('input', { type: 'checkbox', checked: !!a, disabled: readonly, onchange: () => { if (box.checked) cur.push({ type_id: t.id, name: t.name, kind: t.kind, method: t.method, rate: Number(t.value) || 0 }); else cur.splice(cur.indexOf(cur.find((x) => Number(x.type_id) === t.id)), 1); ctx.refresh(); ctx.redrawExtra(); } });
      const rate = h('input', { type: 'number', step: 'any', value: a ? a.rate : t.value, disabled: readonly || !a, onchange: () => { a.rate = Number(rate.value) || 0; ctx.refresh(); ctx.redrawExtra(); } });
      return h('tr', h('td', box), h('td', h('b', t.name)), h('td', t.kind === 'deduction' ? 'خصم' : 'إضافة'), h('td', t.method === 'percent' ? '% من الإجمالي' : 'مبلغ ثابت'), h('td', rate), h('td.ro', a ? fmt(adjAmount(a, gross)) : ''));
    })));
};
const loadCertLines = async (ctx) => {
  if (!ctx.header.project_id) throw new Error('اختر المشروع أولاً');
  const rows = await GET('/p3/certifiable', { project_id: ctx.header.project_id, from: ctx.header.period_from || '', to: ctx.header.period_to || '', cert_id: ctx.doc?.id || '' });
  const m = await GET('/p3/cert-mold', { project_id: ctx.header.project_id, from: ctx.header.period_from || '', to: ctx.header.period_to || '', cert_id: ctx.doc?.id || '', date: ctx.header.date || '' });
  Object.assign(ctx.header, { mold_cost: m.cost, mold_pct: m.pct, mold_amount: m.amount });
  if (!rows.length && !m.amount) { ctx.toast('مفيش بنود تسليم ولا قوالب متاحة للمستخلص في الفترة دي'); return; }
  ctx.setLines(rows); ctx.refresh?.(); ctx.redrawExtra();
};
export const certificatesPage = docScreen({ perm: 'sales.certificates', type: 'client_certificate', title: 'مستخلصات العملاء', noun: 'مستخلص', newLabel: 'مستخلص جديد', nextNoKey: 'client_certificate',
  note: 'المستخلص بيجمّع إذونات التسليم اللي لسه ما دخلتش في مستخلص، وبتتطبّق عليه الخصومات والإضافات المتكوّدة (نسبة أو مبلغ). الأسعار مأخوذة من إذن التسليم (التكلفة + نسبة الربح).',
  filters: [{ k: 'project_id', l: 'المشروع', t: 'fk', ref: 'projects', combo: true }, { k: 'client_id', l: 'العميل', t: 'fk', ref: 'clients', combo: true }],
  print: (doc) => {
    const g = Number(doc.gross) || 0;
    return printSheet({ title: 'مستخلص', no: doc.no, date: doc.date, meta: [['العميل', doc.client_name], ['المشروع', doc.project_name], ['الفترة', `${doc.period_from || '—'} → ${doc.period_to || '—'}`]],
      cols: ['إذن التسليم', 'التاريخ', 'البند', 'الوحدة', 'الكمية', 'سعر الوحدة', 'القيمة'], rows: doc.lines.map((l) => [l.note_no, l.note_date, l.item_name, l.unit_name || '', fq(l.qty), fmt(l.unit_price), fmt(l.amount)]),
      totals: [...(Number(doc.mold_amount) ? [['كارت القوالب (تكلفة ' + fmt(doc.mold_cost) + ' + ربح ' + fq(doc.mold_pct) + '%)', fmt(doc.mold_amount)]] : []), ['إجمالي المستخلص', fmt(g)], ...doc.adjustments.map((a) => [`${a.kind === 'deduction' ? '(−)' : '(+)'} ${a.name}${a.method === 'percent' ? ` ${fq(a.rate)}%` : ''}`, fmt(a.amount)]), ['صافي المستخلص', fmt(doc.net)]],
      notes: doc.notes, module: 'sales', by: doc.created_by_name, sign: ['المحاسب', 'المراجع', 'مدير المبيعات', 'اعتماد العميل'] });
  },
  listCols: [{ k: 'no', l: 'الرقم', render: (r) => h('b', r.no) }, { k: 'date', l: 'التاريخ' }, { k: 'client_name', l: 'العميل' }, { k: 'project_name', l: 'المشروع' },
    { k: 'gross', l: 'الإجمالي', num: true, fmt: (v) => fmt(v) }, { k: 'deductions_total', l: 'الخصومات', num: true, fmt: (v) => fmt(v) }, { k: 'additions_total', l: 'الإضافات', num: true, fmt: (v) => fmt(v) }, { k: 'net', l: 'الصافي', num: true, fmt: (v) => fmt(v) }, { k: 'paid_amount', l: 'المحصّل', num: true, fmt: (v) => fmt(v) }, { k: 'rem', l: 'المتبقي', num: true, text: (r) => (r.status === 'void' ? '' : fmt(r.net - r.paid_amount)) }, { k: 'status', l: 'الحالة', render: (r) => statusBadge(payStatus(r)), text: (r) => (payStatus(r) === 'paid' ? 'مدفوع' : r.status) }],
  editor: {
    cols: 3, header: [dateF, prjF, { k: 'period_from', l: 'من تاريخ (للتحميل)', t: 'date' }, { k: 'period_to', l: 'إلى تاريخ (للتحميل)', t: 'date' }, { ...notesF }],
    onHeader: (k, v, ctx) => { if (k === 'project_id') { Object.assign(ctx.header, { mold_cost: 0, mold_pct: 0, mold_amount: 0 }); ctx.setLines([{}]); } },
    tools: [{ label: '⬇ تحميل بنود التسليم غير المستخلصة', run: loadCertLines }],
    lines: { blank: () => ({}), addLabel: '＋ سطر', cols: [
      { l: 'إذن التسليم', calc: (l) => l.note_no || '', w: '110px' }, { l: 'التاريخ', calc: (l) => l.note_date || '', w: '110px' }, { l: 'البند', calc: (l) => l.item_name || '' },
      { l: 'الوحدة', calc: (l) => l.unit_name || '', w: '80px' }, { l: 'الكمية', calc: (l) => (l.qty ? fq(l.qty) : ''), w: '100px' }, { l: 'سعر الوحدة', calc: (l) => (l.unit_price ? fmt(l.unit_price) : ''), w: '110px' }, { l: 'القيمة', calc: (l) => (l.amount ? fmt(l.amount) : ''), w: '120px' }] },
    extraTitle: 'القوالب والخصومات والإضافات', extra: (ctx) => h('div', Number(ctx.header.mold_amount) ? h('div.note.keep', `كارت القوالب: تكلفة ${fmt(ctx.header.mold_cost)} + ربح ${fq(ctx.header.mold_pct)}% = ${fmt(ctx.header.mold_amount)} (داخل إجمالي المستخلص)`) : null, adjEditor(ctx)),
    totals: (ctx) => { const n = certNums(ctx); return [...(Number(ctx.header.mold_amount) ? [['كارت القوالب', fmt(ctx.header.mold_amount)]] : []), ['إجمالي المستخلص', fmt(n.gross)], ['الخصومات', fmt(n.ded)], ['الإضافات', fmt(n.add)], ['صافي المستخلص', fmt(n.net), 'big']]; },
  },
});

// ---------------- العقود والكميات المطلوبة ----------------
// الكمية التعاقدية لكل بند (× موقع) + مقارنتها بالمقايسة (بنود المشروعات) وموقف التنفيذ: منتج / مسلّم / مستخلص / متبقي / نسبة الإنجاز
const CSTATUS = [['not_started', 'لم يبدأ'], ['running', 'تحت التشغيل'], ['done', 'منتهي'], ['hold', 'متوقف'], ['cancelled', 'ملغي']];
const cstatusBadge = (k) => badge(labelOf(CSTATUS, k) || '—', { not_started: 'info', running: 'warn', done: 'ok', hold: 'info', cancelled: 'bad' }[k] || 'info');
async function contractDetail(root, pid, back) {
  const host = h('div'); const canEdit = can('sales.contracts.edit');
  const run = async () => {
    const sites = sitesOf(pid); const hasSites = sites.length > 0;
    const ov = await GET('/p3/contracts', { project_id: pid });
    const boq = ov.boq || {}; const stat = new Map((ov.stats || []).map((x) => [`${x.site_id || 0}:${x.item_id}`, x]));
    const items = (L.project_items || []).filter((x) => x.active !== 0 && Number(x.project_id) === pid);
    let rows = (ov.rows || []).map((r) => ({ site_id: r.site_id, item_id: r.item_id, qty: r.qty, notes: r.notes }));
    let fromBoq = false;
    const hdr = formGrid([{ k: 'status', l: 'حالة العقد', t: 'select', options: [['', 'تلقائي (من الإنتاج)'], ...CSTATUS], readonly: !canEdit }, { k: 'contract_no', l: 'رقم العقد', t: 'text', readonly: !canEdit }, { k: 'contract_date', l: 'تاريخ العقد', t: 'date', readonly: !canEdit }, { k: 'notes', l: 'ملاحظات العقد', t: 'text', readonly: !canEdit }], ov.header || {}, 4);
    // سحب كمية المقايسة: بند × موقع (لو موقع واحد أو من غير مواقع الكمية بتتملّي، ولو أكتر من موقع بتوزّعها إنت)
    const pullBoq = () => {
      const have = new Map(rows.map((r) => [`${r.site_id || 0}:${r.item_id}`, r]));
      for (const it of items) for (const st of (hasSites ? sites : [null])) {
        const k = `${st?.id || 0}:${it.id}`; const q = boq[it.id] ?? null; const fill = sites.length <= 1 && q !== null ? q : null;
        const ex = have.get(k);
        if (ex) { if ((ex.qty === null || ex.qty === '' || ex.qty === undefined) && fill !== null) ex.qty = fill; continue; }
        if (q === null && !hasSites) continue;
        rows.push({ site_id: st?.id || null, item_id: it.id, qty: fill, notes: '' });
      }
    };
    if (!rows.length && items.some((x) => (boq[x.id] ?? 0) > 0)) { pullBoq(); fromBoq = rows.length > 0; }
    const draw = () => {
      const stOf = (r) => stat.get(`${r.site_id || 0}:${r.item_id}`) || {};
      const byItem = new Map(); rows.forEach((r) => { if (r.item_id) byItem.set(r.item_id, (byItem.get(r.item_id) || 0) + (Number(r.qty) || 0)); });
      const req = rows.reduce((s, y) => s + (Number(y.qty) || 0), 0);
      const prod = rows.reduce((s, y) => s + (Number(stOf(y).to_date) || 0), 0), dlv = rows.reduce((s, y) => s + (Number(stOf(y).delivered) || 0), 0), cert = rows.reduce((s, y) => s + (Number(stOf(y).certified) || 0), 0);
      const pctOf = (a, b) => (b > 0 ? `${fq(Math.round((a / b) * 1000) / 10)}%` : '—');
      const tb = h('tbody', rows.map((r, i) => {
        const st = stOf(r); const b = r.item_id ? boq[r.item_id] : null; const diff = b === null || b === undefined ? null : (byItem.get(r.item_id) || 0) - b;
        const left = (Number(r.qty) || 0) - (Number(st.to_date) || 0);
        return h('tr',
          hasSites ? h('td', fieldInput({ t: 'fk', ref: 'sites', combo: true, req: 1, readonly: !canEdit, filter: (x) => Number(x.project_id) === pid, onChange: (x) => { r.site_id = x; draw(); } }, r.site_id)) : null,
          h('td', { style: { minWidth: '240px' } }, fieldInput({ t: 'fk', ref: 'project_items', combo: true, req: 1, readonly: !canEdit, filter: (x) => x.active !== 0 && Number(x.project_id) === pid, onChange: (x) => { r.item_id = x; draw(); } }, r.item_id)),
          h('td.ro', unitOfItem(r.item_id)),
          h('td.ro', b === null || b === undefined ? '—' : fq(b)),
          h('td', { style: { minWidth: '120px' } }, fieldInput({ t: 'number', min: 0, readonly: !canEdit, onChange: (x) => { r.qty = x; draw(); } }, r.qty)),
          h('td.ro' + (diff && Math.abs(diff) > 1e-6 ? '.neg' : ''), { title: 'إجمالي كميات البند في كل المواقع − كمية المقايسة' }, diff === null ? '—' : fq(diff)),
          h('td.ro', fq(st.to_date || 0)), h('td.ro', fq(st.delivered || 0)), h('td.ro', fq(st.certified || 0)),
          h('td.ro' + (left < 0 ? '.neg' : ''), r.qty === null || r.qty === '' ? '—' : fq(left)),
          h('td.ro', pctOf(Number(st.to_date) || 0, Number(r.qty) || 0)),
          h('td', fieldInput({ t: 'text', readonly: !canEdit, onChange: (x) => { r.notes = x; } }, r.notes)),
          canEdit ? h('td', h('button.del', { title: 'حذف السطر', onclick: () => { rows.splice(i, 1); draw(); } }, '×')) : null);
      }));
      const th = (t, tip) => h('th', tip ? { title: tip } : null, t);
      host.replaceChildren(
        h('div.card', hdr.el),
        h('div.kpis', kpi('إجمالي المطلوب', fq(req), `${rows.length} سطر`), kpi('منتج حتى الآن', fq(prod), pctOf(prod, req)), kpi('مسلّم', fq(dlv), pctOf(dlv, req)), kpi('مستخلص', fq(cert), pctOf(cert, req)), kpi('المتبقي للتصنيع', fq(req - prod))),
        fromBoq ? h('div.note.warn', 'الكميات دي مسحوبة من مقايسة المشروع (بنود المشروعات) ولسه ما اتحفظتش — راجعها واضغط «حفظ».' + (sites.length > 1 ? ' المشروع له أكتر من موقع: وزّع كمية كل بند على المواقع (الفرق عن المقايسة لازم يبقى صفر).' : '')) : null,
        h('div.card', h('div.lines-scroll', h('table.lines', h('thead', h('tr', hasSites ? th('الموقع') : null, th('البند'), th('الوحدة'), th('كمية المقايسة', 'الكمية في بنود المشروعات (إجمالي البند)'), th('الكمية المطلوبة'), th('الفرق عن المقايسة', 'إجمالي كميات البند في كل المواقع − كمية المقايسة'), th('منتج حتى الآن'), th('مسلّم'), th('مستخلص'), th('المتبقي للتصنيع'), th('نسبة الإنجاز'), th('ملاحظات'), canEdit ? th('') : null)), tb)),
          rows.length ? null : h('div.empty-state', 'لسه مفيش كميات مطلوبة للمشروع ده'),
          h('div.totals', h('div', h('small', 'إجمالي الكمية المطلوبة'), h('b', fq(req))), h('div', h('small', 'إجمالي المقايسة'), h('b', fq(items.reduce((s, x) => s + (Number(boq[x.id]) || 0), 0)))))),
        canEdit ? h('div.actions', h('button.btn', { onclick: () => { rows.push({ site_id: hasSites && sites.length === 1 ? sites[0].id : null, item_id: null, qty: null, notes: '' }); draw(); } }, '＋ سطر'),
          h('button.btn', { title: 'يضيف كل بنود المشروع (× كل المواقع) ويملّي الكمية من المقايسة لو المشروع بدون مواقع أو بموقع واحد', onclick: () => { pullBoq(); fromBoq = true; draw(); } }, '⬇ سحب كل البنود من المقايسة'),
          h('button.btn.primary', { onclick: guard(async () => { await PUT('/p3/contracts', { project_id: pid, rows: rows.filter((r) => r.item_id), header: hdr.values() }); toast('تم حفظ العقد'); run(); }) }, 'حفظ')) : null);
    };
    draw();
  };
  root.replaceChildren(pageHead(`عقد: ${nameOf('projects', pid)}`, h('button.btn', { onclick: back }, '← رجوع للعقود')), host); await run();
}

// قايمة العقود المتكوّدة بفلتر الحالة؛ الضغط على عقد بيفتح كمياته
export async function contractsPage(root) {
  const canEdit = can('sales.contracts.edit'); const host = h('div'); let all = [];
  const show = (v) => {
    const rows = all.filter((r) => (!v.status || r.eff_status === v.status) && (!v.project_id || Number(r.project_id) === Number(v.project_id)));
    host.replaceChildren(h('div.kpis', kpi('عدد العقود', String(rows.length)), kpi('إجمالي المطلوب', fq(rows.reduce((s, r) => s + r.required, 0))), kpi('منتج حتى الآن', fq(rows.reduce((s, r) => s + r.produced, 0))), kpi('المتبقي للتصنيع', fq(rows.reduce((s, r) => s + r.remaining, 0)))),
      table({ name: 'العقود', center: true, rows, empty: 'لا توجد عقود متكوّدة بهذا الفلتر', onRow: (r) => contractDetail(root, r.project_id, () => contractsPage(root)),
        cols: [{ k: 'project_name', l: 'المشروع', render: (r) => h('b', r.project_name) }, { k: 'client_name', l: 'العميل' }, { k: 'contract_no', l: 'رقم العقد' }, { k: 'contract_date', l: 'تاريخ العقد' }, { k: 'eff_status', l: 'الحالة', render: (r) => cstatusBadge(r.eff_status), text: (r) => labelOf(CSTATUS, r.eff_status) },
          { k: 'n_items', l: 'البنود', num: true }, { k: 'required', l: 'المطلوب', num: true, fmt: (n) => fq(n) }, { k: 'produced', l: 'منتج', num: true, fmt: (n) => fq(n) }, { k: 'delivered', l: 'مسلّم', num: true, fmt: (n) => fq(n) }, { k: 'certified', l: 'مستخلص', num: true, fmt: (n) => fq(n) },
          { k: 'remaining', l: 'المتبقي للتصنيع', num: true, fmt: (n) => fq(n) }, { k: 'progress', l: 'الإنجاز %', num: true, fmt: (n) => fq(n) }] }));
  };
  const fb = filterBar([{ k: 'status', l: 'الحالة', t: 'select', options: [['', 'كل الحالات'], ...CSTATUS] }, { k: 'project_id', l: 'المشروع', t: 'fk', ref: 'projects', combo: true }], async (v) => { show(v); }, {});
  const reload = async () => { all = await GET('/p3/contracts/list'); fb.run(); };
  const newBtn = canEdit ? h('button.btn.primary', { onclick: () => {
    const fg = formGrid([{ k: 'project_id', l: 'المشروع', t: 'fk', ref: 'projects', combo: true, req: 1 }], {}, 1);
    modal({ title: 'عقد جديد', body: fg.el, buttons: [{ label: 'فتح', cls: 'primary', onClick: async () => { const pid = fg.values().project_id; if (!pid) throw new Error('اختر المشروع'); contractDetail(root, pid, () => contractsPage(root)); } }] });
  } }, '＋ عقد جديد') : null;
  root.replaceChildren(pageHead('العقود والكميات المطلوبة', newBtn), fb, host); await reload();
}

// ---------------- مخزن المنتجات التامة ----------------
export async function fgStockPage(root) {
  const host = h('div'); const wh = (L.warehouses || []).find((w) => w.type === 'finished' && w.active !== 0);
  const run = async (v) => {
    if (!wh) { host.replaceChildren(h('div.empty-state', 'لسه مفيش إنتاج تام معتمد التكلفة — اعتمد تكلفة أول شهر من «تكاليف مشروعات»')); return; }
    const r = await GET('/reports/stock-balances', { warehouse_id: wh.id, hide_zero: v.hide_zero, as_of: v.as_of || '' });
    host.replaceChildren(h('div.kpis', kpi('قيمة المنتج التام بالمخزن', fmt(r.total_value), `${r.rows.length} بند`)),
      table({ name: 'مخزن-المنتجات-التامة', center: true, rows: r.rows, onRow: (x) => { location.hash = `#/inventory/stock-card?material_id=${x.id}&warehouse_id=${wh.id}`; },
        cols: [{ k: 'name', l: 'البند', render: (x) => h('b', x.name) }, { k: 'unit', l: 'الوحدة' }, { k: 'qty', l: 'الكمية', num: true, fmt: (n) => fq(n) }, { k: 'avg_cost', l: 'متوسط تكلفة القطعة', num: true, fmt: (n) => fmt(n) }, { k: 'value', l: 'القيمة', num: true, fmt: (n) => fmt(n) }],
        foot: (c) => (c.k === 'value' ? fmt(r.total_value) : c.k === 'name' ? 'الإجمالي' : '') }));
  };
  const fb = filterBar([{ k: 'as_of', l: 'الأرصدة حتى تاريخ', t: 'date' }, { k: 'hide_zero', l: 'عرض', t: 'select', options: [['1', 'أصحاب الأرصدة فقط'], ['0', 'كل البنود']] }], run, { hide_zero: '1' });
  root.replaceChildren(pageHead('مخزن المنتجات التامة'), h('div.note', 'الرصيد والمتوسط المرجح لكل بند تام. اضغط على البند لفتح كارت الصنف.'), fb, host); fb.run();
}
