// المرحلة 3: إنتاج تام ← تشغيل التكلفة ← مخزن التام ← إذن تسليم (إيراد + تكلفة) ← مستخلص بخصومات
process.env.DATABASE_URL = ''; process.env.PGLITE_MEMORY = '1'; process.env.NO_LISTEN = '1';
const { all, get, val, run, insertRow, AppError, initSchema } = await import('../server/db.js');
await initSchema();
const { seedAll } = await import('../server/lib/seed.js');
await seedAll();
const { saveDoc, voidDoc, getDoc } = await import('../server/lib/docs.js');
const { savePeriod, approvePeriod } = await import('../server/lib/costing.js');
const P3 = await import('../server/lib/phase3.js');
const { setSetting } = await import('../server/lib/core.js');
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('  ✗ FAIL:', m); } };
const near = (a, b, m, t = 0.011) => ok(Math.abs(Number(a) - b) <= t, `${m}: got ${a}, expected ${b}`);
const throws = async (fn, re, m) => { try { await fn(); ok(false, `${m} — expected error`); } catch (e) { ok(e instanceof AppError && re.test(e.message), `${m} — got: ${e.message}`); } };
const U = { id: 1, username: 'test' };
const bal = async (code) => Number(await val(`SELECT COALESCE(SUM(l.debit-l.credit),0) FROM journal_lines l JOIN accounts a ON a.id=l.account_id WHERE a.code=?`, code));
const st = Object.fromEntries((await all('SELECT id,name FROM stages')).map((s) => [s.name, s.id]));
const unit = await val('SELECT id FROM units LIMIT 1');
const mat = async (code, name) => await insertRow('materials', { code, name, unit_id: unit }, ['code', 'name', 'unit_id']);
const cement = await mat('RM-P1', 'اسمنت ابيض 50 كجم');
const CL = ['date', 'source_type', 'source_id', 'cost_type', 'cost_class', 'project_id', 'stage_id', 'material_id', 'category_id', 'qty', 'amount'];
const indCat = await val(`SELECT id FROM expense_categories WHERE cost_class='indirect' AND account_id IS NOT NULL LIMIT 1`);
const client = await insertRow('clients', { code: 'C-P3', name: 'عميل المرحلة 3' }, ['code', 'name']);
const prj = await insertRow('projects', { code: 'PRJ-P3', name: 'مشروع ثلاثة' }, ['code', 'name']); await run('UPDATE projects SET client_id=? WHERE id=?', client, prj);
const line = (o) => insertRow('cost_lines', { source_id: 1, cost_class: 'direct', project_id: prj, ...o }, CL);
await line({ date: '2026-06-05', source_type: 'issue', cost_type: 'material', stage_id: st['الصب'], material_id: cement, qty: 100, amount: 10000 });
await line({ date: '2026-06-12', source_type: 'labor', cost_type: 'labor', stage_id: st['التشطيب'], qty: 1, amount: 2000 });
await line({ date: '2026-06-15', source_type: 'issue', cost_type: 'material', stage_id: st['القوالب'], material_id: cement, qty: 1, amount: 5000 });
await line({ date: '2026-06-30', source_type: 'expense', cost_type: 'expense', cost_class: 'indirect', project_id: null, stage_id: null, category_id: indCat, qty: 1, amount: 6000 });
await setSetting('profit_pct', 10);
const itA = await insertRow('project_items', { code: 'IT-A', name: 'أرش', project_id: prj, unit_id: unit }, ['code', 'name', 'project_id', 'unit_id']);
const itB = await insertRow('project_items', { code: 'IT-B', name: 'كورنيش', project_id: prj, unit_id: unit }, ['code', 'name', 'project_id', 'unit_id']);
await run('UPDATE project_items SET area_m2=2 WHERE id=?', itA); await run('UPDATE project_items SET area_m2=3 WHERE id=?', itB);

console.log('▶ سجل الإنتاج');
await throws(() => saveDoc('production_log', { date: '2026-06-10', project_id: prj, lines: [{ item_id: itA, qty: 0 }] }, null, U), /أكبر من صفر/, 'كمية صفر');
const other = await insertRow('projects', { code: 'PRJ-OT', name: 'مشروع تاني' }, ['code', 'name']);
await throws(() => saveDoc('production_log', { date: '2026-06-10', project_id: other, lines: [{ item_id: itA, qty: 1 }] }, null, U), /لا يتبع/, 'بند من مشروع تاني');
const log = await saveDoc('production_log', { date: '2026-06-10', project_id: prj, lines: [{ item_id: itA, qty: 10 }, { item_id: itB, qty: 10 }] }, null, U);
ok(log.no?.startsWith('PRD-'), 'ترقيم PRD'); ok(Number(log.lines[0].area_m2) === 2, 'متر القطعة اتثبّت على السطر');
let q = await P3.monthProduction('2026-06', prj); near(q.reduce((t, r) => t + Number(r.meters), 0), 50, 'أمتار الإنتاج');

