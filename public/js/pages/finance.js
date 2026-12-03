import { h, GET, POST, L, META, fmt, fq, today, yearStart, table, filterBar, pageHead, card, kpi, badge, nameOf, byId, codeName, labelOf, statusBadge, toast, guard, can, fieldInput, combo, leafStage } from '../core.js';
import { docScreen, dateF, notesF, total } from '../docs-ui.js';

const ACC_F = (x) => x.postable === 1 && x.active !== 0;
const srcFields = (ctx, need = true) => [
  { k: 'treasury_id', l: 'الدفع من خزينة/بنك', t: 'fk', ref: 'treasuries', help: 'خزينة أو عهدة — واحد فقط', onChange: (v, c) => { if (v) c.setHeader('custodian_id', null); } },
  { k: 'custodian_id', l: 'أو الدفع من عهدة', t: 'fk', ref: 'custodians', onChange: (v, c) => { if (v) c.setHeader('treasury_id', null); } }];

// سداد المورد: «الدفع من» خزينة أو بنك — خزينة: يفتح الخزينة/العهدة، بنك: يتقفلوا ويظهر اختيار البنك
const isBank = (id) => byId('treasuries', id)?.type === 'bank';
function ensurePayMethod(ctx) {
  const h0 = ctx.header; if (h0.pay_method) return;
  if (ctx.doc) { if (isBank(h0.treasury_id)) { h0.pay_method = 'bank'; h0.bank_id = h0.treasury_id; h0.treasury_id = null; } else h0.pay_method = 'cash'; }
  else { h0.pay_method = 'cash'; h0.treasury_id = (L.treasuries.find((x) => x.type !== 'bank' && x.active !== 0) || {}).id || null; }
}
const payFields = (ctx) => {
  ensurePayMethod(ctx); const bank = ctx.header.pay_method === 'bank';
  return [
    { k: 'pay_method', l: 'الدفع من', t: 'select', req: 1, options: [['cash', 'خزينة'], ['bank', 'بنك']], onChange: (v, c) => { c.setHeader('treasury_id', null); c.setHeader('custodian_id', null); c.setHeader('bank_id', null); } },
    { k: 'treasury_id', l: 'الخزينة', t: 'fk', ref: 'treasuries', filter: (x) => x.type !== 'bank', readonly: bank, onChange: (v, c) => { if (v) c.setHeader('custodian_id', null); } },
    { k: 'custodian_id', l: 'أو عهدة', t: 'fk', ref: 'custodians', readonly: bank, onChange: (v, c) => { if (v) c.setHeader('treasury_id', null); } },
    { k: 'bank_id', l: 'البنك', t: 'fk', ref: 'treasuries', filter: (x) => x.type === 'bank', readonly: !bank, req: bank ? 1 : 0 }];
};

