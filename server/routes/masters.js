import { Router } from 'express';
import ExcelJS from 'exceljs';
import { all, get, run, val, tx, insertRow, updateRow, AppError } from '../db.js';
import { nextNo, audit } from '../lib/core.js';
import { can, maskEmployees } from '../lib/perms.js';

// صفحة الصلاحيات لكل كود (العاملين ليهم صفحتين: الموارد البشرية والإعدادات)
export const PAGE_OF = { units: 'units', material_categories: 'categories', materials: 'materials', warehouses: 'warehouses', clients: 'clients', projects: 'projects', project_items: 'project-items', deduction_types: 'deduction-types', stages: 'stages', finished_types: 'finished-types', sites: 'sites', suppliers: 'suppliers', treasuries: 'treasuries', custodians: 'custodians', expense_categories: 'expense-cats', payment_types: 'payment-types', receipt_types: 'receipt-types', employees: 'employees' };
const masterKeys = (name, action) => [`settings.${PAGE_OF[name]}.${action}`, ...(name === 'employees' ? [`hr.employees.${action}`] : [])];

const T = (k, l, t = 'text', extra = {}) => ({ k, l, t, ...extra });
const CLS = [['direct', 'مباشرة (مرحلة تصنيع)'], ['indirect', 'تكلفة غير مباشرة'], ['admin', 'مصروفات إدارية']];

