// مراقبة التكاليف: عرض ومقارنة فقط — الفرد المفروض، الانحراف، فرق الامتصاص، المقترح، وتفصيل المشروعات، ومفيش أي أثر على الدفاتر
process.env.DATABASE_URL = ''; process.env.PGLITE_MEMORY = '1'; process.env.NO_LISTEN = '1';
const { all, val, run, insertRow, AppError, initSchema } = await import('../server/db.js');
await initSchema();
const { seedAll } = await import('../server/lib/seed.js');
const { savePeriod } = await import('../server/lib/costing.js');
const { costControl, costControlProjects } = await import('../server/lib/control.js');
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('  ✗ FAIL:', m); } };
const near = (a, b, m, t = 0.011) => ok(a !== null && a !== undefined && Math.abs(a - b) <= t, `${m}: got ${a}, expected ${b}`);
const throws = async (fn, re, m) => { try { await fn(); ok(false, `${m} — expected error`); } catch (e) { ok(e instanceof AppError && re.test(e.message), `${m} — got: ${e.message}`); } };
await seedAll();
const st = Object.fromEntries((await all('SELECT id,name FROM stages')).map((s) => [s.name, s.id]));
const unit = await val('SELECT id FROM units LIMIT 1'); const prj = await val('SELECT id FROM projects LIMIT 1');
const prj2 = await insertRow('projects', { code: 'P-CC2', name: 'مشروع تاني' }, ['code', 'name']);
await run('INSERT INTO materials(code,name,unit_id) VALUES(?,?,?)', 'RM-C1', 'اسمنت ابيض (اختبار)', unit); const cement = await val('SELECT id FROM materials WHERE code=?', 'RM-C1');
const CL = ['date', 'source_type', 'source_id', 'cost_type', 'cost_class', 'project_id', 'stage_id', 'material_id', 'qty', 'amount'];
const line = (o) => insertRow('cost_lines', { source_id: 1, cost_class: 'direct', project_id: prj, ...o }, CL);
// يونيو: 300 شيكارة أسمنت (200 مشروع 1 + 100 مشروع 2) وتكلفة صب 90,000 (أسمنت 60,000 + أجور 30,000)
await line({ date: '2026-06-05', source_type: 'issue', cost_type: 'material', stage_id: st['الصب'], material_id: cement, qty: 200, amount: 40000 });
await line({ date: '2026-06-06', source_type: 'issue', cost_type: 'material', stage_id: st['الصب'], material_id: cement, qty: 100, amount: 20000, project_id: prj2 });
await line({ date: '2026-06-30', source_type: 'labor', cost_type: 'labor', stage_id: st['الصب'], qty: 1, amount: 30000 });
// إنتاج تام مسجّل (GRC): مشروع 1 → 10 قطع × 20 م² = 200 م²، مشروع 2 → 5 × 20 = 100 م²... الإجمالي 300 م² (فرد فعلي = 1.0 م²/شيكارة)
const itA = await insertRow('project_items', { code: 'CC-A', name: 'بند أ', project_id: prj, unit_id: unit }, ['code', 'name', 'project_id', 'unit_id']);
const itB = await insertRow('project_items', { code: 'CC-B', name: 'بند ب', project_id: prj2, unit_id: unit }, ['code', 'name', 'project_id', 'unit_id']);
const mkLog = async (no, date, pid, item, qty, area) => { const id = await insertRow('production_logs', { no, date, project_id: pid, status: 'posted' }, ['no', 'date', 'project_id', 'status']); await insertRow('production_log_lines', { log_id: id, item_id: item, qty, area_m2: area }, ['log_id', 'item_id', 'qty', 'area_m2']); };
await mkLog('PL-CC1', '2026-06-10', prj, itA, 10, 20); await mkLog('PL-CC2', '2026-06-11', prj2, itB, 5, 20);
await savePeriod({ month: '2026-06', kind: 'GRC', spread_rate: 1.2 }, null);   // المُدخل 1.2 والفعلي 1.0 → المحسوب 360 م² مقابل مسجّل 300

const snap = async () => JSON.stringify([await val('SELECT COUNT(*) FROM cost_lines'), await val('SELECT COUNT(*) FROM journal_entries'), await val('SELECT COUNT(*) FROM stock_moves'), await val('SELECT spread_rate FROM unit_cost_periods WHERE month=? AND kind=?', '2026-06', 'GRC')]);
const before = await snap();

