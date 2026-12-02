import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { all, get, run, val, tx, insertRow } from '../db.js';
import { applyChart, readChartFile, inUse } from './coa.js';
import { seedTemplates } from './templates.js';
import { setSetting, getSetting, DEFAULT_SEQUENCES, nextNo, acc, today } from './core.js';
import { postJournal } from './gl.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const seedDir = path.join(here, '..', '..', 'seed');

export function hashPassword(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  return `${salt}:${crypto.scryptSync(pw, salt, 32).toString('hex')}`;
}
export function checkPassword(pw, hash) {
  const [salt, h] = String(hash).split(':');
  return h && crypto.timingSafeEqual(Buffer.from(h, 'hex'), crypto.scryptSync(pw, salt, 32));
}

const MAPPING = {
  acc_inventory_raw: '1221', acc_ap: '2110', acc_vat_in: '1231', acc_wages_payable: '2130', acc_deductions_payable: '2150', acc_employee_advances: '1232',
  acc_custody: '1213', acc_opening_equity: '3400', acc_site_transfer: '5200', acc_overhead_materials: '5300',
  acc_indirect_labor: '5110', acc_admin_labor: '6100',
  acc_ar: '1240', acc_fg: '1222', acc_cogs: '5900', acc_revenue: '4100', acc_vat_out: '2122',
  acc_stock_materials: '5120', acc_prod_var: '5920',
};

/** حسابات المرحلة 3 للقواعد الموجودة (الجديدة بتتكوّن من ملف الدليل): بتتضاف لو ناقصة وبتتربط لو الربط فاضي */
async function ensurePhase3Accounts() {
  if (!Number(await val('SELECT COUNT(*) FROM accounts'))) return;
  const rows = readChartFile(); const ids = Object.fromEntries((await all('SELECT id, code FROM accounts')).map((a) => [a.code, a.id]));
  for (const code of ['1233', '1234', '1240', '2160', '5900', '5910', '5920', '5110', '5120']) {
    if (ids[code]) continue; const r = rows.find((x) => x.code === code);
    ids[code] = await insertRow('accounts', { code, name: r.name, type: r.type, postable: r.postable, active: r.active, parent_id: r.parent ? ids[r.parent] ?? null : null }, ['code', 'name', 'type', 'postable', 'active', 'parent_id']);
  }
  await run(`UPDATE accounts SET name='مخزن المنتجات التامة' WHERE code='1222' AND name LIKE '%لاحقاً%'`);
  for (const k of ['acc_fg', 'acc_cogs', 'acc_revenue', 'acc_vat_out', 'acc_stock_materials', 'acc_prod_var'])
    if (!Number(await getSetting(k)) && ids[MAPPING[k]]) await setSetting(k, ids[MAPPING[k]]);
}

