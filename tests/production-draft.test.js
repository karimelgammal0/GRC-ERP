// سجل إنتاج كـ«مسودة» (مثلاً مستورد من شيت متابعة يومي) لسه مادخلش حسابات الإنتاج لحد ما يُعتمد يدوياً
process.env.DATABASE_URL = ''; process.env.PGLITE_MEMORY = '1'; process.env.NO_LISTEN = '1';
const { initSchema, insertRow, get, run, val } = await import('../server/db.js');
await initSchema();
const { seedAll } = await import('../server/lib/seed.js');
await seedAll();
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('  ✗ FAIL:', m); } };

const admin = await get(`SELECT * FROM users WHERE role='admin' LIMIT 1`);
const prj = await insertRow('projects', { code: 'P-DRAFT', name: 'مشروع اختبار المسودة' }, ['code', 'name']);
const unit = await val('SELECT id FROM units ORDER BY id LIMIT 1');
const item = await insertRow('project_items', { code: 'PI-DRAFT', name: 'بند اختبار', project_id: prj, unit_id: unit, area_m2: 2 }, ['code', 'name', 'project_id', 'unit_id', 'area_m2']);

const { saveDraftProductionLog, approveProductionLog, monthProduction } = await import('../server/lib/phase3.js');
const { ALL_KEYS } = await import('../server/lib/perms.js');
ok(ALL_KEYS.includes('production.log.approve'), 'صلاحية اعتماد سجل الإنتاج متسجلة في الكتالوج');

const doc = await saveDraftProductionLog({ date: '2026-11-15', project_id: prj, lines: [{ item_id: item, qty: 10 }] }, admin);
ok(doc.status === 'draft', 'السجل اتسجل كمسودة');

let prod = await monthProduction('2026-11', prj);
ok(!prod.some((r) => r.item_id === item), 'المسودة لسه مش داخلة في إحصاء الإنتاج الشهري');

const approved = await approveProductionLog(doc.id, admin);
ok(approved.status === 'posted', 'بعد الاعتماد السجل بقى معتمد');

prod = await monthProduction('2026-11', prj);
ok(prod.some((r) => r.item_id === item && Number(r.qty) === 10), 'بعد الاعتماد الكمية دخلت إحصاء الإنتاج الشهري');

// مينفعش تعتمد سجل اتعتمد بالفعل
let twice = false;
try { await approveProductionLog(doc.id, admin); } catch (e) { twice = /مش مسودة/.test(e.message); }
ok(twice, 'مينفعش تعتمد سجل اتعتمد بالفعل');

// الموقع: بيبقى إجباري ولازم يتبع المشروع لو المشروع له مواقع متكودة
const site = await insertRow('sites', { code: 'S-PL1', name: 'موقع اختبار', project_id: prj }, ['code', 'name', 'project_id']);
const prj2 = await insertRow('projects', { code: 'P-DRAFT2', name: 'مشروع تاني' }, ['code', 'name']);
const site2 = await insertRow('sites', { code: 'S-PL2', name: 'موقع مشروع تاني', project_id: prj2 }, ['code', 'name', 'project_id']);
let noSite = false;
try { await saveDraftProductionLog({ date: '2026-11-16', project_id: prj, lines: [{ item_id: item, qty: 1 }] }, admin); } catch (e) { noSite = /اختر الموقع/.test(e.message); }
ok(noSite, 'مشروع له مواقع: مينفعش يتسجل إنتاج من غير موقع');
let wrongSite = false;
try { await saveDraftProductionLog({ date: '2026-11-16', project_id: prj, site_id: site2, lines: [{ item_id: item, qty: 1 }] }, admin); } catch (e) { wrongSite = /لا يتبع المشروع/.test(e.message); }
ok(wrongSite, 'موقع تابع لمشروع تاني مرفوض');
const withSite = await saveDraftProductionLog({ date: '2026-11-16', project_id: prj, site_id: site, lines: [{ item_id: item, qty: 1 }] }, admin);
ok(Number(withSite.site_id) === site && withSite.site_name === 'موقع اختبار', 'الموقع اتحفظ واسمه ظاهر في السجل');

console.log(`production-draft: ${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