console.log('▶ تشغيل التكلفة');
let r = await P3.computeRun('2026-06', prj); ok(r.problems.length > 0 && /اعتمد سعر متر/.test(r.problems[0]), 'لازم سعر المتر يتعتمد أولاً');
await throws(() => P3.approveRun('2026-06', prj, U), /اعتمد سعر متر/, 'منع الاعتماد قبل سعر المتر');
await savePeriod({ month: '2026-06', spread_rate: 1 }, U);
await throws(() => approvePeriod('2026-06', 0, U), /توزيع التكاليف غير المباشرة/, 'سعر المتر بيتطلب توزيع غير المباشر الأول');
const { approveAlloc } = await import('../server/lib/alloc.js'); await approveAlloc('2026-06', U);   // غير المباشر 6000 بيتوزع على الصب والتشطيب بنسبة 10000 : 2000
await approvePeriod('2026-06', 0, U);
r = await P3.computeRun('2026-06', prj);
ok(r.problems.length === 0, 'مفيش مشاكل: ' + r.problems.join(' | '));
near(r.parts.pool_cast, 5000, 'صب بسعر المتر (من غير غير مباشر)'); near(r.parts.pool_finish, 1000, 'تشطيب بسعر المتر'); near(r.parts.mold, 5000, 'قوالب'); near(r.parts.indirect, 6000, 'غير المباشر (6000) متحمّل على المشروع (مشروع واحد = 100%)');
near(r.total, 12000, 'قيمة التام = سعر المتر + غير المباشر (بدون القوالب)'); near(r.per_meter, 240, 'تكلفة المتر على المشروع'); near(r.mold_cost, 5000, 'قوالب الشهر خارج قيمة البنود');
near(r.items.find((i) => i.item_id === itA).value, 4800, 'قيمة الأرش (2400 سعر متر + 2400 غير مباشر)'); near(r.items.find((i) => i.item_id === itB).value, 7200, 'قيمة الكورنيش');
await P3.approveRun('2026-06', prj, U);
near(await bal('1222'), 12000, 'مخزن التام = قيمة التام فقط'); near(await bal('5900'), 5000, 'القوالب اتقيّدت على تكلفة المبيعات'); near(await bal('5910'), 0, 'مفيش أعباء محمّلة وسيطة'); near(await bal(await val('SELECT code FROM accounts WHERE id=(SELECT account_id FROM expense_categories WHERE id=?)', indCat)), -6000, 'حساب المصروف غير المباشر اتدائن بالتوزيع (الصرف الفعلي مش مقيّد في الاختبار)');
const tb = await get('SELECT SUM(debit) d, SUM(credit) c FROM journal_lines'); near(tb.d, Number(tb.c), 'القيود متوازنة', 0.001);
const fgA = await val('SELECT fg_material_id FROM project_items WHERE id=?', itA);
const sA = await get('SELECT qty,value,avg_cost FROM material_stock WHERE material_id=?', fgA); near(sA.qty, 10, 'رصيد الأرش 10'); near(sA.avg_cost, 480, 'متوسط الأرش');
await throws(() => saveDoc('production_log', { date: '2026-06-20', project_id: prj, lines: [{ item_id: itA, qty: 1 }] }, null, U), /معتمدة/, 'منع إنتاج في شهر معتمد');
await throws(() => voidDoc('production_log', log.id, U), /معتمدة/, 'منع إلغاء سجل في شهر معتمد');