export async function ensureBaseData() {
  await ensurePhase3Accounts();
  // سحب حسابات فروق الأسعار وعجز/زيادة المخزون (بقت تسويات بتروح للتكلفة والمخزن مباشرة)
  await run(`DELETE FROM settings WHERE key IN ('acc_price_variance','acc_inventory_adjust','acc_overhead_absorbed')`);   // «أعباء محمّلة» اتشالت: الربط القديم كان بيمنع حذف حسابها
  for (const code of ['5700', '5800']) {
    const a = await get('SELECT id, name FROM accounts WHERE code=?', code);
    if (a && /فروق أسعار|عجز وزيادة/.test(a.name)) {
      if (await inUse(a.id)) await run('UPDATE accounts SET active=0 WHERE id=?', a.id);
      else await run('DELETE FROM accounts WHERE id=?', a.id);
    }
  }
  // ربط تلقائي لحساب سلف العاملين (1232) في القواعد القديمة لو لسه مش مربوط
  if (!Number(await getSetting('acc_employee_advances'))) {
    const a = await get(`SELECT id FROM accounts WHERE code='1232'`); if (a) await setSetting('acc_employee_advances', a.id);
  }
  // ربط تلقائي لحساب العملاء (مدينون) لو في حساب فرعي اسمه فيه «عملاء» أو «مدينون»
  if (!Number(await getSetting('acc_ar'))) {
    const a = await get(`SELECT id FROM accounts WHERE postable=1 AND active=1 AND (name LIKE '%عملاء%' OR name LIKE '%مدينو%') ORDER BY code LIMIT 1`); if (a) await setSetting('acc_ar', a.id);
  }
  for (const [key, label, prefix, padding] of DEFAULT_SEQUENCES)
    await run('INSERT INTO sequences(key,label,prefix,padding) VALUES(?,?,?,?) ON CONFLICT DO NOTHING', key, label, prefix, padding);
  // نوع المنتج التام GRG: بيتكوّد مرة واحدة (لو المستخدم مسحه بعد كده مبنرجّعهوش)
  if (!(await getSetting('seed_grg_type'))) {
    if (!(await val(`SELECT COUNT(*) FROM finished_types WHERE UPPER(name)='GRG'`))) await run('INSERT INTO finished_types(code,name) VALUES(?,?)', await nextNo('fg_type'), 'GRG');
    await setSetting('seed_grg_type', '1');
  }
  // اسم الشركة في المطبوعات: بدون «— مصنع GRC»
  if (await getSetting('company_name') === 'شركة سيف لصناعة مواد البناء — مصنع GRC') await setSetting('company_name', 'شركة سيف لصناعة مواد البناء');
  // لوجو المصنع الافتراضي (نفس أيقونة التطبيق) — لو مفيش لوجو متخزن؛ يتغيّر من الإعدادات العامة
  if (await getSetting('company_logo') === null) {   // '' = المستخدم حذفه عمداً
    const lf = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../public/img/logo.jpg');
    if (fs.existsSync(lf)) await setSetting('company_logo', `data:image/jpeg;base64,${fs.readFileSync(lf).toString('base64')}`);
  }
  if (!await getSetting('jobs_seeded') && !Number(await val('SELECT COUNT(*) FROM module_jobs'))) {
    for (const [module, names] of [['purchases', ['مدير المشتريات', 'أمين المخزن', 'المحاسب', 'الاعتماد']], ['inventory', ['أمين المخزن', 'الاعتماد']]])
      for (const name of names) await run('INSERT INTO module_jobs(module,name) VALUES(?,?) ON CONFLICT DO NOTHING', module, name);
    await setSetting('jobs_seeded', '1');
  }
  // وظائف التوقيع المستخدمة فعلاً في مطبوعات كل موديول (من الكود) — بتتضاف الناقص مرة واحدة؛ لو اتمسحت بعدها مبترجعش
  if (!await getSetting('jobs_seeded_v2')) {
    for (const [module, names] of [
      ['hr', ['معدّ الكشف', 'مسؤول الموارد البشرية', 'المدير المالي', 'المدير العام']],
      ['purchases', ['مقدم الطلب', 'مدير المشتريات', 'أمين المخزن', 'المحاسب', 'الاعتماد']],
      ['inventory', ['أمين المخزن', 'المستلم', 'الاعتماد']],
      ['production', ['مسؤول الإنتاج', 'مراقب الجودة', 'مدير المصنع']],
      ['sales', ['أمين المخزن', 'مدير المبيعات', 'المحاسب', 'المراجع']]])
      for (const name of names) await run('INSERT INTO module_jobs(module,name) VALUES(?,?) ON CONFLICT DO NOTHING', module, name);
    await setSetting('jobs_seeded_v2', '1');
  }
  if (!Number(await val('SELECT COUNT(*) FROM payment_types'))) {
    for (const [name, link] of [['موردين', 'supplier'], ['مصروفات', 'expense']]) await run('INSERT INTO payment_types(code,name,link) VALUES(?,?,?)', await nextNo('payment_type'), name, link);
  }
  if (!Number(await val('SELECT COUNT(*) FROM receipt_types'))) {
    for (const [name, link] of [['موردين (استرداد)', 'supplier'], ['عهد (رد)', 'custodian']]) await run('INSERT INTO receipt_types(code,name,link) VALUES(?,?,?)', await nextNo('receipt_type'), name, link);
  }
  // تم التراجع عن فكرة «خامة المنتج النهائي» — نشيل ترقيمها من الشاشة (الجدول والعمود بيفضلوا خاملين في القاعدة)
  await run(`DELETE FROM sequences WHERE key='product_type'`);
  // ترحيل التسمية: «مسير» ← «كشف» (اسم الترقيم، ووصف قيود الرواتب القديمة)
  await run(`UPDATE sequences SET label='كشوف الرواتب' WHERE key='payroll' AND label LIKE '%مسير%'`);
  // ترحيل التسمية: «أوامر الشراء» ← «أوامر التوريد» (اسم الترقيم)
  await run(`UPDATE sequences SET label='أوامر التوريد' WHERE key='purchase_order' AND label='أوامر الشراء'`);
  // دورة اعتماد إذن التسليم: الأذون الموجودة وقت التفعيل معتبرة معتمدة (تاريخية) — مرة واحدة
  if (!await getSetting('dn_approvals_v1')) { await run('UPDATE delivery_notes SET legacy_ok=1'); await setSetting('dn_approvals_v1', '1'); }
  // ترحيل التسمية: «إذون الاستلام» ← «إذن استلام مواد» (اسم الترقيم)
  await run(`UPDATE sequences SET label='إذن استلام مواد' WHERE key='goods_receipt' AND label LIKE '%إذون الاستلام%'`);
  // ترحيل التسمية: «الخامات» ← «الأصناف» (اسم الترقيم)
  await run(`UPDATE sequences SET label='الأصناف' WHERE key='material' AND label='الخامات'`);
  await run(`UPDATE sequences SET label='فئات الأصناف' WHERE key='material_category' AND label='فئات الخامات'`);
  await run(`UPDATE journal_entries SET description=REPLACE(description,'مسير رواتب','كشف رواتب') WHERE source_type='payroll' AND description LIKE '%مسير رواتب%'`);
  // ترحيل كشوف الرواتب القديمة: مبالغ الإضافات/الاستقطاعات القديمة بتتحول لـ«إضافات أخرى/خصومات أخرى» (من غير ما الصافي يتغير)
  await run(`UPDATE payroll_lines SET other_additions=other_additions+additions, additions=0 WHERE additions<>0 AND additions_days=0`);
  await run(`UPDATE payroll_lines SET other_deductions=other_deductions+deductions, deductions=0 WHERE deductions<>0 AND deductions_days=0`);
  await seedTemplates();
  // ترحيل لمرة واحدة: رصيد «استلامات غير مفوترة» للإذون القديمة اللي لسه ماتفوترتش بيتنقل لحساب الموردين (الاستلام بقى بيدّين المورد/الخزينة مباشرة)
  if (!(await getSetting('grni_to_ap_done'))) {
    const accId = Number(await getSetting('acc_grni')), apId = Number(await getSetting('acc_ap'));
    if (accId && apId) {
      const rows = await all(`SELECT gr.id, gr.no, gr.supplier_id, SUM((gl.qty-gl.invoiced_qty)*gl.unit_price) v FROM goods_receipts gr JOIN goods_receipt_lines gl ON gl.receipt_id=gr.id
        WHERE gr.status='posted' GROUP BY gr.id, gr.no, gr.supplier_id HAVING ABS(SUM((gl.qty-gl.invoiced_qty)*gl.unit_price))>0.004 ORDER BY gr.id`);
      for (const r of rows) {
        const v = Math.round(r.v * 100) / 100;
        await postJournal({ date: today(), source_type: 'receipt_ap', source_id: r.id, description: `نقل استلام غير مفوتر ${r.no} لحساب الموردين`,
          lines: [{ account_id: accId, debit: v, credit: 0, supplier_id: r.supplier_id }, { account_id: apId, debit: 0, credit: v, supplier_id: r.supplier_id }] });
      }
    }
    await setSetting('grni_to_ap_done', '1');
  }
  // إزالة حساب «استلامات غير مفوترة» نهائياً: أي رصيد متبقي بيتنقل لحساب الموردين، وبعدين الربط والحساب بيتشالوا (أو بيتوقف لو عليه حركة قديمة)
  if (!(await getSetting('grni_removed'))) {
    const g = await get(`SELECT id FROM accounts WHERE code='2140' AND name LIKE '%غير مفوترة%'`); const apId = Number(await getSetting('acc_ap'));
    if (g && apId) {
      const rows = await all(`SELECT supplier_id, SUM(debit-credit) b FROM journal_lines WHERE account_id=? GROUP BY supplier_id HAVING ABS(SUM(debit-credit))>0.004`, g.id);
      for (const r of rows) {
        const v = Math.round(Math.abs(r.b) * 100) / 100; const dim = r.supplier_id ? { supplier_id: r.supplier_id } : {};
        await postJournal({ date: today(), source_type: 'grni_close', source_id: g.id, description: 'تسوية وإقفال حساب الاستلامات غير المفوترة لحساب الموردين',
          lines: r.b < 0 ? [{ account_id: g.id, debit: v, credit: 0, ...dim }, { account_id: apId, debit: 0, credit: v, ...dim }] : [{ account_id: g.id, debit: 0, credit: v, ...dim }, { account_id: apId, debit: v, credit: 0, ...dim }] });
      }
    }
    await run(`DELETE FROM settings WHERE key='acc_grni'`);
    if (g) { if (await inUse(g.id)) await run('UPDATE accounts SET active=0 WHERE id=?', g.id); else await run('DELETE FROM accounts WHERE id=?', g.id); }
    await setSetting('grni_removed', '1');
  }
  // ترحيل أسماء العملاء القديمة (نص في المشروع) إلى جدول العملاء وربطها
  const names = await all(`SELECT DISTINCT TRIM(client) n FROM projects WHERE client IS NOT NULL AND TRIM(client)<>'' AND client_id IS NULL`);
  for (const { n } of names) {
    let id = await val('SELECT id FROM clients WHERE name=?', n);
    if (!id) id = await insertRow('clients', { code: await nextNo('client'), name: n }, ['code', 'name']);
    await run('UPDATE projects SET client_id=? WHERE client_id IS NULL AND TRIM(client)=?', id, n);
  }
}

