import { Router } from 'express';
import { all } from '../db.js';
import { can, canModule, need } from '../lib/perms.js';
import { audit } from '../lib/core.js';
import * as P3 from '../lib/phase3.js';
import { getAlloc, approveAlloc, reopenAlloc } from '../lib/alloc.js';
import { getConfig, basisCandidates, basisOf, productKinds, kindOf as kindFor, saveConfig, getSheet, savePeriod, approvePeriod, reopenPeriod, history } from '../lib/costing.js';

export function costsRouter() {
  const r = Router();
  r.use((req, res, next) => (canModule(req.user, 'costs') ? next() : res.status(403).json({ error: 'ليس لديك صلاحية على موديول التكاليف' })));
  // مراجعة المراحل: كل سطر تكلفة محمّل على مرحلة أب ليها مراحل فرعية فعّالة (المفروض يتحمّل على الفرعية بس) — بالمستند المصدر
  const SRC = { labor: ['labor_sheets', 'hr', 'labor', 'كشف يومية'], payroll: ['payroll_runs', 'hr', 'payroll', 'كشف رواتب'], issue: ['stock_issues', 'inventory', 'issues', 'إذن صرف'], voucher: ['vouchers', 'finance', 'expenses', 'سند'] };
  r.get('/stage-audit', async (req, res) => {
    need(req.user, 'costs.stage-audit');
    const from = /^\d{4}-\d{2}$/.test(req.query.from || '') ? req.query.from : null, to = /^\d{4}-\d{2}$/.test(req.query.to || '') ? req.query.to : null;
    const rows = await all(`SELECT c.source_type, c.source_id, c.stage_id, s.name stage_name, COUNT(*) n, SUM(c.amount) amount, MIN(c.date) date
      FROM cost_lines c JOIN stages s ON s.id=c.stage_id
      WHERE EXISTS (SELECT 1 FROM stages x WHERE x.parent_id=s.id AND x.active=1) AND c.cost_class<>'transfer' AND c.source_type NOT IN ('ialloc','ireclass')
        ${from ? 'AND substr(c.date,1,7)>=?' : ''} ${to ? 'AND substr(c.date,1,7)<=?' : ''}
      GROUP BY c.source_type, c.source_id, c.stage_id, s.name ORDER BY MIN(c.date) DESC, c.source_id`, ...[from, to].filter(Boolean));
    const out = [];
    for (const x of rows) {
      const m = SRC[x.source_type]; let no = null, kind = null;
      if (m) { const d = await all(`SELECT no${['issue', 'voucher'].includes(x.source_type) ? ', kind' : ''} FROM ${m[0]} WHERE id=?`, x.source_id); no = d[0]?.no || null; kind = d[0]?.kind; }
      const href = m && no ? `#/${x.source_type === 'issue' ? (kind === 'site' || kind === 'site_in' ? 'inventory/site-transfers' : kind === 'return' ? 'inventory/returns' : 'inventory/issues') : `${m[1]}/${m[2]}`}?id=${x.source_id}` : null;
      out.push({ source: m ? m[3] : x.source_type, no, href, stage_id: x.stage_id, stage_name: x.stage_name, date: x.date, n: Number(x.n), amount: Math.round(Number(x.amount) * 100) / 100 });
    }
    res.json(out);
  });
  r.get('/config', async (req, res) => { need(req.user, 'costs.config'); const c = await getConfig(); const kind = await kindFor(req.query.kind); res.json({ ...c, kind, kinds: await productKinds(), basis_meta: { ...basisOf(kind), pats: undefined }, candidates: await basisCandidates(c, kind) }); });
  r.put('/config', async (req, res) => { need(req.user, 'costs.config.edit'); const c = await saveConfig(req.body); await audit(req.user, 'config', 'costs', null, c); const kind = await kindFor(req.body.basis?.kind || req.query.kind); res.json({ ...c, kind, kinds: await productKinds(), basis_meta: { ...basisOf(kind), pats: undefined }, candidates: await basisCandidates(c, kind) }); });
  r.get('/sheet', async (req, res) => { need(req.user, 'costs.unit-cost'); res.json(await getSheet(String(req.query.month || ''), Number(req.query.project_id) || 0, req.query.kind || 'GRC')); });
  r.put('/period', async (req, res) => {
    need(req.user, 'costs.unit-cost.save'); const s = await savePeriod(req.body, req.user);
    await audit(req.user, 'save', 'unit_cost_period', null, { month: s.month, kind: s.kind, project_id: s.project_id, spread_rate: s.inputs.spread_rate }); res.json(s);
  });
  r.post('/approve', async (req, res) => {
    need(req.user, 'costs.unit-cost.approve'); const s = await approvePeriod(String(req.body.month || ''), req.body.project_id, req.user, req.body.kind);
    await audit(req.user, 'approve', 'unit_cost_period', null, { month: s.month, project_id: s.project_id, unit_cost: s.unit_cost.total }); res.json(s);
  });
  r.post('/reopen', async (req, res) => {
    need(req.user, 'costs.unit-cost.reopen'); const s = await reopenPeriod(String(req.body.month || ''), req.body.project_id, req.body.kind);
    await audit(req.user, 'reopen', 'unit_cost_period', null, { month: s.month, project_id: s.project_id }); res.json(s);
  });
  // ---- توزيع التكاليف غير المباشرة (شهري) ----
  r.get('/alloc', async (req, res) => { need(req.user, 'costs.alloc'); res.json(await getAlloc(String(req.query.month || ''))); });
  r.post('/alloc/approve', async (req, res) => { need(req.user, 'costs.alloc.approve'); const x = await approveAlloc(String(req.body.month || ''), req.user); await audit(req.user, 'approve', 'indirect_allocation', null, { month: x.month, total: x.total }); res.json(x); });
  r.post('/alloc/reopen', async (req, res) => { need(req.user, 'costs.alloc.reopen'); const x = await reopenAlloc(String(req.body.month || '')); await audit(req.user, 'reopen', 'indirect_allocation', null, { month: x.month }); res.json(x); });
  // ---- تكلفة المنتج التام لكل مشروع وشهر ----
  r.get('/runs', async (req, res) => { need(req.user, 'costs.projects-cost'); res.json(await P3.monthOverview(String(req.query.month || ''))); });
  r.get('/run', async (req, res) => { need(req.user, 'costs.projects-cost'); res.json(await P3.getRun(String(req.query.month || ''), Number(req.query.project_id))); });
  r.put('/run', async (req, res) => { need(req.user, 'costs.projects-cost.save'); res.json(await P3.saveRun(String(req.body.month || ''), Number(req.body.project_id), req.body.carry)); });
  r.post('/run/approve', async (req, res) => {
    need(req.user, 'costs.projects-cost.approve'); const x = await P3.approveRun(String(req.body.month || ''), Number(req.body.project_id), req.user);
    await audit(req.user, 'approve', 'costing_run', null, { month: x.month, project_id: x.project_id, total: x.total }); res.json(x);
  });
  r.post('/run/reopen', async (req, res) => {
    need(req.user, 'costs.projects-cost.reopen'); const x = await P3.reopenRun(String(req.body.month || ''), Number(req.body.project_id));
    await audit(req.user, 'reopen', 'costing_run', null, { month: x.month, project_id: x.project_id }); res.json(x);
  });
  r.get('/history', async (req, res) => { need(req.user, 'costs.history'); res.json(await history(req.query)); });
  return r;
}
