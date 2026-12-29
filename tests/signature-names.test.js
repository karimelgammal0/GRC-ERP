// التوقيعات والطباعة بتاخد حقل «الاسم» من حساب المستخدم، مش اسم الموظف المربوط ولا اسم المستخدم
process.env.DATABASE_URL = ''; process.env.PGLITE_MEMORY = '1'; process.env.NO_LISTEN = '1';
const { get, val, run, insertRow } = await import('../server/db.js');
const { app } = await import('../server/index.js');
const srv = app.listen(0); await new Promise((r) => srv.once('listening', r));
const base = `http://127.0.0.1:${srv.address().port}/api`;
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('  ✗ FAIL:', m); } };
const call = async (m, p, b, ck) => { const r = await fetch(base + p, { method: m, headers: { 'Content-Type': 'application/json', ...(ck ? { Cookie: ck } : {}) }, body: b ? JSON.stringify(b) : undefined });
  return { status: r.status, json: await r.json().catch(() => null), cookie: (r.headers.get('set-cookie') || '').split(';')[0] }; };

const adminUser = await get(`SELECT * FROM users WHERE username='admin'`); await run('UPDATE users SET must_change=0');
const emp = await insertRow('employees', { code: 'EMP-S1', name: 'اسم الموظف' }, ['code', 'name']);
const emp2 = await insertRow('employees', { code: 'EMP-S2', name: 'موظف بدون حساب' }, ['code', 'name']);
const uid = await insertRow('users', { username: 'login1', name: 'الاسم الظاهر', pass_hash: adminUser.pass_hash, role: 'admin', employee_id: emp }, ['username', 'name', 'pass_hash', 'role', 'employee_id']);
const job = async (m) => (await get('SELECT id, name FROM module_jobs WHERE module=? ORDER BY seq, id LIMIT 1', m));
const pj = await job('purchases'); await run('INSERT INTO user_jobs(user_id, job_id) VALUES(?,?)', uid, pj.id);
let r = await call('POST', '/login', { username: 'login1', password: 'admin123' }); const A = r.cookie; ok(r.status === 200, 'دخول');

r = await call('GET', '/meta', null, A); ok(r.json.signers.purchases[pj.name].join() === 'الاسم الظاهر', 'اسم صاحب الوظيفة من حقل «الاسم»');
r = await call('GET', '/me', null, A); ok(r.json.name === 'الاسم الظاهر' && !('employee_name' in r.json), '«طُبع بواسطة» من حقل «الاسم»');

const unit = await val('SELECT id FROM units LIMIT 1');
const mat = await insertRow('materials', { code: 'RM-SG', name: 'صنف', unit_id: unit }, ['code', 'name', 'unit_id']);
const mkReq = async (requested_by_id) => (await call('POST', '/doc/purchase_request', { date: '2026-11-20', requested_by_id, lines: [{ material_id: mat, qty: 1 }] }, A)).json;
let d = await mkReq(emp);
ok(d.created_by_name === 'الاسم الظاهر' && d.requester_sign === 'الاسم الظاهر', 'منشئ الطلب ومقدمه بحقل «الاسم»');
ok((await mkReq(emp2)).requester_sign === null, 'مقدم طلب مالوش حساب: بيفضل اسم الموظف');
r = await call('POST', `/doc/purchase_request/${d.id}/approve`, {}, A); ok(r.status === 200, 'اعتماد: ' + JSON.stringify(r.json));
ok((await val('SELECT user_name FROM purchase_request_approvals WHERE request_id=?', d.id)) === 'الاسم الظاهر', 'الاعتماد الجديد اتسجل بحقل «الاسم»');
// اعتماد قديم متسجل باسم الموظف: بيظهر بالاسم الحالي
await run(`UPDATE purchase_request_approvals SET user_name='اسم الموظف' WHERE request_id=?`, d.id);
d = (await call('GET', `/doc/purchase_request/${d.id}`, null, A)).json; ok(d.approvals[0].user_name === 'الاسم الظاهر', 'طلب شراء قديم');

const prj = await insertRow('projects', { code: 'PRJ-SG', name: 'مشروع' }, ['code', 'name']);
const note = await insertRow('delivery_notes', { no: 'DN-SG', date: '2026-11-20', project_id: prj, created_by: uid }, ['no', 'date', 'project_id', 'created_by']);
r = await call('POST', `/doc/delivery_note/${note}/approve`, {}, A); ok(r.status === 200, 'اعتماد إذن تسليم: ' + JSON.stringify(r.json));
await run(`UPDATE delivery_note_approvals SET user_name='اسم الموظف' WHERE note_id=?`, note);
d = (await call('GET', `/doc/delivery_note/${note}`, null, A)).json; ok(d.created_by_name === 'الاسم الظاهر' && d.approvals[0].user_name === 'الاسم الظاهر', 'إذن تسليم قديم');
console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
