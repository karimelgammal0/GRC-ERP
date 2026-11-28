// ============================================================
//  أذون التسليم من 15/11 (من شيت العميل) → مسودات (مش مرحّلة ولا معتمدة) بتاريخ كل إذن.
//  كل مسودة بيتكتب في ملخصها هل رصيد التام يكفي كل بنودها وقت الاستيراد (✔) ولا فيه بند ناقص (⚠).
//  بتتعمل لكل مدير نظام نشط (المسودات خاصة بكل مستخدم)، وبتتخطى المكرر. بيتشغّل تلقائياً عند تشغيل السيرفر.
// ============================================================
import { readFileSync } from 'node:fs';
import { all, get, run, val, insertRow, AppError } from '../db.js';
import { nextNo } from './core.js';
import './phase3.js';

const SEED = JSON.parse(readFileSync(new URL('../seeds/delivery-drafts.json', import.meta.url), 'utf8'));
const SCOPE = 'delivery_note|sales.deliveries';
const norm = (s) => String(s ?? '').replace(/[ةه]/g, 'ه').replace(/[أإآ]/g, 'ا').replace(/ى/g, 'ي').replace(/\s+/g, ' ').trim().toLowerCase();

async function findProject(name) {
  const rows = await all('SELECT id, name FROM projects WHERE active=1 OR active IS NULL');
  const exact = rows.filter((p) => norm(p.name) === norm(name));
  if (exact.length === 1) return exact[0];
  const part = rows.filter((p) => norm(p.name).includes(norm(name)) || norm(name).includes(norm(p.name)));
  if (part.length === 1) return part[0];
  throw new AppError(`المشروع «${name}» ${part.length ? 'له أكتر من مطابق: ' + part.map((p) => p.name).join('، ') : 'غير موجود'}`);
}
async function findSite(prj, name) {
  const sites = await all('SELECT id, name FROM sites WHERE project_id=? AND active=1', prj.id);
  if (name) { const s = sites.filter((x) => norm(x.name) === norm(name)); if (s.length === 1) return s[0].id; throw new AppError(`الموقع «${name}» غير موجود في مشروع «${prj.name}»`); }
  if (sites.length <= 1) return sites[0]?.id || null;
  throw new AppError(`مشروع «${prj.name}» له ${sites.length} مواقع ولم يُحدد موقع الإذن`);
}
async function itemFor(prj, name, unitName) {
  const items = await all('SELECT id, name FROM project_items WHERE project_id=?', prj.id);
  const hit = items.find((i) => norm(i.name) === norm(name)); if (hit) return hit.id;
  const unit = await val('SELECT id FROM units WHERE name=? LIMIT 1', unitName);
  const kinds = (await all('SELECT name FROM finished_types WHERE active=1')).map((k) => k.name);
  const kind = (/g\.?\s?r\.?\s?p/i.test(name) && kinds.includes('GRP')) ? 'GRP' : (kinds.includes('GRC') ? 'GRC' : (kinds[0] || 'GRC'));
  return await insertRow('project_items', { code: await nextNo('project_item'), name, project_id: prj.id, unit_id: unit || null, kind }, ['code', 'name', 'project_id', 'unit_id', 'kind']);
}
const fgQty = async (itemId) => Number(await val(`SELECT COALESCE(SUM(s.qty),0) FROM material_stock s JOIN project_items i ON i.fg_material_id=s.material_id WHERE i.id=?`, itemId)) || 0;

export async function importDeliveryDrafts() {
  const rep = { created: 0, skipped: 0, errors: [] };
  const admins = await all(`SELECT id FROM users WHERE role='admin' AND active=1 ORDER BY id`);
  if (!admins.length) { rep.errors.push('مفيش مدير نظام نشط لعمل المسودات'); return rep; }
  const avail = new Map();   // رصيد التام المتاح (بيتخصم تراكمياً بترتيب التاريخ على الأذون اللي رصيدها كافي)
  for (const n of SEED) {   // مرتبة بالتاريخ
    try {
      const prj = await findProject(n.project); const site_id = await findSite(prj, n.site);
      if (await get(`SELECT 1 FROM delivery_notes WHERE project_id=? AND manual_no=? AND date=? AND status<>'void'`, prj.id, n.manual_no, n.date)) { rep.skipped++; continue; }
      const lines = []; let covered = true; const short = [];
      for (const l of n.lines) {
        const item_id = await itemFor(prj, l.name, l.unit);
        if (!avail.has(item_id)) avail.set(item_id, await fgQty(item_id));
        if (avail.get(item_id) + 1e-9 < l.qty) { covered = false; short.push(l.name); }
        lines.push({ item_id, qty: l.qty, notes: null });
      }
      if (covered) for (const l of lines) avail.set(l.item_id, avail.get(l.item_id) - l.qty);
      const summary = `إذن ${n.manual_no} — ${prj.name} — ${n.date} — ${lines.length} بند — ${covered ? '✔ الرصيد كافي' : `⚠ رصيد التام ناقص (${short.length} بند)`}`;
      const payload = JSON.stringify({ date: n.date, project_id: prj.id, site_id, manual_no: n.manual_no, notes: null, lines });
      let made = false;
      for (const a of admins) {
        const dup = (await all('SELECT payload FROM doc_drafts WHERE user_id=? AND scope=?', a.id, SCOPE)).some((d) => { try { const p = JSON.parse(d.payload); return p.project_id === prj.id && String(p.manual_no) === n.manual_no && p.date === n.date; } catch { return false; } });
        if (dup) continue;
        await run('INSERT INTO doc_drafts (user_id, scope, summary, payload) VALUES (?,?,?,?)', a.id, SCOPE, summary, payload); made = true;
      }
      if (made) rep.created++; else rep.skipped++;
    } catch (e) { if (!(e instanceof AppError)) throw e; rep.errors.push(`إذن ${n.manual_no} (${n.project}): ${e.message}`); }
  }
  return rep;
}
