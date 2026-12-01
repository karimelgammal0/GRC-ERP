import { h, GET, PUT, META, APP, modal, toast, fmt, fq, kpi, card, pageHead } from '../core.js';
const DEFAULT_SHORTCUTS = ['inventory/issues?new=1', 'purchases/invoices?new=1', 'finance/vouchers', 'reports/hub'];
const savedShortcuts = () => { try { const v = JSON.parse(META.me.shortcuts || 'null'); return Array.isArray(v) ? v : null; } catch { return null; } };
function quickAccessCard() {
  const host = h('div');
  const draw = () => {
    const cat = APP.catalog(); const byKey = Object.fromEntries(cat.map((c) => [c.key, c]));
    const keys = (savedShortcuts() ?? DEFAULT_SHORTCUTS).map((k) => k.replace(/^sales\/fg-stock/, 'production/fg-stock').replace(/^finance\/(expenses|custody|other)(?=\?|$)/, 'finance/vouchers')); const items = keys.map((k) => byKey[k]).filter(Boolean);
    host.replaceChildren(items.length ? h('div.shortcuts', items.map((c) => h('a.btn' + (c.isNew ? '.primary' : ''), { href: c.href }, (c.isNew ? '＋ ' : '') + c.label.replace(/^＋\s*/, ''))))
      : h('div.empty-state', 'لا توجد اختصارات — اضغط «تخصيص» لإضافة الصفحات والأزرار اللي بتستخدمها كتير'));
  };
  const edit = () => {
    const cat = APP.catalog(); const chosen = new Set((savedShortcuts() ?? DEFAULT_SHORTCUTS).map((k) => k.replace(/^sales\/fg-stock/, 'production/fg-stock'))); const groups = [...new Set(cat.map((c) => c.group))];
    const body = h('div', { style: { maxHeight: '60vh', overflow: 'auto' } }, h('div.note', 'علّم على الصفحات والأزرار اللي عايزها تظهر في «وصول سريع». زر «＋ جديد» بيفتح الشاشة على مستند جديد مباشرة.'),
      groups.map((g) => h('div', { style: { margin: '12px 0' } }, h('b', g), h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill,minmax(210px,1fr))', gap: '6px', marginTop: '6px' } },
        cat.filter((c) => c.group === g).map((c) => h('label', { style: { display: 'flex', gap: '6px', alignItems: 'center', cursor: 'pointer' } },
          h('input', { type: 'checkbox', checked: chosen.has(c.key), onchange: (e) => { e.target.checked ? chosen.add(c.key) : chosen.delete(c.key); } }), c.isNew ? `＋ ${c.label}` : c.label))))));
    modal({ title: 'تخصيص الوصول السريع', wide: true, body, buttons: [{ label: 'حفظ', cls: 'primary', onClick: async () => {
      const list = cat.map((c) => c.key).filter((k) => chosen.has(k)); await PUT('/me/shortcuts', { shortcuts: list }); META.me.shortcuts = JSON.stringify(list); draw(); toast('تم حفظ الوصول السريع'); } }] });
  };
  draw();
  const c = card('وصول سريع', host); const head = c.firstChild;
  const btn = h('button.btn.sm', { onclick: edit }, '⚙ تخصيص');
  if (head && head.appendChild) { head.style.display = 'flex'; head.style.justifyContent = 'space-between'; head.style.alignItems = 'center'; head.appendChild(btn); } else c.append(btn);
  return c;
}
// href اختياري: اسم المرحلة/المشروع بيبقى رابط لتقرير تفاصيله (كل الفترة عشان الإجمالي يطابق اللي ظاهر في الكارت)
const bars = (rows, href) => { const mx = Math.max(1, ...rows.map((r) => r.amt)); return h('div', rows.length ? rows.map((r) => h('div.dash-row', (href && href(r)) ? h('a', { href: href(r), title: 'عرض التفاصيل' }, r.name) : h('span', r.name), h('div.bar', h('i', { style: { width: (r.amt / mx * 100) + '%' } })), h('b', { style: { textAlign: 'left' } }, fmt(r.amt)))) : h('div.empty-state', 'لا توجد بيانات بعد')); };
function lowStockCard(items) {
  let all = false; const host = h('div');
  const row = (x) => { const col = x.pct <= 25 ? 'var(--bad, #dc2626)' : x.pct <= 60 ? 'var(--warn, #d97706)' : 'var(--ok, #16a34a)';
    return h('div', { style: { background: 'var(--bg, #f1f5f9)', borderRadius: '12px', padding: '10px 14px', margin: '8px 0' } },
      h('div', { style: { display: 'flex', justifyContent: 'space-between', gap: '10px' } }, h('b', x.name), h('span.muted', `${fq(x.qty)} / ${fq(x.min_qty)} ${x.unit || ''}`)),
      h('div', { style: { display: 'flex', alignItems: 'center', gap: '10px', marginTop: '6px' } }, h('b', { style: { color: col, minWidth: '42px' } }, x.pct + '%'), h('div.bar', { style: { flex: '1' } }, h('i', { style: { width: Math.min(100, x.pct) + '%', background: col } })))); };
  const more = h('button.btn', { onclick: () => { all = !all; draw(); } });
  const draw = () => { const list = all ? items : items.slice(0, 5);
    host.replaceChildren(...(list.length ? list.map(row) : [h('div.empty-state', 'لا توجد أصناف وصلت لحد التنبيه')]));
    more.textContent = all ? 'أقل' : 'مزيد'; more.style.display = items.length > 5 ? '' : 'none'; };
  draw();
  const c = card('تنبيهات المخزون', host); const head = c.firstChild; if (head && head.appendChild) { head.style.display = 'flex'; head.style.justifyContent = 'space-between'; head.style.alignItems = 'center'; head.appendChild(more); } else c.appendChild(more);
  return c;
}
// بحث شامل: الصفحات والأزرار (من فهرس الواجهة) + المستندات والتكويد (من السيرفر) — كل نتيجة رابط يفتح الشاشة
function globalSearch() {
  const box = h('div', { style: { position: 'relative', maxWidth: '640px', margin: '0 auto 14px' } });
  const list = h('div', { style: { display: 'none', position: 'absolute', insetInline: '0', top: '100%', zIndex: '30', background: 'var(--card, #fff)', border: '1px solid var(--line, #e2e8f0)', borderRadius: '12px', boxShadow: '0 8px 24px rgba(0,0,0,.12)', maxHeight: '60vh', overflow: 'auto', marginTop: '4px' } });
  let seq = 0, timer = null, items = [];
  const input = h('input.search', { type: 'search', placeholder: window.matchMedia('(max-width: 900px)').matches ? '🔍 ابحث: صفحة، مستند، صنف، مشروع…' : '🔍 ابحث في البرنامج: صفحة، مستند (رقم)، صنف، مشروع، مورد، عامل…', style: { width: '100%', fontSize: '15px', padding: '11px 14px' } });
  const hide = () => { list.style.display = 'none'; };
  const draw = (rows, q) => {
    items = rows;
    if (!rows.length) { list.replaceChildren(h('div.muted', { style: { padding: '14px' } }, q ? 'لا توجد نتائج' : '')); list.style.display = q ? '' : 'none'; return; }
    const groups = [...new Set(rows.map((r) => r.group))];
    list.replaceChildren(...groups.flatMap((g) => [h('div', { style: { padding: '6px 14px', fontSize: '12px', fontWeight: '700', color: 'var(--ink2, #64748b)', background: 'var(--bg, #f1f5f9)' } }, g),
      ...rows.filter((r) => r.group === g).map((r) => h('a', { href: r.href, onclick: () => { hide(); input.value = ''; }, style: { display: 'flex', justifyContent: 'space-between', gap: '10px', padding: '8px 14px', textDecoration: 'none', color: 'inherit', borderBottom: '1px solid var(--line, #f1f5f9)' } }, h('span', r.label), h('span.muted', r.sub || '')))]));
    list.style.display = '';
  };
  const run = async () => {
    const q = input.value.trim(); const my = ++seq;
    if (q.length < 2) { hide(); return; }
    const ql = q.toLowerCase();
    const pages = APP.catalog().filter((c) => c.label.toLowerCase().includes(ql)).slice(0, 8).map((c) => ({ group: c.isNew ? 'إضافة جديد' : 'الصفحات', label: (c.isNew ? '＋ ' : '') + c.label, sub: c.group, href: c.href }));
    draw(pages, '');
    try { const r = await GET('/search', { q }); if (my !== seq) return; draw([...pages, ...r], q); } catch { if (my === seq) draw(pages, q); }
  };
  input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(run, 250); });
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && items[0]) { location.hash = items[0].href; hide(); input.value = ''; } if (e.key === 'Escape') hide(); });
  document.addEventListener('click', (e) => { if (!box.contains(e.target)) hide(); });
  box.append(input, list);
  return box;
}
export async function dashboardPage(root) {
  const d = await GET('/reports/dashboard'); const mc = Object.fromEntries(d.month_cost.map((x) => [x.cost_type, x.amt]));
  root.replaceChildren(pageHead('لوحة التحكم'), globalSearch(), quickAccessCard(),
    h('div.kpis', kpi('قيمة المخزون', fmt(d.stock_value), d.low_stock ? `${d.low_stock} صنف تحت الحد الأدنى` : '', d.low_stock ? 'warn' : ''), kpi('مستحق للموردين', fmt(d.ap_total), d.overdue_ap ? `متأخر: ${fmt(d.overdue_ap)}` : '', d.overdue_ap ? 'warn' : ''), kpi('رصيد عهد', fmt(d.custody)),
      kpi(`تكلفة ${d.month}`, fmt((mc.material || 0) + (mc.labor || 0) + (mc.expense || 0)), `أصناف ${fmt(mc.material || 0)} · عمالة ${fmt(mc.labor || 0)} · مصروفات ${fmt(mc.expense || 0)}`)),
    h('div.grid2', card('التكلفة حسب المرحلة (كل المشاريع)', bars(d.by_stage, (r) => (r.stage_id ? `#/reports/stage-project?stage_id=${r.stage_id}&from=` : null))), card('أعلى المشروعات تكلفة', bars(d.top_projects, (r) => (r.project_id ? `#/reports/project-analysis?project_id=${r.project_id}&from=` : null)))),
    lowStockCard(d.low_items || []));
}
