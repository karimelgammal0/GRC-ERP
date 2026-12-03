// اختبار سيناريو كامل على قاعدة مؤقتة: شراء → استلام → فواتير → صرف → تكلفة → عمالة → سندات → تقارير
import os from 'node:os'; import path from 'node:path'; import fs from 'node:fs';
process.env.DATABASE_URL = ''; // الاختبار دايماً على Postgres مضمّن في الذاكرة، مش على Supabase
process.env.PGLITE_MEMORY = '1'; process.env.NO_LISTEN = '1';
const { all, get, val, run, r2, AppError, initSchema, insertRow } = await import('../server/db.js');
await initSchema();
const { seedAll } = await import('../server/lib/seed.js');
const { saveDoc, voidDoc, restoreDoc } = await import('../server/lib/docs.js');
const { applyOpening, lockOpening } = await import('../server/lib/opening.js');
const { setSetting, acc, getSetting } = await import('../server/lib/core.js');

let pass = 0, fail = 0;
const ok = (c, msg) => { if (c) { pass++; } else { fail++; console.log('  ✗ FAIL:', msg); } };
const near = (a, b, msg, tol = 0.011) => ok(Math.abs(a - b) <= tol, `${msg}: got ${a}, expected ${b}`);
const reopenDoc = async (table, id) => run(`UPDATE ${table} SET reopened=1 WHERE id=?`, id);   // نفس أثر زرار «إعادة فتح» (المستند المعتمد مقفول للتعديل)
const throws = async (fn, re, msg) => { try { await fn(); ok(false, `${msg} — expected error`); } catch (e) { ok(e instanceof AppError && (!re || re.test(e.message)), `${msg} — got: ${e.message}`); } };
const section = (t) => console.log('\n▶', t);
const U = { id: 1, username: 'test' };

await seedAll(); await (await import('../server/lib/core.js')).setSetting('allow_negative_cash', '1');
const wh = await val(`SELECT id FROM warehouses LIMIT 1`);
const stage = Object.fromEntries((await all('SELECT id,code,name FROM stages ORDER BY seq')).map((s, i) => [['mold', 'cast', 'fin'][i], s.id]));
const mat = async (name) => await val('SELECT id FROM materials WHERE name=?', name);
const glBal = async (code) => await val(`SELECT COALESCE(SUM(jl.debit-jl.credit),0) FROM journal_lines jl JOIN accounts a ON a.id=jl.account_id WHERE a.code=?`, code);
const stockTotal = async () => await val('SELECT COALESCE(SUM(value),0) FROM material_stock');

section('1) الأرصدة الافتتاحية من الشيت');
const openSum = r2(await val('SELECT SUM(value) FROM opening_stock WHERE qty>0'));
const res = await applyOpening(U);
near(await stockTotal(), openSum, 'قيمة المخزون بعد الافتتاحي = مجموع الشيت');
near(await glBal('1221'), openSum, 'حساب المخزون في الأستاذ = قيمة المخزون');
near(await glBal('3400'), -openSum, 'مقابل الأرصدة الافتتاحية');
// تعديل الكمية الافتتاحية قبل القفل ثم إعادة التطبيق
const cement = await mat('اسمنت ابيض *50ك'); const before = await get('SELECT * FROM opening_stock WHERE material_id=?', cement);
await run('UPDATE opening_stock SET qty=120, value=12000 WHERE material_id=?', cement);
await applyOpening(U);
near((await get('SELECT qty,value,avg_cost FROM material_stock WHERE material_id=?', cement)).avg_cost, 100, 'متوسط الاسمنت بعد التعديل = 100');
near(await glBal('1221'), r2(openSum - before.value + 12000), 'الأستاذ اتحدّث بعد إعادة التطبيق');
await lockOpening(U);
await throws(async () => await applyOpening(U), /مقفلة/, 'لا يمكن تعديل الافتتاحي بعد القفل');
const openStockTotal = await stockTotal();

section('2) التكويد: مشروع + بند + موقع + مورد');
const sup = (await get(`SELECT id FROM suppliers LIMIT 1`)).id; const sup2 = (await get(`SELECT id FROM suppliers WHERE id<>? LIMIT 1`, sup)).id;
const prj = (await get(`SELECT id FROM projects LIMIT 1`)).id; const prj2 = (await get(`SELECT id FROM projects WHERE id<>? LIMIT 1`, prj)).id;
await run(`INSERT INTO project_items(code,name,project_id) VALUES('BND-T1','واجهة A',?),('BND-T2','واجهة B',?),('BND-T3','بند مشروع آخر',?)`, prj, prj, prj2);
const item1 = await val(`SELECT id FROM project_items WHERE code='BND-T1'`), item2 = await val(`SELECT id FROM project_items WHERE code='BND-T2'`), itemOther = await val(`SELECT id FROM project_items WHERE code='BND-T3'`);
await run(`INSERT INTO sites(code,name,project_id) VALUES('SITE-T1','موقع تجريبي',?)`, prj); const site = await val(`SELECT id FROM sites WHERE code='SITE-T1'`);
const treasury = (await get(`SELECT id FROM treasuries LIMIT 1`)).id; const cust = (await get(`SELECT id FROM custodians LIMIT 1`)).id;
// صنف جديدة صفر الرصيد لاختبار المتوسط المرجح بدقة
await run(`INSERT INTO materials(code,name,unit_id) VALUES('RM-T1','صنف اختبار',(SELECT id FROM units LIMIT 1))`); const T1 = await mat('صنف اختبار');

section('3) طلب شراء → أمر توريد → استلام جزئي → فاتورة مطابقة');
const pr = await saveDoc('purchase_request', { date: '2026-11-02', requested_by: 'المخزن', lines: [{ material_id: T1, qty: 100 }] }, null, U);
for (const j of await (await import('../server/lib/docs.js')).requestSteps()) await run("INSERT INTO purchase_request_approvals(request_id, job_name, user_id, user_name, at) VALUES(?,?,1,'x','t')", pr.id, j);   // اعتماد كل خطوات السلسلة
const po = await saveDoc('purchase_order', { date: '2026-11-02', supplier_id: sup, request_id: pr.id, payment_type: 'credit', lines: [{ material_id: T1, qty: 100, unit_price: 10, request_line_id: pr.lines[0].id }] }, null, U);
ok((await get('SELECT status FROM purchase_requests WHERE id=?', pr.id)).status === 'ordered', 'حالة الطلب بقت «تم الأمر»');
await throws(async () => await saveDoc('purchase_order', { date: '2026-11-02', supplier_id: sup, request_id: pr.id, lines: [{ material_id: T1, qty: 5, unit_price: 10, request_line_id: pr.lines[0].id }] }, null, U), /المتبقي/, 'أمر توريد زيادة عن الطلب');
const grn1 = await saveDoc('goods_receipt', { date: '2026-11-03', supplier_id: sup, warehouse_id: wh, order_id: po.id, lines: [{ material_id: T1, qty: 40, order_line_id: po.lines[0].id }] }, null, U);
near(grn1.lines[0].unit_price, 10, 'سعر الاستلام اتسحب من الأمر');
ok((await get('SELECT status FROM purchase_orders WHERE id=?', po.id)).status === 'partial', 'الأمر «استلام جزئي»');
near((await get('SELECT qty,avg_cost FROM material_stock WHERE material_id=?', T1)).qty, 40, 'رصيد الصنف 40');
ok(!(await get(`SELECT 1 FROM accounts WHERE code='2140'`)) && !(await get(`SELECT 1 FROM settings WHERE key='acc_grni'`)), 'مفيش حساب/ربط للاستلامات غير المفوترة');
near(await glBal('2110'), -400, 'الاستلام 400 دائن على الموردين');
await throws(async () => await saveDoc('goods_receipt', { date: '2026-11-03', supplier_id: sup, warehouse_id: wh, order_id: po.id, lines: [{ material_id: T1, qty: 61, order_line_id: po.lines[0].id }] }, null, U), /المتبقي/, 'استلام زيادة عن الأمر');
// لا يوجد ربط بين الفاتورة والاستلام: أي فاتورة بتتسجّل مباشرة (والمنطق القديم متاح بس كرفض)
await throws(async () => await saveDoc('purchase_invoice', { date: '2026-11-04', supplier_id: sup, warehouse_id: wh, payment_type: 'credit', lines: [{ material_id: T1, qty: 40, unit_price: 11, grn_line_id: grn1.lines[0].id }] }, null, U), /منطق قديم/, 'مفيش مطابقة فاتورة بإذن استلام');
const t0 = await glBal('1211'); const ap0 = await glBal('2110');
const grnC = await saveDoc('goods_receipt', { date: '2026-11-04', supplier_id: sup, warehouse_id: wh, payment_type: 'cash', treasury_id: treasury, lines: [{ material_id: T1, qty: 1, unit_price: 10 }] }, null, U);
near(await glBal('2110'), ap0, 'استلام نقدي: صافي أثره على الموردين صفر'); near(await glBal('1211'), t0 - 10, 'الخزينة اتخصم منها 10');
await throws(async () => await saveDoc('goods_receipt', { date: '2026-11-04', supplier_id: sup, warehouse_id: wh, payment_type: 'cash', lines: [{ material_id: T1, qty: 1, unit_price: 10 }] }, null, U), /مصدر الدفع/, 'استلام نقدي بدون مصدر');
await voidDoc('goods_receipt', grnC.id, U);