/** مواصفات شاشات التكويد — الواجهة بتبني الفورم والجدول منها */
export const MASTERS = {
  units: { title: 'الوحدات', table: 'units', seq: 'unit',
    fields: [T('name', 'الاسم', 'text', { req: 1 }), T('sub_unit_id', 'الوحدة الفرعية (اختياري)', 'fk', { ref: 'units' }), T('sub_factor', 'المعدل: 1 وحدة رئيسية = كم فرعية', 'number', { min: 0 })],
    cols: ['code', 'name', 'sub_unit_id', 'sub_factor'], used: [['materials', 'unit_id'], ['project_items', 'unit_id'], ['units', 'sub_unit_id']] },
  material_categories: { title: 'فئات الأصناف', table: 'material_categories', seq: 'material_category', fields: [T('name', 'الاسم', 'text', { req: 1 })], cols: ['code', 'name'], used: [['materials', 'category_id'], ['project_items', 'category_id']] },
  materials: {
    title: 'الأصناف', table: 'materials', seq: 'material',
    fields: [T('name', 'اسم الصنف', 'text', { req: 1 }), T('category_id', 'الفئة', 'fk', { ref: 'material_categories' }), T('unit_id', 'وحدة القياس', 'fk', { ref: 'units', req: 1 }),
      T('min_qty', 'حد الطلب (تنبيه)', 'number', { def: 0 }), T('notes', 'ملاحظات', 'textarea')],
    cols: ['code', 'name', 'category_id', 'unit_id', 'min_qty'],
    used: [['stock_moves', 'material_id'], ['purchase_request_lines', 'material_id'], ['purchase_order_lines', 'material_id'], ['goods_receipt_lines', 'material_id'], ['purchase_invoice_lines', 'material_id'], ['stock_issue_lines', 'material_id'], ['stock_adjustment_lines', 'material_id'], ['purchase_return_lines', 'material_id']],
  },
  warehouses: { title: 'المخازن', table: 'warehouses', seq: 'warehouse', fields: [T('name', 'الاسم', 'text', { req: 1 }), T('type', 'النوع', 'select', { options: [['raw', 'مخزن أصناف'], ['finished', 'مخزن منتجات تامة']] }),
      T('zero_cost_transfer', 'تحويل بدون تكلفة (سقالات / معدات بترجع)', 'select', { options: [['0', 'لا'], ['1', 'نعم']], help: 'لو «نعم»: التحويل لموقع من المخزن ده والتحويل الوارد ليه بيتسجل بقيد بقيمة صفر (بيان: تحويل) ومبيتحمّلش على تكلفة المشروع.' }),
      T('category_ids', 'فئات الأصناف المسموحة في المخزن', 'multifk', { ref: 'material_categories', wide: true, help: 'الأصناف اللي فئتها مختارة هنا بس هي اللي هتظهر عند الصرف والتحويل من المخزن ده. سيبها فاضية = كل الأصناف.' })], cols: ['code', 'name', 'type', 'zero_cost_transfer', 'category_ids'], used: [['stock_moves', 'warehouse_id']] },
  suppliers: {
    title: 'الموردين', table: 'suppliers', seq: 'supplier',
    fields: [T('name', 'اسم المورد', 'text', { req: 1 }), T('phone', 'الهاتف'), T('address', 'العنوان'), T('tax_no', 'الرقم الضريبي'), T('credit_days', 'مدة الائتمان (يوم)', 'number', { def: 0 }), T('notes', 'ملاحظات', 'textarea')],
    cols: ['code', 'name', 'phone', 'credit_days'], used: [['purchase_invoices', 'supplier_id'], ['goods_receipts', 'supplier_id'], ['purchase_orders', 'supplier_id'], ['purchase_requests', 'supplier_id'], ['vouchers', 'supplier_id'], ['purchase_returns', 'supplier_id']],
  },
  projects: {
    title: 'المشروعات', table: 'projects', seq: 'project',
    fields: [T('name', 'اسم المشروع', 'text', { req: 1 }), T('client_id', 'العميل', 'fk', { ref: 'clients' }), T('start_date', 'تاريخ البدء', 'date'), T('end_date', 'تاريخ الانتهاء المتوقع', 'date'),
      T('status', 'الحالة', 'select', { options: [['active', 'جارٍ'], ['done', 'مكتمل'], ['hold', 'متوقف']] }), T('notes', 'ملاحظات', 'textarea')],
    cols: ['code', 'name', 'client_id', 'status'], used: [['project_items', 'project_id'], ['stock_issues', 'project_id'], ['cost_lines', 'project_id'], ['sites', 'project_id']],
  },
  project_items: {
    title: 'بنود المشروعات', table: 'project_items', seq: 'project_item',
    fields: [T('project_id', 'المشروع', 'fk', { ref: 'projects', req: 1 }), T('name', 'اسم البند', 'text', { req: 1 }), T('unit_id', 'الوحدة', 'fk', { ref: 'units' }),
      T('area_m2', 'المتر المسطح للقطعة الواحدة (م²)', 'number', { help: 'بيتحسب عليه توزيع التكلفة ومتر الإنتاج التام — مطلوب لأي بند هيتسجّل له إنتاج' }),
      T('kind', 'نوع المنتج التام (يحدد سعر المتر)', 'select', { optionsFrom: 'finished_types', req: 1 }),
      T('category_id', 'فئة الأصناف (للمنتج التام)', 'fk', { ref: 'material_categories', help: 'بتتطبّق على صنف المنتج التام في مخزن المنتجات التامة — بتظهر في أرصدة مخزن التام وبتفلتر بيها، وتقدر تفتح كارت الصنف للمنتج التام' }), T('notes', 'ملاحظات', 'textarea')],
    cols: ['code', 'name', 'project_id', 'unit_id', 'area_m2', 'kind', 'category_id'], used: [['production_log_lines', 'item_id'], ['delivery_note_lines', 'item_id'], ['stock_issues', 'item_id'], ['stock_issue_lines', 'item_id'], ['cost_lines', 'item_id'], ['labor_sheet_lines', 'item_id']],
  },
  deduction_types: {
    title: 'الخصومات والإضافات (للمستخلص)', table: 'deduction_types', seq: 'deduction_type',
    fields: [T('name', 'الاسم', 'text', { req: 1 }), T('kind', 'النوع', 'select', { options: [['deduction', 'خصم'], ['addition', 'إضافة']], def: 'deduction' }),
      T('method', 'طريقة الحساب', 'select', { options: [['percent', 'نسبة % من إجمالي المستخلص'], ['amount', 'مبلغ ثابت']], def: 'percent' }), T('value', 'القيمة الافتراضية', 'number', { def: 0, help: 'نسبة أو مبلغ — تقدر تعدّلها على المستخلص نفسه' }),
      T('account_id', 'الحساب المقابل (محتجز، منبع، دفعة مقدمة، ضريبة…)', 'fk', { ref: 'accounts', req: 1 }), T('notes', 'ملاحظات', 'textarea')],
    cols: ['code', 'name', 'kind', 'method', 'value', 'account_id'], used: [['client_certificate_adjustments', 'type_id']],
  },
  stages: {
    title: 'مراحل التصنيع', table: 'stages', seq: 'stage',
    fields: [T('name', 'اسم المرحلة', 'text', { req: 1 }), T('parent_id', 'المرحلة الرئيسية (للمرحلة الفرعية فقط — مثلاً الصب أو التشطيب)', 'fk', { ref: 'stages' }), T('seq', 'الترتيب', 'number', { def: 1 }), T('account_id', 'حساب إنتاج تحت التشغيل (للفرعية: بيتاخد من الرئيسية لو سيبته فاضي)', 'fk', { ref: 'accounts' })],
    cols: ['code', 'name', 'parent_id', 'seq', 'account_id'], used: [['stages', 'parent_id'], ['stock_issues', 'stage_id'], ['stock_issue_lines', 'stage_id'], ['cost_lines', 'stage_id'], ['employees', 'default_stage_id'], ['labor_sheet_lines', 'stage_id']],
  },
  finished_types: {
    title: 'نوع المنتج التام', table: 'finished_types', seq: 'fg_type',
    fields: [T('name', 'نوع المنتج التام (مثلاً GRC / GRP)', 'text', { req: 1 }), T('notes', 'ملاحظات', 'textarea')],
    cols: ['code', 'name', 'notes'], used: [],
  },
  sites: {
    title: 'المواقع', table: 'sites', seq: 'site',
    fields: [T('name', 'اسم الموقع', 'text', { req: 1 }), T('project_id', 'المشروع', 'fk', { ref: 'projects' }), T('address', 'العنوان')],
    cols: ['code', 'name', 'project_id', 'address'], used: [['stock_issues', 'site_id'], ['cost_lines', 'site_id']],
  },
  treasuries: {
    title: 'الخزن والبنوك', table: 'treasuries', seq: 'treasury',
    fields: [T('name', 'الاسم', 'text', { req: 1 }), T('type', 'النوع', 'select', { options: [['cash', 'خزينة نقدية'], ['bank', 'حساب بنكي']] }), T('account_id', 'حساب الأستاذ', 'fk', { ref: 'accounts', req: 1 })],
    cols: ['code', 'name', 'type', 'account_id'], used: [['vouchers', 'treasury_id'], ['vouchers', 'to_treasury_id'], ['purchase_invoices', 'treasury_id']],
  },
  custodians: {
    title: 'العهد', table: 'custodians', seq: 'custodian',
    fields: [T('employee_id', 'الموظف (صاحب العهدة)', 'fk', { ref: 'employees', fills: 'name', help: 'اختر الموظف وهيتعبّى الاسم تلقائياً — أو سيبه فاضي واكتب اسم شخص من برّه الشركة' }),
      T('name', 'الاسم (يتعبّى من الموظف)', 'text'), T('phone', 'الهاتف')],
    cols: ['code', 'employee_id', 'name', 'phone'], used: [['vouchers', 'custodian_id'], ['purchase_invoices', 'custodian_id']],
  },
  clients: {
    title: 'العملاء', table: 'clients', seq: 'client',
    fields: [T('name', 'اسم العميل', 'text', { req: 1 }), T('phone', 'الهاتف'), T('address', 'العنوان'), T('tax_no', 'الرقم الضريبي'), T('notes', 'ملاحظات', 'textarea')],
    cols: ['code', 'name', 'phone', 'tax_no'], used: [['projects', 'client_id']],
  },
  expense_categories: {
    title: 'المصروفات', table: 'expense_categories', seq: 'expense_category',
    fields: [T('name', 'الاسم', 'text', { req: 1 }), T('cost_class', 'التصنيف', 'select', { options: CLS }), T('account_id', 'حساب المصروف (غير المباشر والإداري)', 'fk', { ref: 'accounts' })],
    cols: ['code', 'name', 'cost_class', 'account_id'], used: [['vouchers', 'category_id'], ['cost_lines', 'category_id']],
  },
  payment_types: {
    title: 'أنواع المدفوعات', table: 'payment_types', seq: 'payment_type',
    fields: [T('name', 'اسم النوع', 'text', { req: 1 }),
      T('link', 'يرتبط بجدول', 'select', { req: 1, options: [['supplier', 'الموردين'], ['expense', 'فئات المصروفات'], ['client', 'العملاء'], ['employee', 'العاملين'], ['custodian', 'أصحاب العهد'], ['account', 'حسابات دليل الحسابات']] })],
    cols: ['code', 'name', 'link'], used: [['voucher_lines', 'payment_type_id']],
  },
  receipt_types: {
    title: 'أنواع المقبوضات', table: 'receipt_types', seq: 'receipt_type',
    fields: [T('name', 'اسم النوع', 'text', { req: 1 }),
      T('link', 'يرتبط بجدول', 'select', { req: 1, options: [['client', 'العملاء'], ['supplier', 'الموردين'], ['employee', 'العاملين'], ['custodian', 'أصحاب العهد'], ['account', 'حسابات دليل الحسابات']] })],
    cols: ['code', 'name', 'link'], used: [['voucher_lines', 'payment_type_id']],
  },
  employees: {
    title: 'العاملين', table: 'employees', seq: 'employee',
    fields: [T('name', 'الاسم', 'text', { req: 1 }), T('emp_type', 'نوع العمالة', 'select', { options: [['daily', 'يومية'], ['monthly', 'شهرية']] }),
      T('cost_class', 'تصنيف التكلفة', 'select', { options: CLS }), T('default_stage_id', 'المرحلة الافتراضية (للمباشرة)', 'fk', { ref: 'stages' }),
      T('daily_rate', 'أجر اليوم', 'number', { def: 0 }), T('monthly_salary', 'المرتب الشهري', 'number', { def: 0 }), T('ext_installment', 'قسط السلفة الخارجية', 'number', { def: 0 }), T('job_title', 'الوظيفة/الحرفة'), T('phone', 'الهاتف'), T('hire_date', 'تاريخ التعيين', 'date')],
    cols: ['code', 'name', 'emp_type', 'cost_class', 'default_stage_id', 'daily_rate', 'monthly_salary', 'ext_installment'], used: [['labor_sheet_lines', 'employee_id'], ['payroll_lines', 'employee_id']],
  },
};

