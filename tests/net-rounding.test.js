// الصافي (يوميات العمالة + الرواتب الشهرية) بيتقرّب لأقرب رقم صحيح من غير قروش، والقيد يفضل متزن
process.env.DATABASE_URL = ''; process.env.PGLITE_MEMORY = '1'; process.env.NO_LISTEN = '1';
const { all, val, initSchema, insertRow } = await import('../server/db.js');
await initSchema();
const { seedAll } = await import('../server/lib/seed.js');
const { saveDoc } = await import('../server/lib/docs.js');
await seedAll(); await (await import('../server/lib/core.js')).setSetting('allow_negative_cash', '1');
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
// المرحلة المحمّلة لازم تكون ملهاش فرعي: مرحلة رئيسية ليها فرعية بتترفض في اليومية والرواتب
const par = await insertRow('stages', { code: 'ST-P', name: 'رئيسية تجربة', seq: 98 }, ['code', 'name', 'seq']);
await insertRow('stages', { code: 'ST-C', name: 'فرعية تجربة', seq: 99, parent_id: par }, ['code', 'name', 'seq', 'parent_id']);
const e5 = await insertRow('employees', { code: 'E-R5', name: 'مباشر مرحلة', emp_type: 'daily', cost_class: 'direct', daily_rate: 100, default_stage_id: s1 }, ['code', 'name', 'emp_type', 'cost_class', 'daily_rate', 'default_stage_id']);
let rej = false; try { await saveDoc('labor_sheet', { date: '2026-11-25', period_from: '2026-11-16', period_to: '2026-11-29', lines: [{ employee_id: e5, days: 1, stage_id: par }] }, null, U); } catch (err) { rej = /فرعية/.test(err.message); }
ok(rej, 'اليومية بترفض التحميل على مرحلة رئيسية ليها فرعية');
const e6 = await insertRow('employees', { code: 'E-R6', name: 'مباشر شهري 2', emp_type: 'monthly', cost_class: 'direct', monthly_salary: 3000, default_stage_id: s1 }, ['code', 'name', 'emp_type', 'cost_class', 'monthly_salary', 'default_stage_id']);
let rej2 = false; try { await saveDoc('payroll', { month: '2026-10', date: '2026-10-31', lines: [{ employee_id: e6, base: 3000, allocations: [{ stage_id: par, percent: 100 }] }] }, null, U); } catch (err) { rej2 = /فرعية/.test(err.message); }
ok(rej2, 'الرواتب بترفض التوزيع على مرحلة رئيسية ليها فرعية');
// الأرصدة الافتتاحية ← السلف الخارجية (سلف الموظفين يومية/شهريين)
const { applyOpening } = await import('../server/lib/opening.js');
const { setSetting } = await import('../server/lib/core.js');
await setSetting('opening_date', '2026-11-01');
await run('UPDATE employees SET opening_advance=? WHERE id=?', 750.5, e6);
await run('UPDATE employees SET opening_advance=? WHERE id=?', 300, e5);
await applyOpening(U);
const { acc: accOf } = await import('../server/lib/core.js');
const advAcc = await accOf('acc_employee_advances');
const empBal = async (id) => Number(await val(`SELECT COALESCE(SUM(debit-credit),0) FROM journal_lines WHERE account_id=? AND employee_id=?`, advAcc, id));
ok(Math.abs(await empBal(e6) - 750.5) < 0.005 && Math.abs(await empBal(e5) - 300) < 0.005, 'سلف الموظفين الافتتاحية اتسجلت بالعامل');
// سلف خارجية: سلفة لموظف شهري، والقيد متزن، والرصيد بيظهر
const xa = await saveDoc('external_advance', { date: '2026-11-29', treasury_id: tr, lines: [{ employee_id: e6, amount: 500 }, { employee_id: e5, amount: 200 }] }, null, U);
const xid = xa.id ?? xa;
ok(Number(await val('SELECT total FROM external_advances WHERE id=?', xid)) === 700 && Math.abs(await bal('external_advance', xid)) < 0.005, 'سلفة خارجية لموظف شهري وعامل — القيد متزن');
ok(Math.abs(await empBal(e6) - 1250.5) < 0.005, 'رصيد الموظف = الافتتاحي + السلفة الخارجية');
let xl = false; try { await saveDoc('external_advance', { date: '2026-11-29', treasury_id: tr, lines: [{ employee_id: e6, amount: 400 }] }, xid, U); } catch { xl = true; }
ok(xl, 'السلفة الخارجية المعتمدة مقفولة للتعديل');
// خصم سلفة خارجية من كشف الرواتب: بينقص الصافي ويتخصم من رصيد السلفة، ومينفعش يزيد عن الرصيد
const balBefore = await empBal(e6);
const pr3 = await saveDoc('payroll', { month: '2026-09', date: '2026-09-30', lines: [{ employee_id: e6, base: 3000, ext_advance: 400 }] }, null, U);
const pid3 = pr3.id ?? pr3;
ok(Number(await val('SELECT net FROM payroll_lines WHERE run_id=?', pid3)) === 2600, 'الصافي بعد خصم السلفة الخارجية');
ok(Math.abs(await empBal(e6) - (balBefore - 400)) < 0.005 && Math.abs(await bal('payroll', pid3)) < 0.005, 'رصيد السلفة نقص والقيد متزن');
let over = false; try { await saveDoc('payroll', { month: '2026-08', date: '2026-08-31', lines: [{ employee_id: e6, base: 3000, ext_advance: 99999 }] }, null, U); } catch (err) { over = /أكبر من رصيد/.test(err.message); }
ok(over, 'مينفعش خصم سلفة أكبر من الرصيد');
// كشف اليومية: خصم على أول سطر للعامل
const sh3 = await saveDoc('labor_sheet', { date: '2026-11-26', period_from: '2026-11-15', period_to: '2026-11-28', lines: [{ employee_id: e5, days: 2, stage_id: s1, ext_advance: 50 }] }, null, U);
const sid3 = sh3.id ?? sh3;
ok(Number(await val('SELECT total FROM labor_sheets WHERE id=?', sid3)) === 150 && Math.abs(await bal('labor', sid3)) < 0.005, 'اليومية: 2×100 − 50 سلفة خارجية، والقيد متزن');
// رصيد السلفة الخارجية منفصل عن سلف العمال اليومية: e5 افتتاحي 300 + خارجية 200 − خصم 50 = 450 (سلفة يومية 100 ما تدخلش)
const { extBalance } = await import('../server/lib/docs.js');
ok(Math.abs(await extBalance(e5) - 450) < 0.005, 'رصيد السلفة الخارجية = 450 من غير سلف اليومية');
ok(Math.abs(await extBalance(e6) - (750.5 + 500 - 400)) < 0.005, 'رصيد الموظف الشهري بعد الخصم');

