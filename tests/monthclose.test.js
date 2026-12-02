// اعتماد الشهر بنقطة واحدة: الديالوج (نعم/لا) ← توزيع غير المباشر ← سعر المتر ← تكلفة كل مشروع، بمعاملة واحدة، وإعادة فتح كاملة
process.env.DATABASE_URL = ''; process.env.PGLITE_MEMORY = '1'; process.env.NO_LISTEN = '1';
const { all, get, val, run, insertRow, AppError, initSchema } = await import('../server/db.js');
await initSchema();
const { seedAll } = await import('../server/lib/seed.js');
await seedAll(); await (await import('../server/lib/core.js')).setSetting('allow_negative_cash', '1');
const { savePeriod, getSheet } = await import('../server/lib/costing.js');
const { getRun } = await import('../server/lib/phase3.js');
const { monthState, approveMonth, reopenMonth } = await import('../server/lib/monthclose.js');
const { setSetting } = await import('../server/lib/core.js');
const { saveDoc, voidDoc } = await import('../server/lib/docs.js');
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('  ✗ FAIL:', m); } };
const throws = async (fn, re, m) => { try { await fn(); ok(false, `${m} — expected error`); } catch (e) { ok(e instanceof AppError && re.test(e.message), `${m} — got: ${e.message}`); } };
const U = { id: 1, username: 'test' };
const bal = async (code) => Number(await val(`SELECT COALESCE(SUM(l.debit-l.credit),0) FROM journal_lines l JOIN accounts a ON a.id=l.account_id WHERE a.code=?`, code));
const st = Object.fromEntries((await all('SELECT id,name FROM stages')).map((s) => [s.name, s.id]));
const unit = await val('SELECT id FROM units LIMIT 1');
const cement = await insertRow('materials', { code: 'RM-M1', name: 'اسمنت ابيض 50 كجم', unit_id: unit }, ['code', 'name', 'unit_id']);
const CL = ['date', 'source_type', 'source_id', 'cost_type', 'cost_class', 'project_id', 'stage_id', 'material_id', 'category_id', 'qty', 'amount'];
const indCat = await val(`SELECT id FROM expense_categories WHERE cost_class='indirect' AND account_id IS NOT NULL LIMIT 1`);
const prj = await insertRow('projects', { code: 'PRJ-M1', name: 'مشروع الشهر' }, ['code', 'name']);
const line = (o) => insertRow('cost_lines', { source_id: 1, cost_class: 'direct', project_id: prj, ...o }, CL);
await line({ date: '2026-06-05', source_type: 'issue', cost_type: 'material', stage_id: st['الصب'], material_id: cement, qty: 100, amount: 10000 });
await line({ date: '2026-06-12', source_type: 'labor', cost_type: 'labor', stage_id: st['التشطيب'], qty: 1, amount: 2000 });
await line({ date: '2026-06-30', source_type: 'expense', cost_type: 'expense', cost_class: 'indirect', project_id: null, stage_id: null, category_id: indCat, qty: 1, amount: 6000 });
await setSetting('profit_pct', 10);
const itA = await insertRow('project_items', { code: 'IT-M1', name: 'بند', project_id: prj, unit_id: unit }, ['code', 'name', 'project_id', 'unit_id']);
await run('UPDATE project_items SET area_m2=2 WHERE id=?', itA);
const pl = await insertRow('production_logs', { no: 'PL-M1', date: '2026-06-10', project_id: prj, status: 'posted' }, ['no', 'date', 'project_id', 'status']);
await insertRow('production_log_lines', { log_id: pl, item_id: itA, qty: 50, area_m2: 2 }, ['log_id', 'item_id', 'qty', 'area_m2']);   // 100 م²

console.log('▶ الحالة قبل الاعتماد');
let s = await monthState('2026-06');
ok(s.state === 'open', 'الحالة: لم يُعتمد'); ok(s.kinds.length === 1 && s.kinds[0].kind === 'GRC', 'نوع GRC فقط (الباقي بيتخطّى)'); ok(s.projects.length === 1, 'مشروع واحد');
ok(s.problems.some((p) => /معدل الفرد/.test(p)), 'تنبيه: معدل الفرد لسه ما اتدخلش'); ok(s.alloc.needed && s.alloc.status !== 'approved', 'توزيع غير المباشر مطلوب');

console.log('▶ الديالوج');
await savePeriod({ month: '2026-06', kind: 'GRC', spread_rate: 1 }, U);
await throws(() => approveMonth('2026-06', U, { all_recorded: false }), /تسجيل جميع المنتجات/, 'إجابة «لا» ما بتعتمدش');
await throws(() => approveMonth('2026-06', U, {}), /تسجيل جميع المنتجات/, 'من غير إجابة ما بيعتمدش');
ok((await monthState('2026-06')).state === 'open', 'ولا خطوة اتنفّذت');

