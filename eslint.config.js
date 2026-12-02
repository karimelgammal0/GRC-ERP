// فحص الواجهة: أي متغير/دالة مش معرّفة (no-undef) بيفشل — بيمنع أخطاء زي «allocDetails is not defined»
import globals from 'globals';
export default [{
  files: ['public/js/**/*.js'],
  languageOptions: { ecmaVersion: 2023, sourceType: 'module', globals: { ...globals.browser } },
  rules: { 'no-undef': 'error', 'no-unused-vars': ['warn', { args: 'none', varsIgnorePattern: '^_' }] },
}];
