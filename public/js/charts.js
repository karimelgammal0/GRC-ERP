// رسوم بيانية خفيفة (HTML/SVG بدون مكتبات) — بتظهر في الشاشة وبتتطبع مع التقرير
import { h, fmt, card } from './core.js';

export const PALETTE = ['#0f766e', '#d97706', '#2563eb', '#9333ea', '#dc2626', '#16a34a', '#0891b2', '#be185d', '#65a30d', '#475569'];
const NS = 'http://www.w3.org/2000/svg';
const svg = (tag, attrs = {}, ...kids) => { const el = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v); kids.forEach((c) => el.append(c)); return el; };

/** أعلى N عنصر + «أخرى» لباقي العناصر */
export function topN(items, n) {
  const list = items.filter((x) => Number(x.value) > 0).sort((a, b) => b.value - a.value);
  if (list.length <= n) return list;
  const rest = list.slice(n - 1).reduce((s, x) => s + x.value, 0);
  return [...list.slice(0, n - 1), { label: 'أخرى', value: rest }];
}

/** أعمدة أفقية. items: [{label, value, series?: [{name, value}]}]؛ لو فيه series بتتعرض مكدّسة */
export function barChart(items, { fmtV = (v) => fmt(v), max = 10 } = {}) {
  const rows = items.filter((x) => Math.abs(Number(x.value)) > 0).sort((a, b) => b.value - a.value).slice(0, max);
  if (!rows.length) return h('div.empty-state', 'لا توجد بيانات للرسم');
  const mx = Math.max(...rows.map((r) => Math.abs(r.value)));
  const names = [...new Set(rows.flatMap((r) => (r.series || []).filter((s) => s.value).map((s) => s.name)))];
  const color = (name) => PALETTE[names.indexOf(name) % PALETTE.length];
  const legend = names.length ? h('div.legend', names.map((n) => h('span', h('i', { style: { background: color(n) } }), n))) : null;
  return h('div.bar-chart', legend, rows.map((r) => h('div.bar-row', h('span.bar-label', { title: r.label }, r.label),
    h('div.bar-track', r.series && r.series.some((s) => s.value)
      ? r.series.filter((s) => s.value > 0).map((s) => h('i.bar-seg', { title: `${s.name}: ${fmtV(s.value)}`, style: { width: (s.value / mx * 100) + '%', background: color(s.name) } }))
      : h('i.bar-seg', { style: { width: (Math.abs(r.value) / mx * 100) + '%', background: r.value < 0 ? '#dc2626' : PALETTE[0] } })),
    h('b.bar-val', fmtV(r.value)))));
}

/** دائرة بيانية (donut) مع دليل بالنسب. items: [{label, value}] */
export function donutChart(items, { top = 6, fmtV = (v) => fmt(v) } = {}) {
  const list = topN(items, top);
  const total = list.reduce((s, x) => s + x.value, 0);
  if (!total) return h('div.empty-state', 'لا توجد بيانات للرسم');
  const R = 44, C = 2 * Math.PI * R; let off = 0;
  const arcs = list.map((x, i) => {
    const len = x.value / total * C;
    const el = svg('circle', { cx: 60, cy: 60, r: R, fill: 'none', stroke: PALETTE[i % PALETTE.length], 'stroke-width': 22, 'stroke-dasharray': `${len} ${C - len}`, 'stroke-dashoffset': -off, transform: 'rotate(-90 60 60)' });
    off += len; return el;
  });
  const pie = svg('svg', { viewBox: '0 0 120 120', class: 'donut', width: 150, height: 150 }, ...arcs);
  return h('div.donut-wrap', pie, h('div.legend.col', list.map((x, i) => h('span', h('i', { style: { background: PALETTE[i % PALETTE.length] } }), `${x.label}: `, h('b', fmtV(x.value)), ' — ', h('span', { style: { direction: 'ltr', unicodeBidi: 'isolate', display: 'inline-block' } }, `${(x.value / total * 100).toFixed(1)}%`)))));
}

export const chartCard = (title, body) => card(title, body);
export const chartsGrid = (...cards) => h('div.chart-grid', cards.filter(Boolean));

/** خطوط بيانية (SVG) لمقارنة سلسلتين أو أكتر على شهور. labels: [..]، series: [{name, values: [num|null]}] */
export function lineChart(labels, series, { fmtV = (v) => fmt(v), height = 190 } = {}) {
  const all = series.flatMap((s) => s.values).filter((v) => v !== null && v !== undefined && Number.isFinite(Number(v))).map(Number);
  if (!labels.length || !all.length) return h('div.empty-state', 'لا توجد بيانات للرسم');
  let lo = Math.min(...all), hi = Math.max(...all); if (lo === hi) { lo = lo * 0.9; hi = hi * 1.1 || 1; }
  const pad = (hi - lo) * 0.12; lo -= pad; hi += pad;
  const W = 600, H = height, L = 46, R = 12, T = 12, B = 26;
  const x = (i) => L + (labels.length === 1 ? (W - L - R) / 2 : i * (W - L - R) / (labels.length - 1)), y = (v) => T + (hi - v) / (hi - lo) * (H - T - B);
  const kids = [];
  for (let i = 0; i <= 3; i++) { const v = lo + (hi - lo) * i / 3; kids.push(svg('line', { x1: L, x2: W - R, y1: y(v), y2: y(v), stroke: '#e2ded3', 'stroke-width': 1 }), Object.assign(svg('text', { x: L - 6, y: y(v) + 4, 'text-anchor': 'end', 'font-size': 10, fill: '#6b7580' }), { textContent: fmtV(v) })); }
  labels.forEach((l, i) => { if (labels.length <= 8 || i % Math.ceil(labels.length / 8) === 0) kids.push(Object.assign(svg('text', { x: x(i), y: H - 8, 'text-anchor': 'middle', 'font-size': 10, fill: '#6b7580' }), { textContent: l })); });
  series.forEach((s, si) => {
    const col = PALETTE[si % PALETTE.length]; let d = '';
    s.values.forEach((v, i) => { if (v === null || v === undefined) return; d += `${d && s.values[i - 1] !== null && s.values[i - 1] !== undefined ? 'L' : 'M'}${x(i)},${y(Number(v))} `; });
    kids.push(svg('path', { d, fill: 'none', stroke: col, 'stroke-width': 2.2 }));
    s.values.forEach((v, i) => { if (v === null || v === undefined) return; const c = svg('circle', { cx: x(i), cy: y(Number(v)), r: 3.5, fill: col }); c.append(Object.assign(svg('title'), { textContent: `${s.name} — ${labels[i]}: ${fmtV(v)}` })); kids.push(c); });
  });
  return h('div.line-chart', h('div.legend', series.map((s, i) => h('span', h('i', { style: { background: PALETTE[i % PALETTE.length] } }), s.name))), svg('svg', { viewBox: `0 0 ${W} ${H}`, width: '100%', style: 'max-width:100%;direction:ltr', role: 'img' }, ...kids));
}
