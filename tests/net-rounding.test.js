// الصافي (يوميات العمالة + الرواتب الشهرية) بيتقرّب لأقرب رقم صحيح من غير قروش، والقيد يفضل متزن
process.env.DATABASE_URL = ''; process.env.PGLITE_MEMORY = '1'; process.env.NO_LISTEN = '1';
const { all, val, initSchema, insertRow } = await import('../server/db.js');
await initSchema();
const { seedAll } = await import('../server/lib/seed.js');
const { saveDoc } = await import('../server/lib/docs.js');
await seedAll();
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('  ✗ FAIL:', m); } };
const U = { id: 1, username: 'test' };
const [s1, s2] = (await all('SELECT id FROM stages ORDER BY seq LIMIT 2')).map((x) => x.id);
const bal = async (type, id) => (await all('SELECT j.debit, j.credit FROM journal_lines j JOIN journal_entries e ON e.id=j.entry_id WHERE e.source_type=? AND e.source_id=?', type, id)).reduce((a, x) => a + Number(x.debit) - Number(x.credit), 0);

// يومية: 2.5 يوم × 133.33 + 1 يوم سهر + إضافة 10.25 − سلفة 7.1 → غير صحيح، لازم يتقرّب
const e1 = await insertRow('employees', { code: 'E-R1', name: 'عامل كسور', emp_type: 'daily', cost_class: 'direct', daily_rate: 133.33 }, ['code', 'name', 'emp_type', 'cost_class', 'daily_rate']);
const sh = await saveDoc('labor_sheet', { date: '2026-11-24', period_from: '2026-11-01', period_to: '2026-11-14', lines: [
  { employee_id: e1, days: 1.5, stage_id: s1, advance: 7.1, other_additions: 10.25 },
  { employee_id: e1, days: 1, ot_days: 1, stage_id: s2 },
] }, null, U);
const sid = sh.id ?? sh;
const exact = 3.5 * 133.33 + 10.25 - 7.1; // 469.805
const total = Number(await val('SELECT total FROM labor_sheets WHERE id=?', sid));
ok(total === Math.round(exact), `إجمالي الكشف صحيح (${total} = ${Math.round(exact)})`);
ok(Number.isInteger(total), 'الإجمالي من غير قروش');
ok(Math.abs(await bal('labor', sid)) < 0.005, 'قيد اليومية متزن بعد التقريب');

