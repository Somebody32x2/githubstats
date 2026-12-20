import { addDays, daysBetween, formatDay, monthName, weekday } from './dates';
import { compact, esc, num } from './format';

/**
 * Small SVG chart kit. Every chart is drawn for its container's real width (text stays
 * at body size instead of scaling with a viewBox) and redrawn when that width changes.
 * Tooltips are shared: hit areas carry `data-tip`, the text lives in a WeakMap per chart.
 */

const tipText = new WeakMap<Element, string[]>();
let observers: ResizeObserver[] = [];

export function disposeCharts() {
  for (const o of observers) o.disconnect();
  observers = [];
}

/**
 * `minHeight` makes the chart fill whatever height its card gets from the grid row (the
 * SVG is absolutely placed, so it never props the row open itself).
 */
function mount(el: HTMLElement, draw: (width: number, height: number) => { html: string; tips: string[] }, minHeight?: number) {
  el.classList.add('chart');
  if (minHeight) {
    el.classList.add('fill');
    el.style.minBlockSize = `${minHeight}px`;
  }
  let last = '';
  const ro = new ResizeObserver(() => {
    const width = Math.floor(el.clientWidth);
    const height = minHeight ? Math.min(minHeight * 2, Math.max(minHeight, Math.floor(el.clientHeight))) : 0;
    if (`${width}x${height}` === last || width === 0) return;
    last = `${width}x${height}`;
    const out = draw(width, height);
    el.innerHTML = out.html;
    tipText.set(el, out.tips);
  });
  ro.observe(el);
  observers.push(ro);
}

export function initTooltips() {
  const tip = document.createElement('div');
  tip.className = 'tip';
  tip.setAttribute('aria-hidden', 'true');
  document.body.append(tip);
  let current: Element | null = null;

  const hide = () => {
    current?.classList.remove('on');
    current = null;
    tip.classList.remove('show');
  };

  const move = (e: PointerEvent) => {
    const hit = (e.target as Element | null)?.closest?.('[data-tip]');
    const host = hit?.closest('.chart');
    const text = hit && host ? tipText.get(host)?.[Number(hit.getAttribute('data-tip'))] : undefined;
    if (!hit || !text) return hide();
    if (hit !== current) {
      current?.classList.remove('on');
      hit.classList.add('on');
      current = hit;
      tip.innerHTML = text;
    }
    tip.classList.add('show');
    const pad = 14;
    const { width, height } = tip.getBoundingClientRect();
    let x = e.clientX + pad;
    let y = e.clientY + pad;
    if (x + width > innerWidth - 8) x = e.clientX - width - pad;
    if (y + height > innerHeight - 8) y = e.clientY - height - pad;
    tip.style.translate = `${Math.max(8, x)}px ${Math.max(8, y)}px`;
  };

  document.addEventListener('pointermove', move, { passive: true });
  document.addEventListener('pointerdown', move, { passive: true });
  document.addEventListener('scroll', hide, { passive: true });
  document.addEventListener('keydown', (e) => e.key === 'Escape' && hide());
}

// ---------------------------------------------------------------------------------------

export interface Series {
  name: string;
  values: number[];
  /** A CSS colour; theme tokens like var(--c1) work. */
  color: string;
  type?: 'bar' | 'line' | 'area';
  axis?: 'left' | 'right';
  dashed?: boolean;
}

export interface TimeChartOptions {
  label: string;
  labels: string[];
  titles: string[];
  series: Series[];
  height?: number;
  format?: (n: number) => string;
  rightFormat?: (n: number) => string;
  /** Extra tooltip line per bucket. */
  extra?: (i: number) => string;
}

function niceStep(max: number, count: number) {
  const raw = max / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const norm = raw / mag;
  return (norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 2.5 ? 2.5 : norm <= 5 ? 5 : 10) * mag;
}

function ticks(max: number, count = 4): number[] {
  if (!(max > 0)) return [0, 1];
  const step = Math.max(niceStep(max, count), max < 4 ? 1 : 0);
  const out: number[] = [];
  for (let v = 0; v < max + step * 0.999; v += step) out.push(Math.round(v * 1000) / 1000);
  if (out.length < 2) out.push(step);
  return out;
}

/** Rough text width at 12px, on the wide side so labels never collide. */
const textWidth = (s: string) => s.length * 7;

const swatch = (color: string) => `<i style="background:${color}"></i>`;