const allowed = (M) => ['code', 'active', ...M.fields.filter((f) => f.t !== 'multifk').map((f) => f.k)];

/** حقول الربط متعدد القيم (many-to-many) */
/** فئة بند المشروع بتتطبّق على صنف المنتج التام المقابل له (لو موجود) عشان يظهر بفئته في أرصدة مخزن التام وكارت الصنف */
const syncFgCategory = async (name, id) => { if (name === 'project_items') await run('UPDATE materials SET category_id=(SELECT category_id FROM project_items WHERE id=?) WHERE fg_item_id=?', id, id); };
const LINKS = { warehouses: { table: 'warehouse_categories', col: 'warehouse_id', other: 'category_id', field: 'category_ids', ref: 'material_categories' } };
async function saveLinks(name, id, body) {
  const L = LINKS[name]; if (!L || body[L.field] === undefined) return;
  const ids = [...new Set((Array.isArray(body[L.field]) ? body[L.field] : []).map(Number).filter(Number.isInteger))];
  for (const x of ids) if (!await get(`SELECT 1 FROM ${L.ref} WHERE id=?`, x)) throw new AppError('فئة الأصناف غير موجودة');
  await run(`DELETE FROM ${L.table} WHERE ${L.col}=?`, id);
  for (const x of ids) await run(`INSERT INTO ${L.table}(${L.col},${L.other}) VALUES(?,?)`, id, x);
}
/** يضيف حقول الربط (مصفوفات ids) على صفوف الجدول */
export async function withLinks(name, rows) {
  const L = LINKS[name]; if (!L) return rows;
  const m = {}; for (const r of await all(`SELECT ${L.col} a, ${L.other} b FROM ${L.table} ORDER BY ${L.other}`)) (m[r.a] ||= []).push(r.b);
  return rows.map((r) => ({ ...r, [L.field]: m[r.id] || [] }));
}