console.log('▶ الاعتماد بنقطة واحدة');
s = await approveMonth('2026-06', U, { all_recorded: true });
ok(s.state === 'closed', 'الحالة: معتمد ومقفول'); ok(s.alloc.status === 'approved', 'التوزيع اتعتمد'); ok(s.kinds.every((k) => k.status === 'approved'), 'سعر المتر اتعتمد'); ok(s.projects.every((p) => p.status === 'approved' && p.total > 0), 'تكلفة المشروع اتعتمدت');
ok(await bal('1222') > 0, 'دخل مخزن التام'); const tb = await get('SELECT SUM(debit) d, SUM(credit) c FROM journal_lines'); ok(Math.abs(Number(tb.d) - Number(tb.c)) < 0.001, 'القيود متوازنة');
await throws(() => approveMonth('2026-06', U, { all_recorded: true }), /معتمد بالفعل/, 'اعتماد تاني مرفوض');

console.log('▶ فروق الإنتاج (فرق الامتصاص)');
{
  const sh = await getSheet('2026-06', 0, 'GRC'); const run1 = await getRun('2026-06', prj);
  const absorbed = run1.items.reduce((t, i) => t + Number(i.pool || 0), 0); const expected = Math.round((Number(sh.pool_total) - absorbed) * 100) / 100;
  ok(Math.abs(await bal('5920') - expected) < 0.01, `رصيد فروق الإنتاج = تكلفة المرحلة − المتر المسجّل × السعر (${expected})`);
  const pv = await get(`SELECT COUNT(*) n, SUM(debit) d, SUM(credit) c FROM journal_lines l JOIN journal_entries e ON e.id=l.entry_id WHERE e.source_type='prodvar'`);
  ok(expected === 0 ? Number(pv.n) === 0 : Number(pv.n) > 0 && Math.abs(Number(pv.d) - Number(pv.c)) < 0.001, 'قيد الفروق متوازن (أو مفيش فرق فمفيش قيد)');
}

console.log('▶ قفل الشهر بعد الاعتماد');
await throws(() => saveDoc('production_log', { date: '2026-06-20', project_id: prj, lines: [{ item_id: itA, qty: 1 }] }, null, U), /مقفول/, 'منع تسجيل إنتاج في الشهر المعتمد');
await throws(() => saveDoc('production_log', { date: '2026-06-20', project_id: prj, lines: [{ item_id: itA, qty: 1 }] }, pl, U), /مقفول/, 'منع تعديل سجل إنتاج في الشهر المعتمد');
await throws(() => voidDoc('production_log', pl, U), /مقفول/, 'منع إلغاء سجل إنتاج في الشهر المعتمد');
const wh = await val('SELECT id FROM warehouses LIMIT 1');
await throws(() => saveDoc('stock_issue', { date: '2026-06-25', warehouse_id: wh, lines: [{ material_id: cement, qty: 1 }] }, null, U), /مقفول/, 'منع أذون الصرف في الشهر المعتمد');
await throws(() => saveDoc('goods_receipt', { date: '2026-06-25', warehouse_id: wh, lines: [{ material_id: cement, qty: 1, unit_price: 100 }] }, null, U), /مقفول/, 'منع الاستلام بتاريخ الشهر المعتمد');
const j = await saveDoc('production_log', { date: '2026-07-02', project_id: prj, lines: [{ item_id: itA, qty: 1 }] }, null, U); ok(!!j.id, 'الشهر اللي بعده مفتوح');
await voidDoc('production_log', j.id, U);

console.log('▶ إعادة الفتح');
s = await reopenMonth('2026-06');
ok(s.state === 'open', 'رجع مفتوح'); ok(Math.abs(await bal('1222')) < 0.001, 'مخزن التام رجع صفر'); ok(Math.abs(await bal('5920')) < 0.001, 'قيد فروق الإنتاج اتلغى'); ok(s.alloc.status !== 'approved' && s.kinds.every((k) => k.status !== 'approved') && s.projects.every((p) => p.status !== 'approved'), 'كل الخطوات اتلغت');
await throws(() => reopenMonth('2026-06'), /غير معتمد/, 'إعادة فتح شهر مفتوح مرفوضة');
const jj = await saveDoc('production_log', { date: '2026-06-21', project_id: prj, lines: [{ item_id: itA, qty: 1 }] }, null, U); ok(!!jj.id, 'بعد إعادة الفتح التسجيل بيرجع يشتغل');
await voidDoc('production_log', jj.id, U);
s = await approveMonth('2026-06', U, { all_recorded: true }); ok(s.state === 'closed', 'اعتماد تاني بعد إعادة الفتح');

console.log('▶ فشل خطوة = رجوع الكل');
await reopenMonth('2026-06');
await run(`UPDATE unit_cost_periods SET spread_rate=0 WHERE month='2026-06'`);
await throws(() => approveMonth('2026-06', U, { all_recorded: true }), /معدل|فرد/, 'بدون معدل فرد مرفوض');
s = await monthState('2026-06'); ok(s.state === 'open' && s.alloc.status !== 'approved', 'توزيع غير المباشر ما فضلش معتمد بعد فشل الخطوة اللي بعده');
await throws(() => monthState('2026-13'), /الشهر/, 'شهر غلط');

console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