section('4) فاتورة مباشرة آجلة + نقدية من الخزينة + نقدية من عهدة (متوسط مرجح)');
const invB = await saveDoc('purchase_invoice', { date: '2026-11-05', supplier_id: sup, warehouse_id: wh, payment_type: 'credit', lines: [{ material_id: T1, qty: 60, unit_price: 15 }] }, null, U);
// 40 × 12 = 480 + 60 × 15 = 900 → 1300 / 100 = 13
near((await get('SELECT qty,avg_cost,value FROM material_stock WHERE material_id=?', T1)).avg_cost, 13, 'المتوسط المرجح 13');
const invC = await saveDoc('purchase_invoice', { date: '2026-11-05', supplier_id: sup2, warehouse_id: wh, payment_type: 'cash', treasury_id: treasury, lines: [{ material_id: T1, qty: 100, unit_price: 20 }] }, null, U);
// (1300 + 2000) / 200 = 16.5
near((await get('SELECT avg_cost FROM material_stock WHERE material_id=?', T1)).avg_cost, 16.5, 'المتوسط بعد النقدي 16.5');
near(await glBal('1211'), -2000, 'الخزينة نقصت 2000');
const invD = await saveDoc('purchase_invoice', { date: '2026-11-05', supplier_id: sup2, warehouse_id: wh, payment_type: 'cash', custodian_id: cust, lines: [{ material_id: T1, qty: 10, unit_price: 17 }] }, null, U);
near(await glBal('1213'), -170, 'العهدة نقصت 170');
await throws(async () => await saveDoc('purchase_invoice', { date: '2026-11-05', supplier_id: sup2, warehouse_id: wh, payment_type: 'cash', lines: [{ material_id: T1, qty: 1, unit_price: 1 }] }, null, U), /مصدر دفع/, 'الشراء النقدي بدون مصدر');
// الآن: 210 وحدة، قيمة 3300+170 = 3470 → متوسط 16.5238
const st0 = await get('SELECT qty,value,avg_cost FROM material_stock WHERE material_id=?', T1);
near(st0.qty, 210, 'رصيد 210'); near(st0.value, 3470, 'قيمة 3470');

section('5) الصرف على مشروع + بند + مرحلة');
await throws(async () => await saveDoc('stock_issue', { date: '2026-11-06', kind: 'production', warehouse_id: wh, project_id: prj, lines: [{ material_id: T1, item_id: item1, qty: 1 }] }, null, U), /حدد المرحلة/, 'الصرف بدون مرحلة');
await throws(async () => await saveDoc('stock_issue', { date: '2026-11-06', kind: 'production', warehouse_id: wh, project_id: prj, lines: [{ material_id: T1, qty: 1 }] }, null, U), /حدد البند/, 'سطر الصرف بدون بند');
await throws(async () => await saveDoc('stock_issue', { date: '2026-11-06', kind: 'production', warehouse_id: wh, project_id: prj, lines: [{ material_id: T1, item_id: itemOther, stage_id: stage.cast, qty: 1 }] }, null, U), /لا يتبع المشروع/, 'بند من مشروع آخر');
await throws(async () => await saveDoc('stock_issue', { date: '2026-11-06', kind: 'production', warehouse_id: wh, project_id: prj, lines: [{ material_id: T1, item_id: item1, stage_id: stage.cast, qty: 999 }] }, null, U), /لا يكفي/, 'صرف أكبر من الرصيد');
const iss1 = await saveDoc('stock_issue', { date: '2026-11-06', kind: 'production', warehouse_id: wh, project_id: prj, lines: [{ material_id: T1, item_id: item1, stage_id: stage.cast, qty: 50 }] }, null, U);
near(iss1.lines[0].unit_cost, 16.5238, 'تكلفة الصرف = المتوسط', 0.001); near(iss1.lines[0].total, r2(50 * 3470 / 210), 'قيمة الصرف');
const iss2 = await saveDoc('stock_issue', { date: '2026-11-07', kind: 'production', warehouse_id: wh, project_id: prj, lines: [{ material_id: T1, item_id: item2, stage_id: stage.mold, qty: 20 }] }, null, U);
const issM = await saveDoc('stock_issue', { date: '2026-11-07', kind: 'production', warehouse_id: wh, project_id: prj, lines: [{ material_id: T1, item_id: item1, stage_id: stage.cast, qty: 3 }, { material_id: T1, item_id: item2, stage_id: stage.cast, qty: 2 }] }, null, U);
near(await val(`SELECT COALESCE(SUM(amount),0) FROM cost_lines WHERE source_type='issue' AND source_id=${issM.id} AND item_id=${item1}`), issM.lines[0].total, 'إذن واحد: تكلفة البند الأول');
near(await val(`SELECT COALESCE(SUM(amount),0) FROM cost_lines WHERE source_type='issue' AND source_id=${issM.id} AND item_id=${item2}`), issM.lines[1].total, 'إذن واحد: تكلفة البند الثاني');
await throws(async () => await saveDoc('stock_issue', { date: '2026-11-07', kind: 'production', warehouse_id: wh, project_id: prj, lines: [{ material_id: T1, item_id: item1, stage_id: stage.cast, qty: 1 }, { material_id: T1, item_id: item1, stage_id: stage.cast, qty: 1 }] }, null, U), /مكرر/, 'نفس الصنف على نفس البند');
await voidDoc('stock_issue', issM.id, U);
{ const stk0 = (await get('SELECT qty FROM material_stock WHERE material_id=?', T1)).qty, g0 = await glBal('1224');
  const rs = await restoreDoc('stock_issue', issM.id, U); ok(rs.status === 'posted', 'استرجاع إذن ملغي');
  ok((await get('SELECT qty FROM material_stock WHERE material_id=?', T1)).qty < stk0, 'الاسترجاع رجّع خصم المخزون'); ok(await glBal('1224') !== g0, 'الاسترجاع رجّع القيد');
  await throws(() => restoreDoc('stock_issue', issM.id, U), /غير ملغي/, 'مينفعش استرجاع إذن مش ملغي');
  await voidDoc('stock_issue', issM.id, U); near((await get('SELECT qty FROM material_stock WHERE material_id=?', T1)).qty, stk0, 'إلغاء تاني رجّع المخزون'); near(await glBal('1224'), g0, 'والقيد'); }
