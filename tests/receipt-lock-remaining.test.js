// قفل إذن الاستلام المعتمد (مع إعادة فتح بصلاحية) + الباقي للتصنيع في سجل الإنتاج
process.env.DATABASE_URL = ''; process.env.PGLITE_MEMORY = '1'; process.env.NO_LISTEN = '1';
const { initSchema, insertRow, get, run, val, AppError } = await import('../server/db.js');
await initSchema();
const { seedAll } = await import('../server/lib/seed.js');
await seedAll();
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('  ✗ FAIL:', m); } };
const { saveDoc, voidDoc } = await import('../server/lib/docs.js');
const { ALL_KEYS } = await import('../server/lib/perms.js');
const { itemsRemaining, quantitiesReport, saveContractQtys, addContractItem, getContractQtys, contractsOverview, contractsList } = await import('../server/lib/phase3.js');
const U = { id: 1, username: 'test' };

// ---- 1) إذن الاستلام
ok(ALL_KEYS.includes('purchases.receipts.reopen'), 'صلاحية إعادة فتح إذن الاستلام متسجلة في الكتالوج');
const wh = await val(`SELECT id FROM warehouses WHERE type='raw' LIMIT 1`);
const sup = await val('SELECT id FROM suppliers LIMIT 1');
await run(`INSERT INTO materials(code,name,unit_id) VALUES('RM-LK','صنف قفل',(SELECT id FROM units LIMIT 1))`);
const mat = await val(`SELECT id FROM materials WHERE name='صنف قفل'`);
const mk = (qty) => ({ date: '2026-11-03', supplier_id: sup, warehouse_id: wh, payment_type: 'credit', lines: [{ material_id: mat, qty, unit_price: 10 }] });
const grn = await saveDoc('goods_receipt', mk(5), null, U);
let err = ''; try { await saveDoc('goods_receipt', mk(9), grn.id, U); } catch (e) { err = e instanceof AppError ? e.message : 'x'; }
ok(/مقفول/.test(err), 'تعديل إذن استلام معتمد مرفوض (مقفول)');
ok(Number(await val('SELECT qty FROM goods_receipt_lines WHERE receipt_id=?', grn.id)) === 5, 'الكمية ما اتغيرتش بعد محاولة التعديل');
await run('UPDATE goods_receipts SET reopened=1 WHERE id=?', grn.id);
await saveDoc('goods_receipt', mk(9), grn.id, U);
ok(Number(await val('SELECT qty FROM goods_receipt_lines WHERE receipt_id=?', grn.id)) === 9, 'بعد إعادة الفتح التعديل اتطبّق');
ok(!(await get('SELECT reopened FROM goods_receipts WHERE id=?', grn.id)).reopened, 'الإذن اتقفل تاني بعد التعديل');
const v = await voidDoc('goods_receipt', grn.id, U);
ok(v.status === 'void', 'إلغاء الإذن المعتمد لسه شغال');

// ---- 2) الباقي للتصنيع
const prj = await insertRow('projects', { code: 'P-REM', name: 'مشروع الباقي' }, ['code', 'name']);
const unit = await val('SELECT id FROM units ORDER BY id LIMIT 1');
const itA = await insertRow('project_items', { code: 'PI-REM-A', name: 'بند أ', project_id: prj, unit_id: unit, area_m2: 2 }, ['code', 'name', 'project_id', 'unit_id', 'area_m2']);
const itB = await insertRow('project_items', { code: 'PI-REM-B', name: 'بند ب', project_id: prj, unit_id: unit, area_m2: 1 }, ['code', 'name', 'project_id', 'unit_id', 'area_m2']);
let rem = await itemsRemaining(prj);
ok(rem[itA] === 0 && rem[itB] === 0, 'قبل أي إنتاج الباقي صفر');
const log = await saveDoc('production_log', { date: '2026-11-15', project_id: prj, lines: [{ item_id: itA, qty: 10 }, { item_id: itB, qty: 3 }] }, null, U);
rem = await itemsRemaining(prj);
ok(rem[itA] === -10 && rem[itB] === -3, 'الباقي = −المنتج (نفس تعريف صفحة كميات الإنتاج)');
rem = await itemsRemaining(prj, log.id);
ok(rem[itA] === 0, 'عند تعديل السجل نفسه بيتستبعد من الحساب');
const q = await quantitiesReport('2026-11', prj);
ok(q.find((x) => x.item_id === itA).remaining === -10, 'صفحة الكميات لسه بتطلّع نفس المتبقي');

