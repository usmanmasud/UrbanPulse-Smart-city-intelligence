// Dependency-free SVG charts with hover tooltips and a table view.
// Colours come from CSS custom properties (--series-N), so light/dark are each tuned in CSS.
import { html, esc, mount, fmtNum } from './ui.js';

const SVGNS = 'http://www.w3.org/2000/svg';
export const SERIES = ['var(--series-1)', 'var(--series-2)', 'var(--series-3)', 'var(--series-4)', 'var(--series-5)'];

let tip;
function tooltip() {
  if (!tip) { tip = document.createElement('div'); tip.className = 'tooltip hidden'; document.body.appendChild(tip); }
  return tip;
}
function showTip(x, y, headText, rows) {
  const t = tooltip();
  t.replaceChildren();
  const h = document.createElement('div'); h.className = 't-h'; h.textContent = headText; t.appendChild(h);
  for (const r of rows) {
    const row = document.createElement('div'); row.className = 't-r';
    if (r.color) { const i = document.createElement('i'); i.style.background = r.color; row.appendChild(i); }
    const b = document.createElement('b'); b.textContent = r.value; row.appendChild(b);
    const s = document.createElement('span'); s.textContent = r.label; row.appendChild(s);
    t.appendChild(row);
  }
  t.classList.remove('hidden');
  const w = t.offsetWidth, hgt = t.offsetHeight;
  const left = x + 14 + w > window.innerWidth ? x - w - 14 : x + 14;
  t.style.left = `${Math.max(4, left)}px`;
  t.style.top = `${Math.max(4, Math.min(y - hgt / 2, window.innerHeight - hgt - 4))}px`;
}
export function hideTip() { if (tip) tip.classList.add('hidden'); }

const el = (name, attrs = {}, parent) => {
  const e = document.createElementNS(SVGNS, name);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  if (parent) parent.appendChild(e);
  return e;
};

