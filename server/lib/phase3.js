// ============================================================
//  المرحلة 3: الإنتاج التام ← تكلفة المنتج التام ← التسليم للعميل ← المستخلص
//   • سجل الإنتاج: كميات فقط (القيمة بتتحدد في تشغيل نهاية الشهر)
//   • تشغيل التكلفة (لكل مشروع وشهر): تكلفة المشروع كلها (سعر المتر + قوالب + مباشر + غير مباشر موزّع) ← قيمة كل بند تام ← مخزن التام (1222)
//   • إذن التسليم: الإيراد = متوسط كارت الصنف وقت التسليم × (1 + نسبة الربح)، والتكلفة بتخرج من 1222 بالمتوسط المرجح
//   • المستخلص: إذونات التسليم غير المستخلصة + خصومات وإضافات مكوّدة (نسبة أو رقم)
// ============================================================
import { all, get, run, val, tx, insertRow, AppError, r2, r4, num } from '../db.js';
import { acc, nextNo, getSetting, audit, assertCostMonthOpen } from './core.js';
import { postJournal, replaceJournal, deleteJournals } from './gl.js';
import { addMove, settle, removeMoves, stockOf, stockAsOf, onRecost } from './stock.js';
import { DOCS, getDoc, saveDoc } from './docs.js';
import { computeLive, getPeriod, getSheet } from './costing.js';
import { getAlloc } from './alloc.js';
export { DOCS };

const dc = (account_id, amount, extra = {}) => (amount >= 0 ? { account_id, debit: amount, credit: 0, ...extra } : { account_id, debit: 0, credit: -amount, ...extra });
const cr = (account_id, amount, extra = {}) => dc(account_id, -amount, extra);
export const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
export const monthEnd = (m) => { const [y, mo] = m.split('-').map(Number); return `${m}-${String(new Date(Date.UTC(y, mo, 0)).getUTCDate()).padStart(2, '0')}`; };
const monthOf = (d) => String(d).slice(0, 7);

// ---------- مخزن التام وصنف المنتج التام ----------
export async function fgWarehouse() {
  let id = await val(`SELECT id FROM warehouses WHERE type='finished' AND active=1 ORDER BY id LIMIT 1`);
  if (!id) id = await insertRow('warehouses', { code: await nextNo('warehouse'), name: 'مخزن المنتجات التامة', type: 'finished' }, ['code', 'name', 'type']);
  return id;
}
/** صنف خاص بكل بند مشروع في دفتر المخزون (عشان نستخدم نفس محرك المتوسط المرجح وكارت الصنف). مش بيظهر في كود الأصناف */
export async function fgMaterial(itemId) {
  const it = await get('SELECT * FROM project_items WHERE id=?', itemId);
  if (!it) throw new AppError('البند غير موجود');
  if (it.fg_material_id) return it.fg_material_id;
  const unit = it.unit_id || await val('SELECT id FROM units ORDER BY id LIMIT 1');
  const id = await insertRow('materials', { code: `FG-${it.code}`, name: `${it.name} (تام)`, unit_id: unit, fg_item_id: it.id, category_id: it.category_id || null }, ['code', 'name', 'unit_id', 'fg_item_id', 'category_id']);
  await run('UPDATE project_items SET fg_material_id=? WHERE id=?', id, itemId);
  return id;
}
export const profitPct = async () => num(await getSetting('profit_pct', '0'));

// ============================================================
//  سجل الإنتاج التام (كميات)
// ============================================================
async function runLock(month, projectId, what) {
  const r = await get(`SELECT id FROM costing_runs WHERE month=? AND project_id=? AND status='approved'`, month, projectId);
  if (r) throw new AppError(`تكلفة المنتج التام لشهر ${month} على المشروع معتمدة — أعد فتح التشغيل من «تكاليف مشروعات» قبل ${what}`);
}
DOCS.production_log = {
  table: 'production_logs', lines: 'production_log_lines', fk: 'log_id', seq: 'production_log',
  locked: (cur) => cur.status === 'posted' && !cur.reopened,   // المعتمد مقفول؛ المسودة لسه قابلة للتعديل
  relock: async (id) => { await run('UPDATE production_logs SET reopened=0 WHERE id=?', id); },
  cols: ['date', 'project_id', 'site_id', 'notes'], lineCols: ['item_id', 'qty', 'area_m2', 'notes'], blank: (l) => !l.item_id,
  async validate(p, lines) {
    if (!p.project_id || !await get('SELECT 1 FROM projects WHERE id=?', p.project_id)) throw new AppError('اختر المشروع');
    await runLock(monthOf(p.date), Number(p.project_id), 'تسجيل إنتاج فيه');
    // الموقع: بيفتح بس لو المشروع له مواقع متكودة، وساعتها إجباري ولازم يتبع المشروع
    const siteIds = (await all('SELECT id FROM sites WHERE project_id=? AND active=1', p.project_id)).map((x) => Number(x.id));
    if (siteIds.length) {
      if (!p.site_id) throw new AppError('اختر الموقع — المشروع ده متكود له مواقع');
      if (!siteIds.includes(Number(p.site_id))) throw new AppError('الموقع المختار لا يتبع المشروع');
    } else p.site_id = null;
    for (const l of lines) {
      const it = await get('SELECT * FROM project_items WHERE id=?', l.item_id);
      if (!it || it.project_id !== Number(p.project_id)) throw new AppError('البند لا يتبع المشروع المختار');
      if (!(num(l.qty) > 0)) throw new AppError(`كمية «${it.name}» لازم تكون أكبر من صفر`);
      if (!(num(it.area_m2) > 0)) throw new AppError(`حدد المتر المسطح للقطعة في بند «${it.name}» (الإعدادات ← بنود المشروعات)`);
      l.area_m2 = num(it.area_m2);   // بنثبّت متر القطعة وقت التسجيل
    }
  },
  async post(doc) { await postProdMoves(doc); },
  // التعديل: حركات المخزن بتتبدّل مرة واحدة في post (من غير رصيد سالب مؤقت بين المسح والإضافة)؛ الإلغاء بيمسحها فعلاً
  async unpost(cur, opts = {}) { await runLock(monthOf(cur.date), cur.project_id, 'تعديل أو إلغاء سجل إنتاج'); if (!opts.edit) await removeMoves('prodlog', cur.id); },
  async enrich(h) { h.project_name = await val('SELECT name FROM projects WHERE id=?', h.project_id); h.site_name = h.site_id ? await val('SELECT name FROM sites WHERE id=?', h.site_id) : null; h.draft = h.status === 'draft'; },
};
/** السجل المعتمد بيدخل الكمية مخزن المنتجات التامة فوراً بقيمة صفر (تتحدد القيمة عند اعتماد تكلفة الشهر) عشان التسليم للعميل يشتغل */
async function postProdMoves(doc) {
  // لو السجل بيتعدّل: بنمسح حركاته القديمة ونضيف الجديدة وبعدين تسوية واحدة على كل الأصناف (القديمة والجديدة) — الرفض بس لو النتيجة النهائية سالبة
  const pairs = (await all('SELECT DISTINCT warehouse_id w, material_id m FROM stock_moves WHERE doc_type=? AND doc_id=?', 'prodlog', doc.id)).map((r) => [r.w, r.m]);
  await run('DELETE FROM stock_moves WHERE doc_type=? AND doc_id=?', 'prodlog', doc.id);
  if (doc.status !== 'posted') { await settle(pairs); return; }
  const wh = await fgWarehouse(); const pname = await val('SELECT name FROM projects WHERE id=?', doc.project_id);
  for (const l of doc.lines) {
    const mat = await fgMaterial(l.item_id);
    await addMove({ date: doc.date, warehouse_id: wh, material_id: mat, direction: 'in', qty: num(l.qty), value: 0, doc_type: 'prodlog', doc_id: doc.id, line_id: l.id, party: `إنتاج تام ${doc.no}`, notes: pname });
    pairs.push([wh, mat]);
  }
  await settle(pairs);
}
/** تسجيل إنتاج كـ«مسودة» (مش داخل في الحسابات لحد ما يُعتمد): بيتعمل بنفس مسار saveDoc العادي وبعدين بيتحوّل status لـ draft */
export async function saveDraftProductionLog(p, user) {
  const doc = await saveDoc('production_log', p, null, user);
  await run(`UPDATE production_logs SET status='draft' WHERE id=?`, doc.id);
  await removeMoves('prodlog', doc.id);   // المسودة مش بتدخل المخزن لحد الاعتماد
  return await getDoc('production_log', doc.id);
}
/** اعتماد سجل إنتاج مسودة: بيحوّله لـ posted فيدخل حسابات الإنتاج (كميات الشهر، تشغيل التكلفة...) */
export async function approveProductionLog(id, user) {
  return await tx(async () => {
    const cur = await get('SELECT * FROM production_logs WHERE id=?', id);
    if (!cur) throw new AppError('سجل الإنتاج غير موجود', 404);
    if (cur.status !== 'draft') throw new AppError('سجل الإنتاج مش مسودة (إما معتمد بالفعل أو ملغي)');
    await runLock(monthOf(cur.date), cur.project_id, 'اعتماد سجل إنتاج فيه');
    await assertCostMonthOpen(cur.date, 'اعتماد سجل إنتاج');
    await run(`UPDATE production_logs SET status='posted' WHERE id=?`, id);
    await postProdMoves(await getDoc('production_log', id));
    await audit(user, 'approve', 'production_log', id, { no: cur.no });
    return await getDoc('production_log', id);
  });
}