// ---- سند الصرف متعدد الأسطر: مكان الصرف (خزينة / بنك / عهدة) + أسطر (نوع الدفع ← الاسم ← القيمة ...)
const SRC_OPTS = [['treasury', 'خزينة'], ['bank', 'بنك'], ['custody', 'عهدة']];
function disbursementHeader(ctx) {
  const dep = ctx.header.kind === 'collection';
  const h0 = ctx.header;
  if (!h0.src_kind) h0.src_kind = h0.custodian_id ? 'custody' : isBank(h0.treasury_id) ? 'bank' : 'treasury';
  const sk = h0.src_kind;
  const pick = sk === 'custody' ? { k: 'custodian_id', l: 'صاحب العهدة', t: 'fk', ref: 'custodians', combo: true, req: 1 }
    : { k: 'treasury_id', l: sk === 'bank' ? 'البنك' : 'الخزينة', t: 'fk', ref: 'treasuries', combo: true, req: 1, filter: (x) => (sk === 'bank' ? x.type === 'bank' : x.type !== 'bank') };
  return [dateF, { k: 'src_kind', l: dep ? 'مكان الإيداع' : 'مكان الصرف', t: 'select', req: 1, options: SRC_OPTS, onChange: (v, c) => { c.setHeader('treasury_id', null); c.setHeader('custodian_id', null); } }, pick,
    { k: 'description', l: 'البيان', t: 'text', wide: true }];
}
const PAY_REF = { supplier: 'suppliers', expense: 'expense_categories', client: 'clients', employee: 'employees', custodian: 'custodians', account: 'accounts' };
// مستخلصات العميل المفتوحة للتحصيل (بتتحمّل مرة لكل عميل)
const CERTS = {};
const loadCerts = async (clientId, include) => { const k = clientId + ':' + (include || 0); if (!CERTS[k]) CERTS[k] = await GET('/p3/open-certificates', { client_id: clientId, include: include || 0 }); return CERTS[k]; };
const certCol = { k: 'certificate_id', l: 'المستخلص (اختياري)', w: '17%', render: (l, ctx, readonly) => {
  const t = byId('receipt_types', l.payment_type_id);
  if (!t || t.link !== 'client' || !l.party_id) return h('small.muted', '—');
  const key = l.party_id + ':' + (l.certificate_id || 0);
  if (!CERTS[key]) { loadCerts(l.party_id, l.certificate_id).then(() => ctx.setLines(ctx.lines)); return h('small.muted', 'جاري التحميل…'); }
  const sel = h('select', { disabled: readonly, onchange: (e) => { const id = Number(e.target.value) || null; l.certificate_id = id; const c = CERTS[key].find((x) => x.id === id); if (c) { l.project_id = c.project_id; if (!l.amount) l.amount = c.remaining; } ctx.setLines(ctx.lines); } },
    h('option', { value: '' }, 'تحصيل على الحساب (بدون مستخلص)'), ...CERTS[key].map((c) => h('option', { value: c.id, selected: Number(l.certificate_id) === c.id }, `${c.no} — ${c.project_name} — متبقي ${fmt(c.remaining)}`)));
  return sel;
} };
const mkLines = ({ typeList, typeLabel, kind, title, withStage, withCert }) => ({
  title, addLabel: '＋ سطر جديد', show: (hd) => hd.kind === kind,
  blank: () => ({ payment_type_id: null, party_id: null, certificate_id: null, amount: null, project_id: null, item_id: null, stage_id: null, notes: '' }),
  cols: [
    { k: 'payment_type_id', l: typeLabel, t: 'fk', ref: typeList, w: '14%', onChange: (v, l, c) => { l.party_id = null; c.setLines(c.lines); } },
    { k: 'party_id', l: 'الاسم', w: '20%', render: (l, ctx, readonly) => {
      const t = byId(typeList, l.payment_type_id);
      if (!t) return h('small.muted', 'اختر ' + typeLabel + ' أولاً');
      const ref = PAY_REF[t.link];
      const c = combo({ list: ref, value: l.party_id, filter: ref === 'accounts' ? ACC_F : undefined, onChange: (v) => { if (l.party_id !== v) l.certificate_id = null; l.party_id = v; } });
      if (readonly) c.querySelector('input').disabled = true;
      return c;
    } },
    ...(withCert ? [certCol] : []),
    { k: 'amount', l: 'القيمة', t: 'number', w: '110px' },
    { k: 'project_id', l: 'المشروع', t: 'fk', ref: 'projects', combo: true, w: '15%', onChange: (v, l, c) => { const it = byId('project_items', l.item_id); if (it && it.project_id !== v) { l.item_id = null; c.setLines(c.lines); } } },
    { k: 'item_id', l: 'البند', t: 'fk', ref: 'project_items', combo: true, w: '15%', filter: (x, l) => !l.project_id || x.project_id === l.project_id },
    ...(withStage ? [{ k: 'stage_id', l: 'المرحلة', t: 'fk', ref: 'stages', filter: leafStage, w: '11%' }] : []),
    { k: 'notes', l: 'ملاحظات', t: 'text' }],
});
const disbLines = mkLines({ typeList: 'payment_types', typeLabel: 'نوع الدفع', kind: 'disbursement', title: 'المصروفات والمدفوعات — أضف أكتر من سطر في نفس السند', withStage: true });
const collLines = mkLines({ typeList: 'receipt_types', typeLabel: 'نوع المقبوض', kind: 'collection', title: 'المقبوضات — أضف أكتر من سطر في نفس السند', withStage: false, withCert: true });

