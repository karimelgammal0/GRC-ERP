import { Router } from 'express';
import crypto from 'node:crypto';
import { all, get, run, val, tx, insertRow, updateRow, AppError, r2 } from '../db.js';
import { allSettings, setSetting, ACC_KEYS, audit, getSetting, DEFAULT_SEQUENCES } from '../lib/core.js';
import { applyOpening, lockOpening, unlockOpening, openingLocked } from '../lib/opening.js';
import { MASTERS, PAGE_OF, withLinks } from './masters.js';
import { pageKey } from './docs.js';
import { hashPassword, checkPassword } from '../lib/seed.js';
import { COST_CLASS, VOUCHER_KINDS } from '../lib/docs.js';
import { CATALOG, userPerms, can, need, cleanPerms, modulesOf, maskEmployees } from '../lib/perms.js';

export const MODULES = [
  ['dashboard', 'لوحة التحكم'], ['settings', 'الإعدادات'], ['inventory', 'المخازن'], ['purchases', 'المشتريات'],
  ['hr', 'الأجور والمرتبات'], ['finance', 'الإدارة المالية'], ['accounts', 'الحسابات'], ['reports', 'التقارير'],
];
const adminOnly = (req) => { if (req.user.role !== 'admin') throw new AppError('للمدير فقط', 403); };

// حد محاولات الدخول: 8 محاولات فاشلة لكل (IP + اسم مستخدم) خلال 15 دقيقة
const FAILS = new Map(); const WINDOW = 15 * 60 * 1000, MAX_FAILS = 8;
const failKey = (req) => `${req.ip}|${String(req.body?.username || '').trim().toLowerCase()}`;
const recentFails = (k) => { const a = (FAILS.get(k) || []).filter((t) => Date.now() - t < WINDOW); if (a.length) FAILS.set(k, a); else FAILS.delete(k); return a; };
const secureCookie = (req) => (req.secure || process.env.NODE_ENV === 'production' ? '; Secure' : '');

export async function authRoutes() {
  const r = Router();
  await r.post('/login', async (req, res) => {
    const k = failKey(req);
    if (recentFails(k).length >= MAX_FAILS) throw new AppError('محاولات كتير غلط — جرّب بعد 15 دقيقة', 429);
    const u = await get('SELECT * FROM users WHERE username=? AND active=1', String(req.body.username || '').trim());
    if (!u || !checkPassword(String(req.body.password || ''), u.pass_hash)) { FAILS.set(k, [...recentFails(k), Date.now()]); throw new AppError('اسم المستخدم أو كلمة المرور غير صحيحة', 401); }
    FAILS.delete(k);
    const token = crypto.randomBytes(24).toString('hex');
    await run('INSERT INTO sessions(token,user_id) VALUES(?,?)', token, u.id);
    res.setHeader('Set-Cookie', `sid=${token}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${60 * 60 * 24 * 14}${secureCookie(req)}`);
    await audit(u, 'login', 'users', u.id);
    res.json({ ok: true });
  });
  return r;
}

