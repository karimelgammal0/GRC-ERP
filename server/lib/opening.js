import { all, get, run, val, tx, insertRow, AppError, r2 } from '../db.js';
import { acc, getSetting, setSetting, assertOpenPeriod, audit } from './core.js';
import { postJournal, deleteJournals } from './gl.js';
import { addMove, settle } from './stock.js';

export const openingLocked = async () => await getSetting('opening_locked', '0') === '1';
export const defaultWarehouse = async () => {
  const w = await get(`SELECT id FROM warehouses WHERE type='raw' AND active=1 ORDER BY id LIMIT 1`);
  if (!w) throw new AppError('لا يوجد مخزن أصناف — أضف مخزن من الإعدادات');
  return w.id;
};

/** تطبيق (أو إعادة تطبيق) الأرصدة الافتتاحية: مخزون + موردين + خزن + عهد، والفرق على حساب الأرصدة الافتتاحية */
export async function applyOpening(user) {
  return await tx(async () => {
    if (await openingLocked()) throw new AppError('الأرصدة الافتتاحية مقفلة — اطلب من المدير فك القفل');
    const date = await getSetting('opening_date');
    await assertOpenPeriod(date);
    const oldPairs = (await all(`SELECT DISTINCT warehouse_id w, material_id m FROM stock_moves WHERE doc_type='opening'`)).map((r) => [r.w, r.m]);
    await deleteJournals('opening', 0);
    await run(`DELETE FROM stock_moves WHERE doc_type='opening'`);
    const pairs = [...oldPairs]; let inv = 0;
    // الرصيد الافتتاحي بيتسجّل في المخزن المربوط بفئة الصنف (لو في مخازن بفئات محددة)، وإلا في المخزن الافتراضي
    const whOfCat = {};
    for (const o of await all('SELECT o.*, m.category_id FROM opening_stock o JOIN materials m ON m.id=o.material_id WHERE o.qty>0 AND m.fg_item_id IS NULL ORDER BY o.material_id')) {
      const value = r2(o.value);
      if (!(o.category_id in whOfCat)) whOfCat[o.category_id] = o.category_id ? await val(`SELECT w.id FROM warehouse_categories wc JOIN warehouses w ON w.id=wc.warehouse_id WHERE wc.category_id=? AND w.type='raw' AND w.active=1 ORDER BY w.id LIMIT 1`, o.category_id) : null;
      const wh = whOfCat[o.category_id] || await defaultWarehouse();
      await addMove({ date, ord: 0, warehouse_id: wh, material_id: o.material_id, direction: 'in', qty: o.qty, value, doc_type: 'opening', doc_id: 0, line_id: o.material_id, party: 'رصيد افتتاحي', notes: o.note });
      pairs.push([wh, o.material_id]); inv += value;
    }
    // مخزن المنتجات التامة: رصيد افتتاحي لكل بند مشروع (بالقيمة المدخلة)
    const { fgWarehouse, fgMaterial } = await import('./phase3.js');
    let fgInv = 0;
    const fgRows = await all('SELECT o.*, i.name FROM opening_fg_stock o JOIN project_items i ON i.id=o.item_id WHERE o.qty>0 ORDER BY o.item_id');
    if (fgRows.length) {
      const fgWh = await fgWarehouse();
      for (const o of fgRows) {
        const mat = await fgMaterial(o.item_id); const value = r2(o.value);
        await addMove({ date, ord: 0, warehouse_id: fgWh, material_id: mat, direction: 'in', qty: o.qty, value, doc_type: 'opening', doc_id: 0, line_id: mat, party: 'رصيد افتتاحي', notes: o.note });
        pairs.push([fgWh, mat]); fgInv += value;
      }
    }
    await settle(pairs, { type: 'opening', id: 0 });
    const lines = []; let dr = 0, cr = 0;
    const push = (account_id, debit, credit, extra = {}) => { if (debit || credit) { lines.push({ account_id, debit, credit, description: 'رصيد افتتاحي', ...extra }); dr += debit; cr += credit; } };
    push(await acc('acc_inventory_raw'), r2(inv), 0);
    push(await acc('acc_fg'), r2(fgInv), 0);
    for (const s of await all('SELECT id, opening_balance b FROM suppliers WHERE opening_balance<>0')) s.b > 0 ? push(await acc('acc_ap'), 0, r2(s.b), { supplier_id: s.id }) : push(await acc('acc_ap'), r2(-s.b), 0, { supplier_id: s.id });
    for (const t of await all('SELECT id, account_id, opening_balance b FROM treasuries WHERE opening_balance<>0')) t.b > 0 ? push(t.account_id, r2(t.b), 0, { treasury_id: t.id }) : push(t.account_id, 0, r2(-t.b), { treasury_id: t.id });
    for (const c of await all('SELECT id, opening_balance b FROM custodians WHERE opening_balance<>0')) c.b > 0 ? push(await acc('acc_custody'), r2(c.b), 0, { custodian_id: c.id }) : push(await acc('acc_custody'), 0, r2(-c.b), { custodian_id: c.id });
    // سلف الموظفين (يومية وشهريين) أول المدة: مدين على حساب سلف العاملين بالعامل — وبتتخصم بعد كده من كشوف اليومية/الرواتب
    for (const e of await all('SELECT id, opening_advance b FROM employees WHERE opening_advance<>0')) e.b > 0 ? push(await acc('acc_employee_advances'), r2(e.b), 0, { employee_id: e.id }) : push(await acc('acc_employee_advances'), 0, r2(-e.b), { employee_id: e.id });
    const plug = r2(dr - cr);
    if (lines.length) {
      if (plug > 0) push(await acc('acc_opening_equity'), 0, plug); else if (plug < 0) push(await acc('acc_opening_equity'), -plug, 0);
      await postJournal({ date, type: 'opening', source_type: 'opening', source_id: 0, description: 'الأرصدة الافتتاحية', lines, user });
    }
    await audit(user, 'apply_opening', 'opening', 0, { stock: r2(inv), fg: r2(fgInv) });
    return { date, stock_value: r2(inv), fg_value: r2(fgInv), equity: plug };
  });
}

export async function lockOpening(user) {
  if (!(await all(`SELECT 1 FROM journal_entries WHERE source_type='opening' LIMIT 1`)).length && await val('SELECT COUNT(*) FROM opening_stock WHERE qty>0') + await val('SELECT COUNT(*) FROM opening_fg_stock WHERE qty>0') > 0)
    throw new AppError('طبّق الأرصدة الافتتاحية أولاً ثم اقفلها');
  await setSetting('opening_locked', '1'); await audit(user, 'lock_opening', 'opening', 0);
}
export async function unlockOpening(user) { await setSetting('opening_locked', '0'); await audit(user, 'unlock_opening', 'opening', 0); }