/** كميات وأمتار الإنتاج التام في شهر (لمشروع أو لكل المشروعات) */
export async function monthProduction(month, projectId = null) {
  const pw = projectId ? ' AND d.project_id=?' : ''; const pp = projectId ? [projectId] : [];
  return await all(`SELECT l.item_id, i.name, i.kind, d.project_id, SUM(l.qty) qty, SUM(l.qty*l.area_m2) meters
    FROM production_log_lines l JOIN production_logs d ON d.id=l.log_id JOIN project_items i ON i.id=l.item_id
    WHERE d.status='posted' AND substr(d.date,1,7)=?${pw} GROUP BY l.item_id, i.name, i.kind, d.project_id ORDER BY i.name`, month, ...pp);
}

// ============================================================
//  تشغيل تكلفة المنتج التام لمشروع وشهر
// ============================================================
/** الحساب الحي. لا يغيّر شيئاً — المعتمد بيتخزّن snapshot */
export async function computeRun(month, projectId) {
  if (!MONTH_RE.test(month || '')) throw new AppError('الشهر غير صحيح (YYYY-MM)');
  const project = await get('SELECT id, name FROM projects WHERE id=?', projectId);
  if (!project) throw new AppError('اختر المشروع');
  const saved = await get('SELECT * FROM costing_runs WHERE month=? AND project_id=?', month, projectId);
  const prod = await monthProduction(month, projectId);
  const allMeters = r4((await monthProduction(month)).reduce((t, r) => t + num(r.meters), 0));
  const meters = r4(prod.reduce((t, r) => t + num(r.meters), 0));
  const out = { month, project_id: projectId, project_name: project.name, status: saved?.status || 'new', items: [], problems: [], total_meters: meters, month_meters: allMeters };
  if (!prod.length) { out.problems.push('لا يوجد إنتاج تام مسجّل لهذا المشروع في الشهر'); return out; }
  const kinds = [...new Set(prod.map((r) => r.kind || 'GRC'))];
  const allProd = await monthProduction(month); const kindsAll = [...new Set(allProd.map((r) => r.kind || 'GRC'))];   // أسعار كل أنواع الشهر لازمة لنسبة توزيع غير المباشر بين المشروعات
  const cfg = (await computeLive(month, 0, null, '')).config;
  // سعر المتر لكل نوع (لازم يكون معتمد)
  const unit = {};
  for (const k of kindsAll) {
    const p = await getPeriod(month, 0, k);
    if (p?.status !== 'approved') { if (kinds.includes(k)) out.problems.push(`اعتمد سعر متر ${k} لشهر ${month} من «تكلفة المتر» أولاً`); continue; }
    const s = await getSheet(month, 0, k);
    unit[k] = { cast: num(s.unit_cost.cast), finish: num(s.unit_cost.finish), cast_ids: s.stage_ids?.cast || [], finish_ids: s.stage_ids?.finish || [], cast_stage_id: String(k).toUpperCase() === 'GRG' ? cfg.grg_stage_id : cfg.cast_stage_id };
  }
  // قوالب المشروع (شامل نصيبه من القوالب غير المسنَدة)
  const live = await computeLive(month, 0, null, '');
  const mold = r2(num(live.mold?.by_project?.find((r) => r.project_id === Number(projectId))?.total));
  // V2: مفيش نصف مصنّع ولا مباشر خارج المتر ولا مرحّل — قيمة البند = أمتاره × سعر متر نوعه (+ نصيبه من الغير مباشر). القوالب مش داخلة قيمة البند:
  // بتتقيّد شهرياً على تكلفة المبيعات (مدين تكلفة المبيعات / دائن قوالب تحت التشغيل) وبتظهر كارت مستقل في المستخلص.
  // غير المباشر (V2): المجمّع الشهري بيتوزع على المشروعات بنسبة إجمالي تكلفة كل مشروع = (أمتاره × أسعار أنواعها) + قوالبه، ونصيب المشروع بيتقسم على بنوده بنسبة تكلفة البند
  const baseOf = new Map();
  for (const r of allProd) { const u = unit[r.kind || 'GRC']; if (u) baseOf.set(r.project_id, (baseOf.get(r.project_id) || 0) + num(r.meters) * (u.cast + u.finish)); }
  let B = 0, myBase = 0;
  for (const [pid, v] of baseOf) { const mv = r2(num(live.mold?.by_project?.find((x) => x.project_id === Number(pid))?.total)); const b = r2(v) + mv; B += b; if (Number(pid) === Number(projectId)) myBase = b; }
  const al = await getAlloc(month); const alPool = al.pool || [];
  const indPool = r2(alPool.reduce((t, x) => t + num(x.amount), 0)); const share = B > 0 ? myBase / B : 0; const indirect = r2(indPool * share);
  const indLines = []; { let left = indirect; alPool.forEach((x, i) => { const v = i === alPool.length - 1 ? left : r2(num(x.amount) * share); left = r2(left - v); if (v) indLines.push({ account_id: x.account_id, amount: v, label: `غير مباشر — ${x.name}` }); }); }
  let poolCast = 0, poolFinish = 0; const byStageIds = []; const items = [];
  for (const r of prod) {
    const k = r.kind || 'GRC', u = unit[k] || { cast: 0, finish: 0, auto: 0 }; const m = num(r.meters);
    const castV = r2(m * u.cast), finV = r2(m * u.finish), extV = 0;
    poolCast += castV; poolFinish += finV;
    byStageIds.push({ ids: u.cast_ids?.length ? u.cast_ids : [u.cast_stage_id || cfg.cast_stage_id], amt: castV, label: 'صب (سعر المتر)' });
    if (finV) byStageIds.push({ ids: u.finish_ids?.length ? u.finish_ids : [cfg.finish_stage_id], amt: finV, label: 'تشطيب (سعر المتر)' });
    items.push({ item_id: r.item_id, name: r.name, kind: k, qty: r4(r.qty), meters: r4(m), pool: r2(castV + finV), extras: extV, value: r2(castV + finV + extV) });
  }
  { const P = items.reduce((t, i) => t + i.pool, 0); let left = indirect; items.forEach((i, n) => { const v = n === items.length - 1 ? left : (P > 0 ? r2(indirect * i.pool / P) : 0); left = r2(left - v); i.extras = v; i.value = r2(i.pool + v); }); }
  // فرق التقريب على آخر بند عشان إجمالي البنود = إجمالي تكلفة المشروع
  const stagePart = r2(poolCast + poolFinish), target = r2(stagePart + indirect);   // قيمة التام = سعر المتر + نصيبه من غير المباشر (بدون القوالب)
  const diff = r2(target - items.reduce((t, i) => t + i.value, 0));
  if (items.length) items[items.length - 1].value = r2(items[items.length - 1].value + diff);
  items.forEach((i) => { i.unit_cost = i.qty > 0 ? r4(i.value / i.qty) : 0; });
  // أرصدة الإنتاج تحت التشغيل اللي هتتخفّض (الدائن)
  const stageAcc = async (sid) => (sid ? await val('SELECT COALESCE(s.account_id, p.account_id) FROM stages s LEFT JOIN stages p ON p.id=s.parent_id WHERE s.id=?', sid) : null);
  const credits = [];
  const addCr = (account_id, amount, label, stage_id = null) => { if (amount && account_id) credits.push({ account_id, amount: r2(amount), label, stage_id }); };
  // الدائن على إنتاج تحت التشغيل بكل فروع المرحلة: موزّع على المراحل الفرعية للنوع بنسبة تكلفة كل فرع في الشهر
  for (const g of byStageIds) {
    const w = []; for (const id of g.ids) w.push(Math.max(num(await val(`SELECT COALESCE(SUM(amount),0) FROM cost_lines WHERE substr(date,1,7)=? AND stage_id=? AND cost_class<>'transfer'`, month, id)), 0));
    const W = w.reduce((t, x) => t + x, 0); let left = g.amt;
    for (const [i, id] of g.ids.entries()) { const v = i === g.ids.length - 1 ? left : r2(g.amt * (W > 0 ? w[i] / W : 1 / g.ids.length)); left = r2(left - v); addCr(await stageAcc(id), v, g.label, id); }
  }
  const moldCr = []; if (mold > 0) { const ma = await stageAcc(cfg.mold_stage_id); if (!ma) out.problems.push('مرحلة القوالب لازم تكون مربوطة بحساب إنتاج تحت التشغيل'); else moldCr.push({ account_id: ma, amount: mold, label: 'قوالب (تكلفة مبيعات الشهر)', stage_id: cfg.mold_stage_id }); }
  const credSum = r2(credits.reduce((t, c) => t + c.amount, 0));
  if (credits.length && credSum !== stagePart) { const big = credits.reduce((a, b) => (b.amount > a.amount ? b : a)); big.amount = r2(big.amount + stagePart - credSum); }
  Object.assign(out, { items, credits, ind_credits: indLines, mold_credits: moldCr, mold_cost: mold, total: target, per_meter: meters > 0 ? r4(target / meters) : 0,
    parts: { pool_cast: r2(poolCast), pool_finish: r2(poolFinish), mold, indirect_pool: indPool, indirect_share: r4(share), indirect, stage_part: stagePart }, unit });
  return out;
}