function clean(M, body, isNew) {
  const o = {};
  for (const f of M.fields) {
    if (f.t === 'multifk') continue;
    let v = body[f.k];
    if (v === undefined) continue;
    if (v === '' || v === null) v = f.def ?? null;   // الأعمدة الرقمية NOT NULL بتاخد قيمتها الافتراضية لو اتساب الحقل فاضي
    else if (f.t === 'number' || f.t === 'fk') v = Number(v);
    if (f.req && (v === null || v === undefined || Number.isNaN(v))) throw new AppError(`الحقل «${f.l}» مطلوب`);
    o[f.k] = v;
  }
  if (isNew) for (const f of M.fields) if (f.req && f.t !== 'multifk' && (o[f.k] === undefined)) throw new AppError(`الحقل «${f.l}» مطلوب`);
  if (body.active !== undefined) o.active = body.active ? 1 : 0;
  return o;
}

/** وحدة فرعية + معدل: الاتنين مع بعض أو ولا واحد، المعدل > 0، والوحدة الفرعية غير الوحدة نفسها ولا بتحوّل ترجع للرئيسية */
export async function checkUnitConversion(o, id) {
  const cur = id ? await get('SELECT * FROM units WHERE id=?', id) : {};
  const m = { ...cur, ...o };
  const sub = m.sub_unit_id ?? null, f = m.sub_factor ?? null;
  if (sub === null && f === null) { o.sub_unit_id = null; o.sub_factor = null; return; }
  if (sub === null || f === null) throw new AppError('حدّد الوحدة الفرعية والمعدل معاً (أو سيبهم فاضيين)');
  if (!(Number(f) > 0)) throw new AppError('المعدل لازم يكون أكبر من صفر');
  if (id && Number(sub) === Number(id)) throw new AppError('الوحدة الفرعية لا يمكن أن تكون هي نفس الوحدة');
  const s = await get('SELECT id, name, sub_unit_id FROM units WHERE id=?', Number(sub));
  if (!s) throw new AppError('الوحدة الفرعية غير موجودة');
  if (id && s.sub_unit_id !== null && Number(s.sub_unit_id) === Number(id)) throw new AppError(`«${s.name}» نفسها وحدتها الفرعية هي هذه الوحدة — التحويل دائري`);
}