function niceMax(v) {
  if (v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  const n = v / p;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * p;
}

const defaultXFmt = (t, span) => {
  const d = new Date(t);
  if (span > 8 * 86400e3) return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  if (span > 30 * 3600e3) return `${d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} ${String(d.getHours()).padStart(2, '0')}:00`;
  return d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
};

/**
 * Line chart.
 * opts: { series: [{ name, color?, points: [[ms, y], ...] }], height, yMax, yMin, yUnit, yDigits,
 *         threshold: { value, label }, xFormat, tipFormat, directLabels }
 */
export function lineChart(container, opts) {
  const series = opts.series.map((s, i) => ({ ...s, color: s.color || SERIES[i % SERIES.length] }));
  const height = opts.height || 240;
  const yDigits = opts.yDigits ?? 0;
  const unit = opts.yUnit || '';
  const allX = [...new Set(series.flatMap((s) => s.points.map((p) => p[0])))].sort((a, b) => a - b);

  container.classList.add('chart');
  const legendHtml = series.length > 1
    ? html`<div class="legend">${series.map((s) => html`<span><i style="background:${s.color}"></i>${s.name}</span>`)}</div>` : '';
  mount(container, html`${legendHtml}<div class="plot"></div>${tableView(series, allX, opts, unit, yDigits)}`);
  const plot = container.querySelector('.plot');

  if (!allX.length) { plot.innerHTML = '<div class="empty">No data in this period yet.</div>'; return; }

  const draw = () => {
    const width = Math.max(plot.clientWidth, 280);
    const labelRoom = opts.directLabels && series.length <= 4 ? 96 : 12;
    const m = { t: 10, r: labelRoom, b: 26, l: 40 };
    const iw = width - m.l - m.r, ih = height - m.t - m.b;
    const ys = series.flatMap((s) => s.points.map((p) => p[1]));
    if (opts.threshold) ys.push(opts.threshold.value);
    const yMin = opts.yMin ?? 0;
    const yMax = opts.yMax ?? niceMax(Math.max(...ys) * 1.08);
    const x0 = allX[0], x1 = allX[allX.length - 1] === x0 ? x0 + 1 : allX[allX.length - 1];
    const sx = (t) => m.l + ((t - x0) / (x1 - x0)) * iw;
    const sy = (v) => m.t + ih - ((v - yMin) / (yMax - yMin)) * ih;

    plot.replaceChildren();
    const svg = el('svg', { viewBox: `0 0 ${width} ${height}`, height, role: 'img', 'aria-label': opts.ariaLabel || 'Line chart' }, plot);

    // Grid + y ticks (recessive)
    const span = yMax - yMin;
    const steps = [4, 5, 3].find((n) => Number.isInteger(+(span / n).toFixed(6)) || (span / n) % 0.5 === 0) || 4;
    for (let i = 0; i <= steps; i++) {
      const v = yMin + (span * i) / steps;
      const y = sy(v);
      el('line', { x1: m.l, x2: width - m.r, y1: y, y2: y, class: i === 0 ? 'axis-line' : 'grid-line' }, svg);
      el('text', { x: m.l - 6, y: y + 4, 'text-anchor': 'end', class: 'tick' }, svg).textContent = fmtNum(v, yMax < 10 ? 1 : 0);
    }
    // X ticks
    const xSpan = x1 - x0;
    const nTicks = Math.max(2, Math.min(7, Math.floor(iw / 90)));
    const xf = opts.xFormat || ((t) => defaultXFmt(t, xSpan));
    for (let i = 0; i < nTicks; i++) {
      const t = x0 + (xSpan * i) / (nTicks - 1);
      el('text', { x: sx(t), y: height - 6, 'text-anchor': i === 0 ? 'start' : i === nTicks - 1 ? 'end' : 'middle', class: 'tick' }, svg).textContent = xf(t);
    }
    // Threshold
    if (opts.threshold && opts.threshold.value <= yMax) {
      const y = sy(opts.threshold.value);
      el('line', { x1: m.l, x2: width - m.r, y1: y, y2: y, class: 'threshold' }, svg);
      el('text', { x: m.l + 4, y: y - 4, class: 'threshold-label' }, svg).textContent = opts.threshold.label || `Threshold ${opts.threshold.value}${unit}`;
    }
    // Lines
    for (const s of series) {
      if (!s.points.length) continue;
      const d = s.points.map((p, i) => `${i ? 'L' : 'M'}${sx(p[0]).toFixed(1)},${sy(p[1]).toFixed(1)}`).join('');
      el('path', { d, class: 'series', stroke: s.color }, svg);
    }
    // Direct end labels (≤4 series), nudged apart so they never collide.
    if (opts.directLabels && series.length <= 4) {
      const ends = series.filter((s) => s.points.length).map((s) => ({ s, y: sy(s.points[s.points.length - 1][1]) })).sort((a, b) => a.y - b.y);
      for (let i = 1; i < ends.length; i++) if (ends[i].y - ends[i - 1].y < 13) ends[i].y = ends[i - 1].y + 13;
      for (const e of ends) {
        const last = e.s.points[e.s.points.length - 1];
        el('text', { x: width - m.r + 8, y: e.y + 4, class: 'end-label' }, svg).textContent = `${e.s.name} ${fmtNum(last[1], yDigits)}${unit}`;
      }
    }
    // Hover layer: crosshair snaps to nearest X, one tooltip lists every series.
    const cross = el('line', { y1: m.t, y2: m.t + ih, class: 'crosshair', visibility: 'hidden' }, svg);
    const dots = series.map((s) => el('circle', { r: 4.5, fill: s.color, class: 'hover-dot', visibility: 'hidden' }, svg));
    const hit = el('rect', { x: m.l, y: m.t, width: iw, height: ih, fill: 'transparent', tabindex: 0 }, svg);
    let idx = allX.length - 1;
    const show = (i, cx, cy) => {
      idx = Math.max(0, Math.min(allX.length - 1, i));
      const t = allX[idx];
      const x = sx(t);
      cross.setAttribute('x1', x); cross.setAttribute('x2', x); cross.setAttribute('visibility', 'visible');
      const rows = [];
      series.forEach((s, k) => {
        const p = s.points.find((q) => q[0] === t);
        if (p) { dots[k].setAttribute('cx', x); dots[k].setAttribute('cy', sy(p[1])); dots[k].setAttribute('visibility', 'visible'); rows.push({ color: s.color, value: `${fmtNum(p[1], yDigits)}${unit}`, label: s.name }); }
        else dots[k].setAttribute('visibility', 'hidden');
      });
      rows.sort((a, b) => parseFloat(b.value) - parseFloat(a.value));
      const head = opts.tipFormat ? opts.tipFormat(t) : new Date(t).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: xSpan > 2 * 86400e3 && !opts.hourly ? undefined : '2-digit', minute: xSpan > 2 * 86400e3 && !opts.hourly ? undefined : '2-digit' });
      if (cx === undefined) { const r = svg.getBoundingClientRect(); cx = r.left + (x / width) * r.width; cy = r.top + r.height / 2; }
      showTip(cx, cy, head, rows);
    };
    const nearest = (px) => {
      const r = svg.getBoundingClientRect();
      const x = ((px - r.left) / r.width) * width;
      const t = x0 + ((x - m.l) / iw) * (x1 - x0);
      let best = 0, bd = Infinity;
      allX.forEach((v, i) => { const dd = Math.abs(v - t); if (dd < bd) { bd = dd; best = i; } });
      return best;
    };
    const hide = () => { cross.setAttribute('visibility', 'hidden'); dots.forEach((d) => d.setAttribute('visibility', 'hidden')); hideTip(); };
    hit.addEventListener('pointermove', (e) => show(nearest(e.clientX), e.clientX, e.clientY));
    hit.addEventListener('pointerleave', hide);
    hit.addEventListener('focus', () => show(idx));
    hit.addEventListener('blur', hide);
    hit.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowLeft') { show(idx - 1); e.preventDefault(); }
      if (e.key === 'ArrowRight') { show(idx + 1); e.preventDefault(); }
    });
  };
  draw();
  observe(container, draw);
}