// ---- مراجعة محاسبية شاملة: كل القيود متزنة، ورصيد حساب سلف الموظفين في الأستاذ لكل موظف = السلف الخارجية + سلف اليومية المتبقية
const unbal = await all('SELECT e.id FROM journal_entries e JOIN journal_lines j ON j.entry_id=e.id GROUP BY e.id HAVING ABS(SUM(j.debit)-SUM(j.credit))>0.005');
ok(unbal.length === 0, 'كل القيود متزنة (مدين = دائن)');
if (advAcc) {
  for (const emp of await all('SELECT id, name FROM employees')) {
    const gl = Number(await val('SELECT COALESCE(SUM(j.debit-j.credit),0) FROM journal_lines j WHERE j.account_id=? AND j.employee_id=?', advAcc, emp.id));
    const daily = Number(await val(`SELECT COALESCE(SUM(l.amount),0) FROM labor_advance_lines l JOIN labor_advances a ON a.id=l.advance_id WHERE a.status='posted' AND l.employee_id=?`, emp.id))
      - Number(await val(`SELECT COALESCE(SUM(l.advance),0) FROM labor_sheet_lines l JOIN labor_sheets s ON s.id=l.sheet_id WHERE s.status='posted' AND l.employee_id=?`, emp.id));
    ok(Math.abs(gl - (await extBalance(emp.id) + daily)) < 0.005, `رصيد الأستاذ للسلف = الخارجية + اليومية (${emp.name}: ${gl})`);
  }
} else console.log('  (تخطي مطابقة الأستاذ: حساب السلف غير موجود بهذا الاستعلام)');
// ---- الصلاحيات: صفحة السلف الخارجية + أقفال إعادة الفتح + إخفاء القسط/الرصيد الافتتاحي عمّن لا يرى المرتبات
const P = await import('../server/lib/perms.js');
ok(P.ALL_KEYS.includes('hr.external-advances') && P.ALL_KEYS.includes('hr.external-advances.reopen') && P.ALL_KEYS.includes('hr.payroll.reopen'), 'مفاتيح صلاحيات السلف الخارجية وإعادة الفتح موجودة');
const legacy = P.userPerms({ role: 'user', modules: JSON.stringify(['hr']) });
ok(legacy.has('hr.external-advances') && legacy.has('hr.external-advances.create') && !legacy.has('hr.external-advances.reopen') && !legacy.has('hr.payroll.reopen'), 'المستخدم القديم بموديول HR: يشوف السلف الخارجية بدون إعادة الفتح');
const noHr = { role: 'user', modules: JSON.stringify(['inventory']) };
ok(!P.canSeeSalaries(noHr) && P.maskEmployees([{ id: 1, ext_installment: 500, opening_advance: 900, daily_rate: 100 }], noHr)[0].ext_installment === 0, 'القسط والرصيد الافتتاحي مخفيين عن غير الموارد البشرية');
ok(P.canSeeSalaries({ role: 'user', perms: JSON.stringify(['hr.external-advances']) }), 'صلاحية السلف الخارجية بتكفي لرؤية بيانات الموظفين المالية');
// ---- سند مدفوعات بنوع «حساب دليل»: حساب مصروف إداري (6xxx) وغير مباشر (5xxx) بيدخلوا cost_lines، وغير المصروفات لا
const a6 = await val(`SELECT id FROM accounts WHERE type='expense' AND postable=1 AND code LIKE '6%' ORDER BY code LIMIT 1`);
const a5 = await val(`SELECT id FROM accounts WHERE type='expense' AND postable=1 AND code LIKE '5%' ORDER BY code LIMIT 1`);
const aA = await val(`SELECT id FROM accounts WHERE type='asset' AND postable=1 ORDER BY code LIMIT 1`);
const ptA = await insertRow('payment_types', { code: 'PT-ACC', name: 'حساب محاسبي', link: 'account' }, ['code', 'name', 'link']);
const vc = await saveDoc('voucher', { kind: 'disbursement', date: '2026-11-30', treasury_id: tr, lines: [
  { payment_type_id: ptA, party_id: a6, amount: 100 }, { payment_type_id: ptA, party_id: a5, amount: 250 }, { payment_type_id: ptA, party_id: aA, amount: 40 }] }, null, U);