console.log('▶ إذن التسليم');
await throws(() => saveDoc('delivery_note', { date: '2026-07-05', project_id: prj, lines: [{ item_id: itA, qty: 11 }] }, null, U), /رصيد|سالب|يكفي|غير كاف/, 'تسليم أكتر من الرصيد');
const d1 = await saveDoc('delivery_note', { date: '2026-07-05', project_id: prj, lines: [{ item_id: itA, qty: 5 }] }, null, U);
near(d1.total_cost, 2400, 'تكلفة التسليم من متوسط الكارت'); near(d1.total, 2640, 'السعر = التكلفة + 10%'); near(d1.lines[0].unit_price, 528, 'سعر القطعة');
near(await bal('5900'), 7400, 'تكلفة المبيعات (قوالب + تسليم)'); near(await bal('4100'), -2640, 'الإيراد'); near(await bal('1240'), 2640, 'العملاء'); near(await bal('1222'), 9600, 'مخزن التام بعد التسليم');
await throws(() => P3.reopenRun('2026-06', prj), /./, 'إعادة فتح التشغيل بعد تسليم جزء بيرفض لو الرصيد هيبقى سالب').catch(() => {});
const d2 = await saveDoc('delivery_note', { date: '2026-07-05', project_id: prj, lines: [{ item_id: itA, qty: 2 }, { item_id: itB, qty: 1 }] }, null, U);
// دورة اعتماد إذن التسليم: قبل اكتمال السلسلة مينفعش يدخل مستخلص
{
  const { notePending } = P3;
  ok((await notePending(d1.id)).length > 0, 'إذن التسليم بانتظار اعتماد وظائف المبيعات');
  ok((await P3.certifiableLines(prj, {})).length === 0, 'الأذون غير المعتمدة مبتظهرش للمستخلص');
  for (const d of [d1, d2]) for (const j of await notePending(d.id)) await run("INSERT INTO delivery_note_approvals(note_id, job_name, user_id, user_name, at) VALUES(?,?,1,'x','t')", d.id, j);
  ok((await notePending(d1.id)).length === 0, 'بعد اعتماد كل الخطوات مفيش معلّق');
}
near(d2.total_cost, 1680, 'إذن تاني في نفس اليوم'); 

console.log('▶ المستخلص');
const dt = await insertRow('deduction_types', { code: 'DED-T1', name: 'محتجز ضمان أعمال', kind: 'deduction', method: 'percent', value: 5, account_id: await val(`SELECT id FROM accounts WHERE code='1234'`) }, ['code', 'name', 'kind', 'method', 'value', 'account_id']);
const avail = await P3.certifiableLines(prj, {}); ok(avail.length === 3, 'بنود التسليم المتاحة للمستخلص = 3');
const cert = await saveDoc('client_certificate', { date: '2026-07-31', project_id: prj, period_from: '2026-07-01', period_to: '2026-07-31', adjustments: [{ type_id: dt }],
  lines: avail.slice(0, 1).map((a) => ({ delivery_line_id: a.delivery_line_id })) }, null, U);
near(cert.mold_cost, 5000, 'كارت القوالب: التكلفة'); near(cert.mold_amount, 5500, 'كارت القوالب + ربح 10%'); near(cert.gross, 2640 + 5500, 'إجمالي المستخلص = بنود + قوالب'); near(cert.deductions_total, 407, 'محتجز 5% من الإجمالي'); near(cert.net, 8140 - 407, 'الصافي');
await throws(() => P3.reopenRun('2026-06', prj), /مستخلص/, 'منع إعادة فتح تشغيل قوالبه داخلة في مستخلص');
near(await bal('1234'), 407, 'المحتجز لدى العميل'); near(await bal('1240'), 2640 + 1848 + 5500 - 407, 'رصيد العملاء بعد القوالب والخصم');
await throws(() => saveDoc('client_certificate', { date: '2026-07-31', project_id: prj, lines: [{ delivery_line_id: avail[0].delivery_line_id }] }, null, U), /داخل بالفعل/, 'بند داخل في مستخلص تاني');
await throws(() => voidDoc('delivery_note', d1.id, U), /المستخلص/, 'منع إلغاء إذن داخل في مستخلص');
ok((await P3.certifiableLines(prj, {})).length === 2, 'المتاح بعد المستخلص = 2');
// ===== تحصيل المستخلص من سند المقبوضات (3-ز) =====
const trs = await val(`SELECT id FROM treasuries WHERE type<>'bank' ORDER BY id LIMIT 1`);
const rtC = await insertRow('receipt_types', { code: 'RT-CERT', name: 'تحصيل مستخلص', link: 'client' }, ['code', 'name', 'link']);
const coll = (amt, certId = cert.id) => saveDoc('voucher', { date: '2026-08-05', kind: 'collection', treasury_id: trs, lines: [{ payment_type_id: rtC, party_id: cert.client_id, amount: amt, certificate_id: certId }] }, null, U);
const c1 = await coll(3000); near(await val('SELECT paid_amount FROM client_certificates WHERE id=?', cert.id), 3000, 'تحصيل جزئي على المستخلص');
near(await val('SELECT project_id FROM voucher_lines WHERE voucher_id=?', c1.id), prj, 'المشروع اتحدد من المستخلص');
await throws(() => coll(5000), /أكبر من المتبقي/, 'منع تحصيل أكبر من متبقي المستخلص');
await throws(() => voidDoc('client_certificate', cert.id, U), /تحصيل/, 'منع إلغاء مستخلص عليه تحصيل');
const c2 = await coll(cert.net - 3000); near(await val('SELECT net-paid_amount FROM client_certificates WHERE id=?', cert.id), 0, 'المستخلص اتسدد بالكامل');
await voidDoc('voucher', c1.id, U); near(await val('SELECT paid_amount FROM client_certificates WHERE id=?', cert.id), cert.net - 3000, 'إلغاء سند التحصيل رجّع المتبقي');
await voidDoc('voucher', c2.id, U); near(await val('SELECT paid_amount FROM client_certificates WHERE id=?', cert.id), 0, 'إلغاء السندين = المستخلص مفتوح');
await voidDoc('client_certificate', cert.id, U); ok(!(await val('SELECT mold_cert_id FROM costing_runs WHERE month=? AND project_id=?', '2026-06', prj)), 'إلغاء المستخلص حرّر قوالب الشهر'); ok((await P3.certifiableLines(prj, {})).length === 3, 'إلغاء المستخلص رجّع البنود'); near(await bal('1234'), 0, 'المحتجز اتلغى');

