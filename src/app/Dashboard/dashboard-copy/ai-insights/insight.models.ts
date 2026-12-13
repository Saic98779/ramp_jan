/*
 * Types for the AI Insights answers.
 *
 * Money and targets come from assets/data/ramp-insights.json, generated from the monthly MPR workbook
 * (tools/insights/extract_insights_data.py) and editable by hand. Program and participant counts come from
 * the dashboard's own data (programs counted from "Participants Added" onwards).
 */

export const INSIGHTS_DATA_URL = 'assets/data/ramp-insights.json';

export type IndicatorKind = 'programs' | 'participants' | 'deliverable';

export interface MprIndicator {
  kind: IndicatorKind;
  label: string;
  target: number;
  prevMonth: number;      // achievement up to the previous month
  duringMonth: number;    // achievement during the report month
  cumulative: number;
  source: string;         // sheet cell the figures came from
}

/** Rupees in crore. */
export interface MprFinance {
  budget: number;
  released: number;
  spentUptoLastMonth: number;
  spentDuringMonth: number;
  spent: number;
}

export interface MprAgency {
  code: string;
  name: string;
  short: string;
  intervention: string;
  aliases: string[];
  indicators: MprIndicator[];
  expenditureSplit: { training: number; salaries: number; other: number };
  finance: MprFinance;
}

export interface UdyamDistrict {
  district: string;
  start: number;
  current: number;
}

/** One row of MetaReqData › Training: what an agency must deliver for one activity / sub-activity. */
export interface TrainingTarget {
  agency: string;        // MprAgency.code
  group: string;         // label in the sheet, e.g. RICH_6B, TGTPC_EP
  activity: string;
  subActivity: string;
  programs: number;
  participants: number;
  source: string;
}

/** One row of MetaReqData › Non Training, with the achievement found under the same label in the MPR. */
export interface NonTrainingTarget {
  agency: string;
  group: string;
  activity: string;
  subActivity: string;
  target: number;
  achieved: number | null;
  source: string;
}

export interface InsightData {
  period: string;
  /** beneficiariesTarget overrides the sum of the training participant targets. */
  state: { beneficiariesTarget?: number; intro: string; tagline: string; districts: number };
  targets?: { file: string; training: TrainingTarget[]; nonTraining: NonTrainingTarget[] };
  finance: MprFinance & { iec?: { budget: number; released: number; spent: number } };
  msmesBenefitted: number | null;
  agencies: MprAgency[];
  udyam: { title: string; startLabel: string; currentLabel: string; districts: UdyamDistrict[] };
}

export type Unit = 'count' | 'cr' | 'pct';
export type Tone = 'good' | 'warn' | 'bad';

/** A headline number, optionally measured against a target. */
export interface Figure {
  label: string;
  value: number;
  unit: Unit;
  sub?: string;
  /** Achievement against target, in percent; drives the progress bar. */
  progress?: number;
  tone?: Tone;
}

export type ChartKind = 'bar' | 'hbar' | 'grouped' | 'groupedH' | 'stackedH' | 'pie' | 'donut' | 'line';

export interface ChartBlock {
  title: string;
  subtitle?: string;
  kind: ChartKind;
  labels: string[];
  series: { name: string; values: number[] }[];
  unit: Unit;
  /** Spans the full answer width. */
  wide?: boolean;
  /** Draws a reference line (e.g. 100% of target) on value axes. */
  reference?: { value: number; label: string };
}

export interface Letter {
  agency: string;
  category: string;
  highlight: string;
  body: string[];
}

export interface Suggestion {
  agency: string;
  score: number;
  headline: string;
  points: string[];
}

export interface Insight {
  title: string;
  question: string;
  /** Two short lines of narrative, typed out before the figures and charts appear. */
  lines: string[];
  figures: Figure[];
  charts: ChartBlock[];
  letters?: Letter[];
  suggestions?: Suggestion[];
  sources: string[];
}