// رواتب: 5000 ÷ 30 × 2 إضافة − خصم 1 يوم + إضافات أخرى 0.4 → كسور
const e2 = await insertRow('employees', { code: 'E-R2', name: 'موظف كسور', emp_type: 'monthly', cost_class: 'indirect', monthly_salary: 5000 }, ['code', 'name', 'emp_type', 'cost_class', 'monthly_salary']);
const pr = await saveDoc('payroll', { month: '2026-11', date: '2026-11-30', lines: [{ employee_id: e2, base: 5000, additions_days: 2, deductions_days: 1, other_additions: 0.4 }] }, null, U);
const pid = pr.id ?? pr;
const pl = (await all('SELECT net FROM payroll_lines WHERE run_id=?', pid))[0];
ok(Number(pl.net) === Math.round(5000 + 5000 / 30 - 0 + 0.4), 'صافي الراتب متقرّب لأقرب رقم صحيح');
ok(Number(await val('SELECT net FROM payroll_runs WHERE id=?', pid)) === Number(pl.net), 'إجمالي الكشف = صافي الراتب');
ok(Math.abs(await bal('payroll', pid)) < 0.005, 'قيد الرواتب متزن بعد التقريب');
// كشف الرواتب المعتمد بيتقفل، وإعادة الفتح بتسمح بتعديل واحد وبعدها يتقفل تاني
let locked = false; try { await saveDoc('payroll', { month: '2026-11', date: '2026-11-30', lines: [{ employee_id: e2, base: 5000 }] }, pid, U); } catch { locked = true; }
ok(locked, 'كشف الرواتب المعتمد مقفول للتعديل');
const { run } = await import('../server/db.js');
await run('UPDATE payroll_runs SET reopened=1 WHERE id=?', pid);
await saveDoc('payroll', { month: '2026-11', date: '2026-11-30', lines: [{ employee_id: e2, base: 5000 }] }, pid, U);
ok(Number(await val('SELECT reopened FROM payroll_runs WHERE id=?', pid)) === 0, 'بعد حفظ التعديل اتقفل تاني');
ok(Number(await val('SELECT net FROM payroll_runs WHERE id=?', pid)) === 5000, 'التعديل اتطبّق');
ok(Math.abs(await bal('payroll', pid)) < 0.005, 'القيد متزن بعد إعادة الاعتماد');
// كشف سلف العمال: يتقفل بعد الاعتماد وإعادة الفتح بتسمح بتعديل واحد
const tr = await val('SELECT id FROM treasuries ORDER BY id LIMIT 1');
const e3 = await insertRow('employees', { code: 'E-R3', name: 'عامل سلفة', emp_type: 'daily', cost_class: 'direct', daily_rate: 100 }, ['code', 'name', 'emp_type', 'cost_class', 'daily_rate']);
const ad = await saveDoc('labor_advance', { date: '2026-11-20', treasury_id: tr, lines: [{ employee_id: e3, amount: 100 }] }, null, U);
const aid = ad.id ?? ad;
let lk = false; try { await saveDoc('labor_advance', { date: '2026-11-20', treasury_id: tr, lines: [{ employee_id: e3, amount: 120 }] }, aid, U); } catch { lk = true; }
ok(lk, 'كشف السلف المعتمد مقفول');
await run('UPDATE labor_advances SET reopened=1 WHERE id=?', aid);
await saveDoc('labor_advance', { date: '2026-11-20', treasury_id: tr, lines: [{ employee_id: e3, amount: 120 }] }, aid, U);
ok(Number(await val('SELECT total FROM labor_advances WHERE id=?', aid)) === 120 && Number(await val('SELECT reopened FROM labor_advances WHERE id=?', aid)) === 0, 'التعديل اتطبّق واتقفل تاني');
// تعديل مرحلة العامل في الإعدادات بيسمع في كشف الرواتب المعتمد للشهر الحالي
const { syncPayrollStages } = await import('../server/lib/docs.js');
const thisMonth = new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Cairo' }).slice(0, 7);
const e4 = await insertRow('employees', { code: 'E-R4', name: 'مباشر شهري', emp_type: 'monthly', cost_class: 'direct', monthly_salary: 4000, default_stage_id: s1 }, ['code', 'name', 'emp_type', 'cost_class', 'monthly_salary', 'default_stage_id']);
const pr2 = await saveDoc('payroll', { month: thisMonth, date: thisMonth + '-15', lines: [{ employee_id: e4, base: 4000 }] }, null, U);
const pid2 = pr2.id ?? pr2;
ok(Number(await val('SELECT pa.stage_id FROM payroll_allocations pa JOIN payroll_lines l ON l.id=pa.line_id WHERE l.run_id=?', pid2)) === Number(s1), 'الكشف اتحفظ على المرحلة الأولى');
await run('UPDATE employees SET default_stage_id=? WHERE id=?', s2, e4);
await syncPayrollStages(U);
ok(Number(await val('SELECT pa.stage_id FROM payroll_allocations pa JOIN payroll_lines l ON l.id=pa.line_id WHERE l.run_id=?', pid2)) === Number(s2), 'المرحلة اتحدّثت في الكشف');
ok(Number(await val(`SELECT COUNT(*) FROM cost_lines WHERE source_type='payroll' AND source_id=? AND stage_id=?`, pid2, s2)) === 1, 'تكاليف الكشف اتنقلت للمرحلة الجديدة');
ok(Math.abs(await bal('payroll', pid2)) < 0.005 && Number(await val('SELECT reopened FROM payroll_runs WHERE id=?', pid2)) === 0, 'القيد متزن والكشف اتقفل تاني');
console.log(`net-rounding: ${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