export const approveRun = (...a) => tx(() => _approveRun(...a));
async function _approveRun(month, projectId, user) {
  const cur = await get('SELECT * FROM costing_runs WHERE month=? AND project_id=?', month, projectId);
  if (cur?.status === 'approved') throw new AppError('التشغيل معتمد بالفعل');
  const r = await computeRun(month, projectId);
  if (r.problems.length) throw new AppError(r.problems[0]);
  if (!r.items.length || !(r.total > 0)) throw new AppError('لا توجد تكلفة لتحميلها على المنتج التام');
  if (cur?.mold_cert_id) throw new AppError('قوالب الشهر ده داخلة في مستخلص');
  const runId = cur ? cur.id : await insertRow('costing_runs', { month, project_id: projectId }, ['month', 'project_id']);
  const wh = await fgWarehouse(); const fgAcc = await acc('acc_fg'); const pairs = [];
  await run('DELETE FROM costing_run_items WHERE run_id=?', runId);
  const dr = [];
  for (const it of r.items) {
    await insertRow('costing_run_items', { run_id: runId, item_id: it.item_id, qty: it.qty, meters: it.meters, value: it.value }, ['run_id', 'item_id', 'qty', 'meters', 'value']);
    const mat = await fgMaterial(it.item_id);
    // كل سطر إنتاج بياخد نصيبه من قيمة البند ويدخل مخزن التام بتاريخ الإنتاج (عشان التسليم الأقدم من آخر الشهر يشتغل)
    const logs = await all(`SELECT l.id, d.date, l.qty FROM production_log_lines l JOIN production_logs d ON d.id=l.log_id
      WHERE d.status='posted' AND substr(d.date,1,7)=? AND d.project_id=? AND l.item_id=? ORDER BY d.date, l.id`, month, projectId, it.item_id);
    const totQty = logs.reduce((t, l) => t + num(l.qty), 0); let left = it.value;
    for (const [i, l] of logs.entries()) {
      const v = i === logs.length - 1 ? left : r2(it.value * num(l.qty) / totQty); left = r2(left - v);
      // الكمية دخلت المخزن بقيمة صفر وقت اعتماد سجل الإنتاج — هنا بنديها قيمتها؛ لو سجل قديم من غير حركة بنضيف حركة تحميل زي الأول
      const pm = await get(`SELECT id FROM stock_moves WHERE doc_type='prodlog' AND line_id=?`, l.id);
      if (pm) await run('UPDATE stock_moves SET value=? WHERE id=?', v, pm.id);
      else await addMove({ date: l.date, warehouse_id: wh, material_id: mat, direction: 'in', qty: num(l.qty), value: v, doc_type: 'fgrun', doc_id: runId, line_id: l.id,
        party: `إنتاج تام ${month}`, notes: r.project_name });
    }
    pairs.push([wh, mat]);
    dr.push(dc(fgAcc, it.value, { project_id: projectId, item_id: it.item_id }));
  }
  await settle(pairs, { type: 'fgrun', id: runId });
  await replaceJournal({ date: monthEnd(month), source_type: 'fgrun', source_id: runId, description: `تحميل تكلفة المنتج التام ${month} — ${r.project_name}`,
    lines: [...dr, ...(r.mold_cost > 0 ? [dc(await acc('acc_cogs'), r.mold_cost, { project_id: projectId }), ...r.mold_credits.map((c) => cr(c.account_id, c.amount, { project_id: projectId, stage_id: c.stage_id }))] : []), ...[...r.credits, ...(r.ind_credits || [])].map((c) => cr(c.account_id, c.amount, { project_id: projectId, ...(c.stage_id ? { stage_id: c.stage_id } : {}) }))] });
  await run(`UPDATE costing_runs SET mold_cost=?, status='approved', snapshot=?, approved_by=?, approved_at=to_char(now() AT TIME ZONE 'Africa/Cairo','YYYY-MM-DD HH24:MI:SS') WHERE id=?`, r.mold_cost || 0, JSON.stringify(r), user?.id ?? null, runId);
  return await getRun(month, projectId);
}

export const reopenRun = (...a) => tx(() => _reopenRun(...a));
async function _reopenRun(month, projectId) {
  const cur = await get('SELECT * FROM costing_runs WHERE month=? AND project_id=?', month, projectId);
  if (!cur || cur.status !== 'approved') throw new AppError('التشغيل غير معتمد');
  if (cur.mold_cert_id) throw new AppError('قوالب الشهر ده داخلة في مستخلص — ألغِ المستخلص أولاً');
  await deleteJournals('fgrun', cur.id);
  const dn = await get(`SELECT no FROM delivery_notes WHERE project_id=? AND status='posted' AND date>=? LIMIT 1`, projectId, month + '-01');
  if (dn) throw new AppError(`في تسليمات للمشروع من هذا الشهر أو بعده (إذن ${dn.no}) — ألغِها أولاً قبل إعادة فتح الشهر`);
  await removeMoves('fgrun', cur.id);     // الحركات القديمة (قبل دخول الكمية عند اعتماد السجل)
  const pm = await all(`SELECT m.id, m.warehouse_id w, m.material_id mt FROM stock_moves m WHERE m.doc_type='prodlog' AND m.line_id IN
    (SELECT l.id FROM production_log_lines l JOIN production_logs d ON d.id=l.log_id WHERE d.project_id=? AND substr(d.date,1,7)=?)`, projectId, month);
  for (const m of pm) await run('UPDATE stock_moves SET value=0 WHERE id=?', m.id);   // الكمية تفضل في المخزن بقيمة صفر لحد ما الشهر يتعتمد تاني
  await settle(pm.map((m) => [m.w, m.mt]));
  await run('DELETE FROM costing_run_items WHERE run_id=?', cur.id);
  await run(`UPDATE costing_runs SET mold_cost=0, status='draft', snapshot=NULL, approved_by=NULL, approved_at=NULL WHERE id=?`, cur.id);
  return await getRun(month, projectId);
}

/** المعتمد من الـ snapshot (ثابت)، والمسودة بالحساب الحي */
export async function getRun(month, projectId) {
  const cur = await get('SELECT * FROM costing_runs WHERE month=? AND project_id=?', month, projectId);
  if (cur?.status === 'approved' && cur.snapshot) return { ...JSON.parse(cur.snapshot), status: 'approved', approved_at: cur.approved_at };
  return await computeRun(month, projectId);
}

/** نظرة الشهر: كل المشروعات اللي فيها إنتاج تام + حالة تشغيل كل واحد */
export async function monthOverview(month) {
  if (!MONTH_RE.test(month || '')) throw new AppError('الشهر غير صحيح (YYYY-MM)');
  const rows = await all(`SELECT p.id project_id, p.name project_name, SUM(l.qty) qty, SUM(l.qty*l.area_m2) meters
    FROM production_log_lines l JOIN production_logs d ON d.id=l.log_id JOIN projects p ON p.id=d.project_id
    WHERE d.status='posted' AND substr(d.date,1,7)=? GROUP BY p.id, p.name ORDER BY p.name`, month);
  const out = [];
  for (const r of rows) {
    const run_ = await get('SELECT status, snapshot FROM costing_runs WHERE month=? AND project_id=?', month, r.project_id);
    let total = null; if (run_?.status === 'approved' && run_.snapshot) total = JSON.parse(run_.snapshot).total;
    out.push({ ...r, qty: r4(r.qty), meters: r4(r.meters), status: run_?.status || 'new', total, per_meter: total && num(r.meters) ? r4(total / num(r.meters)) : null });
  }
  return out;
}

// ============================================================
//  إذن التسليم للعميل
// ============================================================
// ---- دورة اعتماد إذن التسليم: وظائف موديول المبيعات بترتيبها؛ الإذن بيبدأ من وظيفة منشئه وكل وظيفة بعدها خطوة اعتماد فعلي ----
export const salesJobs = async () => (await all(`SELECT name FROM module_jobs WHERE module='sales' ORDER BY seq, id`)).map((j) => j.name);
export async function noteStartJob(id) {
  const n = await get('SELECT start_job, created_by FROM delivery_notes WHERE id=?', id);
  if (!n || n.start_job) return n?.start_job || null;
  const jobs = await salesJobs();
  const mine = n.created_by ? (await all(`SELECT m.name FROM user_jobs uj JOIN module_jobs m ON m.id=uj.job_id WHERE uj.user_id=? AND m.module='sales'`, n.created_by)).map((x) => x.name) : [];
  const start = jobs.filter((j) => mine.includes(j)).pop() || jobs[0] || null;
  if (start) await run('UPDATE delivery_notes SET start_job=? WHERE id=?', start, id);
  return start;
}
export async function notePending(id) {
  const n = await get('SELECT legacy_ok FROM delivery_notes WHERE id=?', id);
  if (!n || Number(n.legacy_ok)) return [];
  const start = await noteStartJob(id); const jobs = await salesJobs();
  const done = new Set((await all('SELECT job_name FROM delivery_note_approvals WHERE note_id=?', id)).map((a) => a.job_name));
  return jobs.slice(Math.max(jobs.indexOf(start), 0) + 1).filter((j) => !done.has(j));
}
async function buildDelivery(id) {
  const h = await get('SELECT * FROM delivery_notes WHERE id=?', id);
  if (!h || h.status === 'void') return;
  const lines = await all('SELECT * FROM delivery_note_lines WHERE note_id=? ORDER BY id', id);
  let totalCost = 0, total = 0; const jl = [];
  const [ar, rev, cogs, fg] = [await acc('acc_ar'), await acc('acc_revenue'), await acc('acc_cogs'), await acc('acc_fg')];
  for (const l of lines) {
    const mv = await get(`SELECT value FROM stock_moves WHERE doc_type='delivery' AND doc_id=? AND line_id=?`, id, l.id);
    const cost = r2(mv.value), amount = r2(cost * (1 + num(h.profit_pct) / 100));
    await run('UPDATE delivery_note_lines SET cost=?, unit_cost=?, amount=?, unit_price=? WHERE id=?', cost, r4(cost / num(l.qty)), amount, r4(amount / num(l.qty)), l.id);
    totalCost += cost; total += amount;
    jl.push(dc(cogs, cost, { project_id: h.project_id, item_id: l.item_id }), cr(fg, cost, { project_id: h.project_id, item_id: l.item_id }),
      cr(rev, amount, { project_id: h.project_id, item_id: l.item_id }));
  }
  totalCost = r2(totalCost); total = r2(total);
  await run('UPDATE delivery_notes SET total_cost=?, total=? WHERE id=?', totalCost, total, id);
  jl.push(dc(ar, total, { client_id: h.client_id, project_id: h.project_id }));
  await replaceJournal({ date: h.date, source_type: 'delivery', source_id: id, description: `إذن تسليم ${h.no} — ${await val('SELECT name FROM projects WHERE id=?', h.project_id)}`, lines: jl, allowZero: true });
  // أي مستخلص فيه بنود من الإذن ده لازم يتحدّث بالأسعار الجديدة
  for (const c of await all(`SELECT DISTINCT c.id FROM client_certificates c JOIN client_certificate_lines cl ON cl.cert_id=c.id
    JOIN delivery_note_lines dl ON dl.id=cl.delivery_line_id WHERE dl.note_id=? AND c.status='posted'`, id)) await buildCertificate(c.id);
}
onRecost.delivery = buildDelivery;