const iss3 = await saveDoc('stock_issue', { date: '2026-11-07', kind: 'site', warehouse_id: wh, project_id: prj, site_id: site, lines: [{ material_id: T1, qty: 10 }] }, null, U);
// التحويل لموقع: الموقع مطلوب بس لو المشروع متكود له مواقع
await run(`INSERT INTO sites(code,name,project_id) VALUES('SITE-T2','موقع مشروع تاني',?)`, prj2); const site2 = await val(`SELECT id FROM sites WHERE code='SITE-T2'`);
await throws(async () => await saveDoc('stock_issue', { date: '2026-11-07', kind: 'site', warehouse_id: wh, project_id: prj, lines: [{ material_id: T1, qty: 1 }] }, null, U), /اختر الموقع/, 'مشروع له مواقع من غير اختيار موقع');
await throws(async () => await saveDoc('stock_issue', { date: '2026-11-07', kind: 'site', warehouse_id: wh, project_id: prj, site_id: site2, lines: [{ material_id: T1, qty: 1 }] }, null, U), /لا يتبع المشروع/, 'موقع تابع لمشروع تاني');
await throws(async () => await saveDoc('stock_issue', { date: '2026-11-07', kind: 'site', warehouse_id: wh, lines: [{ material_id: T1, qty: 1 }] }, null, U), /المشروع/, 'تحويل لموقع من غير مشروع');
const prj3 = (await get(`SELECT id FROM projects WHERE id NOT IN (?,?) AND NOT EXISTS (SELECT 1 FROM sites WHERE project_id=projects.id) LIMIT 1`, prj, prj2))?.id;
if (prj3) {
  const nosite = await saveDoc('stock_issue', { date: '2026-11-07', kind: 'site', warehouse_id: wh, project_id: prj3, site_id: site, lines: [{ material_id: T1, qty: 1 }] }, null, U);
  ok(!(await val('SELECT site_id FROM stock_issues WHERE id=?', nosite.id)), 'مشروع من غير مواقع: الموقع بيتساب فاضي');
  await voidDoc('stock_issue', nosite.id, U);
} else ok(false, 'لازم يكون فيه مشروع تالت في البيانات الأساسية');
// ---- تحويل وارد من موقع: بتكلفة يدوية أو بمتوسط المخزن، وأثره عكس التحويل الصادر (يخصم من تحويلات المشروع) ----
{
  const s0 = await get('SELECT qty,value,avg_cost FROM material_stock WHERE material_id=? AND warehouse_id=?', T1, wh);
  const tin = await saveDoc('stock_issue', { date: '2026-11-08', kind: 'site_in', warehouse_id: wh, project_id: prj, site_id: site, lines: [{ material_id: T1, qty: 5, in_cost: 20 }] }, null, U);
  ok(/^TIN-/.test(tin.no), 'ترقيم التحويل الوارد TIN-');
  const s1 = await get('SELECT qty,value FROM material_stock WHERE material_id=? AND warehouse_id=?', T1, wh);
  near(s1.qty - s0.qty, 5, 'الوارد بيزوّد الرصيد'); near(s1.value - s0.value, 100, 'الوارد بالتكلفة اليدوية 5×20');
  near(await val(`SELECT COALESCE(SUM(amount),0) FROM cost_lines WHERE source_type='issue' AND source_id=${tin.id} AND cost_class='transfer' AND project_id=${prj}`), -100, 'الوارد بيخصم من تحويلات المشروع المصدر');
  ok(!(await val(`SELECT COUNT(*) FROM cost_lines WHERE source_type='issue' AND source_id=${tin.id} AND cost_class<>'transfer'`)), 'الوارد مش بيدخل تكلفة الإنتاج');
  const tin2 = await saveDoc('stock_issue', { date: '2026-11-08', kind: 'site_in', warehouse_id: wh, project_id: prj, site_id: site, lines: [{ material_id: T1, qty: 3 }] }, null, U);
  near(r2(await val('SELECT total FROM stock_issue_lines WHERE issue_id=?', tin2.id)), r2(3 * s1.value / s1.qty), 'بدون تكلفة يدوية: متوسط تكلفة الصنف في المخزن', 0.05);
  await throws(async () => await saveDoc('stock_issue', { date: '2026-11-08', kind: 'site_in', warehouse_id: wh, lines: [{ material_id: T1, qty: 1 }] }, null, U), /المشروع/, 'تحويل وارد من غير مشروع');
  await throws(async () => await saveDoc('stock_issue', { date: '2026-11-08', kind: 'site_in', warehouse_id: wh, project_id: prj, site_id: site, lines: [{ material_id: T1, qty: 1, in_cost: -3 }] }, null, U), /تكلفة الوحدة/, 'تكلفة وحدة سالبة');
  await voidDoc('stock_issue', tin2.id, U); await voidDoc('stock_issue', tin.id, U);
  const s2 = await get('SELECT qty,value FROM material_stock WHERE material_id=? AND warehouse_id=?', T1, wh);
  near(s2.qty - s0.qty, 0, 'إلغاء الوارد بيرجع الرصيد'); near(s2.value - s0.value, 0, 'إلغاء الوارد بيرجع القيمة');
}
const iss4 = await saveDoc('stock_issue', { date: '2026-11-07', kind: 'overhead', warehouse_id: wh, lines: [{ material_id: T1, stage_id: stage.cast, qty: 5 }] }, null, U);
await throws(async () => await saveDoc('stock_issue', { date: '2026-11-07', kind: 'overhead', warehouse_id: wh, lines: [{ material_id: T1, qty: 1 }] }, null, U), /حدد المرحلة/, 'صرف تشغيل غير مباشر من غير مرحلة مرفوض');
const avgNow = r2(3470 / 210);
near((await get('SELECT avg_cost FROM material_stock WHERE material_id=?', T1)).avg_cost, 16.5238, 'الصرف لا يغيّر المتوسط', 0.001);
near((await get('SELECT qty FROM material_stock WHERE material_id=?', T1)).qty, 125, 'الرصيد بعد الصرف 125');
// ربط التكلفة بالأستاذ
const cl = async (w) => await val(`SELECT COALESCE(SUM(amount),0) FROM cost_lines WHERE ${w}`);
near(await cl(`project_id=${prj} AND stage_id=${stage.cast} AND item_id=${item1}`), iss1.lines[0].total, 'تكلفة المشروع/البند/مرحلة الصب');
near(await glBal('1224'), iss1.lines[0].total, 'حساب إنتاج تحت التشغيل — الصب (الصرف الإنتاجي بس)'); near(await glBal('5120'), iss4.lines[0].total, 'المواد غير المباشرة على مواد مخزنية لحد التوزيع الشهري');
near(await glBal('1223'), iss2.lines[0].total, 'حساب القوالب');
near(await glBal('5200'), iss3.lines[0].total, 'أصناف محولة للمواقع'); near(await glBal('5300'), 0, 'المواد غير المباشرة راحت إنتاج تحت التشغيل مش 5300');
near(await cl(`cost_class='indirect'`), iss4.lines[0].total, 'تكلفة غير مباشرة بدون مشروع');

section('6) حركة بأثر رجعي → إعادة تقييم الصرف');
// استلام بتاريخ قبل الصرف بسعر مرتفع (تغيّر المتوسط وقت الصرف)
await saveDoc('purchase_invoice', { date: '2026-11-05', supplier_id: sup, warehouse_id: wh, payment_type: 'credit', lines: [{ material_id: T1, qty: 10, unit_price: 100 }] }, null, U);
const iss1b = await get('SELECT * FROM stock_issue_lines WHERE issue_id=?', iss1.id);
ok(iss1b.unit_cost > 20, `تكلفة الصرف القديم اتحدثت (${iss1b.unit_cost})`);
near(await cl(`project_id=${prj} AND stage_id=${stage.cast}`), iss1b.total, 'التكلفة في التقرير اتحدثت');
near(await glBal('1224'), await cl(`stage_id=${stage.cast} AND source_type='issue' AND cost_class<>'indirect'`), 'القيد اتحدّث'); near(await glBal('5120'), await cl(`cost_class='indirect'`), 'مواد غير مباشرة لسه على مواد مخزنية بعد التحديث');
// الاتساق: قيمة المخزون = حساب 1201 دائماً
near(await stockTotal(), await glBal('1221'), 'قيمة المخزون = الأستاذ بعد إعادة التقييم');
// إلغاء الفاتورة بأثر رجعي يرجع الأرقام
const lastInv = (await get(`SELECT id FROM purchase_invoices ORDER BY id DESC LIMIT 1`)).id; await voidDoc('purchase_invoice', lastInv, U);
near((await get('SELECT unit_cost FROM stock_issue_lines WHERE issue_id=?', iss1.id)).unit_cost, 16.5238, 'رجعت التكلفة بعد الإلغاء', 0.001);
near(await stockTotal(), await glBal('1221'), 'الاتساق بعد الإلغاء');