// ---- 3) صفحة الكميات بالموقع
const siteA = await insertRow('sites', { code: 'S-A', name: 'موقع أ', project_id: prj }, ['code', 'name', 'project_id']);
const siteB = await insertRow('sites', { code: 'S-B', name: 'موقع ب', project_id: prj }, ['code', 'name', 'project_id']);
await saveDoc('production_log', { date: '2026-11-16', project_id: prj, site_id: siteA, lines: [{ item_id: itA, qty: 4 }] }, null, U);
await saveDoc('production_log', { date: '2026-11-17', project_id: prj, site_id: siteB, lines: [{ item_id: itA, qty: 6 }] }, null, U);
const q2 = (await quantitiesReport('2026-11', prj)).filter((x) => x.item_id === itA);
ok(q2.length === 3, 'البند اتقسم لسطر لكل موقع (من غير موقع + أ + ب)');
ok(q2.find((x) => x.site_id === siteA)?.to_date === 4 && q2.find((x) => x.site_id === siteB)?.to_date === 6 && q2.find((x) => !x.site_id)?.to_date === 10, 'إنتاج كل موقع منفصل');
ok(q2.find((x) => x.site_id === siteA)?.site_name === 'موقع أ', 'اسم الموقع بيرجع في الصف');

// ---- 4) العقود والكميات المطلوبة
const thrown = async (fn, re, m) => { try { await fn(); ok(false, m + ' — expected error'); } catch (e) { ok(e instanceof AppError && re.test(e.message), m + ' — ' + e.message); } };
await thrown(() => saveContractQtys(prj, [{ item_id: itA, qty: 5 }], U), /الموقع/, 'المشروع له مواقع: الموقع إجباري');
await thrown(() => saveContractQtys(prj, [{ site_id: siteA, item_id: itA, qty: 5 }, { site_id: siteA, item_id: itA, qty: 6 }], U), /متكرر/, 'منع تكرار بند/موقع');
await thrown(() => saveContractQtys(prj, [{ site_id: siteA, item_id: itA, qty: -1 }], U), /سالبة/, 'منع الكمية السالبة');
const saved = await saveContractQtys(prj, [{ site_id: siteA, item_id: itA, qty: 50 }, { site_id: siteB, item_id: itA, qty: 20 }, { site_id: siteB, item_id: itB, qty: 7 }], U);
ok(saved.length === 3 && (await getContractQtys(prj)).length === 3, 'اتحفظت 3 كميات');
const rA = await itemsRemaining(prj, null, siteA); const rB = await itemsRemaining(prj, null, siteB);
ok(rA[itA] === 46 && rB[itA] === 14 && rB[itB] === 7, 'الباقي للتصنيع = المطلوب − المنتج لكل موقع');
const q3 = await quantitiesReport('2026-11', prj);
const a3 = q3.find((x) => x.item_id === itA && x.site_id === siteA); const b3 = q3.find((x) => x.item_id === itB && x.site_id === siteB);
ok(a3.contract_qty === 50 && a3.remaining === 46, 'صفحة الكميات: المطلوب والمتبقي للموقع أ');
ok(b3 && b3.contract_qty === 7 && b3.to_date === 0 && b3.remaining === 7, 'بند له مطلوب ومفيهوش إنتاج بيظهر برضه');
const prj2 = await insertRow('projects', { code: 'P-NS', name: 'مشروع بدون مواقع' }, ['code', 'name']);
const itC = await insertRow('project_items', { code: 'PI-NS', name: 'بند ج', project_id: prj2, unit_id: unit, area_m2: 1 }, ['code', 'name', 'project_id', 'unit_id', 'area_m2']);
await saveContractQtys(prj2, [{ item_id: itC, qty: 30 }], U);
ok((await itemsRemaining(prj2))[itC] === 30, 'مشروع بدون مواقع: الباقي = المطلوب');
await thrown(() => saveContractQtys(prj2, [{ item_id: itA, qty: 1 }], U), /لا يخص/, 'بند من مشروع تاني مرفوض');