DOCS.delivery_note = {
  table: 'delivery_notes', lines: 'delivery_note_lines', fk: 'note_id', seq: 'delivery_note',
  cols: ['date', 'project_id', 'client_id', 'site_id', 'manual_no', 'vehicle_no', 'driver_name', 'profit_pct', 'notes'], lineCols: ['item_id', 'qty', 'notes'], blank: (l) => !l.item_id,
  async validate(p, lines, id) {
    const prj = await get('SELECT * FROM projects WHERE id=?', p.project_id);
    if (!prj) throw new AppError('اختر المشروع');
    if (!prj.client_id) throw new AppError('المشروع ده مش مربوط بعميل — حدد العميل في الإعدادات ← المشروعات');
    p.client_id = prj.client_id;
    // الموقع: بيفتح بس لو المشروع له مواقع متكودة، وساعتها إجباري ولازم يتبع المشروع
    const siteIds = (await all('SELECT id FROM sites WHERE project_id=? AND active=1', prj.id)).map((x) => Number(x.id));
    if (siteIds.length) {
      if (!p.site_id) throw new AppError('اختر الموقع — المشروع ده متكود له مواقع');
      if (!siteIds.includes(Number(p.site_id))) throw new AppError('الموقع المختار لا يتبع المشروع');
    } else p.site_id = null;
    if (p.profit_pct === undefined || p.profit_pct === null || p.profit_pct === '' || !id) p.profit_pct = await profitPct();
    const seen = new Set();
    for (const l of lines) {
      const it = await get('SELECT * FROM project_items WHERE id=?', l.item_id);
      if (!it || it.project_id !== Number(p.project_id)) throw new AppError('البند لا يتبع المشروع المختار');
      if (!(num(l.qty) > 0)) throw new AppError(`كمية «${it.name}» لازم تكون أكبر من صفر`);
      if (!it.fg_material_id) throw new AppError(`«${it.name}» لا يوجد له إنتاج تام معتمد التكلفة بعد`);
      if (seen.has(it.id)) throw new AppError(`البند «${it.name}» مكرر في الإذن`); seen.add(it.id);
    }
  },
  async post(doc) {
    const wh = await fgWarehouse(); const pairs = [];
    for (const l of doc.lines) {
      const mat = await val('SELECT fg_material_id FROM project_items WHERE id=?', l.item_id);
      await addMove({ date: doc.date, warehouse_id: wh, material_id: mat, direction: 'out', qty: l.qty, doc_type: 'delivery', doc_id: doc.id, line_id: l.id,
        party: `تسليم ${await val('SELECT name FROM clients WHERE id=?', doc.client_id)}`, notes: doc.notes });
      pairs.push([wh, mat]);
    }
    await settle(pairs, { type: 'delivery', id: doc.id });
    await buildDelivery(doc.id);
    await noteStartJob(doc.id);
  },
  async unpost(cur) {
    const used = await get(`SELECT c.no FROM client_certificate_lines cl JOIN client_certificates c ON c.id=cl.cert_id JOIN delivery_note_lines dl ON dl.id=cl.delivery_line_id
      WHERE dl.note_id=? AND c.status='posted' LIMIT 1`, cur.id);
    if (used) throw new AppError(`الإذن داخل في المستخلص ${used.no} — ألغِ المستخلص أولاً`);
    const ret = await get(`SELECT r.no FROM delivery_return_lines rl JOIN delivery_returns r ON r.id=rl.return_id JOIN delivery_note_lines dl ON dl.id=rl.delivery_line_id
      WHERE dl.note_id=? AND r.status='posted' LIMIT 1`, cur.id);
    if (ret) throw new AppError(`الإذن عليه مرتجع مبيعات ${ret.no} — ألغِ المرتجع أولاً`);
    await run('DELETE FROM delivery_note_approvals WHERE note_id=?', cur.id);   // أي تعديل/إلغاء بيسحب الاعتمادات
    await deleteJournals('delivery', cur.id);
    await removeMoves('delivery', cur.id);
  },
  async enrich(h) { h.start_job = await noteStartJob(h.id); h.approvals = await all('SELECT a.job_name, COALESCE(u.name, a.user_name) user_name, a.at FROM delivery_note_approvals a LEFT JOIN users u ON u.id=a.user_id WHERE a.note_id=? ORDER BY a.id', h.id); h.pending = await notePending(h.id); h.project_name = await val('SELECT name FROM projects WHERE id=?', h.project_id); h.client_name = await val('SELECT name FROM clients WHERE id=?', h.client_id); },
};
/** رصيد المنتج التام المتاح للتسليم لبنود مشروع (بتاريخ معيّن) */
export async function fgAvailability(projectId, date = null) {
  const wh = await fgWarehouse();
  const items = await all('SELECT id, code, name, fg_material_id FROM project_items WHERE project_id=? AND fg_material_id IS NOT NULL AND active=1 ORDER BY name', projectId);
  const out = [];
  for (const it of items) {
    const st = date ? await stockAsOf(wh, it.fg_material_id, date) : await stockOf(wh, it.fg_material_id);
    out.push({ item_id: it.id, name: it.name, qty: r4(st.qty), avg_cost: r4(st.avg_cost) });
  }
  return out;
}

// ============================================================
//  مرتجعات المبيعات: مرتجع من بنود إذن تسليم
//   • الكمية بترجع لمخزن التام بنفس تكلفة الإذن، والإيراد والتكلفة بيتعكسوا:
//     Dr 4100 إيراد / Cr العملاء  +  Dr 1222 المنتجات التامة / Cr تكلفة المبيعات
//   • المستخلص بينزّل المرتجع كسطر بالسالب (انظر certifiableLines) عشان خصومات المستخلص تتحسب على الصافي
// ============================================================
/** إجمالي المرتجع المعتمد لبند تسليم (مع استبعاد مرتجع معيّن وقت تعديله) */
const returnedQty = async (deliveryLineId, exceptReturnId = 0) =>
  num(await val(`SELECT COALESCE(SUM(rl.qty),0) FROM delivery_return_lines rl JOIN delivery_returns r ON r.id=rl.return_id WHERE rl.delivery_line_id=? AND r.status='posted' ${exceptReturnId ? 'AND r.id<>?' : ''}`, ...[deliveryLineId, ...(exceptReturnId ? [exceptReturnId] : [])]));