section('7) مرتجع صرف / إلغاء / حماية');
const ret = await saveDoc('stock_issue', { date: '2026-11-08', kind: 'return', ref_issue_id: iss2.id, lines: [{ ref_line_id: iss2.lines[0].id, qty: 5 }] }, null, U);
near(ret.lines[0].unit_cost, iss2.lines[0].unit_cost, 'المرتجع بنفس تكلفة الصرف الأصلي', 0.001);
near(await cl(`project_id=${prj} AND stage_id=${stage.mold}`), r2(iss2.lines[0].total * 15 / 20), 'تكلفة المرحلة نقصت بالمرتجع');
await throws(async () => await saveDoc('stock_issue', { date: '2026-11-08', kind: 'return', ref_issue_id: iss2.id, lines: [{ ref_line_id: iss2.lines[0].id, qty: 16 }] }, null, U), /المتاح إرجاعه/, 'مرتجع أكبر من المصروف');
await throws(async () => await voidDoc('stock_issue', iss2.id, U), /مرتجع/, 'إلغاء صرف عليه مرتجع');
await voidDoc('stock_issue', ret.id, U);
await voidDoc('stock_issue', iss2.id, U);
near(await cl(`stage_id=${stage.mold}`), 0, 'تكلفة القوالب صفر بعد الإلغاء');
// تعديل إذن صرف (كمية)
await throws(async () => await saveDoc('stock_issue', { date: '2026-11-06', kind: 'production', warehouse_id: wh, project_id: prj, lines: [{ material_id: T1, item_id: item1, stage_id: stage.cast, qty: 30 }] }, iss1.id, U), /مقفول/, 'الإذن المعتمد مقفول للتعديل');
await run('UPDATE stock_issues SET reopened=1 WHERE id=?', iss1.id);   // إعادة فتح بصلاحية
const iss1e = await saveDoc('stock_issue', { date: '2026-11-06', kind: 'production', warehouse_id: wh, project_id: prj, lines: [{ material_id: T1, item_id: item1, stage_id: stage.cast, qty: 30 }] }, iss1.id, U);
near(iss1e.lines[0].qty, 30, 'تعديل الكمية'); ok(!(await get('SELECT reopened FROM stock_issues WHERE id=?', iss1.id)).reopened, 'الإذن اتقفل تاني بعد التعديل'); near((await get('SELECT qty FROM material_stock WHERE material_id=?', T1)).qty, 165, 'الرصيد بعد التعديل (إلغاء 20 + تخفيض 20)');
near(await stockTotal(), await glBal('1221'), 'الاتساق بعد التعديل');

section('8) الجرد والتسوية');
const adj = await saveDoc('stock_adjustment', { date: '2026-11-09', warehouse_id: wh, lines: [{ material_id: T1, counted_qty: 140 }] }, null, U);
near(adj.lines[0].diff_qty, -25, 'عجز 25'); ok(adj.lines[0].value < 0, 'قيمة العجز سالبة');
near(await glBal('5300'), -adj.lines[0].value, 'عجز الجرد في الأستاذ (مواد غير مباشرة)'); near(await cl("source_type='adjustment'"), -adj.lines[0].value, 'عجز الجرد في التكلفة'); near(await stockTotal(), await glBal('1221'), 'الاتساق بعد الجرد');

section('9) سداد الموردين وكشف الحساب');
const openInv = invB.id;
const pay = await saveDoc('voucher', { date: '2026-11-10', kind: 'supplier_payment', supplier_id: sup, treasury_id: treasury, amount: 900, allocations: [{ invoice_id: openInv, amount: 900 }] }, null, U);
near((await get('SELECT total FROM purchase_invoices WHERE id=?', openInv)).total - 900, 0, 'فاتورة B اتسددت بالكامل');
await throws(async () => await voidDoc('purchase_invoice', openInv, U), /سداد/, 'إلغاء فاتورة مسددة');
await throws(async () => await saveDoc('voucher', { date: '2026-11-10', kind: 'supplier_payment', supplier_id: sup, treasury_id: treasury, amount: 5000, allocations: [{ invoice_id: openInv, amount: 5000 }] }, null, U), /المتبقي/, 'سداد أكبر من المتبقي');
const { reportRouter } = await import('../server/routes/reports.js');
const stmt = await all(`SELECT jl.debit, jl.credit FROM journal_lines jl WHERE jl.account_id=? AND jl.supplier_id=?`, await acc('acc_ap'), sup);
const supBal = r2(stmt.reduce((s, x) => s + x.credit - x.debit, 0));
near(supBal, r2(400 + 900 - 900), 'رصيد المورد = استلام + فواتير − سداد');
await voidDoc('voucher', pay.id, U);
near(r2((await all(`SELECT jl.debit, jl.credit FROM journal_lines jl WHERE jl.account_id=? AND jl.supplier_id=?`, await acc('acc_ap'), sup)).reduce((s, x) => s + x.credit - x.debit, 0)), 1300, 'إلغاء السند رجّع الرصيد');

section('10) العمالة والمرتبات والمصروفات والعهد');
const eDaily = saveDoc && await get(`SELECT 1`) && (async () => { await run(`INSERT INTO employees(code,name,emp_type,daily_rate,cost_class,default_stage_id) VALUES('EMP-T1','عامل صب','daily',200,'direct',?),('EMP-T2','سائق','daily',150,'indirect',NULL),('EMP-T3','مهندس','monthly',0,'direct',?),('EMP-T4','محاسب','monthly',0,'admin',NULL)`, stage.cast, stage.mold); await run(`UPDATE employees SET monthly_salary=6000 WHERE code='EMP-T3'`); await run(`UPDATE employees SET monthly_salary=5000 WHERE code='EMP-T4'`); return true; })();
const E = async (c) => await val('SELECT id FROM employees WHERE code=?', c);
await throws(async () => await saveDoc('labor_sheet', { date: '2026-11-10', period_from: '2026-11-10', period_to: '2026-11-10', lines: [{ employee_id: await E('EMP-T1'), days: 1 }] }, null, U), /مرحلة/, 'عمالة مباشرة بدون مرحلة');
const sheet = await saveDoc('labor_sheet', { date: '2026-11-10', period_from: '2026-11-10', period_to: '2026-11-10', lines: [
  { employee_id: await E('EMP-T1'), days: 1, project_id: prj, item_id: item1, stage_id: stage.cast },
  { employee_id: await E('EMP-T1'), days: 0.5, project_id: prj, item_id: item2, stage_id: stage.cast },
  { employee_id: await E('EMP-T2'), days: 1 }] }, null, U);
near(sheet.total, 200 + 100 + 150, 'إجمالي اليومية (أجر واحد للعامل على كل أسطره)');
near(await cl(`cost_type='labor' AND stage_id=${stage.cast}`), 300, 'عمالة مرحلة الصب'); near(await glBal('5110'), 150, 'أجور غير مباشرة (المباشرة بتتصفّر عبر 5110)');
near(await glBal('2130'), -450, 'أجور مستحقة');
const sheet2 = await saveDoc('labor_sheet', { date: '2026-11-20', period_from: '2026-11-07', period_to: '2026-11-20', lines: [{ employee_id: await E('EMP-T2'), days: 2, ot_days: 1, rate: 100, other_additions: 50, other_deductions: 20, advance: 30 }] }, null, U);
near(sheet2.total, 300, 'صافي المنصرف = أساسي + سهرات + إضافات − خصومات − سلفة');
if (!/^2026\/\d\d$/.test(sheet2.period_name)) throw new Error('صيغة اسم المدة غلط: ' + sheet2.period_name);
// سلفة لعامل مالوش خصم في كشف (إلغاء السلفة المخصومة ممنوع — موجود في tests/integrity.test.js)
const adv = await saveDoc('labor_advance', { date: '2026-11-12', treasury_id: treasury, lines: [{ employee_id: await E('EMP-T1'), amount: 40 }] }, null, U);
near(adv.total, 40, 'إجمالي سلف العمال');
await throws(async () => await saveDoc('labor_advance', { date: '2026-11-12', lines: [{ employee_id: await E('EMP-T2'), amount: 40 }] }, null, U), /مصدر الدفع/, 'سلفة بدون مصدر');
await throws(async () => await saveDoc('labor_advance', { date: '2026-11-12', treasury_id: treasury, lines: [{ employee_id: await E('EMP-T3'), amount: 40 }] }, null, U), /مش عامل يومية/, 'سلفة لشهري');
near(await val(`SELECT SUM(l.amount) FROM labor_advance_lines l JOIN labor_advances a ON a.id=l.advance_id WHERE a.status='posted' AND a.date BETWEEN '2026-11-07' AND '2026-11-20'`), 40, 'سلف المدة');
await voidDoc('labor_advance', adv.id, U);
const pr1 = await saveDoc('payroll', { month: '2026-11', date: '2026-11-30', lines: [
  { employee_id: await E('EMP-T3'), base: 6000, additions_days: 2.5, deductions_days: 0.5, allocations: [{ project_id: prj, item_id: item1, stage_id: stage.mold, percent: 60 }, { project_id: prj, item_id: item2, stage_id: stage.cast, percent: 40 }] },
  { employee_id: await E('EMP-T4'), base: 5000 }] }, null, U);
