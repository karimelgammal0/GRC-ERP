// اعتماد سجل الإنتاج بيدخّل الكمية مخزن التام بقيمة صفر (عشان التسليم)، والمستخلص ممنوع لحد ما الشهر يتعتمد
process.env.DATABASE_URL = ''; process.env.PGLITE_MEMORY = '1'; process.env.NO_LISTEN = '1';
const { initSchema, insertRow, get, run, val } = await import('../server/db.js');
await initSchema();
const { seedAll } = await import('../server/lib/seed.js');
await seedAll();
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('  ✗ FAIL:', m); } };
const throws = async (f, re, m) => { try { await f(); ok(false, m + ' (مرمتش خطأ)'); } catch (e) { ok(re.test(e.message), m + ' — ' + e.message); } };
const admin = await get(`SELECT * FROM users WHERE role='admin' LIMIT 1`);
const { saveDoc, voidDoc } = await import('../server/lib/docs.js');
const P3 = await import('../server/lib/phase3.js');
const cli = await insertRow('clients', { code: 'C-FG', name: 'عميل اختبار' }, ['code', 'name']);
const prj = await insertRow('projects', { code: 'P-FG', name: 'مشروع اختبار', client_id: cli }, ['code', 'name', 'client_id']);
const unit = await val('SELECT id FROM units ORDER BY id LIMIT 1');
const item = await insertRow('project_items', { code: 'PI-FG', name: 'بند اختبار', project_id: prj, unit_id: unit, area_m2: 2 }, ['code', 'name', 'project_id', 'unit_id', 'area_m2']);
const stockQty = async () => { const m = await val('SELECT fg_material_id FROM project_items WHERE id=?', item); return m ? Number((await get('SELECT qty FROM material_stock WHERE material_id=?', m))?.qty || 0) : 0; };

const draft = await P3.saveDraftProductionLog({ date: '2026-11-10', project_id: prj, lines: [{ item_id: item, qty: 10 }] }, admin);
ok(await stockQty() === 0, 'المسودة مش بتدخل المخزن');
await P3.approveProductionLog(draft.id, admin);
ok(await stockQty() === 10, 'اعتماد السجل أدخل الكمية المخزن');
const mv = await get(`SELECT value FROM stock_moves WHERE doc_type='prodlog' AND doc_id=?`, draft.id);
ok(Number(mv.value) === 0, 'الكمية دخلت بقيمة صفر (القيمة بعد اعتماد الشهر)');

const posted = await saveDoc('production_log', { date: '2026-11-11', project_id: prj, lines: [{ item_id: item, qty: 5 }] }, null, admin);
ok(await stockQty() === 15, 'سجل معتمد مباشرة دخل المخزن');
const dn = await saveDoc('delivery_note', { date: '2026-11-12', project_id: prj, lines: [{ item_id: item, qty: 12 }] }, null, admin);
ok(await stockQty() === 3, 'التسليم اشتغل على الكمية قبل اعتماد التكلفة');
// تعديل سجل إنتاج اتسلّم من كميته: الزيادة مسموحة، والنقص تحت المسلّم مرفوض (من غير رصيد سالب مؤقت أثناء التعديل)
await run('UPDATE production_logs SET reopened=1 WHERE id=?', posted.id);
await saveDoc('production_log', { date: '2026-11-11', project_id: prj, lines: [{ item_id: item, qty: 8 }] }, posted.id, admin);
ok(await stockQty() === 6, 'زيادة كمية سجل اتسلّم منه اشتغلت (الرصيد 6)');
await run('UPDATE production_logs SET reopened=1 WHERE id=?', posted.id);
await throws(() => saveDoc('production_log', { date: '2026-11-11', project_id: prj, lines: [{ item_id: item, qty: 1 }] }, posted.id, admin), /لا يكفي/, 'نقص الكمية تحت المسلّم مرفوض');
ok(await stockQty() === 6 && Number(await val('SELECT qty FROM production_log_lines WHERE log_id=?', posted.id)) === 8, 'الرفض ما غيّرش حاجة');
await run('UPDATE production_logs SET reopened=0 WHERE id=?', posted.id);
await throws(() => voidDoc('production_log', posted.id, admin), /./, 'مينفعش تلغي إنتاج اتسلّم من كميته');
for (const j of await P3.notePending(dn.id)) await run("INSERT INTO delivery_note_approvals(note_id, job_name, user_id, user_name, at) VALUES(?,?,1,'x','t')", dn.id, j);
const avail = await P3.certifiableLines(prj, {});
await throws(() => saveDoc('client_certificate', { date: '2026-11-30', project_id: prj, period_from: '2026-11-01', period_to: '2026-11-30', lines: [{ delivery_line_id: avail[0].delivery_line_id }] }, null, admin), /لم تُعتمد/, 'المستخلص ممنوع والشهر مش معتمد');

// فئة الأصناف على بند المشروع بتتطبّق على صنف المنتج التام
const cat = await insertRow('material_categories', { code: 'CAT-FG', name: 'منتجات تامة' }, ['code', 'name']);
await run('UPDATE project_items SET category_id=? WHERE id=?', cat, item);
await run('UPDATE materials SET category_id=(SELECT category_id FROM project_items WHERE id=?) WHERE fg_item_id=?', item, item);
ok(Number(await val('SELECT category_id FROM materials WHERE fg_item_id=?', item)) === cat, 'فئة البند اتطبّقت على صنف التام');
const item2 = await insertRow('project_items', { code: 'PI-FG2', name: 'بند تاني', project_id: prj, unit_id: unit, area_m2: 1, category_id: cat }, ['code', 'name', 'project_id', 'unit_id', 'area_m2', 'category_id']);
const fm2 = await P3.fgMaterial(item2);
ok(Number(await val('SELECT category_id FROM materials WHERE id=?', fm2)) === cat, 'صنف التام الجديد بياخد فئة البند وقت إنشائه');

const rep = await P3.quantitiesReport('2026-11', prj);
ok(rep[0].contract_qty === null && rep[0].stock === 6 && rep[0].remaining === -18, 'التقرير: المطلوب فاضي، الرصيد 6، المتبقي = −المنتج');

console.log(`fg-stock-qty: ${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