export function timeChart(el: HTMLElement, o: TimeChartOptions) {
  const fmt = o.format ?? compact;
  const rfmt = o.rightFormat ?? fmt;
  mount(
    el,
    (width, height) => {
    const n = o.labels.length;
    const bars = o.series.filter((s) => (s.type ?? 'bar') === 'bar');
    const lines = o.series.filter((s) => s.type === 'line' || s.type === 'area');
    const leftLines = lines.filter((s) => s.axis !== 'right');
    const rightLines = lines.filter((s) => s.axis === 'right');

    let leftMax = 0;
    for (let i = 0; i < n; i++) {
      leftMax = Math.max(leftMax, bars.reduce((sum, s) => sum + (s.values[i] ?? 0), 0));
      for (const s of leftLines) leftMax = Math.max(leftMax, s.values[i] ?? 0);
    }
    const rightMax = Math.max(0, ...rightLines.flatMap((s) => s.values));
    const lt = ticks(leftMax);
    const rt = rightLines.length ? ticks(rightMax) : [];

    const top = 10;
    const bottom = 24;
    const left = Math.max(...lt.map((t) => textWidth(fmt(t)))) + 10;
    const right = rt.length ? Math.max(...rt.map((t) => textWidth(rfmt(t)))) + 10 : 6;
    const plotW = Math.max(10, width - left - right);
    const plotH = height - top - bottom;
    const band = plotW / Math.max(1, n);
    const barW = band < 4 ? Math.max(1, band - 0.5) : band * (n > 40 ? 0.82 : 0.68);
    const ly = (v: number) => top + plotH - (v / lt.at(-1)!) * plotH;
    const ry = (v: number) => top + plotH - (v / (rt.at(-1) ?? 1)) * plotH;
    const cx = (i: number) => left + i * band + band / 2;

    let svg = `<svg width="${width}" height="${height}" role="img" aria-label="${esc(o.label)}">`;
    for (const t of lt) {
      const y = ly(t);
      svg += `<line class="grid" x1="${left}" x2="${left + plotW}" y1="${y}" y2="${y}"/>`;
      svg += `<text class="axis" x="${left - 8}" y="${y + 4}" text-anchor="end">${fmt(t)}</text>`;
    }
    for (const t of rt) {
      svg += `<text class="axis" x="${left + plotW + 8}" y="${ry(t) + 4}">${rfmt(t)}</text>`;
    }

    // Bars, stacked in series order.
    const radius = barW > 6 ? 2 : 0;
    for (let i = 0; i < n; i++) {
      let base = 0;
      const x = cx(i) - barW / 2;
      const visible = bars.filter((s) => (s.values[i] ?? 0) > 0);
      visible.forEach((s, k) => {
        const v = s.values[i];
        const y1 = ly(base + v);
        const h = Math.max(0.5, ly(base) - y1);
        const r = k === visible.length - 1 ? Math.min(radius, h) : 0;
        svg += r
          ? `<path style="fill:${s.color}" d="M${x},${y1 + h}V${y1 + r}q0,-${r} ${r},-${r}h${barW - 2 * r}q${r},0 ${r},${r}V${y1 + h}Z"/>`
          : `<rect style="fill:${s.color}" x="${x}" y="${y1}" width="${barW}" height="${h}"/>`;
        base += v;
      });
    }

    for (const s of lines) {
      const y = s.axis === 'right' ? ry : ly;
      const pts = s.values.map((v, i) => `${cx(i).toFixed(1)},${y(v).toFixed(1)}`);
      if (pts.length === 0) continue;
      if (s.type === 'area') {
        svg += `<path class="area" style="fill:${s.color}" d="M${cx(0)},${top + plotH}L${pts.join('L')}L${cx(n - 1)},${top + plotH}Z"/>`;
      }
      svg += `<path class="line${s.dashed ? ' dashed' : ''}" style="stroke:${s.color}" d="M${pts.join('L')}"/>`;
    }

    svg += `<line class="base" x1="${left}" x2="${left + plotW}" y1="${top + plotH}" y2="${top + plotH}"/>`;

    // X labels: every k-th, pinned inside the edges, and skipped if one would touch the last.
    const widest = Math.max(...o.labels.map(textWidth)) + 14;
    const stride = Math.max(1, Math.ceil(widest / band));
    let lastRight = -Infinity;
    for (let i = 0; i < n; i += stride) {
      const w = textWidth(o.labels[i]);
      const start = Math.min(Math.max(0, cx(i) - w / 2), width - w);
      if (start < lastRight + 10) continue;
      lastRight = start + w;
      svg += `<text class="axis" x="${start}" y="${height - 6}">${esc(o.labels[i])}</text>`;
    }

    for (let i = 0; i < n; i++) {
      svg += `<rect class="hit" data-tip="${i}" x="${left + i * band}" y="${top}" width="${band}" height="${plotH}"/>`;
    }
    svg += '</svg>';

    const tips = o.labels.map((_, i) => {
      let html = `<strong>${esc(o.titles[i])}</strong>`;
      for (const s of o.series) {
        const f = s.axis === 'right' ? rfmt : fmt;
        html += `<span>${swatch(s.color)}${esc(s.name)}<b>${f(s.values[i] ?? 0)}</b></span>`;
      }
      if (bars.length > 1) html += `<span class="sum">Total<b>${fmt(bars.reduce((t, s) => t + (s.values[i] ?? 0), 0))}</b></span>`;
      if (o.extra) html += o.extra(i);
      return html;
    });
    return { html: svg, tips };
    },
    o.height ?? 240,
  );
}