near(pr1.gross, 11500, 'إجمالي المرتبات'); near(pr1.net, 11400, 'الصافي');
near(await cl(`cost_type='labor' AND item_id=${item1} AND stage_id=${stage.mold}`), 3900, 'توزيع 60% من 6500'); near(await glBal('6100'), 5000, 'مرتبات إدارية');
await throws(async () => await saveDoc('payroll', { month: '2026-11', date: '2026-11-30', lines: [{ employee_id: await E('EMP-T4'), base: 5000 }] }, null, U), /نفس الشهر/, 'راتب مكرر لنفس الشهر');
const wp = await saveDoc('voucher', { date: '2026-11-11', kind: 'wage_payment', treasury_id: treasury, amount: 450, wage_links: [{ sheet_id: sheet.id, amount: 450 }] }, null, U);
near((await get('SELECT paid_amount FROM labor_sheets WHERE id=?', sheet.id)).paid_amount, 450, 'الكشف اتسدد');
await throws(async () => await voidDoc('labor_sheet', sheet.id, U), /صرف أجور/, 'إلغاء كشف مسدد');
const ex = await saveDoc('voucher', { date: '2026-11-11', kind: 'expense', category_id: await val(`SELECT id FROM expense_categories WHERE cost_class='direct'`), custodian_id: cust, amount: 300, project_id: prj, item_id: item1, stage_id: stage.cast, description: 'نقل قوالب' }, null, U);
near(await cl(`cost_type='expense' AND stage_id=${stage.cast}`), 300, 'مصروف مباشر على مرحلة'); near(await glBal('1213'), -170 - 300, 'العهدة نقصت بالمصروف');
const ci = await saveDoc('voucher', { date: '2026-11-12', kind: 'custody_issue', treasury_id: treasury, custodian_id: cust, amount: 1000 }, null, U);
near(await glBal('1213'), 530, 'صرف عهدة 1000');
const adminEx = await saveDoc('voucher', { date: '2026-11-12', kind: 'expense', category_id: await val(`SELECT id FROM expense_categories WHERE name='إيجارات'`), treasury_id: treasury, amount: 2000 }, null, U);
near(await cl(`cost_class='admin'`), 7000, 'مصروف إداري (إيجار 2000 + مرتب 5000)');
await saveDoc('voucher', { date: '2026-11-12', kind: 'transfer', treasury_id: treasury, to_treasury_id: (await get(`SELECT id FROM treasuries WHERE id<>?`, treasury)).id, amount: 500 }, null, U);

section('11) الفترات المالية والتكامل المحاسبي');
await run(`UPDATE fiscal_periods SET status='closed' WHERE name LIKE 'نوفمبر%'`);
await throws(async () => await saveDoc('stock_issue', { date: '2026-11-15', kind: 'overhead', warehouse_id: wh, lines: [{ material_id: T1, stage_id: stage.cast, qty: 1 }] }, null, U), /مقفلة/, 'فترة مقفلة');
await throws(async () => await voidDoc('voucher', ci.id, U), /مقفلة/, 'إلغاء في فترة مقفلة');
await run(`UPDATE fiscal_periods SET status='open'`);
const tb = (await all(`SELECT COALESCE(SUM(debit),0) d, COALESCE(SUM(credit),0) c FROM journal_lines`))[0];
near(tb.d, tb.c, 'ميزان المراجعة متزن (إجمالي المدين = الدائن)');
near(await stockTotal(), await glBal('1221'), 'مخزون الأصناف = الأستاذ');
const wipAndCost = await glBal('1223') + await glBal('1224') + await glBal('1225') + await glBal('5200') + await glBal('5300') + await glBal('5110') + await glBal('5120') + await glBal('6100') + await glBal('6200') + await glBal('5400') + await glBal('5500') + await glBal('5600') + await glBal('6300') + await glBal('6400') + await glBal('6500');
near(await cl('1=1'), r2(wipAndCost), 'مجموع جدول التكلفة = مجموع حسابات التكلفة في الأستاذ');
ok((await all('SELECT * FROM stock_moves WHERE bal_qty < -0.0000001')).length === 0, 'لا يوجد رصيد سالب في الدفتر');
// كل صف دفتر: الرصيد التراكمي صحيح
const moves = await all(`SELECT * FROM stock_moves WHERE material_id=? ORDER BY date, ord, id`, T1); let q = 0, v = 0, bad = 0;
for (const m of moves) { if (m.direction === 'in') { q += m.qty; v += m.value; } else { q -= m.qty; v -= m.value; } if (Math.abs(q - m.bal_qty) > 1e-6 || Math.abs(v - m.bal_value) > 0.02) bad++; }
ok(bad === 0, 'الأرصدة التراكمية في كارت الصنف سليمة');

