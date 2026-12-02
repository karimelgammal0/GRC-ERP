import { Router } from 'express';
import { can, canModule, need } from '../lib/perms.js';
import { audit } from '../lib/core.js';
import * as P3 from '../lib/phase3.js';
import { monthState, approveMonth, reopenMonth } from '../lib/monthclose.js';
import { costControl, costControlProjects } from '../lib/control.js';
import { costGlRecon } from '../lib/recon.js';
import { getAlloc } from '../lib/alloc.js';
import { getConfig, basisCandidates, basisOf, productKinds, kindOf as kindFor, saveConfig, getSheet, savePeriod, history } from '../lib/costing.js';

export function costsRouter() {
  const r = Router();
  r.use((req, res, next) => (canModule(req.user, 'costs') ? next() : res.status(403).json({ error: 'ليس لديك صلاحية على موديول التكاليف' })));
  r.get('/config', async (req, res) => { need(req.user, 'costs.config'); const c = await getConfig(); const kind = await kindFor(req.query.kind); res.json({ ...c, kind, kinds: await productKinds(), basis_meta: { ...basisOf(kind), pats: undefined }, candidates: await basisCandidates(c, kind) }); });
  r.put('/config', async (req, res) => { need(req.user, 'costs.config.edit'); const c = await saveConfig(req.body); await audit(req.user, 'config', 'costs', null, c); const kind = await kindFor(req.body.basis?.kind || req.query.kind); res.json({ ...c, kind, kinds: await productKinds(), basis_meta: { ...basisOf(kind), pats: undefined }, candidates: await basisCandidates(c, kind) }); });
  r.get('/sheet', async (req, res) => { need(req.user, 'costs.unit-cost'); res.json(await getSheet(String(req.query.month || ''), Number(req.query.project_id) || 0, req.query.kind || 'GRC')); });
  r.put('/period', async (req, res) => {
    need(req.user, 'costs.unit-cost.save'); const s = await savePeriod(req.body, req.user);
    await audit(req.user, 'save', 'unit_cost_period', null, { month: s.month, kind: s.kind, project_id: s.project_id, spread_rate: s.inputs.spread_rate }); res.json(s);
  });
  // ---- توزيع التكاليف غير المباشرة (شهري) ----
  r.get('/alloc', async (req, res) => { need(req.user, 'costs.month-close'); res.json(await getAlloc(String(req.query.month || ''))); });
  // ---- تكلفة المنتج التام لكل مشروع وشهر ----
  r.get('/runs', async (req, res) => { need(req.user, 'costs.month-close'); res.json(await P3.monthOverview(String(req.query.month || ''))); });
  r.get('/run', async (req, res) => { need(req.user, 'costs.month-close'); res.json(await P3.getRun(String(req.query.month || ''), Number(req.query.project_id))); });
  // الاعتماد وإعادة الفتح بنقطة واحدة بس (/month/approve و /month/reopen) — مفيش اعتماد جزئي بدليل خطوة خطوة.
  // ---- اعتماد شهر التكاليف: نقطة واحدة ----
  r.get('/month', async (req, res) => { need(req.user, 'costs.month-close'); res.json(await monthState(String(req.query.month || ''))); });
  r.post('/month/approve', async (req, res) => {
    need(req.user, 'costs.month-close.approve'); const x = await approveMonth(String(req.body.month || ''), req.user, { all_recorded: req.body.all_recorded === true });
    await audit(req.user, 'approve', 'cost_month', null, { month: x.month }); res.json(x);
  });
  r.post('/month/reopen', async (req, res) => {
    need(req.user, 'costs.month-close.reopen'); const x = await reopenMonth(String(req.body.month || ''));
    await audit(req.user, 'reopen', 'cost_month', null, { month: x.month }); res.json(x);
  });
  // ---- مراقبة التكاليف: عرض ومقارنة فقط (مفيش كتابة) ----
  r.get('/control', async (req, res) => { need(req.user, 'costs.control'); res.json(await costControl({ from: String(req.query.from || ''), to: String(req.query.to || ''), kind: req.query.kind || '' })); });
  r.get('/recon', async (req, res) => { need(req.user, 'costs.control'); res.json(await costGlRecon({ from: String(req.query.from || ''), to: String(req.query.to || '') })); });
  r.get('/control/projects', async (req, res) => { need(req.user, 'costs.control'); res.json(await costControlProjects(String(req.query.month || ''), String(req.query.kind || ''))); });
  r.get('/history', async (req, res) => { need(req.user, 'costs.history'); res.json(await history(req.query)); });
  return r;
}