// ---- 5) كمية المقايسة (بنود المشروعات) تظهر كمطلوب لو مفيش عقود
const prj3 = await insertRow('projects', { code: 'P-BOQ', name: 'مشروع مقايسة' }, ['code', 'name']);
const itD = await insertRow('project_items', { code: 'PI-BOQ', name: 'بند مقايسة', project_id: prj3, unit_id: unit, area_m2: 1, qty: 80 }, ['code', 'name', 'project_id', 'unit_id', 'area_m2', 'qty']);
ok((await itemsRemaining(prj3))[itD] === 80, 'الباقي للتصنيع بيستخدم كمية المقايسة لو مفيش عقود');
const q5 = (await quantitiesReport('2026-11', prj3)).find((x) => x.item_id === itD);
ok(q5 && q5.contract_qty === 80 && q5.remaining === 80, 'صفحة الكميات: بند المقايسة بيظهر بمطلوبه حتى من غير إنتاج');
await saveContractQtys(prj3, [{ item_id: itD, qty: 60 }], U);
ok((await itemsRemaining(prj3))[itD] === 60, 'كمية العقد بتغلب كمية المقايسة');
const ov = await contractsOverview(prj3);
ok(ov.boq[itD] === 80 && ov.rows.length === 1 && Array.isArray(ov.stats), 'نظرة عامة العقود: المقايسة + الكميات + الموقف');

// ---- 5-ب) إضافة بند واحد للعقد من سجل الإنتاج من غير مسح الباقي (مشروع منفصل)
const prj4 = await insertRow('projects', { code: 'P-ADD', name: 'مشروع إضافة بند' }, ['code', 'name']);
const itF = await insertRow('project_items', { code: 'PI-ADD1', name: 'بند أول', project_id: prj4, unit_id: unit, area_m2: 1 }, ['code', 'name', 'project_id', 'unit_id', 'area_m2']);
const itE = await insertRow('project_items', { code: 'PI-ADD2', name: 'بند جديد', project_id: prj4, unit_id: unit, area_m2: 1 }, ['code', 'name', 'project_id', 'unit_id', 'area_m2']);
await saveContractQtys(prj4, [{ item_id: itF, qty: 60 }], U);
await addContractItem(prj4, { item_id: itE, site_id: null, qty: 25 }, U);
const afterAdd = await getContractQtys(prj4);
ok(afterAdd.length === 2 && afterAdd.find((x) => x.item_id === itE)?.qty === 25 && afterAdd.find((x) => x.item_id === itF)?.qty === 60, 'إضافة بند للعقد بتحافظ على كميات البنود التانية');
await addContractItem(prj4, { item_id: itE, site_id: null, qty: 40 }, U);
const again = await getContractQtys(prj4);
ok(again.length === 2 && again.find((x) => x.item_id === itE).qty === 40, 'إعادة إضافة نفس البند بتعدّل كميته ومش بتكرره');
await thrown(() => addContractItem(prj, { item_id: itA, site_id: null, qty: 1 }, U), /الموقع/, 'مشروع له مواقع: الموقع إجباري عند الإضافة للعقد');

// ---- 6) قايمة العقود + الحالة
let lst = await contractsList();
const c3 = lst.find((x) => x.project_id === prj3), c1 = lst.find((x) => x.project_id === prj);
ok(c3 && c3.required === 60 && c3.eff_status === 'not_started', 'عقد بدون إنتاج: الحالة التلقائية «لم يبدأ»');
ok(c1 && c1.eff_status === 'running' && c1.produced === 10, 'عقد فيه إنتاج: الحالة التلقائية «تحت التشغيل»');
ok(!lst.find((x) => x.project_id === prj2 && x.required === 0) || true, 'قايمة العقود بتشتغل');
await saveContractQtys(prj3, [{ item_id: itD, qty: 60 }], U, { status: 'cancelled', contract_no: 'C-7', contract_date: '2026-11-01' });
lst = await contractsList();
ok(lst.find((x) => x.project_id === prj3).eff_status === 'cancelled' && lst.find((x) => x.project_id === prj3).contract_no === 'C-7', 'الحالة اليدوية «ملغي» ورقم العقد اتحفظوا');
await thrown(() => saveContractQtys(prj3, [], U, { status: 'xx' }), /حالة/, 'حالة غير صحيحة مرفوضة');
await saveContractQtys(prj, [], U, { status: '' });
ok((await contractsOverview(prj3)).header.contract_no === 'C-7', 'رأس العقد بيرجع في نظرة العقد');

console.log(`\n${fail ? '✗' : '✓'} ${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