export async function systemRouter() {
  const r = Router();
  await r.post('/logout', async (req, res) => { await run('DELETE FROM sessions WHERE token=?', req.token); res.setHeader('Set-Cookie', `sid=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0${secureCookie(req)}`); res.json({ ok: true }); });
  // بحث شامل: مستندات (بالرقم أو الملاحظات) + سجلات التكويد (بالاسم أو الكود) — بحسب صلاحيات المستخدم
  const DOC_LABELS = [['purchase_request', 'purchase_requests', 'طلب شراء'], ['purchase_order', 'purchase_orders', 'أمر توريد'], ['goods_receipt', 'goods_receipts', 'إذن استلام'], ['purchase_invoice', 'purchase_invoices', 'فاتورة شراء'],
    ['purchase_return', 'purchase_returns', 'مرتجع شراء'], ['stock_issue', 'stock_issues', 'إذن مخزن'], ['stock_adjustment', 'stock_adjustments', 'جرد وتسوية'], ['labor_sheet', 'labor_sheets', 'كشف يومية'], ['labor_advance', 'labor_advances', 'سلف عمال يومية'],
    ['external_advance', 'external_advances', 'سلفة خارجية'], ['payroll', 'payroll_runs', 'كشف رواتب'], ['voucher', 'vouchers', 'سند'], ['production_log', 'production_logs', 'سجل إنتاج'], ['delivery_note', 'delivery_notes', 'إذن تسليم'], ['delivery_return', 'delivery_returns', 'مرتجع مبيعات'], ['client_certificate', 'client_certificates', 'مستخلص']];
  r.get('/search', async (req, res) => {
    const q = String(req.query.q || '').trim().toLowerCase().slice(0, 60); const out = [];
    if (q.length < 2) return res.json(out);
    const like = `%${q.replace(/[\\%_]/g, '')}%`;
    for (const [type, table, label] of DOC_LABELS) {
      try {
        const rows = await all(`SELECT id, no, date, status${['stock_issue', 'voucher'].includes(type) ? ', kind' : ''} FROM ${table} WHERE LOWER(no) LIKE ? OR LOWER(COALESCE(notes,'')) LIKE ? ORDER BY date DESC, id DESC LIMIT 5`, like, like);
        for (const d of rows) {
          const key = pageKey(type, d.kind); if (!key || !can(req.user, key)) continue;
          const [mod, page] = key.split('.');
          out.push({ group: label, label: d.no, sub: `${d.date || ''}${d.status === 'void' ? ' — ملغي' : ''}`, href: `#/${mod}/${page}?id=${d.id}` });
        }
      } catch { /* جدول غير موجود في هذه النسخة */ }
    }
    for (const [name, M] of Object.entries(MASTERS)) {
      const page = PAGE_OF[name]; if (!page || !can(req.user, `settings.${page}`)) continue;
      try {
        const rows = await all(`SELECT id, code, name FROM ${M.table} WHERE LOWER(COALESCE(name,'')) LIKE ? OR LOWER(COALESCE(code,'')) LIKE ? ORDER BY name LIMIT 6`, like, like);
        for (const d of rows) out.push({ group: M.title, label: d.name, sub: d.code || '', href: `#/settings/${page}?q=${encodeURIComponent(d.name)}` });
      } catch { /* جدول بدون الأعمدة دي */ }
    }
    res.json(out.slice(0, 60));
  });
  r.get('/me', async (req, res) => {
    const { pass_hash, admin_id, ...u } = req.user; const perms = [...userPerms(req.user)];
    const impersonated_by = admin_id ? await val('SELECT name FROM users WHERE id=?', admin_id) : null;
    res.json({ ...u, my_jobs: (await all(`SELECT m.module, m.name FROM user_jobs uj JOIN module_jobs m ON m.id=uj.job_id WHERE uj.user_id=?`, u.id)).map((j) => `${j.module}:${j.name}`),
      perms, modules: [...new Set(perms.map((k) => k.split('.')[0]))], impersonated_by });
  });
  // معاينة البرنامج بصلاحيات مستخدم تاني (للمدير بس): جلسة جديدة بحساب المستخدم المستهدف، والرجوع بيرجّع المدير لحسابه
  // ملحوظة: لازم /impersonate/stop يتسجل قبل /impersonate/:id وإلا إكسبريس بيحوّل "stop" لقيمة :id ويرفضها adminOnly لإن المستخدم وقتها بيكون غير مدير
  await r.post('/impersonate/stop', async (req, res) => {
    const adminId = req.user.admin_id;
    if (!adminId) throw new AppError('إنت مش في وضع المعاينة');
    const admin = await get('SELECT * FROM users WHERE id=? AND active=1', adminId);
    if (!admin) throw new AppError('حساب المدير غير متاح');
    await audit(req.user, 'impersonate_stop', 'users', req.user.id, `رجوع من معاينة ${req.user.name}`);
    await run('DELETE FROM sessions WHERE token=?', req.token);
    const token = crypto.randomBytes(24).toString('hex');
    await run('INSERT INTO sessions(token,user_id) VALUES(?,?)', token, admin.id);
    res.setHeader('Set-Cookie', `sid=${token}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${60 * 60 * 24 * 14}${secureCookie(req)}`);
    res.json({ ok: true });
  });
  await r.post('/impersonate/:id', async (req, res) => {
    adminOnly(req);
    const target = await get('SELECT * FROM users WHERE id=? AND active=1', Number(req.params.id));
    if (!target) throw new AppError('المستخدم غير موجود أو معطّل', 404);
    if (target.id === req.user.id) throw new AppError('إنت بالفعل في حسابك');
    const token = crypto.randomBytes(24).toString('hex');
    await run('INSERT INTO sessions(token,user_id,admin_id) VALUES(?,?,?)', token, target.id, req.user.id);
    res.setHeader('Set-Cookie', `sid=${token}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${60 * 60 * 24 * 14}${secureCookie(req)}`);
    await audit(req.user, 'impersonate_start', 'users', target.id, `معاينة بصلاحيات ${target.name}`);
    res.json({ ok: true });
  });
  // الوصول السريع في لوحة التحكم: قائمة مفاتيح صفحات/أزرار لكل مستخدم (null = الافتراضي)
  await r.put('/me/shortcuts', async (req, res) => {
    const list = req.body?.shortcuts;
    if (!Array.isArray(list) || list.length > 24 || list.some((x) => typeof x !== 'string' || x.length > 80 || !/^[\w-]+\/[\w-]+(\?new=1)?$/.test(x))) throw new AppError('قائمة الوصول السريع غير صالحة');
    await run('UPDATE users SET shortcuts=? WHERE id=?', JSON.stringify([...new Set(list)]), req.user.id); res.json({ ok: true });
  });
  await r.post('/change-password', async (req, res) => {
    const { old_password, new_password } = req.body;
    if (!checkPassword(String(old_password || ''), req.user.pass_hash)) throw new AppError('كلمة المرور الحالية غير صحيحة');
    if (String(new_password || '').length < 6) throw new AppError('كلمة المرور الجديدة قصيرة (6 أحرف على الأقل)');
    await run('UPDATE users SET pass_hash=?, must_change=0 WHERE id=?', hashPassword(new_password), req.user.id); res.json({ ok: true });
  });

  // تعريفات تستعملها الواجهة لبناء الشاشات
  r.get('/meta', async (req, res) => res.json({
    masters: MASTERS, modules: MODULES, catalog: CATALOG, cost_class: COST_CLASS, voucher_kinds: VOUCHER_KINDS, acc_keys: ACC_KEYS,
    settings: await allSettings(), opening_locked: await openingLocked(),
    // أسماء أصحاب كل وظيفة في كل موديول (للتوقيعات في الطباعة): { module: { job: [names] } }
    // ترتيب وظائف كل موديول = ترتيب خانات التوقيع في الطباعة (موديول بدون وظائف = مفيش توقيعات)
    jobs_order: await (async () => { const o = Object.fromEntries(CATALOG.filter((m) => !['settings', 'reports'].includes(m.id)).map((m) => [m.id, []])); for (const j of await all('SELECT module, name FROM module_jobs ORDER BY seq, id')) (o[j.module] ||= []).push(j.name); return o; })(),
    signers: (await all(`SELECT m.module, m.name job, COALESCE(e.name, u.name) name FROM user_jobs uj JOIN module_jobs m ON m.id=uj.job_id JOIN users u ON u.id=uj.user_id LEFT JOIN employees e ON e.id=u.employee_id WHERE u.active=1 ORDER BY u.id`)).reduce((o, x) => { ((o[x.module] ||= {})[x.job] ||= []).push(x.name); return o; }, {}),
  }));
  r.get('/lookups', async (req, res) => {
    // بالتوازي: ~25 استعلام ورا بعض كانوا بيضربوا زمن الذهاب والإياب لقاعدة البيانات في كل مرة
    const jobs = [...Object.entries(MASTERS).map(([k, M]) => [k, `SELECT * FROM ${M.table} ORDER BY code`]),
      ['accounts', 'SELECT id,code,name,type,postable,active,parent_id FROM accounts ORDER BY code'],
      ['periods', 'SELECT * FROM fiscal_periods ORDER BY start_date']];
    const rows = await Promise.all(jobs.map(([, q]) => all(q)));
    const out = Object.fromEntries(jobs.map(([k], i) => [k, rows[i]]));
    out.warehouses = await withLinks('warehouses', out.warehouses);
    out.employees = maskEmployees(out.employees, req.user);
    out.fg_materials = out.materials.filter((m) => m.fg_item_id); out.materials = out.materials.filter((m) => !m.fg_item_id);
    { out.stages = out.stages.map((s) => ({ ...s, full_name: s.name })); }   // اسم المرحلة بيظهر كما هو (الفرعية باسمها مباشرة بدون الرئيسية)
    res.json(out);
  });

  // ----- إعدادات عامة وربط الحسابات والترقيم -----
  r.put('/settings', async (req, res) => {
    const ok = ['company_name', 'company_logo', 'currency', 'opening_date', 'allow_negative_stock', 'allow_negative_cash', 'profit_pct', ...Object.keys(ACC_KEYS)];
    for (const k of Object.keys(req.body)) {
      if (!ok.includes(k)) continue;
      if (k.startsWith('acc_')) need(req.user, 'accounts.account-links.edit', 'ليس لديك صلاحية تعديل ربط الحسابات');
      else if (k === 'opening_date') need(req.user, 'settings.opening.edit', 'ليس لديك صلاحية تعديل الأرصدة الافتتاحية');
      else need(req.user, 'settings.general.edit', 'ليس لديك صلاحية تعديل الإعدادات العامة');
    }
    for (const [k, v] of Object.entries(req.body)) {
      if (!ok.includes(k)) continue;
      if (k === 'company_logo' && v && !(/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(String(v)) && String(v).length <= 400000)) throw new AppError('اللوجو لازم يكون صورة PNG أو JPG أو WEBP بحجم صغير');
      if (k === 'opening_date' && await openingLocked()) throw new AppError('الأرصدة الافتتاحية مقفلة');
      if (k.startsWith('acc_')) { const a = await get('SELECT postable FROM accounts WHERE id=?', Number(v)); if (!a || !a.postable) throw new AppError(`اختر حساب فرعي لـ «${ACC_KEYS[k]}»`); }
      if (k === 'profit_pct' && !(Number(v) >= 0 && Number(v) <= 500)) throw new AppError('نسبة الربح لازم تكون بين 0 و 500');
      await setSetting(k, v);
    }
    await audit(req.user, 'settings', 'settings', 0, Object.keys(req.body)); res.json(await allSettings());
  });
  r.get('/sequences', async (req, res) => { const ord = DEFAULT_SEQUENCES.map((x) => x[0]); const rows = await all('SELECT * FROM sequences'); res.json(rows.sort((a, b) => (ord.indexOf(a.key) + 1 || 999) - (ord.indexOf(b.key) + 1 || 999) || a.key.localeCompare(b.key))); });
  r.put('/sequences/:key', async (req, res) => {
    need(req.user, 'accounts.sequences.edit');
    const b = req.body; const cur = await get('SELECT * FROM sequences WHERE key=?', req.params.key); if (!cur) throw new AppError('غير موجود', 404);
    await run('UPDATE sequences SET prefix=?, padding=?, next_no=? WHERE key=?', String(b.prefix ?? cur.prefix), Math.min(10, Math.max(1, Number(b.padding ?? cur.padding))), Math.max(1, Number(b.next_no ?? cur.next_no)), req.params.key);
    res.json(await get('SELECT * FROM sequences WHERE key=?', req.params.key));
  });

  // ----- الأرصدة الافتتاحية -----
  r.get('/opening', async (req, res) => res.json({
    locked: await openingLocked(), date: await getSetting('opening_date'), import_status: await getSetting('delivery_import_status'),
    applied: !!await get(`SELECT 1 FROM journal_entries WHERE source_type='opening'`),
    stock: await all(`SELECT m.id material_id, m.code, m.name, u.name unit, COALESCE(o.qty,0) qty, COALESCE(o.value,0) value, o.source, o.note
                FROM materials m JOIN units u ON u.id=m.unit_id LEFT JOIN opening_stock o ON o.material_id=m.id WHERE m.active=1 AND m.fg_item_id IS NULL ORDER BY m.code`),
    fg: await all(`SELECT i.id item_id, i.code, i.name, p.name project_name, u.name unit, COALESCE(o.qty,0) qty, COALESCE(o.value,0) value, o.note
                FROM project_items i JOIN projects p ON p.id=i.project_id LEFT JOIN units u ON u.id=i.unit_id LEFT JOIN opening_fg_stock o ON o.item_id=i.id WHERE i.active=1 ORDER BY p.name, i.code`),
    suppliers: await all('SELECT id, code, name, opening_balance FROM suppliers WHERE active=1 ORDER BY code'),
    treasuries: await all('SELECT id, code, name, opening_balance FROM treasuries WHERE active=1 ORDER BY code'),
    custodians: await all('SELECT id, code, name, opening_balance FROM custodians WHERE active=1 ORDER BY code'),
    advances: await all(`SELECT id, code, name || CASE emp_type WHEN 'daily' THEN ' (يومية)' ELSE ' (شهري)' END name, opening_advance opening_balance FROM employees WHERE active=1 ORDER BY code`),
  }));
  r.put('/opening', async (req, res) => {
    need(req.user, 'settings.opening.edit');
    if (await openingLocked()) throw new AppError('الأرصدة الافتتاحية مقفلة');
    await tx(async () => {
      const b = req.body;
      for (const s of b.stock || []) {
        const qty = Number(s.qty) || 0, value = Number(s.value) || 0;
        if (qty < 0 || value < 0) throw new AppError('الكمية والقيمة الافتتاحية لا يمكن أن تكون سالبة');
        if (qty === 0 && value > 0) throw new AppError('قيمة بدون كمية — صحّح الصف');
        await run(`INSERT INTO opening_stock(material_id,qty,value,source,note) VALUES(?,?,?,?,?)
             ON CONFLICT(material_id) DO UPDATE SET qty=excluded.qty, value=excluded.value, source=COALESCE(excluded.source, opening_stock.source), note=COALESCE(excluded.note, opening_stock.note)`,
          s.material_id, qty, r2(value), s.source ?? 'معدّل يدوياً', s.note ?? null);
      }
      for (const s of b.fg || []) {
        const qty = Number(s.qty) || 0, value = Number(s.value) || 0;
        if (qty < 0 || value < 0) throw new AppError('الكمية والقيمة الافتتاحية لا يمكن أن تكون سالبة');
        if (qty === 0 && value > 0) throw new AppError('قيمة بدون كمية — صحّح الصف');
        if (!(await get('SELECT 1 FROM project_items WHERE id=?', s.item_id))) throw new AppError('بند غير موجود');
        await run(`INSERT INTO opening_fg_stock(item_id,qty,value,note) VALUES(?,?,?,?) ON CONFLICT(item_id) DO UPDATE SET qty=excluded.qty, value=excluded.value, note=COALESCE(excluded.note, opening_fg_stock.note)`, s.item_id, qty, r2(value), s.note ?? null);
      }
      for (const [key, table] of [['suppliers', 'suppliers'], ['treasuries', 'treasuries'], ['custodians', 'custodians']])
        for (const x of b[key] || []) await run(`UPDATE ${table} SET opening_balance=? WHERE id=?`, r2(Number(x.opening_balance) || 0), x.id);
      for (const x of b.advances || []) await run('UPDATE employees SET opening_advance=? WHERE id=?', r2(Number(x.opening_balance) || 0), x.id);
      if (b.date) await setSetting('opening_date', b.date);
    });
    res.json({ ok: true });
  });
  await r.post('/opening/apply', async (req, res) => { need(req.user, 'settings.opening.edit'); res.json(await applyOpening(req.user)); });
  await r.post('/opening/lock', async (req, res) => { need(req.user, 'settings.opening.lock'); await lockOpening(req.user); res.json({ ok: true }); });
  await r.post('/opening/unlock', async (req, res) => { need(req.user, 'settings.opening.unlock'); await unlockOpening(req.user); res.json({ ok: true }); });

  // ----- المستخدمون -----
  r.get('/users', async (req, res) => {
    adminOnly(req);
    const jl = await all('SELECT uj.user_id, m.module, m.name FROM user_jobs uj JOIN module_jobs m ON m.id=uj.job_id ORDER BY m.module, m.name');
    const mt = (id) => CATALOG.find((m) => m.id === id)?.title || id;
    res.json((await all('SELECT id,username,name,employee_id,role,modules,perms,active FROM users ORDER BY id')).map((u) => ({ id: u.id, username: u.username, name: u.name, employee_id: u.employee_id, role: u.role, active: u.active, jobs: jl.filter((x) => x.user_id === u.id).map((x) => `${mt(x.module)}: ${x.name}`), modules: JSON.parse(u.modules), legacy: !u.perms, perms: [...userPerms(u)] })));
  });
  await r.post('/users', async (req, res) => {
    adminOnly(req); const b = req.body;
    if (!b.username || !b.name || String(b.password || '').length < 6) throw new AppError('الاسم واسم المستخدم وكلمة مرور (6 أحرف+) مطلوبين');
    if (await get('SELECT 1 FROM users WHERE username=?', b.username)) throw new AppError('اسم المستخدم مستخدم');
    const id = await insertRow('users', { username: b.username.trim(), name: b.name, pass_hash: hashPassword(b.password), role: b.role === 'admin' ? 'admin' : 'user', modules: JSON.stringify(modulesOf(cleanPerms(b.perms))), perms: JSON.stringify(cleanPerms(b.perms)), must_change: 1, employee_id: b.employee_id ? Number(b.employee_id) : null }, ['username', 'name', 'pass_hash', 'role', 'modules', 'perms', 'must_change', 'employee_id']);
    res.json({ id });
  });
  r.put('/users/:id', async (req, res) => {
    adminOnly(req); const b = req.body; const id = Number(req.params.id);
    const o = { name: b.name, employee_id: b.employee_id === undefined ? undefined : (b.employee_id ? Number(b.employee_id) : null), role: b.role, active: b.active === undefined ? undefined : (b.active ? 1 : 0), modules: undefined, perms: undefined };
    if (Array.isArray(b.perms)) { const cp = cleanPerms(b.perms); o.perms = JSON.stringify(cp); o.modules = JSON.stringify(modulesOf(cp)); }
    if (id === req.user.id && (o.active === 0 || (o.role && o.role !== 'admin'))) throw new AppError('لا يمكنك تعطيل نفسك أو سحب صلاحيات المدير منك');
    if (b.password) { if (String(b.password).length < 6) throw new AppError('كلمة المرور قصيرة'); o.pass_hash = hashPassword(b.password); o.must_change = 1; }
    await updateRow('users', id, o, ['name', 'employee_id', 'role', 'active', 'modules', 'perms', 'pass_hash', 'must_change']); res.json({ ok: true });
  });
  // ----- وظائف الموديولات وتخصيصها على المستخدمين -----
  const JOB_MODULES = () => CATALOG.filter((m) => !['settings', 'reports'].includes(m.id)).map((m) => m.id);
  const jobModule = (m) => { if (!JOB_MODULES().includes(m)) throw new AppError('موديول غير صحيح'); return m; };
  const setJobUsers = async (jobId, ids) => {
    await run('DELETE FROM user_jobs WHERE job_id=?', jobId);
    for (const uid of [...new Set((ids || []).map(Number))]) if (await get('SELECT 1 FROM users WHERE id=?', uid)) await run('INSERT INTO user_jobs(user_id,job_id) VALUES(?,?) ON CONFLICT DO NOTHING', uid, jobId);
  };
  r.get('/jobs', async (req, res) => {
    adminOnly(req);
    const jobs = await all('SELECT id, module, name, seq FROM module_jobs ORDER BY module, seq, id');
    const links = await all('SELECT user_id, job_id FROM user_jobs');
    res.json({ modules: CATALOG.filter((m) => JOB_MODULES().includes(m.id)).map((m) => ({ id: m.id, title: m.title })), jobs: jobs.map((j) => ({ ...j, user_ids: links.filter((l) => l.job_id === j.id).map((l) => l.user_id) })) });
  });
  r.post('/jobs', async (req, res) => {
    adminOnly(req); const b = req.body; const name = String(b.name || '').trim(); const module = jobModule(b.module);
    if (!name) throw new AppError('اسم الوظيفة مطلوب');
    if (await get('SELECT 1 FROM module_jobs WHERE module=? AND name=?', module, name)) throw new AppError('الوظيفة موجودة بالفعل في الموديول ده');
    const seq = Number(await val('SELECT COALESCE(MAX(seq),0)+1 FROM module_jobs WHERE module=?', module));
    const id = await insertRow('module_jobs', { module, name, seq }, ['module', 'name', 'seq']); await setJobUsers(id, b.user_ids); res.json({ id });
  });
  r.put('/jobs/order', async (req, res) => {   // ترتيب وظائف موديول: ids بالترتيب الجديد
    adminOnly(req); const module = jobModule(req.body.module); const ids = (req.body.ids || []).map(Number);
    await tx(async () => { let i = 1; for (const id of ids) await run('UPDATE module_jobs SET seq=? WHERE id=? AND module=?', i++, id, module); });
    res.json({ ok: true });
  });
  r.put('/jobs/:id', async (req, res) => {
    adminOnly(req); const id = Number(req.params.id); const b = req.body; const cur = await get('SELECT * FROM module_jobs WHERE id=?', id);
    if (!cur) throw new AppError('الوظيفة غير موجودة', 404);
    if (b.name !== undefined) {
      const name = String(b.name).trim(); if (!name) throw new AppError('اسم الوظيفة مطلوب');
      if (await get('SELECT 1 FROM module_jobs WHERE module=? AND name=? AND id<>?', cur.module, name, id)) throw new AppError('الوظيفة موجودة بالفعل في الموديول ده');
      await run('UPDATE module_jobs SET name=? WHERE id=?', name, id);
    }
    if (Array.isArray(b.user_ids)) await setJobUsers(id, b.user_ids);
    res.json({ ok: true });
  });
  r.delete('/jobs/:id', async (req, res) => { adminOnly(req); await run('DELETE FROM module_jobs WHERE id=?', Number(req.params.id)); res.json({ ok: true }); });
  r.get('/audit', async (req, res) => { adminOnly(req); res.json(await all('SELECT * FROM audit_log ORDER BY id DESC LIMIT 500')); });
  return r;
}
