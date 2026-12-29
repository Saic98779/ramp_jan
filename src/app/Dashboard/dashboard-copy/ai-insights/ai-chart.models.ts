import { DashboardFact, DashboardParticipantRow } from '../dashboard.models';
import { fillMonths, inTrendWindow, monthLabel } from '../hud-chart.utils';

/*
 * AI charts: the backend asks OpenAI to turn a question into a ChartSpec (never data).
 * The browser validates the spec against the datasets below and aggregates the rows it already has,
 * so every number on screen comes from the dashboard's own data.
 */

export type DatasetKey = 'programs' | 'participants';
export type ChartType = 'bar' | 'horizontalBar' | 'stackedBar' | 'line' | 'pie' | 'kpi' | 'table' | 'unsupported';
export type SortOrder = 'valueDesc' | 'valueAsc' | 'labelAsc';

export interface ChartFilter { field: string; values: string[]; }

/** What the model returns (see DashboardAiController on the backend for the JSON schema). */
export interface ChartSpec {
  title: string;
  explanation: string;
  dataset: DatasetKey;
  chart: ChartType;
  groupBy: string | null;
  seriesBy: string | null;
  metric: string;
  filters: ChartFilter[];
  monthFrom: string | null;
  monthTo: string | null;
  sort: SortOrder;
  limit: number | null;
}

/** A flat row every dataset is mapped to: string dimensions plus numeric metrics. */
type Row = Record<string, string | number>;

interface DatasetDef {
  label: string;
  dimensions: Record<string, string>;   // field -> human label
  metrics: Record<string, string>;
  rows: (facts: DashboardFact[], demo: DashboardParticipantRow[]) => Row[];
}

export const DATASETS: Record<DatasetKey, DatasetDef> = {
  programs: {
    label: 'Programs',
    dimensions: {
      agencyName: 'Agency', activityName: 'Activity type', subActivityName: 'Sub activity',
      district: 'District', status: 'Status', month: 'Month'
    },
    metrics: { programs: 'Programs', participants: 'Participants', expenditure: 'Expenditure (INR)' },
    rows: facts => facts.map(f => ({
      agencyName: f.agencyName ?? '', activityName: f.activityName ?? '', subActivityName: f.subActivityName ?? '',
      district: f.district ?? '', status: f.status ?? '', month: f.month ?? '',
      programs: f.programs || 0, participants: f.participants || 0, expenditure: f.expenditure || 0
    }))
  },
  participants: {
    label: 'Participants',
    dimensions: {
      agencyName: 'Agency', gender: 'Gender', category: 'Social category', disability: 'Disability',
      organizationType: 'Organization type', aspirant: 'Aspirant'
    },
    metrics: { participants: 'Participants' },
    rows: (_, demo) => demo.map(d => ({
      agencyName: d.agencyName ?? '', gender: d.gender ?? '', category: d.category ?? '', disability: d.disability ?? '',
      organizationType: d.organizationType ?? '', aspirant: d.aspirant ? 'Yes' : 'No',
      participants: d.participants || 0
    }))
  }
};

const MAX_VALUES_PER_FIELD = 300;

/** Field names, labels and the distinct values the model may filter on. Sent with every question. */
export function buildContext(facts: DashboardFact[], demo: DashboardParticipantRow[]): any {
  const datasets: any = {};
  (Object.keys(DATASETS) as DatasetKey[]).forEach(key => {
    const def = DATASETS[key];
    const rows = def.rows(facts, demo);
    const dimensions: any = {};
    Object.entries(def.dimensions).forEach(([field, label]) => {
      const values = Array.from(new Set(rows.map(r => String(r[field])).filter(v => v))).sort();
      dimensions[field] = { label, values: values.slice(0, MAX_VALUES_PER_FIELD) };
    });
    datasets[key] = { label: def.label, dimensions, metrics: def.metrics };
  });
  const months = facts.map(f => f.month).filter((m): m is string => !!m).sort();
  return {
    today: new Date().toISOString().slice(0, 10),
    monthRange: months.length ? { from: months[0], to: months[months.length - 1] } : null,
    datasets
  };
}