// صفحة الصلاحية (في كتالوج الصلاحيات) اللي بتتحكم في «إعادة فتح» كل نوع سند
const REOPEN_PAGE = { disbursement: 'expenses', expense: 'expenses', supplier_payment: 'expenses', payment_other: 'expenses', collection: 'other', receipt: 'other', wage_payment: 'wages', custody_issue: 'custody', custody_return: 'custody', transfer: 'custody' };
function voucherScreen({ title, noun, kinds, newLabel, note, perm, only, newKind, srcLabel, unified }) {
  const listMulti = kinds.length > 1; const multi = listMulti && !newKind; const LEGACY = new Set(['receipt', 'payment_other', 'expense', 'supplier_payment']); const kindOpts = () => kinds.map((k) => [k, META.voucher_kinds[k] + (unified ? (LEGACY.has(k) ? ' (قديم)' : '') : newKind && LEGACY.has(k) ? ' (قديم)' : '')]);
  const amountCol = { k: 'amount', l: 'المبلغ', num: true, fmt: (v) => fmt(v) };
  return docScreen({
    type: 'voucher', perm, title, ...(unified ? { newButtons: [{ label: 'صرف', init: { kind: 'disbursement' } }, { label: 'قبض', init: { kind: 'collection' } }, { label: 'تحويل', init: { kind: 'transfer' } }] } : {}),
    ...(unified ? { canReopen: (d) => can(`finance.${REOPEN_PAGE[d.kind] || 'expenses'}.reopen`) } : {}),
    ...(unified ? { canCreate: () => can('finance.expenses.create') || can('finance.other.create') || can('finance.custody.create') || can('finance.wages.create') } : {}), noun, newLabel, note, fixed: only ? { only } : listMulti ? {} : { kind: kinds[0] },
    get filters() { return [...(listMulti ? [{ k: 'kind', l: 'النوع', t: 'select', options: [['', 'الكل'], ...kindOpts()] }] : []), ...(unified ? [{ k: 'src_kind', l: 'جهة الصرف', t: 'select', options: [['', 'الكل'], ['treasury', 'خزينة'], ['bank', 'بنك'], ['custody', 'عهدة']] },
          { k: 'treasury_id', l: 'الخزينة', t: 'fk', ref: 'treasuries', filter: (x) => x.type !== 'bank', showIf: (v) => v.src_kind === 'treasury' },
          { k: 'bank_id', l: 'البنك', t: 'fk', ref: 'treasuries', filter: (x) => x.type === 'bank', showIf: (v) => v.src_kind === 'bank' },
          { k: 'custodian_id', l: 'العهدة', t: 'fk', ref: 'custodians', showIf: (v) => v.src_kind === 'custody' }] : [{ k: 'treasury_id', l: 'الخزينة', t: 'fk', ref: 'treasuries' }])]; },
    listCols: [{ k: 'no', l: 'الرقم', render: (r) => h('b', r.no) }, { k: 'date', l: 'التاريخ' }, ...(listMulti ? [{ k: 'kind', l: 'النوع', text: (r) => META.voucher_kinds[r.kind] }] : []),
      { k: 'party', l: 'الطرف / البيان', text: (r) => [r.party_text, r.supplier_name, r.category_name, r.custodian_name, r.account_name, r.to_treasury_name && `← ${r.to_treasury_name}`, r.description].filter(Boolean).join(' — ') },
      { k: 'src', l: srcLabel || 'من/إلى', text: (r) => [r.treasury_name, r.custodian_name && `عهدة ${r.custodian_name}`].filter(Boolean).join(' / ') }, amountCol, { k: 'status', l: 'الحالة', render: (r) => statusBadge(r.status) }],
    listFoot: (c, rows) => (c.k === 'amount' ? fmt(total(rows.filter((r) => r.status !== 'void'), (r) => r.amount)) : c.k === 'no' ? 'الإجمالي' : ''),
    editor: {
      cols: 3, rebuildOn: ['kind', 'pay_method', 'src_kind', 'from_group', 'to_group'], defaults: () => ({ kind: newKind || kinds[0], amount: null, treasury_id: (L.treasuries.find((x) => x.active !== 0 && (!['disbursement', 'collection'].includes(newKind || kinds[0]) || x.type !== 'bank')) || {}).id }),
      ...(unified ? { lines: { ...disbLines, title: 'الأسطر', show: (hd) => hd.kind === 'disbursement' || hd.kind === 'collection', cols: (ctx) => (ctx.header.kind === 'collection' ? collLines : disbLines).cols } } : newKind === 'disbursement' ? { lines: disbLines } : newKind === 'collection' ? { lines: collLines } : {}),
      header: (ctx) => {
        const k = ctx.header.kind; if (k === 'disbursement' || k === 'collection' || k === 'wage_payment') return disbursementHeader(ctx); const f = [dateF];
        if (unified && TRANSFER_KINDS.includes(k)) return transferHeader(ctx, dateF);   // «من» و«إلى» (خزن / بنوك / عهد) بدل نوع التحويل — النوع بيتحدد تلقائياً
        if (multi || (newKind && k !== newKind)) f.push({ k: 'kind', l: 'نوع السند', t: 'select', options: kindOpts(), lockOnEdit: true, req: 1 });
        if (k === 'supplier_payment') f.push({ k: 'supplier_id', l: 'المورد', t: 'fk', ref: 'suppliers', combo: true, req: 1, lockOnEdit: true, onChange: () => loadInvoices(ctx) }, ...payFields(ctx));
        if (k === 'expense') f.push({ k: 'category_id', l: 'فئة المصروف', t: 'fk', ref: 'expense_categories', req: 1 }, ...srcFields(ctx),
          { k: 'project_id', l: 'المشروع (إجباري للمصروف المباشر)', t: 'fk', ref: 'projects', combo: true, onChange: (v, c) => { const it = byId('project_items', c.header.item_id); if (it && it.project_id !== v) c.setHeader('item_id', null); } },
          { k: 'item_id', l: 'البند', t: 'fk', ref: 'project_items', combo: true, filter: (x) => !ctx.header.project_id || x.project_id === ctx.header.project_id }, { k: 'stage_id', l: 'المرحلة', t: 'fk', ref: 'stages', filter: leafStage });
        if (k === 'wage_payment') f.push(...srcFields(ctx));
        if (k === 'custody_issue' || k === 'custody_return') f.push({ k: 'custodian_id', l: 'صاحب العهدة', t: 'fk', ref: 'custodians', req: 1 }, { k: 'treasury_id', l: k === 'custody_issue' ? 'تُصرف من' : 'تُردّ إلى', t: 'fk', ref: 'treasuries', req: 1 });
        if (k === 'transfer') f.push({ k: 'treasury_id', l: 'من خزينة', t: 'fk', ref: 'treasuries', req: 1 }, { k: 'to_treasury_id', l: 'إلى خزينة', t: 'fk', ref: 'treasuries', req: 1 });
        if (k === 'receipt') f.push({ k: 'treasury_id', l: 'تُودع في', t: 'fk', ref: 'treasuries', req: 1 }, { k: 'account_id', l: 'الحساب الدائن (مصدر القبض)', t: 'fk', ref: 'accounts', filter: ACC_F, combo: true, req: 1 }, { k: 'project_id', l: 'المشروع (اختياري)', t: 'fk', ref: 'projects', combo: true });
        if (k === 'payment_other') f.push({ k: 'account_id', l: 'الحساب المدين (بند الصرف)', t: 'fk', ref: 'accounts', filter: ACC_F, combo: true, req: 1 }, ...srcFields(ctx), { k: 'project_id', l: 'المشروع (اختياري)', t: 'fk', ref: 'projects', combo: true });
        f.push({ k: 'amount', l: 'المبلغ', t: 'number', req: 1 }, { k: 'ref_no', l: 'رقم مرجعي', t: 'text' }, { k: 'description', l: 'البيان', t: 'text', wide: true });
        return f;
      },
      extraTitle: null,
      extra: (ctx) => extraPanel(ctx),
      totals: (ctx) => (ctx.header.kind === 'wage_payment' ? [['إجمالي السند', fmt(total(Object.values(ctx.wl || {}), (x) => x))]] : ['disbursement', 'collection'].includes(ctx.header.kind) ? [[`إجمالي السند (${ctx.lines.filter((l) => l.payment_type_id || l.amount).length} سطر)`, fmt(total(ctx.lines, (l) => l.amount))]] : [['المبلغ', fmt(ctx.header.amount || 0)], ...(ctx.header.kind === 'supplier_payment' ? [['موزّع على فواتير', fmt(total(Object.values(ctx.alloc || {}), (x) => x))], ['دفعة مقدمة / غير موزعة', fmt((ctx.header.amount || 0) - total(Object.values(ctx.alloc || {}), (x) => x))]] : []),
        ]),
      onOpen: async (ctx) => {
        ctx.alloc = {}; ctx.wl = {};
        if (ctx.doc) { for (const a of ctx.doc.allocations || []) ctx.alloc[a.invoice_id] = a.amount; for (const w of ctx.doc.wage_links || []) ctx.wl[w.sheet_id ? 's' + w.sheet_id : 'r' + w.run_id] = w.amount; }
        await loadInvoices(ctx); await loadWages(ctx);
        if (!ctx.doc && (ctx.header.pre_sheet || ctx.header.pre_run)) {   // جاي من زرار «صرف» في اليوميات/المرتبات: الفترة والمبلغ مكتوبين
          const key = ctx.header.pre_sheet ? 's' + ctx.header.pre_sheet : 'r' + ctx.header.pre_run;
          const row = [...(ctx.wages?.sheets || []).map((x) => ({ ...x, __k: 's' + x.id })), ...(ctx.wages?.runs || []).map((x) => ({ ...x, __k: 'r' + x.id }))].find((x) => x.__k === key);
          if (row) { ctx.wl[key] = row.remaining; ctx.redrawExtra(); ctx.refresh(); }
        }
      },
      prepare: (p, ctx) => {
        if (unified && TRANSFER_KINDS.includes(p.kind)) return transferPrepare(p);
        if (p.kind === 'disbursement' || p.kind === 'collection') { if (p.src_kind === 'custody') p.treasury_id = null; else p.custodian_id = null; return; }
        if (p.kind === 'supplier_payment' && p.pay_method === 'bank') { p.treasury_id = p.bank_id || null; p.custodian_id = null; }
        p.allocations = Object.entries(ctx.alloc || {}).filter(([, a]) => a > 0).map(([invoice_id, amount]) => ({ invoice_id: Number(invoice_id), amount }));
        delete p.pre_sheet; delete p.pre_run;
        if (p.kind === 'wage_payment') { if (p.src_kind === 'custody') p.treasury_id = null; else p.custodian_id = null; p.amount = Math.round(Object.values(ctx.wl || {}).reduce((a, x) => a + (Number(x) || 0), 0) * 100) / 100; }
        p.wage_links = Object.entries(ctx.wl || {}).filter(([, a]) => a > 0).map(([k, amount]) => (k[0] === 's' ? { sheet_id: Number(k.slice(1)), amount } : { run_id: Number(k.slice(1)), amount }));
      },
    },
  });
}
// ---------- تحويل: من (خزن / بنوك / عهد) ← إلى (نفس الاختيارات)، وكل اختيار بيفتح حقل بالفرعي بتاعه ----------
const TGROUPS = [['treasury', 'الخزن'], ['bank', 'البنوك'], ['custody', 'العهد']];
const GROUP_REF = { treasury: { ref: 'treasuries', l: 'الخزينة', filter: (x) => x.type !== 'bank' }, bank: { ref: 'treasuries', l: 'البنك', filter: (x) => x.type === 'bank' }, custody: { ref: 'custodians', l: 'صاحب العهدة' } };
const groupOfTreasury = (id) => (L.treasuries.find((x) => x.id === Number(id))?.type === 'bank' ? 'bank' : 'treasury');
/** السند القديم (تحويل / صرف عهدة / رد عهدة) بيتعرض بنفس الشكل: من ← إلى */
function deriveTransfer(hd) {
  if (hd.from_group !== undefined || hd.to_group !== undefined) return;
  if (hd.kind === 'custody_issue') Object.assign(hd, { from_group: hd.treasury_id ? groupOfTreasury(hd.treasury_id) : undefined, from_id: hd.treasury_id || null, to_group: 'custody', to_id: hd.custodian_id || null });
  else if (hd.kind === 'custody_return') Object.assign(hd, { from_group: 'custody', from_id: hd.custodian_id || null, to_group: hd.treasury_id ? groupOfTreasury(hd.treasury_id) : undefined, to_id: hd.treasury_id || null });
  else if (hd.kind === 'transfer' && hd.treasury_id && hd.to_treasury_id) Object.assign(hd, { from_group: groupOfTreasury(hd.treasury_id), from_id: hd.treasury_id, to_group: groupOfTreasury(hd.to_treasury_id), to_id: hd.to_treasury_id });
  else Object.assign(hd, { from_group: null, from_id: null, to_group: null, to_id: null });
}
function transferHeader(ctx, dateF) {
  const hd = ctx.header; deriveTransfer(hd);
  const side = (pfx, lab) => {
    const g = hd[pfx + '_group']; const out = [{ k: pfx + '_group', l: lab, t: 'select', options: [['', 'اختر'], ...TGROUPS], req: 1, onChange: (v, c) => { c.header[pfx + '_id'] = null; } }];
    if (g && GROUP_REF[g]) out.push({ k: pfx + '_id', l: GROUP_REF[g].l, t: 'fk', ref: GROUP_REF[g].ref, blankIfEmpty: true, ...(GROUP_REF[g].filter ? { filter: GROUP_REF[g].filter } : {}), req: 1 });
    return out;
  };
  return [dateF, ...side('from', 'من'), ...side('to', 'إلى'), { k: 'amount', l: 'المبلغ', t: 'number', req: 1 }, { k: 'ref_no', l: 'رقم مرجعي', t: 'text' }, { k: 'description', l: 'البيان', t: 'text', wide: true }];
}
/** تحديد نوع السند تلقائياً من «من» و«إلى»: خزينة/بنك ← خزينة/بنك = تحويل، ← عهدة = صرف عهدة، عهدة ← خزينة/بنك = رد عهدة */
function transferPrepare(p) {
  if (!p.from_group || !p.from_id) throw new Error('اختر «من» (خزينة أو بنك أو عهدة) ثم الاسم');
  if (!p.to_group || !p.to_id) throw new Error('اختر «إلى» (خزينة أو بنك أو عهدة) ثم الاسم');
  const fc = p.from_group === 'custody', tc = p.to_group === 'custody';
  if (fc && tc) throw new Error('التحويل من عهدة إلى عهدة غير مدعوم — رُدّ العهدة للخزينة ثم اصرفها للعهدة التانية');
  if (!fc && !tc) Object.assign(p, { kind: 'transfer', treasury_id: Number(p.from_id), to_treasury_id: Number(p.to_id), custodian_id: null });
  else if (tc) Object.assign(p, { kind: 'custody_issue', treasury_id: Number(p.from_id), custodian_id: Number(p.to_id), to_treasury_id: null });
  else Object.assign(p, { kind: 'custody_return', treasury_id: Number(p.to_id), custodian_id: Number(p.from_id), to_treasury_id: null });
}
async function loadInvoices(ctx) {
  const s = ctx.header.supplier_id; if (ctx.header.kind !== 'supplier_payment') return;
  let rows = s ? await GET('/helpers/open-invoices', { supplier_id: s }) : [];
  rows = rows.map((r) => ({ ...r, open: r.open + (ctx.doc && ctx.doc.supplier_id === s ? (ctx.doc.allocations.find((a) => a.invoice_id === r.id)?.amount || 0) : 0) }));
  if (ctx.doc && ctx.doc.supplier_id === s) for (const a of ctx.doc.allocations) if (!rows.find((r) => r.id === a.invoice_id)) { const d = await GET(`/doc/purchase_invoice/${a.invoice_id}`); rows.push({ id: d.id, no: d.no, date: d.date, due_date: d.due_date, total: d.total, open: a.amount }); }
  ctx.invoices = rows; ctx.redrawExtra();
}
async function loadWages(ctx) {
  if (ctx.header.kind !== 'wage_payment') return;
  const r = await GET('/helpers/unpaid-wages');
  const own = ctx.doc?.wage_links || [];
  const bump = (list, key, idk) => list.map((x) => ({ ...x, remaining: x.remaining + (own.find((w) => w[idk] === x.id)?.amount || 0) }));
  ctx.wages = { sheets: bump(r.sheets, 's', 'sheet_id'), runs: bump(r.runs, 'r', 'run_id') }; ctx.redrawExtra();
}
function extraPanel(ctx) {
  const k = ctx.header.kind; const rec = () => ctx.refresh();
  const mkTable = (rows, store, cols, noActions) => {
    const body = rows.length ? rows.map((r) => h('tr', ...cols.map((c) => h('td', c[1](r))),
      h('td', fieldInput({ t: 'number', onChange: (v) => { store[r.__k] = Number(v) || 0; rec(); } }, store[r.__k] ?? '')))) : [h('tr', h('td.empty', { colspan: cols.length + 1 }, 'لا توجد مستحقات'))];
    return h('div', h('div.tbl-wrap', h('table.tbl.compact', h('thead', h('tr', [...cols.map((c) => h('th', c[0])), h('th', 'المبلغ المسدد')])), h('tbody', body))),
      noActions ? null : h('div.actions', h('button.btn.sm', { onclick: () => { let left = Number(ctx.header.amount) || 0; for (const r of rows) { const a = Math.min(left, r.open ?? r.remaining); store[r.__k] = a > 0 ? Math.round(a * 100) / 100 : 0; left -= a; } ctx.redrawExtra(); rec(); } }, 'توزيع تلقائي (الأقدم أولاً)'),
        h('button.btn.sm', { onclick: () => { for (const key of Object.keys(store)) delete store[key]; ctx.redrawExtra(); rec(); } }, 'مسح التوزيع')));
  };
  if (k === 'supplier_payment') {
    const rows = (ctx.invoices || []).map((r) => ({ ...r, __k: r.id }));
    return h('div', h('h4', { style: { margin: '0 0 8px' } }, 'توزيع الدفعة على فواتير المورد (اختياري — الباقي يُسجّل دفعة مقدمة)'), mkTable(rows, ctx.alloc, [['الفاتورة', (r) => r.no], ['التاريخ', (r) => r.date], ['الاستحقاق', (r) => r.due_date], ['الإجمالي', (r) => fmt(r.total)], ['المتبقي', (r) => fmt(r.open)]]));
  }
  if (k === 'wage_payment') {   // الفترة المراد صرفها بس (اللي اتداس على زرار صرفها، أو اللي السند مربوط بيها)
    const want = new Set(ctx.doc ? (ctx.doc.wage_links || []).map((w) => (w.sheet_id ? 's' + w.sheet_id : 'r' + w.run_id)) : [ctx.header.pre_sheet ? 's' + ctx.header.pre_sheet : ctx.header.pre_run ? 'r' + ctx.header.pre_run : '']);
    const rows = [...(ctx.wages?.sheets || []).map((x) => ({ ...x, __k: 's' + x.id, label: `يومية ${x.no}`, when: x.date, tot: x.total })), ...(ctx.wages?.runs || []).map((x) => ({ ...x, __k: 'r' + x.id, label: `مرتبات ${x.no}`, when: x.month, tot: x.total }))].filter((r) => want.has(r.__k));
    return h('div', h('h4', { style: { margin: '0 0 8px' } }, 'الفترة المراد صرفها — الحساب المدين: أجور ومرتبات مستحقة'), mkTable(rows.map((r) => ({ ...r, open: r.remaining })), ctx.wl, [['الكشف', (r) => r.label], ['التاريخ/الشهر', (r) => r.when], ['الإجمالي', (r) => fmt(r.tot)], ['المتبقي', (r) => fmt(r.remaining)]], true));
  }
  return null;
}