/** نوع المنتج مستخدم لو بند مشروع أو سعر متر شهري بيحمل نفس الاسم */
const ptUsed = async (nm) => (await val('SELECT COUNT(*) FROM project_items WHERE kind=?', nm)) > 0 || (await val('SELECT COUNT(*) FROM unit_cost_periods WHERE kind=?', nm)) > 0;
async function extraChecks(name, o, id) {
  if (name === 'stages') {
    const cur = id ? await get('SELECT * FROM stages WHERE id=?', id) : {}; const m = { ...cur, ...o };
    if (m.parent_id) {
      const par = await get('SELECT id, parent_id, account_id FROM stages WHERE id=?', Number(m.parent_id));
      if (!par) throw new AppError('المرحلة الرئيسية غير موجودة');
      if (id && Number(m.parent_id) === Number(id)) throw new AppError('المرحلة لا يمكن أن تكون فرعية من نفسها');
      if (par.parent_id) throw new AppError('المرحلة الرئيسية المختارة هي نفسها مرحلة فرعية — المستوى واحد بس');
      if (id && await val('SELECT COUNT(*) FROM stages WHERE parent_id=?', id) > 0) throw new AppError('المرحلة دي ليها مراحل فرعية — مينفعش تبقى فرعية من مرحلة تانية');
    }
    if (!m.account_id) throw new AppError('الحقل «حساب إنتاج تحت التشغيل» مطلوب');
  }
  if (name === 'project_items' && o.kind !== undefined) {
    const prev = id ? await val('SELECT kind FROM project_items WHERE id=?', id) : null;
    if (o.kind !== prev && !(await val('SELECT COUNT(*) FROM finished_types WHERE active=1 AND name=?', o.kind))) throw new AppError('اختر نوع منتج تام متكوّد (الإعدادات ← نوع المنتج التام)');
  }
  if (name === 'finished_types') {
    const nm = String(o.name ?? '').trim();
    if (o.name !== undefined) {
      if (await val('SELECT COUNT(*) FROM finished_types WHERE UPPER(name)=UPPER(?) AND id<>?', nm, id || 0) > 0) throw new AppError('نوع المنتج ده متكوّد بالفعل');
      const cur = id ? await get('SELECT name FROM finished_types WHERE id=?', id) : null;
      if (cur && cur.name !== nm && await ptUsed(cur.name)) throw new AppError(`«${cur.name}» مستخدم في بنود مشروعات أو أسعار متر — مينفعش تغيّر اسمه (عطّله وكوّد نوع جديد)`);
      o.name = nm;
    }
  }
  if (name === 'units') await checkUnitConversion(o, id);
  if (name === 'custodians') {
    const cur = id ? await get('SELECT * FROM custodians WHERE id=?', id) : {};
    const m = { ...cur, ...o };
    if (!m.employee_id && !String(m.name || '').trim()) throw new AppError('اختر الموظف أو اكتب اسم صاحب العهدة');
    if (m.employee_id) {
      const dup = await get('SELECT code, name FROM custodians WHERE employee_id=? AND active=1 AND id<>?', m.employee_id, id || 0);
      if (dup) throw new AppError(`الموظف ده له عهدة بالفعل: ${dup.code} — ${dup.name}`);
    }
  }
  if (name === 'employees') {
    const cur = id ? await get('SELECT * FROM employees WHERE id=?', id) : {};
    const m = { ...cur, ...o };
    if (m.cost_class === 'direct' && !m.default_stage_id) throw new AppError('العامل بتكلفة مباشرة لازم له مرحلة افتراضية');
  }
  if (name === 'expense_categories') {
    const cur = id ? await get('SELECT * FROM expense_categories WHERE id=?', id) : {};
    const m = { ...cur, ...o };
    if (m.cost_class !== 'direct' && !m.account_id) throw new AppError('فئات المصروفات غير المباشرة والإدارية لازم تتربط بحساب');
  }
  if (name === 'payment_types') {
    const cur = id ? await get('SELECT * FROM payment_types WHERE id=?', id) : {};
    const m = { ...cur, ...o };
    if (id && cur.link !== m.link && await val('SELECT COUNT(*) FROM voucher_lines WHERE payment_type_id=?', id) > 0) throw new AppError('النوع ده اتستخدم في سندات — مينفعش تغيّر الجدول المرتبط بيه');
  }
  if (name === 'receipt_types') {
    const cur = id ? await get('SELECT * FROM receipt_types WHERE id=?', id) : {};
    const m = { ...cur, ...o };
    if (id && cur.link !== m.link && await val(`SELECT COUNT(*) FROM voucher_lines l JOIN vouchers v ON v.id=l.voucher_id WHERE v.kind='collection' AND l.payment_type_id=?`, id) > 0) throw new AppError('النوع ده اتستخدم في سندات — مينفعش تغيّر الجدول المرتبط بيه');
  }
  if (name === 'treasuries' || name === 'stages') {
    const a = o.account_id && await get('SELECT postable FROM accounts WHERE id=?', o.account_id);
    if (o.account_id && (!a || !a.postable)) throw new AppError('اختر حساب فرعي (يقبل قيود)');
  }
}