// ---------------------------------------------------------------------------------------

export interface HeatmapOptions {
  label: string;
  from: string;
  to: string;
  counts: Map<string, number>;
  unit: string;
}

export function heatmap(el: HTMLElement, o: HeatmapOptions) {
  const start = addDays(o.from, -weekday(o.from));
  const weeks = Math.ceil((daysBetween(start, o.to) + 1) / 7);
  const values = [...o.counts.values()].filter((v) => v > 0).sort((a, b) => a - b);
  const q = (p: number) => values[Math.floor(p * (values.length - 1))] ?? 1;
  const cuts = [q(0.25), q(0.5), q(0.75)];
  const level = (v: number) => (v <= 0 ? 0 : v <= cuts[0] ? 1 : v <= cuts[1] ? 2 : v <= cuts[2] ? 3 : 4);

  mount(el, (width) => {
    const left = 30;
    const top = 18;
    // Below 11px a cell is too small to point at; the strip scrolls instead.
    const cell = Math.max(11, Math.min(24, Math.floor((width - left) / weeks)));
    const gap = cell > 9 ? 3 : 1;
    const size = cell - gap;
    const svgW = left + weeks * cell;
    const svgH = top + 7 * cell;
    const tips: string[] = [];
    let svg = `<svg width="${svgW}" height="${svgH}" role="img" aria-label="${esc(o.label)}">`;
    for (const [row, name] of [[1, 'Mon'], [3, 'Wed'], [5, 'Fri']] as const) {
      svg += `<text class="axis" x="0" y="${top + row * cell + size - 1}">${name}</text>`;
    }
    let lastMonth = -1;
    let lastLabelX = -100;
    for (let w = 0; w < weeks; w++) {
      for (let d = 0; d < 7; d++) {
        const day = addDays(start, w * 7 + d);
        if (day < o.from || day > o.to) continue;
        const month = Number(day.slice(5, 7)) - 1;
        if (month !== lastMonth && Number(day.slice(8, 10)) <= 7) {
          const x = left + w * cell;
          if (x - lastLabelX > 30) {
            svg += `<text class="axis" x="${x}" y="11">${monthName(month)}</text>`;
            lastLabelX = x;
          }
          lastMonth = month;
        }
        const v = o.counts.get(day) ?? 0;
        tips.push(`<strong>${num(v)} ${esc(o.unit)}${v === 1 ? '' : 's'}</strong><span>${formatDay(day)}</span>`);
        svg += `<rect class="cell l${level(v)}" data-tip="${tips.length - 1}" x="${left + w * cell}" y="${top + d * cell}" width="${size}" height="${size}" rx="${size > 8 ? 2 : 1}"/>`;
      }
    }
    svg += '</svg>';
    // When the strip scrolls, start at the most recent weeks.
    requestAnimationFrame(() => (el.scrollLeft = el.scrollWidth));
    return { html: svg, tips };
  });
}

// ---------------------------------------------------------------------------------------

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

