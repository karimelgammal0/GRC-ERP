// جيلي كوت GRP: عند اعتماد الشهر بتتصفّر تكلفة المرحلة وتتوزع على القوالب (بالمشروع) وصب/تشطيب GRP بنسبة البوليستر
process.env.DATABASE_URL = ''; process.env.PGLITE_MEMORY = '1'; process.env.NO_LISTEN = '1';
const { all, val, run, insertRow, initSchema } = await import('../server/db.js');
await initSchema();
const { seedAll } = await import('../server/lib/seed.js'); await seedAll();
const { computeLive, savePeriod, approvePeriod, reopenPeriod } = await import('../server/lib/costing.js');
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('  ✗ FAIL:', m); } };
const near = (a, b, m) => ok(Math.abs(a - b) <= 0.011, `${m}: got ${a}, expected ${b}`);
const st = Object.fromEntries((await all('SELECT id,name FROM stages')).map((s) => [s.name, s.id]));
const unit = await val('SELECT id FROM units LIMIT 1'); const p1 = await val('SELECT id FROM projects ORDER BY id LIMIT 1');
await run(`INSERT INTO projects(code,name) VALUES('P-GEL2','مشروع تاني')`); const p2 = await val(`SELECT id FROM projects WHERE code='P-GEL2'`);
const acc = await val('SELECT account_id FROM stages WHERE id=?', st['الصب']);
const sub = async (code, name, parent) => { await run('INSERT INTO stages(code,name,seq,account_id,parent_id) VALUES(?,?,?,?,?)', code, name, 9, acc, parent); return await val('SELECT id FROM stages WHERE code=?', code); };
const pcast = await sub('STG-G2', 'صب وتشطيب GRP', st['التشطيب']);   // GRP مرحلة فرعية واحدة (هنا تابعة للتشطيب: المرحلة بتتلقط تحت أي من الأبوين)
await run('INSERT INTO stages(code,name,seq,account_id) VALUES(?,?,?,?)', 'STG-GEL', 'جيلي كوت GRP', 9, acc); const gel = await val(`SELECT id FROM stages WHERE code='STG-GEL'`);
await run('INSERT INTO materials(code,name,unit_id) VALUES(?,?,?)', 'RM-GP', 'بوليستر (اختبار)', unit); const poly = await val(`SELECT id FROM materials WHERE code='RM-GP'`);
const CL = ['date', 'source_type', 'source_id', 'cost_type', 'cost_class', 'project_id', 'stage_id', 'material_id', 'qty', 'amount'];
const line = (o) => insertRow('cost_lines', { source_id: 1, cost_class: 'direct', ...o }, CL);
// بوليستر: صب GRP 60 كجم، القوالب 30 (مشروع1) + 10 (مشروع2) = 40  → الإجمالي 100
await line({ date: '2026-09-05', source_type: 'issue', cost_type: 'material', stage_id: pcast, material_id: poly, qty: 60, amount: 6000, project_id: p1 });
await line({ date: '2026-09-06', source_type: 'issue', cost_type: 'material', stage_id: st['القوالب'], material_id: poly, qty: 30, amount: 3000, project_id: p1 });
await line({ date: '2026-09-06', source_type: 'issue', cost_type: 'material', stage_id: st['القوالب'], material_id: poly, qty: 10, amount: 1000, project_id: p2 });
await line({ date: '2026-09-07', source_type: 'labor', cost_type: 'labor', stage_id: pcast, qty: 1, amount: 2000, project_id: p1 });
await line({ date: '2026-09-08', source_type: 'labor', cost_type: 'labor', stage_id: st['القوالب'], qty: 1, amount: 4000, project_id: p2 });   // V2: قوالب مشروع2 بقت 5000 مقابل 3000 لمشروع1 — الأنصبة بنسبة التكلفة مش البوليستر
// تكلفة جيلي كوت: 1000 أصناف + 500 أجور
await line({ date: '2026-09-10', source_type: 'issue', cost_type: 'material', stage_id: gel, qty: 5, amount: 1000, project_id: p1 });
await line({ date: '2026-09-11', source_type: 'labor', cost_type: 'labor', stage_id: gel, qty: 1, amount: 500, project_id: p1 });

// تكلفة غير مباشرة على جيلي كوت (مواد 200 + أجور 100 + مصروف 50): بتتنقل مع جيلي كوت وتتستثنى من مجمّع التوزيع الشهري
await line({ date: '2026-09-12', source_type: 'issue', cost_type: 'material', cost_class: 'indirect', stage_id: gel, material_id: poly, qty: 1, amount: 200 });
await line({ date: '2026-09-12', source_type: 'labor', cost_type: 'labor', cost_class: 'indirect', stage_id: gel, qty: 1, amount: 100 });
const { computeAlloc } = await import('../server/lib/alloc.js');
const al = await computeAlloc('2026-09'); ok(al.pool.length === 0, 'غير مباشر جيلي كوت خارج مجمّع التوزيع');