section('12) التقارير');
const app = (await import('../server/index.js')).app;
const server = app.listen(0); const base = `http://127.0.0.1:${server.address().port}`;
await run('UPDATE users SET must_change=0');   // تغيير كلمة المرور الإجباري بيتفرض في السيرفر دلوقتي
const login = await fetch(base + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'admin123' }) });
const cookie = login.headers.get('set-cookie').split(';')[0];
const api = async (p) => { const r = await fetch(base + p, { headers: { cookie } }); const j = await r.json(); if (!r.ok) throw new Error(p + ' → ' + j.error); return j; };
const putSc = async (body) => (await fetch(base + '/api/me/shortcuts', { method: 'PUT', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify(body) })).status;
ok(await putSc({ shortcuts: ['inventory/issues?new=1', 'reports/hub'] }) === 200, 'حفظ الوصول السريع');
ok(await putSc({ shortcuts: ['<script>'] }) !== 200, 'رفض مفتاح وصول سريع غير صالح');
ok(JSON.parse((await api('/api/me')).shortcuts).length === 2, 'الوصول السريع بيرجع مع بيانات المستخدم');
const cLines = await api('/api/reports/cost-lines'); ok(cLines.length > 0 && cLines.every((x) => x.doc_no), 'كل سطر تكلفة له رقم مستند مصدر');
const trLines = await api('/api/reports/cost-lines?cost_class=transfer'); ok(trLines.length > 0 && trLines.every((x) => x.cost_class === 'transfer'), 'التحويلات للمواقع تصنيفها «تحويل» منفصل');
ok(!(await api('/api/reports/cost-lines')).some((x) => x.cost_class === 'transfer'), 'تفاصيل التكاليف الافتراضية بدون التحويلات');
const scT = await api('/api/reports/cost-lines?scope=transfer'); ok(scT.length > 0 && scT.every((x) => x.cost_class === 'transfer'), 'نطاق التحويلات');
const scA = await api('/api/reports/cost-lines?scope=all'); ok(scA.length === scT.length + (await api('/api/reports/cost-lines')).length, 'نطاق الكل = تصنيع + تحويلات');
const fc = await api('/api/reports/cost-pivot?row=class&col=month'); near(fc.totals.total, await cl("cost_class<>'transfer'"), 'تكاليف المصنع = كل التكاليف بدون التحويلات');
ok(fc.rows.every((x) => ['direct', 'indirect', 'admin'].includes(x.key)), 'تكاليف المصنع مصنفة مباشرة/غير مباشرة/إدارية');
const fcd = await api('/api/reports/factory-cost'); near(fcd.totals.total, await cl("cost_class<>'transfer'"), 'تكاليف المصنع المفصلة = كل التكاليف بدون التحويلات');
near(fcd.totals.direct + fcd.totals.indirect + fcd.totals.admin, fcd.totals.total, 'مباشرة + غير مباشرة + إدارية = الإجمالي');
ok(fcd.rows.some((x) => x.project_id && x.stage_id), 'تفصيل المشروع والمرحلة');
const noProj = await api('/api/reports/cost-lines?project_id=none'); ok(noProj.every((x) => x.project_id === null), 'فلتر بدون مشروع');
const lastP = await api(`/api/helpers/last-price?material_id=${T1}`); ok(lastP && Number(lastP.unit_price) > 0, 'آخر سعر شراء للصنف');
const piv = await api('/api/reports/cost-pivot?row=project&col=stage');
const pname = await val('SELECT name FROM projects WHERE id=?', prj); const prow = piv.rows.find((x) => x.name === pname);
ok(prow && prow.total > 0, 'مصفوفة المشروع × المرحلة فيها بيانات');
near(piv.totals.total, await cl("cost_class<>'transfer'"), 'إجمالي المصفوفة = جدول التكلفة');
const piv2 = await api('/api/reports/cost-pivot?row=stage&col=project');
near(piv2.totals.total, piv.totals.total, 'مرحلة × مشروع نفس الإجمالي');
const card = await api(`/api/reports/stock-card?material_id=${T1}`);
ok(card.moves.length > 5, 'كارت الصنف'); near(card.closing.qty, 140, 'رصيد كارت الصنف = 140');
const bal = await api('/api/reports/stock-balances?hide_zero=1'); near(bal.total_value, await stockTotal(), 'تقييم المخزون = الأرصدة');
const bal2 = await api(`/api/reports/stock-balances?as_of=2026-11-04&hide_zero=1`); ok(bal2.rows.length > 0, 'أرصدة المخزن في تاريخ سابق');
const tbr = await api('/api/reports/trial-balance'); near(tbr.totals.debit, tbr.totals.credit, 'ميزان المراجعة من التقرير متزن');
const ss = await api(`/api/reports/supplier-statement?supplier_id=${sup}`); near(ss.closing, 1300, 'كشف حساب المورد');
const tr = await api('/api/reports/treasury-balances'); ok(tr.length === 2, 'أرصدة الخزن');
const dash = await api('/api/reports/dashboard'); near(dash.stock_value, await stockTotal(), 'لوحة التحكم');
const lk = await api('/api/lookups'); ok(lk.materials.length >= 102 && lk.accounts.length > 30, 'القوائم المرجعية');
section('13) ربط فئات الأصناف بالمخازن + إضافة بند من شاشة الصرف');
const send = async (method, p, body, ck = cookie) => { const r = await fetch(base + p, { method, headers: { cookie: ck, 'content-type': 'application/json' }, body: JSON.stringify(body || {}) }); return { status: r.status, j: await r.json() }; };
const cats = await all('SELECT id FROM material_categories ORDER BY id LIMIT 2');
const wL1 = await send('PUT', `/api/m/warehouses/${wh}`, { category_ids: [cats[0].id, cats[1].id] });
ok(wL1.status === 200 && wL1.j.category_ids.length === 2, 'حفظ فئات المخزن');
let lkW = await api('/api/lookups'); ok(lkW.warehouses.find((w) => w.id === wh).category_ids.length === 2, 'الفئات تظهر في lookups');
const wL2 = await send('PUT', `/api/m/warehouses/${wh}`, { category_ids: [cats[0].id] });
ok(wL2.j.category_ids.length === 1, 'استبدال الفئات');
ok((await send('PUT', `/api/m/warehouses/${wh}`, { category_ids: [999999] })).status === 400, 'فئة غير موجودة مرفوضة');
await send('PUT', `/api/m/warehouses/${wh}`, { category_ids: [] });
lkW = await api('/api/lookups'); ok(lkW.warehouses.find((w) => w.id === wh).category_ids.length === 0, 'فك الربط = كل الأصناف');
const prjQ = prj;
const qi1 = await send('POST', '/api/helpers/quick-item', { project_id: prjQ, name: 'بند سريع' });
ok(qi1.status === 200 && qi1.j.project_id === prjQ && qi1.j.code, 'إضافة بند سريع بصلاحية المدير');
ok((await send('POST', '/api/helpers/quick-item', { project_id: prjQ, name: ' بند سريع ' })).status === 400, 'منع تكرار اسم البند في نفس المشروع');
await run(`INSERT INTO users(username,name,pass_hash,role,modules) VALUES('u_inv','x',(SELECT pass_hash FROM users WHERE username='admin'),'user','["inventory"]')`);
await run(`INSERT INTO users(username,name,pass_hash,role,modules) VALUES('u_perm','y',(SELECT pass_hash FROM users WHERE username='admin'),'user','["inventory","perm_add_items"]')`);
const ckOf = async (u) => (await run('UPDATE users SET must_change=0 WHERE username=?', u), await fetch(base + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: u, password: 'admin123' }) })).headers.get('set-cookie').split(';')[0];
ok((await send('POST', '/api/helpers/quick-item', { project_id: prjQ, name: 'بند ممنوع' }, await ckOf('u_inv'))).status === 403, 'مستخدم بدون صلاحية مرفوض');
ok((await send('POST', '/api/helpers/quick-item', { project_id: prjQ, name: 'بند مسموح' }, await ckOf('u_perm'))).status === 200, 'مستخدم بصلاحية الإضافة مقبول');

section('14) المورد (اختياري) في طلب الشراء');
const supQ = await val('SELECT id FROM suppliers LIMIT 1'); const matQ = await val('SELECT id FROM materials LIMIT 1');
const prA = await saveDoc('purchase_request', { date: '2026-11-08', supplier_id: supQ, lines: [{ material_id: matQ, qty: 1 }] }, null, U);
const prB = await saveDoc('purchase_request', { date: '2026-11-08', lines: [{ material_id: matQ, qty: 1 }] }, null, U);
ok((await get('SELECT supplier_id FROM purchase_requests WHERE id=?', prA.id)).supplier_id === supQ, 'طلب شراء بمورد');
ok((await get('SELECT supplier_id FROM purchase_requests WHERE id=?', prB.id)).supplier_id === null, 'طلب شراء بدون مورد');
await throws(async () => await saveDoc('purchase_request', { date: '2026-11-08', supplier_id: 999999, lines: [{ material_id: matQ, qty: 1 }] }, null, U), null, 'مورد غير موجود');
const lst = await api(`/api/doc/purchase_request?supplier_id=${supQ}`); ok(lst.length >= 1 && lst[0].supplier_name, 'قائمة الطلبات بالمورد والفلتر');

section('15) حفظ تكويد بحقول رقمية فاضية');
const e1 = await send('POST', '/api/m/employees', { name: 'عامل بدون أجر', emp_type: 'monthly', cost_class: 'admin', daily_rate: '', monthly_salary: null });
ok(e1.status === 200 && e1.j.daily_rate === 0, 'موظف بدون أجر يوم');
const e2 = await send('PUT', `/api/m/employees/${e1.j.id}`, { daily_rate: '' }); ok(e2.status === 200 && e2.j.daily_rate === 0, 'تفريغ أجر اليوم عند التعديل');
const m1 = await send('POST', '/api/m/materials', { name: 'صنف بدون حد', unit_id: await val('SELECT id FROM units LIMIT 1'), min_qty: '' }); ok(m1.status === 200 && m1.j.min_qty === 0, 'صنف بدون حد طلب');
const s1 = await send('POST', '/api/m/suppliers', { name: 'مورد بدون ائتمان', credit_days: '' }); ok(s1.status === 200 && s1.j.credit_days === 0, 'مورد بدون مدة ائتمان');
const sq = await api('/api/sequences'); ok(sq.length > 20 && sq[0].key === 'unit', 'شاشة الترقيم');