console.log('▶ الفرد المفروض والانحراف');
let c = await costControl({ from: '2026-06', to: '2026-06' });
const r = c.rows.find((x) => x.kind === 'GRC' && x.month === '2026-06');
ok(!!r, 'صف GRC يونيو'); near(r.qty, 300, 'الاستهلاك'); near(r.spread, 1.2, 'الفرد المُدخل'); near(r.implied, 1.0, 'الفرد المفروض = 300 م² ÷ 300 شيكارة', 0.0001);
near(r.computed, 360, 'المتر المحسوب'); near(r.recorded, 300, 'المتر المسجّل'); near(r.meters_diff, 60, 'فرق المتر'); near(r.dev_pct, 20, 'الانحراف %'); ok(r.level === 'bad', 'تقييم: انحراف كبير');
near(r.pool, 90000, 'تكلفة الصب'); near(r.price, 250, 'سعر المتر بالفرد المُدخل = 90,000 ÷ 360'); near(r.price_if_implied, 300, 'سعره بالفرد الفعلي = 90,000 ÷ 300');
near(r.absorption, 15000, 'فرق الامتصاص = 90,000 − 300 × 250'); near(c.totals.absorption, 15000, 'إجمالي الفروق'); ok(c.totals.bad === 1, 'عدد الانحرافات الكبيرة');
ok(!c.rows.some((x) => x.kind !== 'GRC'), 'الأنواع الفاضية متتعرضش');

console.log('▶ الفرد المقترح');
const sg = c.suggestions.find((x) => x.kind === 'GRC'); near(sg.suggested, 1.0, 'المقترح', 0.0001); near(sg.current, 1.2, 'الحالي'); near(sg.diff_pct, -16.67, 'الفرق %', 0.02);

console.log('▶ تفصيل المشروعات');
const pj = await costControlProjects('2026-06', 'GRC');
const p1 = pj.rows.find((x) => x.project_id === prj), p2 = pj.rows.find((x) => x.project_id === prj2);
near(p1.qty, 200, 'مصروف المشروع 1'); near(p1.recorded, 200, 'مسجّل المشروع 1'); near(p1.expected, 200 / 1.2, 'المبررة بالفرد المُدخل', 0.001); near(p1.excess, 200 - 200 / 1.2, 'الزيادة', 0.001);
near(p2.qty, 100, 'مصروف المشروع 2'); near(p2.recorded, 100, 'مسجّل المشروع 2'); ok(!pj.rows.some((x) => x.project_id === 0), 'لا يوجد مصروف بدون مشروع');
await line({ date: '2026-06-08', source_type: 'issue', cost_type: 'material', stage_id: st['الصب'], material_id: cement, qty: 30, amount: 6000, project_id: null });
const pj2 = await costControlProjects('2026-06', 'GRC'); near(pj2.rows.find((x) => x.project_id === 0).qty, 30, 'مصروف بدون مشروع ظاهر');
await run('DELETE FROM cost_lines WHERE project_id IS NULL');

console.log('▶ حالات خاصة');
await run('UPDATE unit_cost_periods SET spread_rate=0 WHERE month=? AND kind=?', '2026-06', 'GRC');
c = await costControl({ from: '2026-06', to: '2026-06', kind: 'GRC' }); const z = c.rows[0];
ok(z.level === 'na' && z.absorption === null && z.problems.some((p) => /الفرد/.test(p)), 'بدون فرد: تنبيه وبدون فرق'); near(z.implied, 1.0, 'الفرد المفروض بيتحسب برضه', 0.0001);
await run('UPDATE unit_cost_periods SET spread_rate=1.02 WHERE month=? AND kind=?', '2026-06', 'GRC');
c = await costControl({ from: '2026-06', to: '2026-06' }); ok(c.rows[0].level === 'ok', 'انحراف 2% سليم');
await line({ date: '2026-07-04', source_type: 'issue', cost_type: 'material', stage_id: st['الصب'], material_id: cement, qty: 50, amount: 10000 });
c = await costControl({ from: '2026-06', to: '2026-07' }); const jul = c.rows.find((x) => x.month === '2026-07');
ok(jul.problems.some((p) => /مفيش إنتاج/.test(p)), 'استهلاك بدون إنتاج تام مسجّل'); ok(jul.absorption === null, 'لا فرق امتصاص بدون فرد');
await throws(() => costControl({ from: '2026-07', to: '2026-06' }), /قبل/, 'فترة مقلوبة'); await throws(() => costControl({ from: '', to: '2026-06' }), /الفترة/, 'فترة ناقصة'); await throws(() => costControlProjects('2026-06', 'XYZ'), /نوع/, 'نوع غلط');
await run('DELETE FROM cost_lines WHERE date>?', '2026-06-30');

console.log('▶ مفيش أي أثر على الدفاتر');
await run('UPDATE unit_cost_periods SET spread_rate=1.2 WHERE month=? AND kind=?', '2026-06', 'GRC');
const mid = await snap(); await costControl({ from: '2026-01', to: '2026-12' }); await costControlProjects('2026-06', 'GRC');
ok(await snap() === mid, 'القراءة لا تغيّر أسطر التكلفة ولا القيود ولا المخزون ولا المدخلات');

console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