/** بنود التسليم اللي لسه فيها كمية تتّرجع (لشاشة المرتجع) */
export async function returnableLines(projectId, returnId = 0) {
  const rows = await all(`SELECT dl.id delivery_line_id, dl.note_id, dl.item_id, i.name item_name, u.name unit_name, n.no note_no, n.date note_date, dl.qty delivered_qty, dl.unit_price
    FROM delivery_note_lines dl JOIN delivery_notes n ON n.id=dl.note_id JOIN project_items i ON i.id=dl.item_id LEFT JOIN units u ON u.id=i.unit_id
    WHERE n.project_id=? AND n.status='posted' ORDER BY n.date DESC, dl.id`, projectId);
  const out = [];
  for (const r of rows) { const ret = await returnedQty(r.delivery_line_id, returnId); const avail = r4(num(r.delivered_qty) - ret); if (avail > 0) out.push({ ...r, returned_other: r4(ret), avail }); }
  return out;
}
DOCS.delivery_return = {
  table: 'delivery_returns', lines: 'delivery_return_lines', fk: 'return_id', seq: 'delivery_return',
  cols: ['date', 'note_id', 'project_id', 'client_id', 'site_id', 'manual_no', 'notes'], lineCols: ['delivery_line_id', 'item_id', 'qty', 'notes'], blank: (l) => !l.delivery_line_id || !(num(l.qty) > 0),
  async validate(p, lines, id) {
    // المرتجع بيتعمل على إذن تسليم واحد محدد، والمشروع والعميل بيتاخدوا منه
    if (!p.note_id) throw new AppError('اختر إذن التسليم المراد الإرجاع منه');
    const note = await get('SELECT * FROM delivery_notes WHERE id=?', p.note_id);
    if (!note || note.status !== 'posted') throw new AppError('إذن التسليم غير موجود أو ملغي');
    p.project_id = note.project_id;
    const prj = await get('SELECT * FROM projects WHERE id=?', p.project_id);
    if (!prj) throw new AppError('اختر المشروع');
    if (!prj.client_id) throw new AppError('المشروع ده مش مربوط بعميل — حدد العميل في الإعدادات ← المشروعات');
    p.client_id = prj.client_id;
    if (p.site_id) { if (!await get('SELECT 1 FROM sites WHERE id=? AND project_id=?', p.site_id, prj.id)) throw new AppError('الموقع المختار لا يتبع المشروع'); } else p.site_id = null;
    const seen = new Set();
    for (const l of lines) {
      const dl = await get(`SELECT dl.*, n.project_id, n.status, n.no, n.date FROM delivery_note_lines dl JOIN delivery_notes n ON n.id=dl.note_id WHERE dl.id=?`, l.delivery_line_id);
      if (!dl || dl.status !== 'posted') throw new AppError('بند تسليم غير موجود أو إذنه ملغي');
      if (Number(dl.note_id) !== Number(p.note_id)) throw new AppError(`البند من الإذن ${dl.no} — لا يتبع إذن التسليم المختار`);
      if (String(p.date) < String(dl.date)) throw new AppError(`تاريخ المرتجع قبل تاريخ إذن التسليم ${dl.no} (${dl.date})`);
      if (seen.has(dl.id)) throw new AppError(`بند مكرر من الإذن ${dl.no}`); seen.add(dl.id);
      const name = await val('SELECT name FROM project_items WHERE id=?', dl.item_id);
      if (!(num(l.qty) > 0)) throw new AppError(`كمية مرتجع «${name}» لازم تكون أكبر من صفر`);
      const avail = r4(num(dl.qty) - await returnedQty(dl.id, id || 0));
      if (num(l.qty) > avail + 1e-9) throw new AppError(`كمية مرتجع «${name}» من الإذن ${dl.no} أكبر من المتاح للإرجاع (${avail})`);
      l.item_id = dl.item_id;
    }
  },
  async post(doc) {
    const wh = await fgWarehouse(); const pairs = []; const jl = [];
    const [ar, rev, cogs, fg] = [await acc('acc_ar'), await acc('acc_revenue'), await acc('acc_cogs'), await acc('acc_fg')];
    const client = await val('SELECT name FROM clients WHERE id=?', doc.client_id);
    let tc = 0, tt = 0;
    for (const l of doc.lines) {
      const dl = await get('SELECT * FROM delivery_note_lines WHERE id=?', l.delivery_line_id);
      const frac = num(dl.qty) > 0 ? num(l.qty) / num(dl.qty) : 0;
      const cost = r2(num(dl.cost) * frac), amount = r2(num(dl.amount) * frac);
      const mat = await val('SELECT fg_material_id FROM project_items WHERE id=?', l.item_id);
      await addMove({ date: doc.date, warehouse_id: wh, material_id: mat, direction: 'in', qty: l.qty, value: cost, doc_type: 'dreturn', doc_id: doc.id, line_id: l.id, party: `مرتجع من ${client}`, notes: doc.notes });
      pairs.push([wh, mat]);
      await run('UPDATE delivery_return_lines SET unit_cost=?, cost=?, unit_price=?, amount=? WHERE id=?', r4(cost / num(l.qty)), cost, r4(amount / num(l.qty)), amount, l.id);
      jl.push(dc(rev, amount, { project_id: doc.project_id, item_id: l.item_id }), cr(ar, amount, { client_id: doc.client_id, project_id: doc.project_id }),
        dc(fg, cost, { project_id: doc.project_id, item_id: l.item_id }), cr(cogs, cost, { project_id: doc.project_id, item_id: l.item_id }));
      tc += cost; tt += amount;
    }
    await settle(pairs, { type: 'dreturn', id: doc.id });
    await run('UPDATE delivery_returns SET total_cost=?, total=? WHERE id=?', r2(tc), r2(tt), doc.id);
    await replaceJournal({ date: doc.date, source_type: 'dreturn', source_id: doc.id, description: `مرتجع مبيعات ${doc.no} — ${await val('SELECT name FROM projects WHERE id=?', doc.project_id)}`, lines: jl, allowZero: true });
  },
  async unpost(cur) {
    const used = await get(`SELECT c.no FROM client_certificate_lines cl JOIN client_certificates c ON c.id=cl.cert_id JOIN delivery_return_lines rl ON rl.id=cl.return_line_id
      WHERE rl.return_id=? AND c.status='posted' LIMIT 1`, cur.id);
    if (used) throw new AppError(`المرتجع داخل في المستخلص ${used.no} — ألغِ المستخلص أولاً`);
    await deleteJournals('dreturn', cur.id);
    await removeMoves('dreturn', cur.id);
  },
  async enrich(h) {
    h.project_name = await val('SELECT name FROM projects WHERE id=?', h.project_id); h.client_name = await val('SELECT name FROM clients WHERE id=?', h.client_id);
    h.note_no = h.note_id ? await val('SELECT no FROM delivery_notes WHERE id=?', h.note_id) : null;
    h.lines = await all(`SELECT rl.*, dl.qty delivered_qty, n.no note_no, n.date note_date, i.name item_name, u.name unit_name FROM delivery_return_lines rl
      JOIN delivery_note_lines dl ON dl.id=rl.delivery_line_id JOIN delivery_notes n ON n.id=dl.note_id LEFT JOIN project_items i ON i.id=rl.item_id LEFT JOIN units u ON u.id=i.unit_id WHERE rl.return_id=? ORDER BY rl.id`, h.id);
    for (const l of h.lines) { l.returned_other = r4(await returnedQty(l.delivery_line_id, h.id)); l.avail = r4(num(l.delivered_qty) - l.returned_other); }
  },
};

// ============================================================
//  مستخلص العميل
// ============================================================
/** قوالب شهور المشروع المعتمدة اللي لسه ما دخلتش مستخلص (أو داخلة في المستخلص ده) ضمن فترة المستخلص */
async function moldRunsFor(h, certId) {
  const to = (h.period_to || h.date || '').slice(0, 7);   // لحد شهر نهاية الفترة (اللي ما اتستخلصش قبل كده بيتحمّل — مفيش حد أدنى عشان قوالب شهر فات ما تضيعش)
  return await all(`SELECT id, month, mold_cost FROM costing_runs WHERE project_id=? AND status='approved' AND mold_cost>0 AND (mold_cert_id IS NULL OR mold_cert_id=?)
    AND month<=? ORDER BY month`, h.project_id, certId, to);
}
/** معاينة كارت القوالب (للشاشة قبل الحفظ) */
export async function certMold(projectId, { from, to, certId, date } = {}) {
  const rows = await moldRunsFor({ project_id: projectId, period_from: from, period_to: to, date: date || to || '9999-12' }, certId || 0);
  const cost = r2(rows.reduce((t, x) => t + num(x.mold_cost), 0)); const pct = cost > 0 ? await profitPct() : 0;
  return { cost, pct, amount: r2(cost * (1 + pct / 100)), months: rows.map((x) => ({ month: x.month, cost: num(x.mold_cost) })) };
}
async function buildCertificate(id) {
  const h = await get('SELECT * FROM client_certificates WHERE id=?', id);
  if (!h || h.status === 'void') return;
  // الأسعار والمبالغ بتتقرأ من إذونات التسليم (ممكن تتغيّر بإعادة التقييم)
  for (const l of await all('SELECT cl.id, dl.qty, dl.unit_price, dl.amount FROM client_certificate_lines cl JOIN delivery_note_lines dl ON dl.id=cl.delivery_line_id WHERE cl.cert_id=?', id))
    await run('UPDATE client_certificate_lines SET qty=?, unit_price=?, amount=? WHERE id=?', l.qty, l.unit_price, l.amount, l.id);
  // سطور المرتجعات بالسالب (الكمية والقيمة) — بتنقّص إجمالي المستخلص
  for (const l of await all('SELECT cl.id, rl.qty, rl.unit_price, rl.amount FROM client_certificate_lines cl JOIN delivery_return_lines rl ON rl.id=cl.return_line_id WHERE cl.cert_id=?', id))
    await run('UPDATE client_certificate_lines SET qty=?, unit_price=?, amount=? WHERE id=?', -num(l.qty), l.unit_price, -num(l.amount), l.id);
  // كارت القوالب: قوالب الشهور المعتمدة (اللي اتقيّدت على تكلفة المبيعات) + نسبة الربح، إيرادها مع المستخلص: مدين العملاء / دائن إيرادات التوريد
  const mrows = await moldRunsFor(h, id); const moldCost = r2(mrows.reduce((t, x) => t + num(x.mold_cost), 0)); const moldPct = moldCost > 0 ? await profitPct() : 0; const moldAmount = r2(moldCost * (1 + moldPct / 100));
  await run('UPDATE costing_runs SET mold_cert_id=NULL WHERE mold_cert_id=?', id);
  for (const x of mrows) await run('UPDATE costing_runs SET mold_cert_id=? WHERE id=?', id, x.id);
  const gross = r2(num(await val('SELECT COALESCE(SUM(amount),0) FROM client_certificate_lines WHERE cert_id=?', id)) + moldAmount);
  let ded = 0, add = 0; const jl = []; const ar = await acc('acc_ar');
  if (moldAmount > 0) jl.push(dc(ar, moldAmount, { client_id: h.client_id, project_id: h.project_id }), cr(await acc('acc_revenue'), moldAmount, { project_id: h.project_id }));
  for (const a of await all('SELECT * FROM client_certificate_adjustments WHERE cert_id=? ORDER BY id', id)) {
    const amount = a.method === 'percent' ? r2(gross * num(a.rate) / 100) : r2(num(a.rate));
    await run('UPDATE client_certificate_adjustments SET amount=? WHERE id=?', amount, a.id);
    if (!amount) continue;
    if (a.kind === 'deduction') { ded += amount; jl.push(dc(a.account_id, amount, { client_id: h.client_id, project_id: h.project_id }), cr(ar, amount, { client_id: h.client_id, project_id: h.project_id })); }
    else { add += amount; jl.push(dc(ar, amount, { client_id: h.client_id, project_id: h.project_id }), cr(a.account_id, amount, { project_id: h.project_id })); }
  }
  ded = r2(ded); add = r2(add);
  await run('UPDATE client_certificates SET mold_cost=?, mold_pct=?, mold_amount=?, gross=?, deductions_total=?, additions_total=?, net=? WHERE id=?', moldCost, moldPct, moldAmount, gross, ded, add, r2(gross - ded + add), id);
  if (jl.length) await replaceJournal({ date: h.date, source_type: 'certificate', source_id: id, description: `مستخلص ${h.no} — ${await val('SELECT name FROM clients WHERE id=?', h.client_id)}`, lines: jl });
  else await deleteJournals('certificate', id);
}