export async function seedAll({ withSamples = true } = {}) {
  await tx(async () => {
    await ensureBaseData();
    // الحسابات
    await applyChart(readChartFile()); await setSetting('coa_version', 'v2');
    const ids = Object.fromEntries((await all('SELECT id, code FROM accounts')).map((a) => [a.code, a.id]));
    for (const [k, code] of Object.entries(MAPPING)) await setSetting(k, ids[code]);
    // الإعدادات
    await setSetting('company_name', 'شركة سيف لصناعة مواد البناء');
    await setSetting('currency', 'ج.م');
    await setSetting('opening_date', '2026-11-01');
    await setSetting('opening_locked', '0');
    await setSetting('allow_negative_stock', '0'); await setSetting('allow_negative_cash', '0');
    // الفترات المالية 2026-2027
    const mon = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
    for (const y of [2026, 2027]) for (let m = 1; m <= 12; m++) {
      const last = new Date(Date.UTC(y, m, 0)).getUTCDate(); const mm = String(m).padStart(2, '0');
      await insertRow('fiscal_periods', { name: `${mon[m - 1]} ${y}`, start_date: `${y}-${mm}-01`, end_date: `${y}-${mm}-${last}` }, ['name', 'start_date', 'end_date']);
    }
    // التكويد الأساسي
    await insertRow('warehouses', { code: await nextNo('warehouse'), name: 'مخزن الأصناف الرئيسي', type: 'raw' }, ['code', 'name', 'type']);
    for (const [i, [name, acct]] of [['القوالب', '1223'], ['الصب', '1224'], ['التشطيب', '1225']].entries())
      await insertRow('stages', { code: await nextNo('stage'), name, seq: i + 1, account_id: ids[acct] }, ['code', 'name', 'seq', 'account_id']);
    await insertRow('treasuries', { code: await nextNo('treasury'), name: 'الخزينة الرئيسية', type: 'cash', account_id: ids['1211'] }, ['code', 'name', 'type', 'account_id']);
    await insertRow('treasuries', { code: await nextNo('treasury'), name: 'البنك', type: 'bank', account_id: ids['1212'] }, ['code', 'name', 'type', 'account_id']);
    for (const [name, cost_class, a] of [['نقل وتحميل أصناف', 'indirect', '5600'], ['صيانة معدات وقطع غيار', 'indirect', '5400'], ['كهرباء ومياه وغاز', 'indirect', '5500'],
      ['مصروف مباشر على مرحلة تصنيع', 'direct', null], ['إيجارات', 'admin', '6200'], ['اتصالات وإنترنت', 'admin', '6300'],
      ['مصروفات مكتبية', 'admin', '6400'], ['مصروفات متنوعة', 'admin', '6500']])
      await insertRow('expense_categories', { code: await nextNo('expense_category'), name, cost_class, account_id: a ? ids[a] : null }, ['code', 'name', 'cost_class', 'account_id']);
    // المستخدم الأول
    await insertRow('users', { username: 'admin', name: 'مدير النظام', pass_hash: hashPassword('admin123'), role: 'admin', modules: '[]', must_change: 1 }, ['username', 'name', 'pass_hash', 'role', 'modules', 'must_change']);

    // أصناف من شيت المخزون
    const mf = path.join(seedDir, 'materials.json');
    if (fs.existsSync(mf)) {
      const mats = JSON.parse(fs.readFileSync(mf, 'utf8'));
      const unitId = {}, catId = {};
      for (const m of mats) {
        if (!unitId[m.unit]) unitId[m.unit] = await insertRow('units', { code: await nextNo('unit'), name: m.unit }, ['code', 'name']);
        if (!catId[m.category]) catId[m.category] = await insertRow('material_categories', { code: await nextNo('material_category'), name: m.category }, ['code', 'name']);
        const id = await insertRow('materials', { code: await nextNo('material'), name: m.name, unit_id: unitId[m.unit], category_id: catId[m.category], notes: `شيت: ${m.sheet}` }, ['code', 'name', 'unit_id', 'category_id', 'notes']);
        await insertRow('opening_stock', { material_id: id, qty: m.qty, value: m.value, source: m.value_source, note: m.note }, ['material_id', 'qty', 'value', 'source', 'note']);
      }
    }
    const sf = path.join(seedDir, 'suggestions.json');
    if (withSamples && fs.existsSync(sf)) {
      const s = JSON.parse(fs.readFileSync(sf, 'utf8'));
      for (const n of s.suppliers) await insertRow('suppliers', { code: await nextNo('supplier'), name: n, notes: 'مقترح من شيت المخزون — راجعه' }, ['code', 'name', 'notes']);
      for (const n of s.projects) await insertRow('projects', { code: await nextNo('project'), name: n, notes: 'مقترح من شيت المخزون — راجعه' }, ['code', 'name', 'notes']);
      for (const n of s.custodians) await insertRow('custodians', { code: await nextNo('custodian'), name: n }, ['code', 'name']);
    }
  });
}

export async function isEmpty() { return !await val('SELECT COUNT(*) FROM users'); }