// صاحب العهدة: لو اتحدد موظف ولم يُكتب اسم، الاسم بيتاخد من الموظف
async function prefill(name, body) {
  // مرحلة فرعية بدون حساب: ترث حساب إنتاج تحت التشغيل من المرحلة الرئيسية
  if (name === 'stages' && body.parent_id && !body.account_id) body.account_id = await val('SELECT account_id FROM stages WHERE id=?', Number(body.parent_id)) || null;
  if (name === 'custodians' && body.employee_id && !String(body.name || '').trim()) body.name = await val('SELECT name FROM employees WHERE id=?', Number(body.employee_id)) || '';
}
export async function masterRouter() {
  const r = Router();
  // القراءة للكل (الشاشات محتاجة القوائم)؛ الكتابة لصلاحية الإعدادات (والعاملين تتاح للموارد البشرية)
  r.use((req, res, next) => {
    if (req.method === 'GET') return next();
    const name = req.path.split('/')[1]; const action = { POST: 'create', PUT: 'edit', DELETE: 'delete' }[req.method];
    if (PAGE_OF[name] && action && can(req.user, masterKeys(name, action))) return next();
    res.status(403).json({ error: 'ليس لديك صلاحية على هذا التكويد' });
  });
  // ---------- بنود المشروعات: نموذج Excel + رفع جماعي ----------
  const HEAD = ['كود المشروع', 'اسم المشروع', 'اسم البند', 'الكمية', 'الوحدة', 'ملاحظات']; const TPL_ROWS = 500;
  r.get('/project_items/template', async (req, res) => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('البنود', { views: [{ rightToLeft: true, state: 'frozen', ySplit: 1 }] });
    const ref = wb.addWorksheet('قوائم مرجعية', { views: [{ rightToLeft: true }] });
    const lst = wb.addWorksheet('_الوحدات', { state: 'hidden' });
    ws.columns = HEAD.map((h, i) => ({ header: h, key: 'c' + i, width: [16, 30, 40, 12, 14, 30][i] }));
    ws.getRow(1).font = { bold: true }; ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE2E8F0' } };
    const projects = await all('SELECT code, name FROM projects WHERE active=1 ORDER BY code'); const units = await all('SELECT name FROM units WHERE active=1 ORDER BY code');
    ref.columns = [{ header: 'كود المشروع', width: 16 }, { header: 'اسم المشروع', width: 36 }]; ref.getRow(1).font = { bold: true };
    projects.forEach((p) => ref.addRow([p.code, p.name]));
    units.forEach((u) => lst.addRow([u.name]));
    const uRange = `'_الوحدات'!$A$1:$A$${Math.max(units.length, 1)}`;
    for (let n = 2; n <= TPL_ROWS + 1; n++) {
      ws.getCell(`B${n}`).value = { formula: `IF(A${n}="","",IFERROR(VLOOKUP(A${n},'قوائم مرجعية'!$A:$B,2,FALSE),"كود غير موجود"))` };
      ws.getCell(`B${n}`).font = { color: { argb: 'FF475569' } };
      ws.getCell(`E${n}`).dataValidation = { type: 'list', allowBlank: true, formulae: [uRange], showErrorMessage: true, errorTitle: 'وحدة غير صحيحة', error: 'اختر الوحدة من القائمة' };
    }
    res.setHeader('content-type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('content-disposition', "attachment; filename*=UTF-8''" + encodeURIComponent('نموذج-بنود-المشروعات.xlsx'));
    await wb.xlsx.write(res); res.end();
  });
  r.post('/project_items/import', async (req, res) => {
    if (!req.body?.file) throw new AppError('ارفع ملف Excel');
    const wb = new ExcelJS.Workbook();
    try { await wb.xlsx.load(Buffer.from(req.body.file, 'base64')); } catch { throw new AppError('الملف مش Excel صالح (.xlsx)'); }
    const ws = wb.worksheets[0]; if (!ws) throw new AppError('الملف فاضي');
    const cell = (row, i) => { let v = row.getCell(i).value; if (v && typeof v === 'object') v = v.result ?? v.text ?? (v.richText ? v.richText.map((x) => x.text).join('') : ''); return v === null || v === undefined ? '' : String(v).trim(); };
    const projects = await all('SELECT id, code, name FROM projects'); const units = await all('SELECT id, code, name FROM units');
    const pBy = new Map(); for (const p of projects) { pBy.set(p.code.toLowerCase(), p.id); if (!pBy.has(p.name.toLowerCase())) pBy.set(p.name.toLowerCase(), p.id); }
    const uBy = new Map(); for (const u of units) { uBy.set(u.name.toLowerCase(), u.id); uBy.set(u.code.toLowerCase(), u.id); }
    const rows = [], errors = [];
    ws.eachRow((row, n) => {
      if (n === 1) return;
      const [pc, name, q, un, notes] = [1, 3, 4, 5, 6].map((i) => cell(row, i));
      if (!pc && !name && !q && !un && !notes) return;
      const err = (m) => errors.push(`صف ${n}: ${m}`);
      const pid = pBy.get(pc.toLowerCase()); if (!pc) err('كود المشروع فاضي'); else if (!pid) err(`المشروع «${pc}» غير موجود`);
      if (!name) err('اسم البند فاضي');
      let qty = null; if (q !== '') { qty = Number(q.replace(/,/g, '')); if (Number.isNaN(qty)) { err(`الكمية «${q}» مش رقم`); qty = null; } }
      let uid = null; if (un) { uid = uBy.get(un.toLowerCase()); if (!uid) err(`الوحدة «${un}» غير موجودة`); }
      rows.push({ project_id: pid, name, qty, unit_id: uid || null, notes: notes || null });
    });
    if (!rows.length) throw new AppError('مفيش بنود في الملف');
    if (errors.length) throw new AppError(`في ${errors.length} خطأ — لم يتم رفع أي بند:\n` + errors.slice(0, 15).join('\n') + (errors.length > 15 ? '\n…' : ''));
    const M = MASTERS.project_items;
    await tx(async () => { for (const o of rows) await insertRow(M.table, { ...o, code: await nextNo(M.seq) }, [...allowed(M), 'qty']); });   // «الكمية» في المقايسة بتتخزّن كمية المقايسة للبند
    await audit(req.user, 'import', M.table, 0, { count: rows.length });
    res.json({ count: rows.length, message: `تم رفع ${rows.length} بند` });
  });
  r.get('/:name', async (req, res) => {
    const M = MASTERS[req.params.name]; if (!M) throw new AppError('غير موجود', 404);
    const rows = await withLinks(req.params.name, await all(`SELECT * FROM ${M.table} ${req.params.name === 'materials' ? 'WHERE fg_item_id IS NULL' : ''} ORDER BY code`));
    res.json(req.params.name === 'employees' ? maskEmployees(rows, req.user) : rows);
  });
  await r.post('/:name', async (req, res) => {
    const M = MASTERS[req.params.name]; if (!M) throw new AppError('غير موجود', 404);
    await prefill(req.params.name, req.body);
    const o = clean(M, req.body, true); await extraChecks(req.params.name, o, null);
    const code = (req.body.code || '').trim() || await nextNo(M.seq);
    if (await get(`SELECT 1 FROM ${M.table} WHERE code=?`, code)) throw new AppError(`الكود ${code} مستخدم من قبل`);
    const id = await tx(async () => { const nid = await insertRow(M.table, { ...o, code }, allowed(M)); await saveLinks(req.params.name, nid, req.body); await syncFgCategory(req.params.name, nid); return nid; });
    await audit(req.user, 'create', M.table, id, { code });
    res.json((await withLinks(req.params.name, [await get(`SELECT * FROM ${M.table} WHERE id=?`, id)]))[0]);
  });
  r.put('/:name/:id', async (req, res) => {
    const M = MASTERS[req.params.name]; if (!M) throw new AppError('غير موجود', 404);
    const id = Number(req.params.id);
    if (!await get(`SELECT 1 FROM ${M.table} WHERE id=?`, id)) throw new AppError('غير موجود', 404);
    await prefill(req.params.name, req.body);
    const o = clean(M, req.body, false); await extraChecks(req.params.name, o, id);
    if (req.body.code !== undefined) {
      const code = String(req.body.code).trim();
      if (!code) throw new AppError('الكود لا يمكن أن يكون فارغاً');
      if (await get(`SELECT 1 FROM ${M.table} WHERE code=? AND id<>?`, code, id)) throw new AppError(`الكود ${code} مستخدم من قبل`);
      o.code = code;
    }
    await tx(async () => { await updateRow(M.table, id, o, allowed(M)); await saveLinks(req.params.name, id, req.body); await syncFgCategory(req.params.name, id); });
    await audit(req.user, 'edit', M.table, id);
    res.json((await withLinks(req.params.name, [await get(`SELECT * FROM ${M.table} WHERE id=?`, id)]))[0]);
  });
  r.delete('/:name/:id', async (req, res) => {
    const M = MASTERS[req.params.name]; if (!M) throw new AppError('غير موجود', 404);
    const id = Number(req.params.id);
    let used = req.params.name === 'finished_types' && await ptUsed(await val('SELECT name FROM finished_types WHERE id=?', id));
    if (!used) for (const [t, c] of M.used || []) if (await val(`SELECT COUNT(*) FROM ${t} WHERE ${c}=?`, id) > 0) { used = true; break; }
    if (used) { await run(`UPDATE ${M.table} SET active=0 WHERE id=?`, id); await audit(req.user, 'deactivate', M.table, id); return res.json({ deactivated: true, message: 'الكود مستخدم في حركات — تم تعطيله بدلاً من حذفه' }); }
    await run(`DELETE FROM ${M.table} WHERE id=?`, id); await audit(req.user, 'delete', M.table, id);
    res.json({ deleted: true });
  });
  return r;
}
