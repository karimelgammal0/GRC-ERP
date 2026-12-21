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
const { itemsRemaining, quantitiesReport } = await import('../server/lib/phase3.js');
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

console.log(`\n${fail ? '✗' : '✓'} ${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