const TRANSFER_KINDS = ['transfer', 'custody_issue', 'custody_return'];
export const vouchersPage = voucherScreen({ perm: null, unified: true, title: 'سندات القبض والصرف', noun: 'سند', kinds: ['disbursement', 'collection', 'transfer', 'custody_issue', 'custody_return', 'wage_payment'], srcLabel: 'جهة الصرف',
  note: 'كل السندات في شاشة واحدة: استخدم الفلاتر للبحث والتحديد. صرف = مصروفات وسداد موردين، قبض = مقبوضات، تحويل = بين خزينتين أو صرف/رد عهدة. صرف الأجور بيتم من زرار «صرف» جنب المتبقي في «يوميات العمالة» و«الرواتب الشهرية».' });

// ---------------- أرصدة الخزن والعهد + كشوف الحساب ----------------
export async function treasuriesPage(root) {
  const [tr, cu] = await Promise.all([GET('/reports/treasury-balances'), GET('/reports/custody-balances')]);
  root.replaceChildren(pageHead('أرصدة الخزن والعهد'),
    h('div.kpis', kpi('إجمالي النقدية والبنوك', fmt(tr.reduce((s, x) => s + x.balance, 0)), `${tr.length} خزينة/حساب`), kpi('إجمالي العهد بذمة أصحابها', fmt(cu.reduce((s, x) => s + x.balance, 0)), `${cu.length} عهدة`, 'warn')),
    h('div.grid2', card('الخزن والبنوك', table({ search: false, name: 'الخزن', rows: tr, onRow: (r) => { location.hash = `#/finance/treasury-statement?treasury_id=${r.id}`; }, cols: [{ k: 'code', l: 'الكود' }, { k: 'name', l: 'الخزينة', render: (r) => h('b', r.name) }, { k: 'type', l: 'النوع', text: (r) => (r.type === 'bank' ? 'بنك' : 'نقدية') }, { k: 'balance', l: 'الرصيد', num: true, fmt: (v) => fmt(v) }] })),
      card('العهد', table({ search: false, name: 'العهد', rows: cu, onRow: (r) => { location.hash = `#/finance/custody-statement?custodian_id=${r.id}`; }, cols: [{ k: 'code', l: 'الكود' }, { k: 'name', l: 'صاحب العهدة', render: (r) => h('b', r.name) }, { k: 'balance', l: 'الرصيد بذمته', num: true, fmt: (v) => fmt(v) }] }))));
}
function statementPage(title, dimKey, dimRef, endpoint, backHref) {
  return async (root, params) => {
    const host = h('div');
    const run = async (v) => {
      if (!v[dimKey]) { host.replaceChildren(h('div.empty-state', 'اختر من القائمة')); return; }
      const r = await GET(endpoint, v);
      host.replaceChildren(h('div.kpis', kpi('رصيد أول المدة', fmt(r.opening)), kpi('الرصيد الحالي', fmt(r.closing), '', r.closing < 0 ? 'bad' : '')),
        table({ name: title, compact: true, rows: [{ date: v.from || '', description: 'رصيد أول المدة', balance: r.opening, _o: 1 }, ...r.rows], rowClass: (x) => (x._o ? 'low' : ''),
          cols: [{ k: 'date', l: 'التاريخ' }, { k: 'no', l: 'القيد' }, { k: 'description', l: 'البيان' }, { k: 'debit', l: 'وارد / مدين', num: true, fmt: (n) => (n ? fmt(n) : '') }, { k: 'credit', l: 'منصرف / دائن', num: true, fmt: (n) => (n ? fmt(n) : '') }, { k: 'balance', l: 'الرصيد', num: true, fmt: (n) => fmt(n) }] }));
    };
    const fb = filterBar([{ k: dimKey, l: dimRef.label, t: 'fk', ref: dimRef.ref, req: 1 }, { k: 'from', l: 'من تاريخ', t: 'date' }, { k: 'to', l: 'إلى تاريخ', t: 'date' }], run, { [dimKey]: params[dimKey] ? Number(params[dimKey]) : null, from: yearStart() });
    root.replaceChildren(pageHead(title, h('a.btn', { href: backHref }, 'الأرصدة')), fb, host); fb.run();
  };
}
export const treasuryStatementPage = statementPage('كشف حساب خزينة', 'treasury_id', { ref: 'treasuries', label: 'الخزينة/البنك' }, '/reports/treasury-statement', '#/finance/treasuries');
export const custodyStatementPage = statementPage('كشف حساب عهد', 'custodian_id', { ref: 'custodians', label: 'صاحب العهدة' }, '/reports/custody-statement', '#/finance/treasuries');