DOCS.client_certificate = {
  table: 'client_certificates', lines: 'client_certificate_lines', fk: 'cert_id', seq: 'client_certificate',
  cols: ['date', 'client_id', 'project_id', 'period_from', 'period_to', 'notes'], lineCols: ['delivery_line_id', 'return_line_id', 'item_id'], blank: (l) => !l.delivery_line_id && !l.return_line_id,
  async validate(p, lines, id) {
    const prj = await get('SELECT * FROM projects WHERE id=?', p.project_id);
    if (!prj) throw new AppError('اختر المشروع');
    if (!prj.client_id) throw new AppError('المشروع ده مش مربوط بعميل');
    p.client_id = prj.client_id;
    const seen = new Set();
    for (const l of lines) {
      if (l.return_line_id) {
        const rl = await get(`SELECT rl.*, r.project_id, r.status, r.no FROM delivery_return_lines rl JOIN delivery_returns r ON r.id=rl.return_id WHERE rl.id=?`, l.return_line_id);
        if (!rl || rl.status === 'void') throw new AppError('بند مرتجع غير موجود أو ملغي');
        if (rl.project_id !== Number(p.project_id)) throw new AppError(`بند المرتجع ${rl.no} لا يتبع المشروع`);
        if (seen.has('r' + rl.id)) throw new AppError('بند مرتجع مكرر'); seen.add('r' + rl.id);
        const o = await get(`SELECT c.no FROM client_certificate_lines cl JOIN client_certificates c ON c.id=cl.cert_id WHERE cl.return_line_id=? AND c.status='posted' ${id ? 'AND c.id<>?' : ''} LIMIT 1`, ...[rl.id, ...(id ? [id] : [])]);
        if (o) throw new AppError(`بند من المرتجع ${rl.no} داخل بالفعل في المستخلص ${o.no}`);
        l.item_id = rl.item_id; l.delivery_line_id = null; continue;
      }
      const dl = await get(`SELECT dl.*, n.project_id, n.status, n.no FROM delivery_note_lines dl JOIN delivery_notes n ON n.id=dl.note_id WHERE dl.id=?`, l.delivery_line_id);
      if (!dl || dl.status === 'void') throw new AppError('بند تسليم غير موجود أو إذنه ملغي');
      { const pend = await notePending(dl.note_id); if (pend.length) throw new AppError(`إذن التسليم ${dl.no} لم يكتمل اعتماده — بانتظار: ${pend.join('، ')}`); }
      if (dl.project_id !== Number(p.project_id)) throw new AppError(`بند الإذن ${dl.no} لا يتبع المشروع`);
      { const dm = String((await get('SELECT date FROM delivery_notes WHERE id=?', dl.note_id)).date).slice(0, 7);
        const open = await get(`SELECT DISTINCT substr(d.date,1,7) m FROM production_logs d WHERE d.project_id=? AND d.status='posted' AND substr(d.date,1,7)<=?
          AND NOT EXISTS (SELECT 1 FROM costing_runs r WHERE r.project_id=d.project_id AND r.month=substr(d.date,1,7) AND r.status='approved') ORDER BY 1 LIMIT 1`, p.project_id, dm);
        if (open) throw new AppError(`لا يمكن إصدار المستخلص: تكلفة إنتاج شهر ${open.m} لم تُعتمد بعد (إذن التسليم ${dl.no}) — اعتمد الشهر من «تكاليف مشروعات» أولاً`); }
      if (seen.has(dl.id)) throw new AppError('بند تسليم مكرر'); seen.add(dl.id);
      const other = await get(`SELECT c.no FROM client_certificate_lines cl JOIN client_certificates c ON c.id=cl.cert_id WHERE cl.delivery_line_id=? AND c.status='posted' ${id ? 'AND c.id<>?' : ''} LIMIT 1`, ...[dl.id, ...(id ? [id] : [])]);
      if (other) throw new AppError(`بند من الإذن ${dl.no} داخل بالفعل في المستخلص ${other.no}`);
      l.item_id = dl.item_id;
    }
    for (const a of p.adjustments || []) {
      const t = await get('SELECT * FROM deduction_types WHERE id=?', a.type_id);
      if (!t) throw new AppError('خصم/إضافة غير موجودة');
      if (!t.account_id) throw new AppError(`حدد الحساب المقابل لـ «${t.name}» في الإعدادات ← الخصومات والإضافات`);
    }
  },
  async post(doc, user, p) {
    for (const a of p.adjustments || []) {
      const t = await get('SELECT * FROM deduction_types WHERE id=?', a.type_id);
      // القيمة الافتراضية من الكود، ويقدر يعدّلها على المستخلص نفسه (نسبة أو رقم حسب طريقة الكود)
      const rate = a.rate === undefined || a.rate === null || a.rate === '' ? num(t.value) : num(a.rate);
      await insertRow('client_certificate_adjustments', { cert_id: doc.id, type_id: t.id, name: t.name, kind: t.kind, method: t.method, rate, amount: 0, account_id: t.account_id },
        ['cert_id', 'type_id', 'name', 'kind', 'method', 'rate', 'amount', 'account_id']);
    }
    await buildCertificate(doc.id);
  },
  async unpost(cur) { if (num(cur.paid_amount) > 0.004) throw new AppError('المستخلص عليه تحصيل — ألغِ سند المقبوضات أولاً'); await deleteJournals('certificate', cur.id); await run('UPDATE costing_runs SET mold_cert_id=NULL WHERE mold_cert_id=?', cur.id); await run('DELETE FROM client_certificate_adjustments WHERE cert_id=?', cur.id); },
  async enrich(h) {
    h.project_name = await val('SELECT name FROM projects WHERE id=?', h.project_id); h.client_name = await val('SELECT name FROM clients WHERE id=?', h.client_id);
    h.adjustments = await all('SELECT * FROM client_certificate_adjustments WHERE cert_id=? ORDER BY id', h.id);
    h.mold_months = await all('SELECT month, mold_cost FROM costing_runs WHERE mold_cert_id=? ORDER BY month', h.id);
    const dls = await all(`SELECT cl.*, i.name item_name, n.no note_no, n.date note_date, u.name unit_name FROM client_certificate_lines cl JOIN delivery_note_lines dl ON dl.id=cl.delivery_line_id
      JOIN delivery_notes n ON n.id=dl.note_id LEFT JOIN project_items i ON i.id=cl.item_id LEFT JOIN units u ON u.id=i.unit_id WHERE cl.cert_id=?`, h.id);
    const rls = await all(`SELECT cl.*, i.name item_name, 'مرتجع ' || r.no note_no, r.date note_date, u.name unit_name FROM client_certificate_lines cl JOIN delivery_return_lines rl ON rl.id=cl.return_line_id
      JOIN delivery_returns r ON r.id=rl.return_id LEFT JOIN project_items i ON i.id=cl.item_id LEFT JOIN units u ON u.id=i.unit_id WHERE cl.cert_id=?`, h.id);
    h.lines = [...dls, ...rls].sort((a, b) => String(a.note_date).localeCompare(String(b.note_date)) || a.id - b.id);
  },
};
/** بنود التسليم المتاحة للمستخلص (مش داخلة في مستخلص تاني) */
export async function certifiableLines(projectId, { from, to, certId } = {}) {
  const w = []; const p = [projectId];
  if (from) { w.push('n.date>=?'); p.push(from); } if (to) { w.push('n.date<=?'); p.push(to); }
  const rows = await all(`SELECT dl.id delivery_line_id, dl.note_id, dl.item_id, i.name item_name, u.name unit_name, n.no note_no, n.date note_date, dl.qty, dl.unit_price, dl.amount
    FROM delivery_note_lines dl JOIN delivery_notes n ON n.id=dl.note_id JOIN project_items i ON i.id=dl.item_id LEFT JOIN units u ON u.id=i.unit_id
    WHERE n.project_id=? AND n.status='posted' ${w.length ? 'AND ' + w.join(' AND ') : ''}
      AND NOT EXISTS (SELECT 1 FROM client_certificate_lines cl JOIN client_certificates c ON c.id=cl.cert_id WHERE cl.delivery_line_id=dl.id AND c.status='posted' ${certId ? 'AND c.id<>' + Number(certId) : ''})
    ORDER BY n.date, dl.id`, ...p);
  const ok = new Map(); const out = [];
  for (const r of rows) { if (!ok.has(r.note_id)) ok.set(r.note_id, !(await notePending(r.note_id)).length); if (ok.get(r.note_id)) out.push(r); }
  // مرتجعات المبيعات غير المستخلصة: سطور بالسالب
  const rw = []; const rp = [projectId];
  if (from) { rw.push('r.date>=?'); rp.push(from); } if (to) { rw.push('r.date<=?'); rp.push(to); }
  const rets = await all(`SELECT NULL delivery_line_id, rl.id return_line_id, rl.item_id, i.name item_name, u.name unit_name, 'مرتجع ' || r.no note_no, r.date note_date, -rl.qty qty, rl.unit_price, -rl.amount amount
    FROM delivery_return_lines rl JOIN delivery_returns r ON r.id=rl.return_id JOIN project_items i ON i.id=rl.item_id LEFT JOIN units u ON u.id=i.unit_id
    WHERE r.project_id=? AND r.status='posted' ${rw.length ? 'AND ' + rw.join(' AND ') : ''}
      AND NOT EXISTS (SELECT 1 FROM client_certificate_lines cl JOIN client_certificates c ON c.id=cl.cert_id WHERE cl.return_line_id=rl.id AND c.status='posted' ${certId ? 'AND c.id<>' + Number(certId) : ''})
    ORDER BY r.date, rl.id`, ...rp);
  return [...out, ...rets];   // الأذون المكتمل اعتمادها بس + المرتجعات
}

