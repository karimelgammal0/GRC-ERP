// ترحيلات بيانات لمرة واحدة بتشتغل تلقائياً عند تشغيل السيرفر (كل ترحيل له علامة في الإعدادات فمبيتكررش)
import { all, get, run, val, tx } from '../db.js';
import { getSetting, setSetting } from './core.js';

/**
 * إلغاء مرحلة صنف معيّن في أذون الصرف (تشغيل غير مباشر — من غير مشروع) اللي مسجّلة على مرحلة معيّنة، وإعادة بناء تكلفتها وقيودها.
 * بتلمس بس أسطر الصنف ده؛ باقي أسطر الإذن بتحتفظ بمرحلتها (لو كانت ماشية على مرحلة رأس الإذن بتتثبّت على سطرها الأول).
 * أذون صرف الإنتاج (اللي ليها مشروع) مش بتتلمس: المرحلة فيها إجبارية وبتحدد حساب إنتاج تحت التشغيل.
 */
export async function clearIssueStage({ materialCode, stageName, flag }) {
  if (flag && await getSetting(flag)) return { skipped: true };
  const mat = await get('SELECT id FROM materials WHERE code=?', materialCode);
  const stages = await all('SELECT id FROM stages WHERE name=?', stageName);
  if (!mat || !stages.length) return { changed: 0 };   // مفيش علامة: لو اتكوّد الصنف/المرحلة بعدين الترحيل يشتغل
  const sIds = stages.map((s) => s.id); const ph = sIds.map(() => '?').join(',');
  const { onRecost } = await import('./stock.js'); await import('./docs.js');   // بيسجّل onRecost.issue
  const issues = await all(`SELECT DISTINCT h.id FROM stock_issues h JOIN stock_issue_lines l ON l.issue_id=h.id
    WHERE h.kind='overhead' AND h.project_id IS NULL AND h.status<>'void' AND l.material_id=? AND (l.stage_id IN (${ph}) OR (l.stage_id IS NULL AND h.stage_id IN (${ph}))) ORDER BY h.id`, mat.id, ...sIds, ...sIds);
  await tx(async () => {
    for (const { id } of issues) {
      const h = await get('SELECT stage_id FROM stock_issues WHERE id=?', id);
      if (h.stage_id && sIds.includes(h.stage_id)) {
        await run(`UPDATE stock_issue_lines SET stage_id=? WHERE issue_id=? AND stage_id IS NULL AND material_id<>?`, h.stage_id, id, mat.id);
        await run('UPDATE stock_issues SET stage_id=NULL WHERE id=?', id);
      }
      await run(`UPDATE stock_issue_lines SET stage_id=NULL WHERE issue_id=? AND material_id=?`, id, mat.id);
      await onRecost.issue(id);
    }
    if (flag) await setSetting(flag, '1');
  });
  return { changed: issues.length };
}

export async function runDataMigrations() {
  // بروكسيد (RM-0015): أذون الصرف التشغيل اللي كانت على مرحلة «القوالب» بقت من غير مرحلة (طلب المستخدم 2026-12-01)
  const r = await clearIssueStage({ materialCode: 'RM-0015', stageName: 'القوالب', flag: 'mig_bx_molds_stage_cleared' });
  if (r.changed) console.log(`ترحيل: اتشالت مرحلة القوالب من ${r.changed} إذن صرف لصنف RM-0015`);
}
