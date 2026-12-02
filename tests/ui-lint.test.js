// فحص ثابت للواجهة: أي اسم مش معرّف (no-undef) = فشل. بيمسك أخطاء «X is not defined» قبل ما توصل للمستخدم.
import { execSync } from 'node:child_process';
try { execSync('npx eslint --quiet public/js', { stdio: 'pipe', encoding: 'utf8' }); console.log('\n✓ فحص الواجهة: مفيش أسماء غير معرّفة'); }
catch (e) { console.log(String(e.stdout || e.message)); console.log('\n✗ فحص الواجهة فشل'); process.exit(1); }