/** تشغيل تلقائي مرة بعد مرة (آمن للتكرار): سجلات الإنتاج المعتمدة القديمة اللي كمياتها لسه ما دخلتش المخزن (شهرها لسه ما اتعتمدش) بتدخل بقيمة صفر */
export async function backfillProductionStock() {
  const logs = await all(`SELECT d.id FROM production_logs d WHERE d.status='posted' AND EXISTS (SELECT 1 FROM production_log_lines l WHERE l.log_id=d.id
    AND NOT EXISTS (SELECT 1 FROM stock_moves m WHERE m.line_id=l.id AND m.doc_type IN ('prodlog','fgrun'))) ORDER BY d.date, d.id`);
  for (const x of logs) await tx(async () => {
    const doc = await getDoc('production_log', x.id);
    const wh = await fgWarehouse(); const pairs = []; const pname = await val('SELECT name FROM projects WHERE id=?', doc.project_id);
    for (const l of doc.lines) {
      if (await get(`SELECT 1 FROM stock_moves WHERE line_id=? AND doc_type IN ('prodlog','fgrun')`, l.id)) continue;
      const mat = await fgMaterial(l.item_id);
      await addMove({ date: doc.date, warehouse_id: wh, material_id: mat, direction: 'in', qty: num(l.qty), value: 0, doc_type: 'prodlog', doc_id: doc.id, line_id: l.id, party: `إنتاج تام ${doc.no}`, notes: pname });
      pairs.push([wh, mat]);
    }
    await settle(pairs);
  });
  return logs.length;
}

// ---------- العقود والكميات المطلوبة ----------
/** حالة العقد: يدوية (من رأس العقد) أو تلقائية من الإنتاج لو فاضية */
export const CONTRACT_STATUS = [['not_started', 'لم يبدأ'], ['running', 'تحت التشغيل'], ['done', 'منتهي'], ['hold', 'متوقف'], ['cancelled', 'ملغي']];
const autoStatus = (required, produced, delivered) => (produced <= 0 && delivered <= 0 ? 'not_started' : required > 0 && produced >= required - 1e-6 && delivered >= required - 1e-6 ? 'done' : 'running');
/** قايمة العقود المتكوّدة (مشروع له رأس عقد أو كميات مطلوبة) بملخص التنفيذ وحالتها */
export async function contractsList() {
  // استعلامات مجمّعة مرة واحدة لكل العقود (بدل استعلامات لكل مشروع)
  const [cqAll, heads, projs, qrep] = await Promise.all([
    all('SELECT project_id, site_id, item_id, qty FROM contract_qtys'),
    all('SELECT project_id, status, contract_no, contract_date, notes FROM contracts'),
    all('SELECT p.id, p.name, c.name client_name FROM projects p LEFT JOIN clients c ON c.id=p.client_id'),
    quantitiesReport(new Date().toISOString().slice(0, 7)),
  ]);
  const headBy = new Map(heads.map((x) => [Number(x.project_id), x])); const projBy = new Map(projs.map((x) => [Number(x.id), x]));
  const cqBy = new Map(); for (const x of cqAll) { const k = Number(x.project_id); if (!cqBy.has(k)) cqBy.set(k, []); cqBy.get(k).push(x); }
  const repBy = new Map(); for (const x of qrep) { const k = Number(x.project_id); if (!repBy.has(k)) repBy.set(k, []); repBy.get(k).push(x); }
  const pids = [...new Set([...cqBy.keys(), ...headBy.keys()])]; const out = [];
  for (const pid of pids) {
    const p = projBy.get(pid); if (!p) continue;
    const hd = headBy.get(pid) || {}; const cq = cqBy.get(pid) || [];
    const keys = new Set(cq.map((x) => `${x.site_id || 0}:${x.item_id}`));
    let produced = 0, delivered = 0, certified = 0;
    for (const x of repBy.get(pid) || []) if (keys.has(`${x.site_id || 0}:${x.item_id}`)) { produced += x.to_date; delivered += x.delivered; certified += x.certified; }
    const required = r4(cq.reduce((s, x) => s + num(x.qty), 0));
    out.push({ project_id: pid, project_name: p.name, client_name: p.client_name, contract_no: hd.contract_no || '', contract_date: hd.contract_date || '', status: hd.status || '', eff_status: hd.status || autoStatus(required, produced, delivered),
      n_items: new Set(cq.map((x) => x.item_id)).size, required, produced: r4(produced), delivered: r4(delivered), certified: r4(certified), remaining: r4(required - produced), progress: required > 0 ? r4((produced / required) * 100) : 0 });
  }
  return out.sort((a, b) => a.project_name.localeCompare(b.project_name, 'ar'));
}
export async function getContractQtys(projectId) {
  return await all(`SELECT c.id, c.site_id, c.item_id, c.qty, c.notes FROM contract_qtys c LEFT JOIN sites s ON s.id=c.site_id JOIN project_items i ON i.id=c.item_id
    WHERE c.project_id=? ORDER BY COALESCE(s.name,''), i.code`, projectId);
}
/** حفظ كل كميات المشروع دفعة واحدة (بتستبدل الموجود). موقع المشروع مطلوب لو المشروع له مواقع */
export async function saveContractQtys(projectId, rows, user, header = {}) {
  return await tx(async () => {
    if (!projectId || !await get('SELECT 1 FROM projects WHERE id=?', projectId)) throw new AppError('المشروع غير موجود');
    const hasSites = (await val('SELECT COUNT(*) FROM sites WHERE project_id=? AND active=1', projectId)) > 0;
    const seen = new Set(); const clean = [];
    for (const r of Array.isArray(rows) ? rows : []) {
      if (!r.item_id) continue;
      const item = await get('SELECT id, name, project_id FROM project_items WHERE id=?', Number(r.item_id));
      if (!item || item.project_id !== projectId) throw new AppError('بند لا يخص المشروع المختار');
      let site = r.site_id ? Number(r.site_id) : null;
      if (site && !await get('SELECT 1 FROM sites WHERE id=? AND project_id=?', site, projectId)) throw new AppError('موقع لا يخص المشروع المختار');
      if (hasSites && !site) throw new AppError(`اختر الموقع للبند «${item.name}»`);
      if (!hasSites) site = null;
      const qty = num(r.qty); if (qty < 0) throw new AppError(`الكمية لا يمكن أن تكون سالبة (${item.name})`);
      const key = `${site || 0}:${item.id}`; if (seen.has(key)) throw new AppError(`البند «${item.name}» متكرر لنفس الموقع`);
      seen.add(key); clean.push({ site_id: site, item_id: item.id, qty, notes: r.notes || null });
    }
    await run('DELETE FROM contract_qtys WHERE project_id=?', projectId);
    for (const c of clean) await insertRow('contract_qtys', { ...c, project_id: projectId, updated_by: user?.id ?? null }, ['project_id', 'site_id', 'item_id', 'qty', 'notes', 'updated_by']);
    const hd = { status: header?.status || null, contract_no: header?.contract_no || null, contract_date: header?.contract_date || null, notes: header?.notes || null };
    if (hd.status && !CONTRACT_STATUS.some(([k]) => k === hd.status)) throw new AppError('حالة العقد غير صحيحة');
    if (await get('SELECT 1 FROM contracts WHERE project_id=?', projectId)) await run('UPDATE contracts SET status=?, contract_no=?, contract_date=?, notes=? WHERE project_id=?', hd.status, hd.contract_no, hd.contract_date, hd.notes, projectId);
    else await insertRow('contracts', { ...hd, project_id: projectId }, ['project_id', 'status', 'contract_no', 'contract_date', 'notes']);
    await audit(user, 'edit', 'contract_qtys', projectId, { rows: clean.length });
    return await getContractQtys(projectId);
  });
}
/** إضافة (أو تعديل) سطر واحد في عقد المشروع من غير ما نمسح باقي الكميات — بيستخدم نفس تحققات saveContractQtys */
export async function addContractItem(projectId, { item_id, site_id, qty }, user) {
  const cur = await getContractQtys(projectId);
  const header = await get('SELECT status, contract_no, contract_date, notes FROM contracts WHERE project_id=?', projectId) || {};
  const key = (r) => `${r.site_id || 0}:${r.item_id}`; const nk = `${site_id ? Number(site_id) : 0}:${Number(item_id)}`;
  const rows = cur.map((r) => ({ site_id: r.site_id, item_id: r.item_id, qty: r.qty, notes: r.notes })).filter((r) => key(r) !== nk);
  rows.push({ site_id, item_id, qty, notes: null });
  return await saveContractQtys(projectId, rows, user, header);
}
/** شاشة العقود: الكميات المحفوظة + كمية المقايسة لكل بند + موقف التنفيذ (منتج/مسلّم/مستخلص/متبقي) لكل بند × موقع */
export async function contractsOverview(projectId) {
  const rows = await getContractQtys(projectId);
  const boq = Object.fromEntries((await all('SELECT id, qty FROM project_items WHERE project_id=? AND active=1', projectId)).map((x) => [x.id, x.qty === null || x.qty === undefined ? null : num(x.qty)]));
  const month = new Date().toISOString().slice(0, 7);
  const stats = (await quantitiesReport(month, projectId)).map((x) => ({ site_id: x.site_id, item_id: x.item_id, to_date: x.to_date, delivered: x.delivered, certified: x.certified, remaining: x.remaining }));
  const header = await get('SELECT status, contract_no, contract_date, notes FROM contracts WHERE project_id=?', projectId) || { status: '', contract_no: '', contract_date: '', notes: '' };
  return { rows, boq, stats, header, coded: rows.length > 0 || !!(await get('SELECT 1 FROM contracts WHERE project_id=?', projectId)) };
}
/** المتبقي للتصنيع = الكمية التعاقدية − المنتج المعتمد. بدون كمية تعاقدية بتتحسب صفر (المتبقي = −المنتج) */
export const remainingOf = (contractQty, produced) => r4(num(contractQty) - num(produced));
/** الباقي للتصنيع لكل بند نشط في المشروع/الموقع (من سجلات الإنتاج المعتمدة، من غير السجل الحالي لو بيتعدّل) */
export async function itemsRemaining(projectId, excludeLogId = null, siteId = null) {
  const sid = Number(siteId) || 0;
  const rows = await all(`SELECT i.id item_id, COALESCE((SELECT SUM(c.qty) FROM contract_qtys c WHERE c.item_id=i.id AND COALESCE(c.site_id,0)=?),
        CASE WHEN ? = 0 AND NOT EXISTS (SELECT 1 FROM sites st WHERE st.project_id=i.project_id AND st.active=1) AND NOT EXISTS (SELECT 1 FROM contract_qtys c2 WHERE c2.item_id=i.id) THEN i.qty END) contract_qty,
      COALESCE((SELECT SUM(l.qty) FROM production_log_lines l JOIN production_logs d ON d.id=l.log_id
      WHERE l.item_id=i.id AND d.status='posted' AND d.id<>? AND COALESCE(d.site_id,0)=?),0) produced
    FROM project_items i WHERE i.project_id=? AND i.active=1`, sid, sid, excludeLogId || 0, sid, projectId);
  return Object.fromEntries(rows.map((x) => [x.item_id, remainingOf(x.contract_qty, x.produced)]));
}