function tableView(series, allX, opts, unit, digits) {
  if (!allX.length) return '';
  const fmtX = (t) => (opts.tipFormat ? opts.tipFormat(t) : new Date(t).toLocaleString());
  const rows = allX.slice(-200).map((t) => html`<tr><td>${fmtX(t)}</td>${series.map((s) => {
    const p = s.points.find((q) => q[0] === t);
    return html`<td class="num">${p ? `${fmtNum(p[1], digits)}${unit}` : '—'}</td>`;
  })}</tr>`);
  return html`<details class="tbl"><summary>View as table</summary><div class="table-wrap"><table><thead><tr><th>Time</th>${series.map((s) => html`<th class="num">${s.name}</th>`)}</tr></thead><tbody>${rows}</tbody></table></div></details>`;
}

/**
 * Horizontal bar list (single measure). rows: [{ label, value, over?, href? }]
 */
export function hBars(container, rows, { format = (v) => fmtNum(v), max, unitLabel = '' } = {}) {
  container.classList.add('chart');
  if (!rows.length) { mount(container, html`<div class="empty">Nothing to show.</div>`); return; }
  const top = max ?? Math.max(...rows.map((r) => r.value), 1);
  mount(container, html`<div class="hbars">${rows.map((r, i) => html`
    <div class="hbar" data-i="${i}" tabindex="0">
      <span class="lbl" title="${r.label}">${r.label}</span>
      <span><span class="bar ${r.over ? 'over' : ''}" style="display:block;width:${Math.max(0.5, (r.value / top) * 100).toFixed(1)}%"></span></span>
      <span class="v">${format(r.value)}</span>
    </div>`)}</div>`);
  container.querySelectorAll('.hbar').forEach((b) => {
    const r = rows[Number(b.dataset.i)];
    const show = (x, y) => showTip(x, y, r.label, [{ value: format(r.value), label: unitLabel }]);
    b.addEventListener('pointermove', (e) => show(e.clientX, e.clientY));
    b.addEventListener('pointerleave', hideTip);
    b.addEventListener('focus', () => { const rc = b.getBoundingClientRect(); show(rc.right - 40, rc.top + rc.height / 2); });
    b.addEventListener('blur', hideTip);
  });
}

/** Tiny inline sparkline (no axes) for tables. */
export function sparkline(values, { width = 90, height = 22, color = 'var(--series-1)' } = {}) {
  if (!values || values.length < 2) return '';
  const min = Math.min(...values), max = Math.max(...values);
  const span = max - min || 1;
  const pts = values.map((v, i) => `${((i / (values.length - 1)) * (width - 2) + 1).toFixed(1)},${(height - 2 - ((v - min) / span) * (height - 4)).toFixed(1)}`).join(' ');
  return `<svg width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" aria-hidden="true"><polyline points="${esc(pts)}" fill="none" stroke="${color}" stroke-width="1.5" stroke-linejoin="round"/></svg>`;
}

const observers = new WeakMap();
function observe(node, fn) {
  if (observers.has(node)) observers.get(node).disconnect();
  let w = node.clientWidth;
  const ro = new ResizeObserver(() => { if (Math.abs(node.clientWidth - w) > 4) { w = node.clientWidth; fn(); } });
  ro.observe(node);
  observers.set(node, ro);
}
