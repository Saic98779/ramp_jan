import * as echarts from 'echarts/core';
import {
  BarChart, FunnelChart, GaugeChart, HeatmapChart, LineChart, PieChart, RadarChart, SankeyChart, TreemapChart
} from 'echarts/charts';
import {
  CalendarComponent, DataZoomComponent, GraphicComponent, GridComponent, LegendComponent, PolarComponent, RadarComponent,
  TooltipComponent, VisualMapComponent
} from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';
import { UNKNOWN } from './dashboard.models';

echarts.use([
  BarChart, LineChart, PieChart, FunnelChart, GaugeChart, HeatmapChart, RadarChart, SankeyChart, TreemapChart,
  GridComponent, TooltipComponent, LegendComponent, DataZoomComponent, GraphicComponent, RadarComponent, VisualMapComponent,
  CalendarComponent, PolarComponent, CanvasRenderer
]);

export { echarts };

// Dark-surface categorical palette (dataviz reference, dark steps). Fixed order, never cycled.
export const SERIES = ['#3987e5', '#d95926', '#199e70', '#c98500', '#d55181', '#008300', '#9085e9', '#e66767'];
export const OTHER_GRAY = '#6b7280';

// Gender is identity, so it takes fixed categorical slots; "Not specified" is the neutral gray.
export const GENDER_COLORS: Record<string, string> = {
  Male: SERIES[0], Female: SERIES[1], Transgender: SERIES[2], [UNKNOWN]: OTHER_GRAY
};

// HUD theme: each single-series chart gets one neon gradient.
// Bill review is a state, so it uses the reserved status palette (always shown with a label).
export const BILL_STATUS_COLORS: Record<string, string> = {
  'Approved': '#0ca30c', 'Pending review': '#fab219', 'Need clarification': '#ec835a', 'Rejected': '#d03b3b'
};

export const NEON = {
  cyan: ['#22d3ee', '#3b82f6'],
  emerald: ['#34d399', '#0d9488'],
  violet: ['#c084fc', '#6366f1'],
  amber: ['#fbbf24', '#f97316'],
  pink: ['#f472b6', '#db2777']
};

export const INK = {
  primary: '#e6edf7', secondary: '#9fb0c8', muted: '#64748b',
  grid: 'rgba(148,163,184,0.10)', axis: 'rgba(148,163,184,0.25)',
  panel: 'rgba(10,18,38,0.92)', border: 'rgba(34,211,238,0.35)'
};

const inrFull = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 });
const num = new Intl.NumberFormat('en-IN');

export function formatInr(value: number): string {
  return inrFull.format(value || 0);
}

export function formatCount(value: number): string {
  return num.format(Math.round(value || 0));
}

function trim(v: number): string {
  return v >= 100 ? Math.round(v).toString() : v.toFixed(v >= 10 ? 1 : 2).replace(/\.?0+$/, '');
}

/** Indian units: ₹4.35 Cr, ₹12.5 L, ₹8.2K. */
export function compactInr(v: number): string {
  const abs = Math.abs(v);
  if (abs >= 1e7) return `₹${trim(v / 1e7)} Cr`;
  if (abs >= 1e5) return `₹${trim(v / 1e5)} L`;
  if (abs >= 1e3) return `₹${trim(v / 1e3)}K`;
  return `₹${Math.round(v)}`;
}

export function compactNumber(v: number): string {
  const abs = Math.abs(v);
  if (abs >= 1e5) return `${trim(v / 1e5)} L`;
  if (abs >= 1e3) return `${trim(v / 1e3)}K`;
  return num.format(Math.round(v));
}

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));
}

export function alpha(hex: string, a: number): string {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}

export function mix(a: string, b: string, t: number): string {
  const pa = parseInt(a.slice(1), 16), pb = parseInt(b.slice(1), 16);
  const ch = (shift: number) => Math.round(((pa >> shift) & 255) * (1 - t) + ((pb >> shift) & 255) * t);
  return '#' + [16, 8, 0].map(s => ch(s).toString(16).padStart(2, '0')).join('');
}

/** Two-stop neon gradient; horizontal runs dark -> bright left to right, vertical bright -> dark top to bottom. */
export function gradient(stops: string[], horizontal = true): echarts.graphic.LinearGradient {
  return horizontal
    ? new echarts.graphic.LinearGradient(0, 0, 1, 0, [{ offset: 0, color: stops[1] }, { offset: 1, color: stops[0] }])
    : new echarts.graphic.LinearGradient(0, 0, 0, 1, [{ offset: 0, color: stops[0] }, { offset: 1, color: stops[1] }]);
}

/** Glass HUD tooltip shell; pass trigger/formatter etc. in `extra`. */
export function hudTooltip(extra: any = {}): any {
  return {
    confine: true,
    backgroundColor: INK.panel,
    borderColor: INK.border,
    borderWidth: 1,
    padding: [10, 12],
    textStyle: { color: INK.primary, fontSize: 12 },
    extraCssText: 'backdrop-filter: blur(8px); border-radius: 10px; box-shadow: 0 0 24px rgba(34,211,238,0.25);',
    ...extra
  };
}

export function tooltipTitle(text: string): string {
  return `<div style="font-weight:600;margin-bottom:6px;color:#fff">${escapeHtml(text)}</div>`;
}

export function tooltipLine(label: string, value: string, emphasised: boolean): string {
  return `<div style="display:flex;justify-content:space-between;gap:18px;line-height:1.7;${emphasised ? 'font-weight:600;color:#fff' : `color:${INK.secondary}`}">
    <span>${escapeHtml(label)}</span><span>${value}</span></div>`;
}

export function tooltipHint(text: string): string {
  return `<div style="color:${INK.muted};margin-top:6px;font-size:11px">${text}</div>`;
}

/** Every yyyy-MM between the first and last of the given (sorted) months, so gaps show as zero. */
export function fillMonths(months: string[]): string[] {
  if (!months.length) return [];
  const [sy, sm] = months[0].split('-').map(Number);
  const [ey, em] = months[months.length - 1].split('-').map(Number);
  const out: string[] = [];
  for (let y = sy, m = sm; y < ey || (y === ey && m <= em); m === 12 ? (y++, m = 1) : m++) {
    out.push(`${y}-${String(m).padStart(2, '0')}`);
  }
  return out;
}

/** yyyy-MM -> "Mar 26". */
export function monthLabel(ym: string): string {
  const [y, m] = ym.split('-').map(Number);
  return new Date(y, m - 1, 1).toLocaleString('en-IN', { month: 'short', year: '2-digit' });
}