/** كميات الإنتاج التام (سطر لكل بند × موقع): المطلوب (تعاقدي) / منتج في الشهر / منتج حتى الآن / مسلّم / مستخلص / رصيد المخزن */
export async function quantitiesReport(month, projectId = null) {
  if (!MONTH_RE.test(month || '')) throw new AppError('الشهر غير صحيح (YYYY-MM)');
  const end = monthEnd(month); const w = projectId ? 'AND i.project_id=?' : ''; const pp = projectId ? [projectId] : [];
  const items = await all(`SELECT i.id item_id, i.name, i.qty boq_qty, i.area_m2, p.id project_id, p.name project_name, u.name unit_name, i.fg_material_id
    FROM project_items i JOIN projects p ON p.id=i.project_id LEFT JOIN units u ON u.id=i.unit_id
    WHERE i.active=1 AND (EXISTS (SELECT 1 FROM production_log_lines l JOIN production_logs d ON d.id=l.log_id WHERE l.item_id=i.id AND d.status='posted' AND d.date<=?) OR EXISTS (SELECT 1 FROM contract_qtys c WHERE c.item_id=i.id) OR COALESCE(i.qty,0)>0) ${w} ORDER BY p.name, i.name`, end, ...pp);
  if (!items.length) return [];
  // كل الأرقام بتتجمّع بـ GROUP BY مرة واحدة لكل البنود (بدل استعلامات لكل بند × موقع — كانت بطيئة جداً على قاعدة بعيدة)
  const ids = items.map((x) => x.item_id); const inIds = `(${ids.map(() => '?').join(',')})`;
  const sum = async (sql, ...a) => { const m = new Map(); for (const r of await all(sql, ...a)) m.set(`${Number(r.item_id)}:${Number(r.s)}`, num(r.q)); return m; };
  const [inMonthM, toDateM, delNoteM, delRetM, certM, cqRows, prjSites] = await Promise.all([
    sum(`SELECT l.item_id, COALESCE(d.site_id,0) s, SUM(l.qty) q FROM production_log_lines l JOIN production_logs d ON d.id=l.log_id WHERE l.item_id IN ${inIds} AND d.status='posted' AND substr(d.date,1,7)=? GROUP BY l.item_id, COALESCE(d.site_id,0)`, ...ids, month),
    sum(`SELECT l.item_id, COALESCE(d.site_id,0) s, SUM(l.qty) q FROM production_log_lines l JOIN production_logs d ON d.id=l.log_id WHERE l.item_id IN ${inIds} AND d.status='posted' AND d.date<=? GROUP BY l.item_id, COALESCE(d.site_id,0)`, ...ids, end),
    sum(`SELECT l.item_id, COALESCE(d.site_id,0) s, SUM(l.qty) q FROM delivery_note_lines l JOIN delivery_notes d ON d.id=l.note_id WHERE l.item_id IN ${inIds} AND d.status='posted' AND d.date<=? GROUP BY l.item_id, COALESCE(d.site_id,0)`, ...ids, end),
    sum(`SELECT l.item_id, COALESCE(n.site_id,0) s, SUM(l.qty) q FROM delivery_return_lines l JOIN delivery_returns d ON d.id=l.return_id JOIN delivery_note_lines nl ON nl.id=l.delivery_line_id JOIN delivery_notes n ON n.id=nl.note_id WHERE l.item_id IN ${inIds} AND d.status='posted' AND d.date<=? GROUP BY l.item_id, COALESCE(n.site_id,0)`, ...ids, end),
    sum(`SELECT cl.item_id, COALESCE(n.site_id,0) s, SUM(cl.qty) q FROM client_certificate_lines cl JOIN client_certificates c ON c.id=cl.cert_id JOIN delivery_note_lines nl ON nl.id=cl.delivery_line_id JOIN delivery_notes n ON n.id=nl.note_id WHERE cl.item_id IN ${inIds} AND c.status='posted' AND c.date<=? GROUP BY cl.item_id, COALESCE(n.site_id,0)`, ...ids, end),
    all(`SELECT item_id, COALESCE(site_id,0) s, SUM(qty) q, COUNT(*) n FROM contract_qtys WHERE item_id IN ${inIds} GROUP BY item_id, COALESCE(site_id,0)`, ...ids),
    all('SELECT project_id, COUNT(*) n FROM sites WHERE active=1 GROUP BY project_id'),
  ]);
  const cqBy = new Map(cqRows.map((r) => [`${Number(r.item_id)}:${Number(r.s)}`, { q: num(r.q), n: Number(r.n) }]));
  const anyContractBy = new Set(cqRows.map((r) => Number(r.item_id)));
  const hasSitesBy = new Set(prjSites.filter((r) => Number(r.n) > 0).map((r) => Number(r.project_id)));
  // المواقع لكل بند: اللي ليها إنتاج أو تسليم أو كمية عقد (0 = من غير موقع)
  const sitesBy = new Map(); const addSite = (k) => { const [i, sd] = k.split(':').map(Number); if (!sitesBy.has(i)) sitesBy.set(i, new Set()); sitesBy.get(i).add(sd); };
  for (const m of [toDateM, delNoteM, cqBy]) for (const k of m.keys()) addSite(k);
  const wh = await fgWarehouse(); const out = [];
  const siteName = new Map((await all('SELECT id, name FROM sites')).map((x) => [x.id, x.name]));
  for (const it of items) {
    const sites = [...(sitesBy.get(it.item_id) || [])].sort((a, b) => a - b);
    if (!sites.length) sites.push(0);
    // رصيد المخزن مش متتبّع بالموقع: بنحتاجه بس لو البند في موقع واحد
    const stockAll = sites.length === 1 && it.fg_material_id ? num((await stockAsOf(wh, it.fg_material_id, end)).qty) : 0;
    for (const sid of sites) {
      const key = `${it.item_id}:${sid}`;
      const inMonth = inMonthM.get(key) || 0, toDate = toDateM.get(key) || 0;
      const delivered = (delNoteM.get(key) || 0) - (delRetM.get(key) || 0);   // صافي المسلّم بعد المرتجعات
      const certified = certM.get(key) || 0;
      const cq = cqBy.get(key);
      // المطلوب: من «العقود والكميات المطلوبة»؛ ولو البند مالوش كمية هناك والمشروع بدون مواقع بنستخدم كمية المقايسة (بنود المشروعات)
      const projHasSites = hasSitesBy.has(Number(it.project_id));
      const contract = cq && cq.n > 0 ? cq.q : (!anyContractBy.has(it.item_id) && !projHasSites && !sid && it.boq_qty !== null && it.boq_qty !== undefined ? num(it.boq_qty) : null);
      const stock = sites.length === 1 ? stockAll : toDate - delivered;
      out.push({ ...it, site_id: sid || null, site_name: sid ? (siteName.get(sid) || '') : '', contract_qty: contract === null ? null : r4(contract), in_month: r4(inMonth), meters_month: r4(inMonth * num(it.area_m2)), to_date: r4(toDate), delivered: r4(delivered), certified: r4(certified), stock: r4(stock), uncosted: r4(toDate - stock - delivered),
        remaining: remainingOf(contract, toDate) });
    }
  }
  return out;
}