section('17) سند صرف متعدد الأسطر (مصروفات + سداد موردين في سند واحد)');
const ptSup = await val(`SELECT id FROM payment_types WHERE link='supplier'`), ptExp = await val(`SELECT id FROM payment_types WHERE link='expense'`);
ok(ptSup && ptExp, 'أنواع المدفوعات الافتراضية موجودة');
const catInd = await val(`SELECT id FROM expense_categories WHERE name='إيجارات'`), catDir = await val(`SELECT id FROM expense_categories WHERE cost_class='direct'`);
const apOf = async (sid) => r2((await all(`SELECT dJl.debit, dJl.credit FROM journal_lines dJl WHERE dJl.account_id=? AND dJl.supplier_id=?`, await acc('acc_ap'), sid)).reduce((s, x) => s + x.credit - x.debit, 0));
const apStart = await apOf(sup);
const disLines = [{ payment_type_id: ptSup, party_id: sup, amount: 150 }, { payment_type_id: ptExp, party_id: catInd, amount: 250, notes: 'إيجار' }, { payment_type_id: ptExp, party_id: catDir, amount: 100, project_id: prj, item_id: item1, stage_id: stage.cast }];
const dis = await saveDoc('voucher', { date: '2026-11-13', kind: 'disbursement', treasury_id: treasury, description: 'سند متعدد', lines: disLines }, null, U);
near(dis.amount, 500, 'إجمالي السند = مجموع الأسطر');
ok(dis.lines.length === 3, 'الأسطر اتحفظت');
const dJl = await all(`SELECT dJl.debit, dJl.credit FROM journal_entries je JOIN journal_lines dJl ON dJl.entry_id=je.id WHERE je.source_type='voucher' AND je.source_id=?`, dis.id);
near(dJl.reduce((s, x) => s + x.debit, 0), 500, 'مدين القيد = 500'); near(dJl.reduce((s, x) => s + x.credit, 0), 500, 'دائن القيد = 500');
near(apStart - await apOf(sup), 150, 'رصيد المورد نقص بقيمة السداد');
near(await cl(`source_type='voucher' AND source_id=${dis.id}`), 350, 'تكلفة المصروفات (مباشر + غير مباشر) اتسجلت');
await throws(async () => await saveDoc('voucher', { date: '2026-11-13', kind: 'disbursement', treasury_id: treasury, lines: [{ payment_type_id: ptExp, party_id: catDir, amount: 10 }] }, null, U), /المشروع/, 'مصروف مباشر بدون مشروع');
await throws(async () => await saveDoc('voucher', { date: '2026-11-13', kind: 'disbursement', treasury_id: treasury, lines: [] }, null, U), /أضف/, 'سند بدون أسطر');
// صرف الأجور بيتم بربط السند بفترة (كشف يومية/مرتبات) — مش بسطر حساب مباشر على «أجور ومرتبات مستحقة»
await run(`INSERT INTO payment_types(code,name,link) VALUES('PT-ACC-T','حساب دليل','account')`);
const ptAcc = await val(`SELECT id FROM payment_types WHERE code='PT-ACC-T'`), wagesAcc = await val(`SELECT id FROM accounts WHERE code='2130'`);
await throws(async () => await saveDoc('voucher', { date: '2026-11-13', kind: 'disbursement', treasury_id: treasury, lines: [{ payment_type_id: ptAcc, party_id: wagesAcc, amount: 10 }] }, null, U), /صرف أجور/, 'منع الصرف المباشر على أجور مستحقة');
const sheetPaid = async () => Math.round(Number(await val('SELECT paid_amount FROM labor_sheets WHERE id=?', sheet.id)) * 100) / 100;
await throws(async () => await saveDoc('voucher', { date: '2026-11-13', kind: 'wage_payment', treasury_id: treasury, amount: 1, wage_links: [{ sheet_id: sheet.id, amount: 1 }] }, null, U), /أكبر من المتبقي/, 'صرف على فترة مسددة بالكامل');
await voidDoc('voucher', wp.id, U); near(await sheetPaid(), 0, 'إلغاء سند الصرف بيرجّع الفترة غير مدفوعة');
const wp3 = await saveDoc('voucher', { date: '2026-11-13', kind: 'wage_payment', treasury_id: treasury, amount: 200, wage_links: [{ sheet_id: sheet.id, amount: 200 }] }, null, U);
near(await sheetPaid(), 200, 'صرف جزئي 200');
await throws(async () => await saveDoc('voucher', { date: '2026-11-13', kind: 'disbursement', treasury_id: treasury, custodian_id: cust, lines: [{ payment_type_id: ptSup, party_id: sup, amount: 10 }] }, null, U), /خزينة أو عهدة/, 'خزينة وعهدة معاً');
await throws(async () => await saveDoc('voucher', { date: '2026-11-13', kind: 'disbursement', treasury_id: treasury, description: 'x', lines: disLines.slice(0, 2) }, dis.id, U), /مقفول/, 'السند المعتمد مقفول للتعديل');
await reopenDoc('vouchers', dis.id);
const dis2 = await saveDoc('voucher', { date: '2026-11-13', kind: 'disbursement', treasury_id: treasury, description: 'سند متعدد', lines: disLines.slice(0, 2) }, dis.id, U);
near(dis2.amount, 400, 'تعديل السند حدّث الإجمالي');
ok((await val(`SELECT COUNT(*) FROM journal_entries WHERE source_type='voucher' AND source_id=?`, dis.id)) === 1, 'التعديل استبدل القيد');
near(await cl(`source_type='voucher' AND source_id=${dis.id}`), 250, 'تكلفة السند بعد التعديل');
const viaCust = await saveDoc('voucher', { date: '2026-11-13', kind: 'disbursement', custodian_id: cust, lines: [{ payment_type_id: ptExp, party_id: catInd, amount: 60 }] }, null, U);
near(viaCust.amount, 60, 'الصرف من عهدة');
await voidDoc('voucher', dis.id, U);
near(apStart - await apOf(sup), 0, 'إلغاء السند رجّع رصيد المورد');
ok((await val(`SELECT COUNT(*) FROM journal_entries WHERE source_type='voucher' AND source_id=?`, dis.id)) === 0, 'إلغاء السند حذف القيد');
// العملاء/العاملين: نوع دفع جديد لازم له حساب مدين
const { MASTERS } = await import('../server/routes/masters.js'); ok(MASTERS.payment_types, 'تكويد أنواع المدفوعات موجود');
const clAcc = await val(`SELECT id FROM accounts WHERE postable=1 ORDER BY code LIMIT 1`); const cl1 = await val('SELECT id FROM clients LIMIT 1');
await setSetting('acc_ar', clAcc);
const ptCl = await insertRow('payment_types', { code: 'PT-T', name: 'عملاء', link: 'client' }, ['code', 'name', 'link']);
if (cl1) { const vc = await saveDoc('voucher', { date: '2026-11-13', kind: 'disbursement', treasury_id: treasury, lines: [{ payment_type_id: ptCl, party_id: cl1, amount: 75 }] }, null, U); near(vc.amount, 75, 'سداد لعميل على حساب العملاء'); }

section('18) سند مقبوضات متعدد الأسطر');
const rtSup = await val(`SELECT id FROM receipt_types WHERE link='supplier'`), rtCus = await val(`SELECT id FROM receipt_types WHERE link='custodian'`);
ok(rtSup && rtCus, 'أنواع المقبوضات الافتراضية موجودة');
const apB = await apOf(sup);
const col = await saveDoc('voucher', { date: '2026-11-14', kind: 'collection', treasury_id: treasury, description: 'مقبوضات', lines: [{ payment_type_id: rtSup, party_id: sup, amount: 40 }, { payment_type_id: rtCus, party_id: cust, amount: 60, notes: 'رد عهدة' }] }, null, U);
near(col.amount, 100, 'إجمالي سند المقبوضات');
const cJl = await all(`SELECT jl.debit, jl.credit FROM journal_entries je JOIN journal_lines jl ON jl.entry_id=je.id WHERE je.source_type='voucher' AND je.source_id=?`, col.id);
near(cJl.reduce((x, r) => x + r.debit, 0), 100, 'مدين القيد'); near(cJl.reduce((x, r) => x + r.credit, 0), 100, 'دائن القيد');
near(await apOf(sup) - apB, 40, 'المقبوض من مورد اتسجل على حسابه');
await throws(async () => await saveDoc('voucher', { date: '2026-11-14', kind: 'collection', treasury_id: treasury, lines: [{ payment_type_id: rtSup, amount: 5 }] }, null, U), /الاسم/, 'سطر بدون اسم');
const rtCl = await insertRow('receipt_types', { code: 'RT-T', name: 'عملاء', link: 'client' }, ['code', 'name', 'link']);
if (cl1) near((await saveDoc('voucher', { date: '2026-11-14', kind: 'collection', custodian_id: cust, lines: [{ payment_type_id: rtCl, party_id: cl1, amount: 25, project_id: prj }] }, null, U)).amount, 25, 'مقبوض من عميل على حساب العملاء (إيداع في عهدة)');
await voidDoc('voucher', col.id, U);
near(await apOf(sup) - apB, 0, 'إلغاء سند المقبوضات رجّع الرصيد');