export function punchcard(el: HTMLElement, grid: number[][], label: string) {
  const max = Math.max(1, ...grid.flat());
  mount(el, (width) => {
    const left = 36;
    const top = 6;
    const cell = Math.min(34, (width - left) / 24);
    const rowH = Math.max(cell, 22);
    const height = top + 7 * rowH + 22;
    const tips: string[] = [];
    let svg = `<svg width="${width}" height="${height}" role="img" aria-label="${esc(label)}">`;
    for (let d = 0; d < 7; d++) {
      const y = top + d * rowH + rowH / 2;
      svg += `<text class="axis" x="0" y="${y + 4}">${DAYS[d].slice(0, 3)}</text>`;
      svg += `<line class="grid" x1="${left}" x2="${left + 24 * cell}" y1="${y}" y2="${y}"/>`;
      for (let h = 0; h < 24; h++) {
        const v = grid[d][h];
        const x = left + h * cell + cell / 2;
        const r = v ? Math.max(1.5, Math.sqrt(v / max) * Math.min(cell, rowH) * 0.46) : 0;
        tips.push(`<strong>${DAYS[d]}s, ${String(h).padStart(2, '0')}:00–${String(h + 1).padStart(2, '0')}:00</strong><span>${num(v)} timestamped events</span>`);
        if (r) svg += `<circle class="dot" cx="${x}" cy="${y}" r="${r.toFixed(1)}"/>`;
        svg += `<rect class="hit" data-tip="${tips.length - 1}" x="${left + h * cell}" y="${y - rowH / 2}" width="${cell}" height="${rowH}"/>`;
      }
    }
    const step = cell < 16 ? 6 : 3;
    for (let h = 0; h < 24; h += step) {
      svg += `<text class="axis" x="${left + h * cell + cell / 2}" y="${height - 4}" text-anchor="middle">${String(h).padStart(2, '0')}:00</text>`;
    }
    svg += '</svg>';
    return { html: svg, tips };
  });
}

// ---------------------------------------------------------------------------------------

export interface BarItem {
  label: string;
  /** Full text for the hover title when the label is shortened. */
  title?: string;
  value: number;
  href?: string;
  color?: string;
  /** Short text after the value. */
  note?: string;
  /** Splits the bar into segments that add up to `value`, drawn in order. */
  parts?: { value: number; color: string }[];
}

/** Horizontal bars as plain HTML, so long repository names wrap and links work. */
export function hbars(items: BarItem[], format: (n: number) => string = num): string {
  if (items.length === 0) return '<p class="empty">Nothing in this range.</p>';
  const max = Math.max(...items.map((i) => i.value), 1);
  return `<ol class="hbars">${items
    .map(
      (i) => `<li>
        <span class="hb-label" title="${esc(i.title ?? i.label)}">${i.href ? `<a href="${esc(i.href)}" target="_blank" rel="noopener">${esc(i.label)}</a>` : esc(i.label)}</span>
        <span class="hb-track">${(i.parts ?? [{ value: i.value, color: i.color }])
          .filter((part) => part.value > 0)
          .map((part) => `<span class="hb-fill" style="inline-size:${((part.value / max) * 100).toFixed(2)}%;${part.color ? `background:${part.color}` : ''}"></span>`)
          .join('')}</span>
        <span class="hb-val">${format(i.value)}${i.note ? `<small>${esc(i.note)}</small>` : ''}</span>
      </li>`,
    )
    .join('')}</ol>`;
}

export function legend(items: { name: string; color: string; value?: string }[]): string {
  return `<ul class="legend">${items
    .map((i) => `<li>${swatch(i.color)}${esc(i.name)}${i.value ? ` <b>${i.value}</b>` : ''}</li>`)
    .join('')}</ul>`;
}

/** One full-width bar split by share, with a legend under it. */
export function shareBar(items: { name: string; value: number; color: string }[], format: (n: number) => string): string {
  const total = items.reduce((s, i) => s + i.value, 0);
  if (total === 0) return '<p class="empty">Nothing in this range.</p>';
  const segs = items
    .map((i) => `<span style="flex-grow:${i.value};background:${i.color}" title="${esc(i.name)}"></span>`)
    .join('');
  return `<div class="share" role="img" aria-label="${esc(items.map((i) => `${i.name} ${((i.value / total) * 100).toFixed(1)}%`).join(', '))}">${segs}</div>${legend(
    items.map((i) => ({ name: i.name, color: i.color, value: `${((i.value / total) * 100).toFixed(1)}% · ${format(i.value)}` })),
  )}`;
}

/** A data table behind a disclosure, for screen readers and for reading exact numbers. */
export function dataTable(caption: string, head: string[], rows: (string | number)[][]): string {
  return `<details class="data"><summary>Table</summary><div class="table-wrap" tabindex="0" role="region" aria-label="${esc(caption)}"><table>
    <caption>${esc(caption)}</caption>
    <thead><tr>${head.map((h) => `<th scope="col">${esc(h)}</th>`).join('')}</tr></thead>
    <tbody>${rows.map((r) => `<tr>${r.map((c, i) => (i === 0 ? `<th scope="row">${esc(c)}</th>` : `<td>${typeof c === 'number' ? num(c) : esc(c)}</td>`)).join('')}</tr>`).join('')}</tbody>
  </table></div></details>`;
}
