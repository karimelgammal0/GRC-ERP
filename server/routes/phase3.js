import { Router } from 'express';
import { can } from '../lib/perms.js';
import { all, AppError } from '../db.js';
import * as P3 from '../lib/phase3.js';

/** مساعدات شاشات المرحلة 3 (قراءة فقط): كميات الإنتاج، الرصيد المتاح للتسليم، بنود التسليم المتاحة للمستخلص */
export function phase3Router() {
  const r = Router();
  const need = (req, ...keys) => { if (!can(req.user, keys)) throw new AppError('ليس لديك صلاحية', 403); };
  // العقود والكميات المطلوبة لكل مشروع (بند × موقع)
  r.get('/contracts', async (req, res) => { need(req, 'sales.contracts'); res.json(await P3.contractsOverview(Number(req.query.project_id))); });
  r.put('/contracts', async (req, res) => { need(req, 'sales.contracts.edit'); res.json(await P3.saveContractQtys(Number(req.body.project_id), req.body.rows, req.user, req.body.header)); });
  r.post('/contracts/item', async (req, res) => { need(req, 'sales.contracts.edit'); const b = req.body || {}; res.json(await P3.addContractItem(Number(b.project_id), { item_id: b.item_id, site_id: b.site_id, qty: b.qty }, req.user)); });
  r.get('/contracts/list', async (req, res) => { need(req, 'sales.contracts'); res.json(await P3.contractsList()); });
  r.get('/availability', async (req, res) => { need(req, 'sales.deliveries', 'production.fg-stock'); res.json(await P3.fgAvailability(Number(req.query.project_id), req.query.date || null)); });
  // مستخلصات العميل المفتوحة للتحصيل (المتبقي > 0) — لسطر المقبوضات في سند القبض
  r.get('/open-certificates', async (req, res) => { need(req, ['finance.other.create', 'finance.other.edit', 'finance.other']); res.json(await all(`SELECT c.id, c.no, c.date, c.net, c.paid_amount, c.net-c.paid_amount remaining, c.project_id, p.name project_name FROM client_certificates c JOIN projects p ON p.id=c.project_id WHERE c.client_id=? AND c.status='posted' AND (c.net-c.paid_amount>0.004 OR c.id=?) ORDER BY c.date, c.id`, Number(req.query.client_id) || 0, Number(req.query.include) || 0)); });
  r.get('/cert-mold', async (req, res) => { need(req, 'sales.certificates'); res.json(await P3.certMold(Number(req.query.project_id), { from: req.query.from, to: req.query.to, certId: Number(req.query.cert_id) || 0, date: req.query.date })); });
  r.get('/returnable', async (req, res) => { need(req, 'sales.delivery-returns'); res.json(await P3.returnableLines(Number(req.query.project_id), Number(req.query.return_id) || 0)); });
  r.get('/certifiable', async (req, res) => { need(req, 'sales.certificates'); res.json(await P3.certifiableLines(Number(req.query.project_id), { from: req.query.from, to: req.query.to, certId: req.query.cert_id })); });
  return r;
}