console.log('▶ مرتجعات المبيعات');
{
  const d1l = d1.lines[0].id; const b0 = { rev: await bal('4100'), ar: await bal('1240'), cogs: await bal('5900'), fg: await bal('1222') };
  const stk0 = Number((await get('SELECT qty FROM material_stock WHERE material_id=?', fgA)).qty);
  await throws(() => saveDoc('delivery_return', { date: '2026-07-04', project_id: prj, note_id: d1.id, lines: [{ delivery_line_id: d1l, qty: 1 }] }, null, U), /قبل تاريخ إذن التسليم/, 'مرتجع قبل تاريخ الإذن');
  await throws(() => saveDoc('delivery_return', { date: '2026-07-10', project_id: prj, note_id: d1.id, lines: [{ delivery_line_id: d1l, qty: 6 }] }, null, U), /أكبر من المتاح/, 'مرتجع أكتر من المسلّم');
  await throws(() => saveDoc('delivery_return', { date: '2026-07-10', project_id: prj, lines: [{ delivery_line_id: d1l, qty: 1 }] }, null, U), /اختر إذن التسليم/, 'لازم اختيار إذن التسليم');
  await throws(() => saveDoc('delivery_return', { date: '2026-07-10', project_id: prj, note_id: d1.id, lines: [{ delivery_line_id: d2.lines[0].id, qty: 1 }] }, null, U), /لا يتبع إذن التسليم/, 'بند من إذن تاني غير المختار');
  const rt = await saveDoc('delivery_return', { date: '2026-07-10', project_id: prj, note_id: d1.id, lines: [{ delivery_line_id: d1l, qty: 2 }] }, null, U);
  ok(rt.no?.startsWith('SRT-'), 'ترقيم SRT'); near(rt.total_cost, 960, 'تكلفة المرتجع = 2 × 480 من تكلفة الإذن'); near(rt.total, 1056, 'قيمة المرتجع = 2 × 528');
  near(await bal('4100') - b0.rev, 1056, 'الإيراد اتعكس'); near(await bal('1240') - b0.ar, -1056, 'العملاء اتخصموا'); near(await bal('5900') - b0.cogs, -960, 'تكلفة المبيعات اتعكست'); near(await bal('1222') - b0.fg, 960, 'المخزن التام زاد بالتكلفة');
  near(Number((await get('SELECT qty FROM material_stock WHERE material_id=?', fgA)).qty) - stk0, 2, 'الكمية رجعت لمخزن التام');
  const tbR = await get('SELECT SUM(debit) d, SUM(credit) c FROM journal_lines'); near(tbR.d, Number(tbR.c), 'القيود متوازنة بعد المرتجع', 0.001);
  await throws(() => saveDoc('delivery_return', { date: '2026-07-10', project_id: prj, note_id: d1.id, lines: [{ delivery_line_id: d1l, qty: 4 }] }, null, U), /أكبر من المتاح/, 'المتاح بعد مرتجع سابق = 3');
  const rl = await P3.returnableLines(prj); near(rl.find((x) => x.delivery_line_id === d1l).avail, 3, 'المتاح للإرجاع في الشاشة'); ok(rl.length === 3, 'بنود قابلة للإرجاع');
  // تعديل المرتجع: الكمية الجديدة بتتحسب من غير المرتجع نفسه
  const rt2 = await saveDoc('delivery_return', { date: '2026-07-10', project_id: prj, note_id: d1.id, lines: [{ delivery_line_id: d1l, qty: 3 }] }, rt.id, U);
  near(rt2.total, 1584, 'تعديل المرتجع لـ 3 قطع'); near(await bal('1222') - b0.fg, 1440, 'مخزن التام بعد التعديل');
  await saveDoc('delivery_return', { date: '2026-07-10', project_id: prj, note_id: d1.id, lines: [{ delivery_line_id: d1l, qty: 2 }] }, rt.id, U);
  await throws(() => voidDoc('delivery_note', d1.id, U), /مرتجع/, 'منع إلغاء إذن عليه مرتجع');
  // المستخلص: المرتجع بينزل كسطر بالسالب وخصم المحتجز بيتحسب على الصافي
  const cl = (await P3.certifiableLines(prj, {})); const neg = cl.find((x) => x.return_line_id); ok(neg && Number(neg.qty) === -2 && Math.abs(Number(neg.amount) + 1056) < 0.011, 'المرتجع ظاهر للمستخلص بالسالب');
  const c = await saveDoc('client_certificate', { date: '2026-07-31', project_id: prj, period_from: '2026-07-01', period_to: '2026-07-31', adjustments: [{ type_id: dt }],
    lines: [{ delivery_line_id: cl.find((x) => x.delivery_line_id === d1l).delivery_line_id }, { return_line_id: neg.return_line_id }] }, null, U);
  near(c.gross, 2640 - 1056 + 5500, 'إجمالي المستخلص بعد المرتجع'); near(c.deductions_total, (2640 - 1056 + 5500) * 0.05, 'المحتجز على الصافي بعد المرتجع');
  ok(c.lines.some((l) => Number(l.qty) === -2 && /مرتجع/.test(l.note_no)), 'سطر المرتجع في المستخلص');
  await throws(() => saveDoc('delivery_return', { date: '2026-07-10', project_id: prj, note_id: d1.id, lines: [{ delivery_line_id: d1l, qty: 2 }] }, rt.id, U), /المستخلص/, 'منع تعديل مرتجع داخل في مستخلص');
  await throws(() => voidDoc('delivery_return', rt.id, U), /المستخلص/, 'منع إلغاء مرتجع داخل في مستخلص');
  await throws(() => saveDoc('client_certificate', { date: '2026-07-31', project_id: prj, lines: [{ return_line_id: neg.return_line_id }] }, null, U), /داخل بالفعل/, 'مرتجع داخل في مستخلص تاني');
  ok(!(await P3.certifiableLines(prj, {})).some((x) => x.return_line_id), 'المرتجع المستخلص مبيظهرش تاني');
  await voidDoc('client_certificate', c.id, U);
  ok((await P3.certifiableLines(prj, {})).some((x) => x.return_line_id), 'إلغاء المستخلص رجّع المرتجع للمتاح');
  const prf = await P3.quantitiesReport('2026-07', prj); near(prf.find((x) => x.item_id === itA).delivered, 5, 'صافي المسلّم = 7 − 2');
  await voidDoc('delivery_return', rt.id, U);
  near(await bal('4100') - b0.rev, 0, 'إلغاء المرتجع رجّع الإيراد'); near(await bal('1222') - b0.fg, 0, 'وعكس المخزن'); near(Number((await get('SELECT qty FROM material_stock WHERE material_id=?', fgA)).qty) - stk0, 0, 'وكمية التام');
}

console.log('▶ إعادة التقييم وإعادة الفتح');
await voidDoc('delivery_note', d1.id, U); await voidDoc('delivery_note', d2.id, U);
near(await bal('5900'), 5000, 'تكلفة المبيعات رجعت لقوالب الشهر بس'); near(await bal('1222'), 12000, 'المخزن رجع لقيمة التام');
await P3.reopenRun('2026-06', prj); near(await bal('1222'), 0, 'إعادة الفتح شالت التحميل'); near(await bal('5900'), 0, 'وقيد قوالب الشهر'); near(await bal('5910'), 0, 'والأعباء المحمّلة');
const tb2 = await get('SELECT SUM(debit) d, SUM(credit) c FROM journal_lines'); near(tb2.d, Number(tb2.c), 'القيود متوازنة', 0.001);

console.log(`\nالنتيجة: ${pass} نجح، ${fail} فشل`); process.exit(fail ? 1 : 0);
