// معاينة البرنامج بصلاحيات مستخدم تاني (للمدير بس): بداية/نهاية، صلاحيات الجلسة الفعلية، ومنع غير المدير
process.env.DATABASE_URL = ''; process.env.PGLITE_MEMORY = '1'; process.env.NO_LISTEN = '1';
const { initSchema, insertRow, get, run, val } = await import('../server/db.js');
await initSchema();
const { seedAll, hashPassword } = await import('../server/lib/seed.js');
await seedAll();
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('  ✗ FAIL:', m); } };

const admin = await get(`SELECT * FROM users WHERE role='admin' LIMIT 1`);
const uid = await insertRow('users', { username: 'khaled', name: 'خالد', pass_hash: hashPassword('secret1'), role: 'user', modules: '["hr"]', perms: null }, ['username', 'name', 'pass_hash', 'role', 'modules', 'perms']);

const { systemRouter } = await import('../server/routes/system.js');
const r = await systemRouter();
const route = (p, m = 'post') => r.stack.find((l) => l.route?.path === p && l.route.methods[m]).route.stack.at(-1).handle;
// لازم /impersonate/stop تتسجل في الراوتر قبل /impersonate/:id، وإلا إكسبريس هيحوّل "stop" لقيمة :id (باگ رجع فعلاً مرة)
const firstMatch = (path, m = 'post') => r.stack.find((l) => l.route?.methods[m] && l.match && l.match(path));
ok(firstMatch('/impersonate/stop')?.route.path === '/impersonate/stop', 'توجيه /impersonate/stop بيتحل لنفسه مش لـ /impersonate/:id');
const call = (handler, user, body = {}, params = {}, token = 't') => new Promise((resolveOk, rejectErr) => {
  const req = { user, body, params, token };
  const res = { json: resolveOk, status: () => res, end: () => {}, setHeader: () => {} };
  Promise.resolve(handler(req, res)).catch(rejectErr);
});

// غير أدمن ما يقدرش يعاين
let denied = false;
try { await call(route('/impersonate/:id'), { ...admin, role: 'user' }, {}, { id: uid }); } catch (e) { denied = /للمدير/.test(e.message); }
ok(denied, 'غير المدير ما يقدرش يعاين');

await call(route('/impersonate/:id'), admin, {}, { id: uid }, 'admin-session');
const sess = await get(`SELECT * FROM sessions WHERE user_id=? AND admin_id=?`, uid, admin.id);
ok(!!sess, 'جلسة معاينة اتعملت بـ admin_id صحيح');

// محاكاة الميدلوير: جلب المستخدم الفعلي من الجلسة
const impUser = await get(`SELECT u.*, s.admin_id FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=?`, sess.token);
ok(impUser.username === 'khaled' && impUser.admin_id === admin.id, 'صلاحيات المعاينة بتاعة خالد مش المدير');

await call(route('/impersonate/stop'), impUser, {}, {}, sess.token);
ok(!(await get('SELECT 1 FROM sessions WHERE token=?', sess.token)), 'جلسة المعاينة اتمسحت بعد الرجوع');
const newAdminSess = await get('SELECT * FROM sessions WHERE user_id=? AND admin_id IS NULL ORDER BY created_at DESC LIMIT 1', admin.id);
ok(!!newAdminSess, 'جلسة جديدة للمدير اتعملت بعد الرجوع');

const audits = await val(`SELECT COUNT(*) FROM audit_log WHERE action IN ('impersonate_start','impersonate_stop')`);
ok(Number(audits) === 2, 'اتسجل في سجل التدقيق بداية ونهاية المعاينة');

console.log(`impersonate: ${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