const pre = await computeLive('2026-09', 0, { spread_rate: 2 }, 'GRP');
ok(pre.gel && pre.gel.stage_id === gel, 'المرحلة اتعرفت بالاسم');
ok(!pre.stage_ids.cast.includes(gel) && pre.stage_ids.cast.includes(pcast) && pre.stage_ids.finish.length === 0 && pre.finish === null, 'جيلي كوت مش ضمن المراحل، وGRP مرحلة واحدة بدون تشطيب');
near(pre.gel.total, 1800, 'تكلفة جيلي كوت شاملة غير المباشر');
near(pre.gel.targets.reduce((t, x) => t + x.amount, 0), 1800, 'مجموع الأنصبة = تكلفة المرحلة');
const tCast = pre.gel.targets.find((t) => t.kind === 'cast'), tM1 = pre.gel.targets.find((t) => t.project_id === p1), tM2 = pre.gel.targets.find((t) => t.project_id === p2);
near(tCast.amount, 1080, 'نصيب صب/تشطيب 60%'); near(tM1.amount, 270, 'قوالب مشروع1: 720 × 3000/8000 (بنسبة تكلفة القوالب)'); near(tM2.amount, 450, 'قوالب مشروع2: 720 × 5000/8000');
near(pre.cast.total, 6000 + 2000 + 1080, 'معاينة: تكلفة الصب شاملة النصيب'); ok(pre.cast.preview === true, 'علامة معاينة');
near(pre.gel.block.total, 0, 'معاينة: المرحلة بتتصفّر');

await savePeriod({ month: '2026-09', kind: 'GRP', spread_rate: 2 }, { id: 1 });
const ap = await approvePeriod('2026-09', 0, { id: 1 }, 'GRP');
ok(ap.status === 'approved', 'اتعتمد');
near(await val(`SELECT COALESCE(SUM(amount),0) FROM cost_lines WHERE stage_id=? AND substr(date,1,7)='2026-09'`, gel), 0, 'تكلفة جيلي كوت اتصفّرت');
near(await val(`SELECT COALESCE(SUM(amount),0) FROM cost_lines WHERE stage_id=? AND project_id=? AND source_type='gelcoat_alloc'`, st['القوالب'], p1), 270, 'سطر القوالب مشروع1');
near(await val(`SELECT COALESCE(SUM(amount),0) FROM cost_lines WHERE stage_id=? AND project_id=? AND source_type='gelcoat_alloc'`, st['القوالب'], p2), 450, 'سطر القوالب مشروع2');
near(ap.cast.total, 9080, 'الصب المعتمد شامل النصيب بدون عدّ مرتين');
near(await val(`SELECT SUM(amount) FROM cost_lines WHERE substr(date,1,7)='2026-09' AND cost_class<>'transfer'`), 6000 + 3000 + 1000 + 4000 + 2000 + 1800, 'إجمالي تكلفة الشهر ثابت (نقل بس)');
ok((await val(`SELECT COUNT(*) FROM journal_entries WHERE source_type='gelcoat_alloc'`)) === 1, 'اتعمل قيد نقل واحد');
near(await val(`SELECT SUM(debit) FROM journal_lines jl JOIN journal_entries je ON je.id=jl.entry_id WHERE je.source_type='gelcoat_alloc'`), 1800, 'القيد متوازن بقيمة 1500 مدين');
near(await val(`SELECT SUM(credit) FROM journal_lines jl JOIN journal_entries je ON je.id=jl.entry_id WHERE je.source_type='gelcoat_alloc'`), 1800, 'القيد 1800 دائن');

// recost بأثر رجعي بعد الاعتماد (جيلي كوت +300): المزامنة بترجّع رصيد المرحلة صفر وتوزّع الزيادة بنفس النسب
const { syncGelcoat } = await import('../server/lib/costing.js');
await run(`UPDATE cost_lines SET amount=amount+300 WHERE stage_id=? AND source_type='issue' AND cost_class='direct' AND cost_type='material'`, gel);
await syncGelcoat('2026-09');
near(await val(`SELECT COALESCE(SUM(amount),0) FROM cost_lines WHERE stage_id=? AND substr(date,1,7)='2026-09'`, gel), 0, 'بعد المزامنة رصيد جيلي كوت صفر');
near(await val(`SELECT COALESCE(SUM(amount),0) FROM cost_lines WHERE source_type='gelcoat_alloc' AND stage_id<>?`, gel), 2100, 'الأنصبة بقت 2100');
near(await val(`SELECT SUM(debit) FROM journal_lines jl JOIN journal_entries je ON je.id=jl.entry_id WHERE je.source_type='gelcoat_alloc'`), 2100, 'القيد اتحدّث 2100');
ok((await val(`SELECT COUNT(*) FROM journal_entries WHERE source_type='gelcoat_alloc'`)) === 1, 'قيد واحد بعد المزامنة');
await syncGelcoat('2026-09'); near(await val(`SELECT SUM(debit) FROM journal_lines jl JOIN journal_entries je ON je.id=jl.entry_id WHERE je.source_type='gelcoat_alloc'`), 2100, 'مزامنة تانية مفيش تغيير');
await run(`UPDATE cost_lines SET amount=amount-300 WHERE stage_id=? AND source_type='issue' AND cost_class='direct' AND cost_type='material'`, gel);
await syncGelcoat('2026-09');

await reopenPeriod('2026-09', 0, 'GRP');
ok((await val(`SELECT COUNT(*) FROM cost_lines WHERE source_type='gelcoat_alloc'`)) === 0, 'إعادة الفتح رجّعت التكلفة لمرحلتها');
ok((await val(`SELECT COUNT(*) FROM journal_entries WHERE source_type='gelcoat_alloc'`)) === 0, 'إعادة الفتح مسحت القيد');
near(await val(`SELECT SUM(amount) FROM cost_lines WHERE stage_id=?`, gel), 1800, 'جيلي كوت رجعت 1800');
console.log(`gelcoat: ${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
