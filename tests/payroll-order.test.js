// ترتيب صفوف كشف الرواتب يدوياً: بيتحفظ على الكشف المعتمد المقفول من غير ما أي قيمة أو قيد يتغير، وبيفضل ثابت بعد إعادة الفتح والحفظ
process.env.DATABASE_URL = ''; process.env.PGLITE_MEMORY = '1'; process.env.NO_LISTEN = '1';
const { get, all, val, run, insertRow } = await import('../server/db.js');
const { app } = await import('../server/index.js');
const srv = app.listen(0); await new Promise((r) => srv.once('listening', r));
const base = `http://127.0.0.1:${srv.address().port}/api`;
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('  ✗ FAIL:', m); } };
const call = async (m, p, b, ck) => { const r = await fetch(base + p, { method: m, headers: { 'Content-Type': 'application/json', ...(ck ? { Cookie: ck } : {}) }, body: b ? JSON.stringify(b) : undefined });
  return { status: r.status, json: await r.json().catch(() => null), cookie: (r.headers.get('set-cookie') || '').split(';')[0] }; };

const adminUser = await get(`SELECT * FROM users WHERE username='admin'`); await run('UPDATE users SET must_change=0');
const A = (await call('POST', '/login', { username: 'admin', password: 'admin123' })).cookie;
const E = []; for (const n of ['أ', 'ب', 'ج']) E.push(await insertRow('employees', { code: 'EMP-O' + n, name: n, emp_type: 'monthly', cost_class: 'indirect', monthly_salary: 3000 }, ['code', 'name', 'emp_type', 'cost_class', 'monthly_salary']));
let r = await call('POST', '/doc/payroll', { month: '2026-11', date: '2026-11-30', lines: E.map((e, i) => ({ employee_id: e, base: 3000 + i * 100 })) }, A); ok(r.status === 200, 'حفظ الكشف: ' + JSON.stringify(r.json));
const id = r.json.id, L0 = r.json.lines.map((l) => l.id);
const emps = async () => (await call('GET', `/doc/payroll/${id}`, null, A)).json.lines.map((l) => E.indexOf(l.employee_id)).join('');
const snap = async () => JSON.stringify([await all('SELECT * FROM payroll_runs WHERE id=?', id), await all('SELECT id,employee_id,base,net,ext_advance FROM payroll_lines WHERE run_id=? ORDER BY id', id), await all(`SELECT * FROM cost_lines WHERE source_type='payroll' ORDER BY id`), await all('SELECT * FROM journal_entries ORDER BY id'), await all('SELECT * FROM journal_lines ORDER BY id')]);
ok(await emps() === '012', 'الترتيب الأصلي');
const before = await snap(); const order = (ids, ck = A) => call('POST', `/doc/payroll/${id}/order`, { line_ids: ids }, ck);
r = await order([L0[2], L0[0], L0[1]]); ok(r.status === 200, 'ترتيب كشف معتمد ومقفول: ' + JSON.stringify(r.json));
ok(await emps() === '201', 'الترتيب اتحفظ'); ok(await snap() === before, 'مفيش أي قيمة أو قيد اتغير والكشف لسه مقفول');
r = await call('PUT', `/doc/payroll/${id}`, { month: '2026-11', date: '2026-11-30', lines: [{ employee_id: E[0], base: 9999 }] }, A); ok(r.status === 400, 'باقي التعديلات لسه مقفولة');
for (const bad of [[L0[0], L0[1]], [L0[0], L0[0], L0[1]], [L0[0], L0[1], 999999], null]) ok((await order(bad)).status === 400, 'قائمة غير مطابقة بتترفض');
ok(await emps() === '201', 'الترتيب ثابت بعد الرفض');
// مستخدم عرض فقط
const uid = await insertRow('users', { username: 'viewer', name: 'عرض', pass_hash: adminUser.pass_hash, role: 'user', perms: JSON.stringify(['hr.payroll']) }, ['username', 'name', 'pass_hash', 'role', 'perms']);
await run('UPDATE users SET must_change=0 WHERE id=?', uid);
const V = (await call('POST', '/login', { username: 'viewer', password: 'admin123' })).cookie; ok((await call('GET', `/doc/payroll/${id}`, null, V)).status === 200, 'العرض مسموح'); ok((await order(L0, V)).status === 403, 'الترتيب محتاج صلاحية تعديل');
// إعادة فتح ثم حفظ: الترتيب بيفضل زي الشاشة
await call('POST', `/doc/payroll/${id}/reopen`, {}, A);
const d = (await call('GET', `/doc/payroll/${id}`, null, A)).json; r = await call('PUT', `/doc/payroll/${id}`, d, A); ok(r.status === 200 && await emps() === '201', 'الترتيب ثابت بعد إعادة الفتح والحفظ');
ok((await call('POST', '/doc/voucher/1/order', { line_ids: [] }, A)).status === 400, 'غير مدعوم للمستندات التانية');
await call('POST', `/doc/payroll/${id}/void`, {}, A); ok((await order((await all('SELECT id FROM payroll_lines WHERE run_id=?', id)).map((x) => x.id))).status === 400, 'الملغي مايترتبش');
ok(Number(await val(`SELECT COUNT(*) FROM audit_log WHERE action='reorder'`)) === 1, 'متسجل في سجل الحركات');
console.log(`\nترتيب كشف الرواتب: ${pass} ناجح، ${fail} فاشل`); process.exit(fail ? 1 : 0);
