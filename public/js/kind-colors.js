// تمييز أنواع المنتج GRC / GRP / GRG بألوان ثابتة في كل البرنامج (أسماء المراحل والمنتجات والتقارير):
// أي ظهور للكلمة في النص بيتلوّن تلقائياً — من غير ما كل شاشة تحتاج تعديل.
export const KIND_RE = /\b(GRC|GRP|GRG)\b/gi;
const SKIP = new Set(['SCRIPT', 'STYLE', 'TEXTAREA', 'INPUT', 'SELECT', 'OPTION', 'CODE']);
const cls = (k) => 'kc kc-' + k.toLowerCase();

function wrapText(node) {
  const t = node.nodeValue; KIND_RE.lastIndex = 0; if (!KIND_RE.test(t)) return; KIND_RE.lastIndex = 0;
  const frag = document.createDocumentFragment(); let last = 0, m;
  while ((m = KIND_RE.exec(t))) {
    if (m.index > last) frag.append(t.slice(last, m.index));
    const s = document.createElement('span'); s.className = cls(m[1]); s.textContent = m[1].toUpperCase(); frag.append(s); last = m.index + m[0].length;
  }
  if (last < t.length) frag.append(t.slice(last));
  node.replaceWith(frag);
}
function paint(root) {
  if (root.nodeType === 3) { if (root.parentElement && !SKIP.has(root.parentElement.tagName) && !root.parentElement.classList.contains('kc')) wrapText(root); return; }
  if (root.nodeType !== 1 || ['SCRIPT', 'STYLE', 'TEXTAREA'].includes(root.tagName)) return;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT); const texts = [], marks = []; let n = walker.currentNode;
  for (; n; n = walker.nextNode()) {
    if (n.nodeType === 3) { const p = n.parentElement; if (p && !SKIP.has(p.tagName) && !p.classList.contains('kc')) texts.push(n); }
    else if (n.tagName === 'OPTION' || (n.tagName === 'INPUT' && n.type === 'text')) marks.push(n);
  }
  texts.forEach(wrapText);
  // القوائم المنسدلة وحقول الاختيار: مبنقدرش نلفّ جزء من النص، فبنلوّن العنصر كله حسب النوع الموجود فيه
  for (const el of marks) {
    const v = el.tagName === 'OPTION' ? el.textContent : el.value; KIND_RE.lastIndex = 0; const m = KIND_RE.exec(v || ''); KIND_RE.lastIndex = 0;
    el.classList.remove('kc-t-grc', 'kc-t-grp', 'kc-t-grg'); if (m) el.classList.add('kc-t-' + m[1].toLowerCase());
  }
}
let queued = new Set(), raf = 0;
function flush() { raf = 0; const items = [...queued]; queued = new Set(); obs.disconnect(); try { items.forEach((x) => { if (x.isConnected) paint(x); }); } finally { start(); } }
const obs = new MutationObserver((muts) => {
  for (const m of muts) {
    if (m.type === 'childList') m.addedNodes.forEach((n) => queued.add(n));
    else if (m.type === 'characterData') queued.add(m.target);
    else if (m.type === 'attributes') queued.add(m.target);
  }
  if (!raf) raf = requestAnimationFrame(flush);
});
function start() { obs.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['value'] }); }
export function initKindColors() { paint(document.body); start(); document.addEventListener('input', (e) => { if (e.target?.tagName === 'INPUT') paint(e.target); }, true); document.addEventListener('change', (e) => paint(e.target), true); }

// للطباعة: نفس الألوان داخل HTML المطبوع (النص لازم يكون متهرّب قبل الاستدعاء)
export const KIND_PRINT_CSS = '.kc{font-weight:700;padding:0 4px;border-radius:3px;-webkit-print-color-adjust:exact;print-color-adjust:exact}.kc-grc{color:#1d4ed8;background:#dbeafe}.kc-grp{color:#c2410c;background:#ffedd5}.kc-grg{color:#475569;background:#e2e8f0}';
export const kindHtml = (escaped) => String(escaped).replace(KIND_RE, (_, k) => `<span class="${cls(k)}">${k.toUpperCase()}</span>`);