section('16) الصلاحيات التفصيلية');
const { userPerms: UP } = await import('../server/lib/perms.js');
const adm = await ckOf('admin');
const mk = async (uname, perms) => { await run(`INSERT INTO users(username,name,pass_hash,role,modules,perms) VALUES(?,?,(SELECT pass_hash FROM users WHERE username='admin'),'user','[]',?)`, uname, uname, perms ? JSON.stringify(perms) : null); return await ckOf(uname); };
const ckView = await mk('p_view', ['inventory.issues']);                       // عرض أذون الصرف فقط
const ckCreate = await mk('p_create', ['inventory.issues', 'inventory.issues.create']);
const ckVoid = await mk('p_void', ['inventory.issues', 'inventory.issues.void', 'inventory.issues.edit']);
const issueBody = { date: '2026-11-09', kind: 'overhead', warehouse_id: wh, lines: [{ stage_id: stage.cast, material_id: await val('SELECT material_id FROM material_stock WHERE qty>5 LIMIT 1'), qty: 1 }] };
ok((await send('POST', '/api/doc/stock_issue', issueBody, ckView)).status === 403, 'عرض فقط: الإنشاء مرفوض');
const made = await send('POST', '/api/doc/stock_issue', issueBody, ckCreate); ok(made.status === 200, 'بصلاحية الإنشاء: مقبول');
ok((await send('POST', `/api/doc/stock_issue/${made.j.id}/void`, {}, ckCreate)).status === 403, 'إنشاء بدون إلغاء: الإلغاء مرفوض');
ok((await send('PUT', `/api/doc/stock_issue/${made.j.id}`, { ...issueBody, lines: issueBody.lines }, ckCreate)).status === 403, 'إنشاء بدون تعديل: التعديل مرفوض');
const listV = await fetch(base + '/api/doc/stock_issue?only=issues', { headers: { cookie: ckView } }); ok(listV.status === 200, 'عرض القائمة بصلاحية الصفحة');
ok((await fetch(base + '/api/doc/purchase_order', { headers: { cookie: ckView } })).status === 403, 'صفحة غير مصرّح بها: القائمة مرفوضة');
ok((await fetch(base + '/api/doc/stock_issue', { headers: { cookie: await ckOf('p_view') } })).status === 200, 'قائمة الأذون تتفلتر حسب النوع');
ok((await send('POST', `/api/doc/stock_issue/${made.j.id}/void`, {}, ckVoid)).status === 200, 'بصلاحية الإلغاء: مقبول');
ok((await send('POST', '/api/doc/stock_issue', { ...issueBody, kind: 'site', project_id: prj }, ckCreate)).status === 403, 'صلاحية صفحة الصرف لا تشمل التحويل للمواقع');
ok((await send('POST', '/api/m/units', { name: 'وحدة ممنوعة' }, ckCreate)).status === 403, 'التكويد بدون صلاحية مرفوض');
const ckSet = await mk('p_set', ['settings.units', 'settings.units.create']);
ok((await send('POST', '/api/m/units', { name: 'وحدة مسموحة' }, ckSet)).status === 200, 'التكويد بصلاحية الإضافة');
ok((await send('PUT', '/api/settings', { acc_inventory_raw: 1 }, ckSet)).status === 403, 'ربط الحسابات بدون صلاحية مرفوض');
const ckLink = await mk('p_link', ['accounts.account-links', 'accounts.account-links.edit']);
ok((await send('PUT', '/api/settings', { company_name: 'x' }, ckLink)).status === 403, 'الإعدادات العامة بدون صلاحية مرفوضة');
ok((await fetch(base + '/api/reports/trial-balance', { headers: { cookie: ckView } })).status === 403, 'تقرير بدون صلاحية مرفوض');
ok((await fetch(base + '/api/acc/accounts', { headers: { cookie: ckView } })).status === 403, 'الحسابات بدون صلاحية مرفوضة');
ok((await send('POST', '/api/acc/periods/generate', { year: 2031 }, ckView)).status === 403, 'إنشاء فترات بدون صلاحية');
const ckRep = await mk('p_rep', ['reports.trial-balance']);
ok((await fetch(base + '/api/reports/trial-balance', { headers: { cookie: ckRep } })).status === 200, 'تقرير بصلاحيته');
const ckLeg = await ckOf('u_inv'); // مستخدم قديم (modules فقط) = كل صلاحيات موديول المخازن
ok((await fetch(base + '/api/doc/stock_adjustment', { headers: { cookie: ckLeg } })).status === 200, 'المستخدم القديم محتفظ بصلاحية موديوله');
ok(UP({ role: 'user', modules: '["inventory"]', perms: null }).has('inventory.balances') && !UP({ role: 'user', modules: '["inventory"]', perms: null }).has('settings.units.create'), 'تحويل الموديولات القديمة');
const meV = await (await fetch(base + '/api/me', { headers: { cookie: ckView } })).json(); ok(meV.perms.length === 1 && meV.modules[0] === 'inventory', '/me بيرجّع الصلاحيات');
const usr = await send('PUT', '/api/users/' + (await val("SELECT id FROM users WHERE username='p_view'")), { perms: ['reports.hub', 'reports.hub.zzz', 'inventory.issues.create'] }, adm);
ok(usr.status === 200 && JSON.parse(await val("SELECT perms FROM users WHERE username='p_view'")).sort().join() === 'inventory.issues,inventory.issues.create,reports.hub', 'حفظ صلاحيات مستخدم (تنظيف + فرض مفتاح الصفحة)');
ok((await send('PUT', '/api/users/1', { perms: [] }, ckCreate)).status === 403, 'إدارة المستخدمين للمدير فقط');
const lkp = await (await fetch(base + "/api/lookups", { headers: { cookie: adm } })).json();
ok(Array.isArray(lkp.payment_types) && lkp.payment_types.length >= 2, 'أنواع المدفوعات في القوائم المرجعية');
const lstE = await (await fetch(base + '/api/doc/voucher?only=expenses', { headers: { cookie: adm } })).json();
ok(lstE.some((r) => r.kind === 'disbursement' && r.party_text) && lstE.every((r) => ['disbursement', 'expense', 'supplier_payment'].includes(r.kind)), 'قائمة سندات المصروفات: النوع + أسماء الأطراف');
const lstR = await (await fetch(base + '/api/doc/voucher?only=receipts', { headers: { cookie: adm } })).json();
ok(lstR.some((r) => r.kind === 'collection' && r.party_text), 'قائمة سندات المقبوضات + أسماء الأطراف');
const lstC = await (await fetch(base + '/api/doc/voucher?only=custody', { headers: { cookie: adm } })).json();
ok(lstC.length && lstC.every((r) => ['custody_issue', 'custody_return', 'transfer'].includes(r.kind)), 'قائمة العهد والتحويلات مدموجة');
const lp = UP({ role: 'user', perms: JSON.stringify(['finance.supplier-payments', 'finance.transfers']) });
ok(lp.has('finance.expenses') && lp.has('finance.custody'), 'صلاحيات سداد الموردين والتحويلات القديمة اتحوّلت للصفحات الجديدة');
// ===== منع الصرف على المكشوف (خزينة/عهدة) =====
{
  const { setSetting } = await import('../server/lib/core.js');
  await setSetting('allow_negative_cash', '0');
  const bal = async () => Number(await val(`SELECT COALESCE(SUM(jl.debit-jl.credit),0) FROM journal_lines jl WHERE jl.treasury_id=?`, treasury));
  const b0 = await bal();
  await throws(async () => await saveDoc('voucher', { date: '2026-11-30', kind: 'custody_issue', treasury_id: treasury, custodian_id: cust, amount: b0 + 1000000 }, null, U), /مش كفاية/, 'منع صرف أكتر من رصيد الخزينة');
  ok(Math.abs((await bal()) - b0) < 0.01, 'الصرف المرفوض ما غيّرش رصيد الخزينة');
  await setSetting('allow_negative_cash', '1');
}
{ const { costGlRecon } = await import('../server/lib/recon.js'); const rc = await costGlRecon(); ok(rc.mismatches.length === 0 && rc.by_type.length >= 4, 'تسوية الأستاذ مع سطور التكلفة: متطابقة لكل المستندات ' + JSON.stringify(rc.mismatches.slice(0, 3))); }
server.close();

console.log(`\n${fail ? '✗' : '✓'} ${pass} اختبار نجح، ${fail} فشل`);
process.exit(fail ? 1 : 0);
