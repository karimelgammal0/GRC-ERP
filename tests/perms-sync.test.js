// حارس: كل صفحة في السايد بار لها مفتاح صلاحية في الكتالوج، وكل صفحة في الكتالوج ليها شاشة (إلا صفحات السندات المدموجة)
import fs from 'node:fs';
const { CATALOG, ALL_KEYS } = await import('../server/lib/perms.js');
let pass = 0, fail = 0; const ok = (c, m) => { if (c) pass++; else { fail++; console.log('  ✗ FAIL:', m); } };
const app = fs.readFileSync(new URL('../public/js/app.js', import.meta.url), 'utf8');
const nav = {};
for (const m of app.matchAll(/\{ id: '([a-z-]+)', ico: [^,]+, title: '[^']+'(?:, direct: true)?, items: \[(.*?)\]\s*\},?\n/gs)) nav[m[1]] = [...m[2].matchAll(/\['([a-z0-9-]+)', '[^']+'/g)].map((x) => x[1]);
ok(Object.keys(nav).length >= 10, 'اتقرت مجموعات السايد بار: ' + Object.keys(nav).length);
const MERGED = new Set(['finance.custody', 'finance.expenses', 'finance.other', 'finance.wages']);   // صلاحيات أنواع السندات داخل شاشة «سندات القبض والصرف» (finance.vouchers بتتحدد بيهم)
for (const g of CATALOG) {
  const pages = g.pages.map((p) => p.id);
  for (const id of nav[g.id] || []) ok(pages.includes(id) || (g.id === 'finance' && id === 'vouchers'), `صفحة السايد بار ${g.id}/${id} ملهاش صلاحية`);
  for (const id of pages) ok((nav[g.id] || []).includes(id) || MERGED.has(`${g.id}.${id}`), `صلاحية ${g.id}.${id} ملهاش شاشة`);
}
const dup = ALL_KEYS.filter((k, i) => ALL_KEYS.indexOf(k) !== i); ok(!dup.length, 'مفاتيح مكررة: ' + dup);
console.log(`\n${fail ? '✗' : '✓'} ${pass} اختبار نجح، ${fail} فشل`); process.exit(fail ? 1 : 0);
