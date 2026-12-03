// قفل المستندات المعتمدة + «إعادة فتح» بصلاحية — على كل الموديولز (مشتريات / مخازن / مالية / إنتاج تام / مبيعات)
process.env.DATABASE_URL = ''; process.env.PGLITE_MEMORY = '1'; process.env.NO_LISTEN = '1';
const { app } = await import('../server/index.js');
const { run, insertRow, get, val } = await import('../server/db.js');
const { hashPassword } = await import('../server/lib/auth.js').catch(() => ({}));
const http = await import('node:http');
const server = http.createServer(app).listen(0); await new Promise((r) => server.on('listening', r));
const base = `http://127.0.0.1:${server.address().port}`;
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('  ✗ FAIL:', m); } };
const call = async (method, path, body, cookie) => {
  const r = await fetch(base + '/api' + path, { method, headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const sc = r.headers.get('set-cookie'); let j = null; try { j = await r.json(); } catch { /* مفيش body */ }
  return { status: r.status, json: j, cookie: sc ? sc.split(';')[0] : null };
};
await run('UPDATE users SET must_change=0');
let r = await call('POST', '/login', { username: 'admin', password: 'admin123' }); const A = r.cookie; ok(!!A, 'دخول المدير');

// مستخدم عادي: بيعدّل بس مش بيعيد الفتح، ومستخدم تاني معاه صلاحية «إعادة الفتح»
const hash = (await get('SELECT pass_hash FROM users WHERE username=?', 'admin')).pass_hash;
const mkUser = async (username, perms) => {
  const mods = [...new Set(perms.map((p) => p.split('.')[0]))];
  await insertRow('users', { username, name: username, pass_hash: hash, role: 'user', must_change: 0, perms: JSON.stringify(perms), modules: JSON.stringify(mods) }, ['username', 'name', 'pass_hash', 'role', 'must_change', 'perms', 'modules']);
  return (await call('POST', '/login', { username, password: 'admin123' })).cookie;
};
const EDIT = ['purchases.receipts', 'purchases.receipts.view', 'purchases.receipts.create', 'purchases.receipts.edit'];
const P1 = await mkUser('editor', EDIT);
const P2 = await mkUser('reopener', [...EDIT, 'purchases.receipts.reopen']);

const unit = await val('SELECT id FROM units LIMIT 1');
const wh = await val(`SELECT id FROM warehouses LIMIT 1`);
const mat = await insertRow('materials', { code: 'RM-RO', name: 'صنف إعادة فتح', unit_id: unit }, ['code', 'name', 'unit_id']);
const sup = await insertRow('suppliers', { code: 'S-RO', name: 'مورد' }, ['code', 'name']);
const treasury = await val(`SELECT id FROM treasuries WHERE type<>'bank' LIMIT 1`) || await insertRow('treasuries', { code: 'T-RO', name: 'خزينة', type: 'cash' }, ['code', 'name', 'type']);

console.log('▶ إذن استلام (مشتريات)');
const grBody = (qty) => ({ date: '2026-11-05', supplier_id: sup, warehouse_id: wh, payment_type: 'credit', lines: [{ material_id: mat, qty, unit_price: 10 }] });
r = await call('POST', '/doc/goods_receipt', grBody(10), A); ok(r.status === 200 && r.json.locked === true, 'الإذن بعد الحفظ معتمد ومقفول: ' + JSON.stringify(r.json?.error));
const gr = r.json.id;
r = await call('PUT', `/doc/goods_receipt/${gr}`, grBody(12), A); ok(r.status === 400 && /مقفول/.test(r.json.error), 'تعديل المقفول مرفوض حتى للمدير');
r = await call('POST', `/doc/goods_receipt/${gr}/reopen`, null, P1); ok(r.status === 403, 'إعادة الفتح بدون صلاحية ممنوعة');
r = await call('POST', `/doc/goods_receipt/${gr}/reopen`, null, P2); ok(r.status === 200 && r.json.reopened === 1 && r.json.locked === false, 'إعادة الفتح بالصلاحية: ' + JSON.stringify(r.json?.error));
r = await call('POST', `/doc/goods_receipt/${gr}/reopen`, null, P2); ok(r.status === 400, 'مفتوح بالفعل');
r = await call('PUT', `/doc/goods_receipt/${gr}`, grBody(12), P1); ok(r.status === 200 && Number(r.json.lines[0].qty) === 12, 'التعديل بعد الفتح ماشي (حتى لمن ملوش صلاحية الفتح)');
ok(r.json.locked === true && Number(r.json.reopened) === 0, 'اتقفل تاني بعد الحفظ');
r = await call('PUT', `/doc/goods_receipt/${gr}`, grBody(13), A); ok(r.status === 400, 'التعديل التاني مقفول');

console.log('▶ أمر توريد + فاتورة + مرتجع شراء + جرد');
const mk = async (type, body) => { const x = await call('POST', `/doc/${type}`, body, A); ok(x.status === 200 && x.json.locked === true, `${type} اتحفظ ومقفول: ${x.json?.error || ''}`); return x.json; };
const po = await mk('purchase_order', { date: '2026-11-06', supplier_id: sup, lines: [{ material_id: mat, qty: 5, unit_price: 10 }] });
r = await call('PUT', `/doc/purchase_order/${po.id}`, { date: '2026-11-06', supplier_id: sup, lines: [{ material_id: mat, qty: 6, unit_price: 10 }] }, A); ok(r.status === 400 && /مقفول/.test(r.json.error), 'أمر التوريد مقفول');
r = await call('POST', `/doc/purchase_order/${po.id}/reopen`, null, A); ok(r.status === 200 && r.json.locked === false, 'المدير يعيد فتح أمر التوريد');
r = await call('PUT', `/doc/purchase_order/${po.id}`, { date: '2026-11-06', supplier_id: sup, lines: [{ material_id: mat, qty: 6, unit_price: 10 }] }, A); ok(r.status === 200 && Number(r.json.lines[0].qty) === 6, 'تعديل أمر التوريد بعد الفتح');
const inv = await mk('purchase_invoice', { date: '2026-11-07', supplier_id: sup, warehouse_id: wh, payment_type: 'credit', lines: [{ material_id: mat, qty: 3, unit_price: 10 }] });
r = await call('POST', `/doc/purchase_invoice/${inv.id}/reopen`, null, A); ok(r.status === 200, 'إعادة فتح فاتورة شراء');
await mk('stock_adjustment', { date: '2026-11-08', warehouse_id: wh, lines: [{ material_id: mat, counted_qty: 12 }] });

console.log('▶ سند (مالية)');
const ptExp = await val(`SELECT id FROM payment_types WHERE link='supplier' LIMIT 1`) || await insertRow('payment_types', { code: 'PT-RO', name: 'سداد موردين', link: 'supplier' }, ['code', 'name', 'link']);
await run(`INSERT INTO settings(key,value) VALUES('allow_negative_cash','1') ON CONFLICT (key) DO UPDATE SET value='1'`);   // السند مش موضوع الاختبار — بنسمح بالرصيد السالب
r = await call('POST', '/doc/voucher', { date: '2026-11-09', kind: 'disbursement', treasury_id: treasury, lines: [{ payment_type_id: ptExp, party_id: sup, amount: 5 }] }, A);
if (r.status === 200) {
  const v = r.json; ok(v.locked === true, 'السند مقفول بعد الحفظ');
  r = await call('PUT', `/doc/voucher/${v.id}`, { date: '2026-11-09', kind: 'disbursement', treasury_id: treasury, lines: [{ payment_type_id: ptExp, party_id: sup, amount: 6 }] }, A); ok(r.status === 400 && /مقفول/.test(r.json.error), 'تعديل السند المقفول مرفوض');
  const Pf = await mkUser('fin-open', ['finance.expenses', 'finance.expenses.view', 'finance.expenses.reopen']);
  r = await call('POST', `/doc/voucher/${v.id}/reopen`, null, Pf); ok(r.status === 200 && r.json.locked === false, 'صلاحية فتح سندات الصرف بتفتح سند صرف');
  const Po = await mkUser('fin-other', ['finance.other', 'finance.other.view', 'finance.other.reopen']);
  r = await call('POST', `/doc/voucher/${v.id}/reopen`, null, Po); ok(r.status === 403 || r.status === 400, 'صلاحية سندات القبض ماتفتحش سند صرف');
} else ok(false, 'سند الصرف اتحفظ: ' + JSON.stringify(r.json));

console.log('▶ سجل إنتاج: المسودة مش مقفولة، المعتمد مقفول');
const prj = await insertRow('projects', { code: 'PRJ-RO', name: 'مشروع فتح' }, ['code', 'name']);
r = await call('POST', '/m/project_items', { project_id: prj, name: 'بند فتح', unit_id: unit, area_m2: 2, kind: 'GRC' }, A); const item = r.json.id;
r = await call('POST', '/doc/production_log', { date: '2026-06-10', project_id: prj, lines: [{ item_id: item, qty: 3 }] }, A); ok(r.status === 200 && r.json.locked === true, 'سجل الإنتاج المعتمد مقفول');
const pl = r.json.id;
r = await call('PUT', `/doc/production_log/${pl}`, { date: '2026-06-10', project_id: prj, lines: [{ item_id: item, qty: 4 }] }, A); ok(r.status === 400 && /مقفول/.test(r.json.error), 'تعديل سجل الإنتاج المقفول مرفوض');
await run(`UPDATE production_logs SET status='draft' WHERE id=?`, pl);
r = await call('PUT', `/doc/production_log/${pl}`, { date: '2026-06-10', project_id: prj, lines: [{ item_id: item, qty: 4 }] }, A); ok(r.status === 200, 'المسودة بتتعدل عادي: ' + (r.json?.error || ''));
r = await call('POST', `/doc/production_log/${pl}/reopen`, null, A); ok(r.status === 400, 'المسودة مش محتاجة إعادة فتح');

console.log('▶ كتالوج الصلاحيات');
r = await call('GET', '/meta', null, A);
const pagesWithReopen = []; for (const m of r.json.catalog) for (const p of m.pages) if ((p.actions || []).some((a) => (Array.isArray(a) ? a[0] : a.key || a.id) === 'reopen')) pagesWithReopen.push(`${m.id}.${p.id}`);
for (const k of ['purchases.requests', 'purchases.orders', 'purchases.receipts', 'purchases.invoices', 'purchases.returns', 'inventory.adjustments', 'finance.expenses', 'finance.other', 'finance.custody', 'finance.wages', 'production.log', 'sales.deliveries', 'sales.certificates', 'inventory.issues', 'hr.payroll']) ok(pagesWithReopen.includes(k), `صلاحية «إعادة فتح» موجودة في ${k}`);

console.log(`\nreopen: ${pass} passed, ${fail} failed`);
server.close(); process.exit(fail ? 1 : 0);