const vcid = vc.id ?? vc;
const cl = await all(`SELECT cost_class, amount, gl_account_id FROM cost_lines WHERE source_type='voucher' AND source_id=? ORDER BY amount`, vcid);
ok(cl.length === 2 && cl[0].cost_class === 'admin' && Number(cl[0].amount) === 100 && cl[1].cost_class === 'indirect' && Number(cl[1].amount) === 250, 'سطور حساب المصروف ولّدت cost_lines (إداري/غير مباشر) والأصل لا');
ok(Math.abs(await bal('voucher', vcid)) < 0.005, 'قيد السند متزن');
const A = await import('../server/lib/alloc.js');
const al = await A.computeAlloc('2026-11');
ok(!al.problems.some((x) => /غير مربوطة/.test(x)) && al.pool.some((p) => p.amount === 250 && p.account_id === a5), 'غير المباشر من حساب الدليل دخل مجمع التوزيع بحسابه');
// ---- حساب إنتاج تحت التشغيل لمرحلة: لازم مشروع، والمرحلة تتحدد تلقائياً من الحساب، وبيتولّد سطر تكلفة مباشر. وفحص تسكين التكلفة
const stg = await all(`SELECT s.id, s.account_id FROM stages s WHERE s.account_id IS NOT NULL AND s.active=1 AND NOT EXISTS (SELECT 1 FROM stages c WHERE c.parent_id=s.id AND c.active=1) ORDER BY s.id LIMIT 1`);
const prj = await val('SELECT id FROM projects ORDER BY id LIMIT 1');
if (stg.length && prj) {
  let e1x = false; try { await saveDoc('voucher', { kind: 'disbursement', date: '2026-11-30', treasury_id: tr, lines: [{ payment_type_id: ptA, party_id: stg[0].account_id, amount: 50 }] }, null, U); } catch (e) { e1x = /المشروع/.test(e.message); }
  ok(e1x, 'حساب مرحلة بدون مشروع مرفوض');
  const v2 = await saveDoc('voucher', { kind: 'disbursement', date: '2026-11-30', treasury_id: tr, lines: [{ payment_type_id: ptA, party_id: stg[0].account_id, amount: 50, project_id: prj }] }, null, U);
  const c2 = (await all(`SELECT cost_class, stage_id FROM cost_lines WHERE source_type='voucher' AND source_id=?`, v2.id ?? v2))[0];
  ok(c2 && c2.cost_class === 'direct' && Number(c2.stage_id) === Number(stg[0].id), 'المرحلة اتحددت تلقائياً من حساب المرحلة وسطر التكلفة مباشر');
} else console.log('  (تخطي اختبار حساب المرحلة: مفيش مرحلة مربوطة بحساب في البيانات الأساسية)');
console.log(`net-rounding: ${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