/** Checks a model spec against the known fields; returns the cleaned spec or an error message. */
export function validateSpec(raw: any, facts: DashboardFact[], demo: DashboardParticipantRow[]): { spec?: ChartSpec; error?: string } {
  const charts: ChartType[] = ['bar', 'horizontalBar', 'stackedBar', 'line', 'pie', 'kpi', 'table', 'unsupported'];
  if (!raw || typeof raw !== 'object') return { error: 'The AI returned an empty answer.' };
  if (raw.chart === 'unsupported') return { error: raw.explanation || 'That question cannot be answered from the dashboard data.' };
  const def = DATASETS[raw.dataset as DatasetKey];
  if (!def) return { error: `Unknown dataset "${raw.dataset}".` };
  if (!charts.includes(raw.chart)) return { error: `Unknown chart type "${raw.chart}".` };
  if (!def.metrics[raw.metric]) return { error: `"${raw.metric}" is not a measure of ${def.label.toLowerCase()}.` };
  const dim = (f: any) => (f && def.dimensions[f] ? f : null);
  if (raw.groupBy && !dim(raw.groupBy)) return { error: `"${raw.groupBy}" is not a field of ${def.label.toLowerCase()}.` };
  if (raw.seriesBy && !dim(raw.seriesBy)) return { error: `"${raw.seriesBy}" is not a field of ${def.label.toLowerCase()}.` };

  // Map filter values onto the exact spelling in the data (the model may change case).
  const rows = def.rows(facts, demo);
  const filters: ChartFilter[] = [];
  for (const f of Array.isArray(raw.filters) ? raw.filters : []) {
    if (!dim(f?.field)) return { error: `Cannot filter on "${f?.field}".` };
    const known = new Map(rows.map(r => [String(r[f.field]).toLowerCase(), String(r[f.field])]));
    const values = (Array.isArray(f.values) ? f.values : []).map((v: any) => known.get(String(v).toLowerCase())).filter((v: any) => v);
    if (!values.length) return { error: `No data matches ${def.dimensions[f.field]} = ${(f.values || []).join(', ')}.` };
    filters.push({ field: f.field, values });
  }
  const month = (m: any) => (typeof m === 'string' && /^\d{4}-\d{2}$/.test(m) ? m : null);
  let chart: ChartType = raw.chart;
  if (!raw.groupBy && chart !== 'table') chart = 'kpi';
  if (chart === 'stackedBar' && !raw.seriesBy) chart = 'bar';
  const limit = Number(raw.limit);
  return {
    spec: {
      title: String(raw.title || 'AI chart').slice(0, 120),
      explanation: String(raw.explanation || '').slice(0, 400),
      dataset: raw.dataset,
      chart,
      groupBy: dim(raw.groupBy),
      seriesBy: chart === 'pie' || chart === 'kpi' ? null : dim(raw.seriesBy),
      metric: raw.metric,
      filters,
      monthFrom: raw.dataset === 'programs' ? month(raw.monthFrom) : null,
      monthTo: raw.dataset === 'programs' ? month(raw.monthTo) : null,
      sort: (['valueDesc', 'valueAsc', 'labelAsc'] as SortOrder[]).includes(raw.sort) ? raw.sort : 'valueDesc',
      limit: Number.isFinite(limit) && limit > 0 ? Math.min(100, Math.round(limit)) : null
    }
  };
}

export interface ChartResult {
  labels: string[];                 // category labels (display form)
  series: { name: string; values: number[] }[];
  total: number;
  shownOf: number;                  // categories before the limit was applied
}

/** Aggregates the dashboard rows for a validated spec. */
export function runSpec(spec: ChartSpec, facts: DashboardFact[], demo: DashboardParticipantRow[]): ChartResult {
  let rows = DATASETS[spec.dataset].rows(facts, demo);
  spec.filters.forEach(f => rows = rows.filter(r => f.values.includes(String(r[f.field]))));
  if (spec.monthFrom) rows = rows.filter(r => !r['month'] || String(r['month']) >= spec.monthFrom!);
  if (spec.monthTo) rows = rows.filter(r => !r['month'] || String(r['month']) <= spec.monthTo!);
  const value = (r: Row) => Number(r[spec.metric]) || 0;
  const total = rows.reduce((a, r) => a + value(r), 0);
  if (!spec.groupBy) return { labels: [], series: [{ name: DATASETS[spec.dataset].metrics[spec.metric], values: [total] }], total, shownOf: 0 };

  const byMonth = spec.groupBy === 'month';
  if (byMonth) rows = rows.filter(r => inTrendWindow(String(r['month'])));
  const key = (r: Row) => String(r[spec.groupBy!]) || 'Not specified';
  const totals = new Map<string, number>();
  rows.forEach(r => totals.set(key(r), (totals.get(key(r)) || 0) + value(r)));

  let cats = byMonth ? fillMonths(Array.from(totals.keys()).sort()) : Array.from(totals.keys());
  if (!byMonth) {
    const v = (c: string) => totals.get(c) || 0;
    cats.sort(spec.sort === 'labelAsc' ? (a, b) => a.localeCompare(b) : spec.sort === 'valueAsc' ? (a, b) => v(a) - v(b) : (a, b) => v(b) - v(a));
  }
  const shownOf = cats.length;
  if (spec.limit && !byMonth) cats = cats.slice(0, spec.limit);

  let series: { name: string; values: number[] }[];
  if (spec.seriesBy) {
    const names = Array.from(new Set(rows.map(r => String(r[spec.seriesBy!]) || 'Not specified'))).sort();
    const cell = new Map<string, number>();
    rows.forEach(r => {
      const k = key(r) + '|' + (String(r[spec.seriesBy!]) || 'Not specified');
      cell.set(k, (cell.get(k) || 0) + value(r));
    });
    series = names.map(n => ({ name: n, values: cats.map(c => cell.get(c + '|' + n) || 0) }));
  } else {
    series = [{ name: DATASETS[spec.dataset].metrics[spec.metric], values: cats.map(c => totals.get(c) || 0) }];
  }
  return { labels: byMonth ? cats.map(monthLabel) : cats, series, total, shownOf };
}

/** Human-readable description of a spec's filters, for the card subtitle and the Excel export. */
export function describeFilters(spec: ChartSpec): [string, string][] {
  const dims = DATASETS[spec.dataset].dimensions;
  const out: [string, string][] = spec.filters.map(f => [dims[f.field], f.values.join(', ')]);
  if (spec.monthFrom || spec.monthTo) {
    out.push(['Months', `${spec.monthFrom ? monthLabel(spec.monthFrom) : 'start'} to ${spec.monthTo ? monthLabel(spec.monthTo) : 'latest'}`]);
  }
  return out;
}
