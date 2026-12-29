/** One aggregated row from GET /dashboard/overview (see DashboardJdbcRepository in workflow). */
export interface DashboardFact {
  agencyId: number | null;
  agencyName: string | null;
  activityId: number | null;
  activityName: string | null;
  subActivityId: number | null;
  subActivityName: string | null;
  district: string | null;
  status: string | null;
  month: string | null;
  /** Programs counted on the dashboard: those that have reached "Participants Added" (see countedPrograms). */
  programs: number;
  /** Every scheduled program, whatever its stage. Only the lifecycle funnel and status chart use this. */
  scheduled?: number;
  participants: number;
  expenditure: number;
}

/** One row from GET /dashboard/participants: program-participant links per agency and demographic. */
export interface DashboardParticipantRow {
  agencyId: number | null;
  agencyName: string | null;
  gender: string | null;
  category: string | null;
  disability: string | null;
  aspirant: boolean;
  organizationType: string | null;
  participants: number;
}

/** One program from GET /dashboard/schedule. Dates are yyyy-MM-dd strings. */
export interface DashboardProgramRow {
  programId: number;
  programTitle: string | null;
  agencyName: string | null;
  activityName: string | null;
  subActivityName: string | null;
  startDate: string | null;
  endDate: string | null;
  startTime: string | null;
  endTime: string | null;
  locationName: string | null;
  district: string | null;
  status: string | null;
  spocName: string | null;
  spocContactNo: string | null;
  overdue: boolean;
  participants: number;
}

export const UNKNOWN = 'Not specified';
export const AGENCY_ROLES = ['AGENCY_MANAGER', 'AGENCY_EXECUTOR', 'CALL_CENTER'];

// Program lifecycle, in order (ProgramStatusConstants in workflow). A program at a stage has passed every earlier one.
export const PIPELINE = [
  'Program Scheduled', 'Sessions Created', 'Participants Added', 'Attendance Marked',
  'Program Execution Updated', 'Program Expenditure Updated', 'Program Expenditure Approved', 'Collage Added'
];
export const APPROVED_STAGE = PIPELINE.indexOf('Program Expenditure Approved');
/**
 * Statuses whose programs are counted wherever the dashboard shows a program count
 * (ProgramStatusConstants in workflow). "Program Execution" is not a funnel stage but still counts.
 * Scheduled-only programs ("Program Scheduled", "Sessions Created") count only in the lifecycle funnel.
 */
export const COUNTED_STATUSES = [
  'Participants Added', 'Attendance Marked', 'Program Execution Updated', 'Program Execution',
  'Program Expenditure Updated', 'Program Expenditure Approved', 'Collage Added'
];
const COUNTED = new Set(COUNTED_STATUSES.map(s => s.toLowerCase()));

export function countedPrograms(status: string | null, programs: number): number {
  return COUNTED.has((status || '').trim().toLowerCase()) ? programs : 0;
}

export const ASPIRANT = 'Aspirant (no enterprise)';
export const GENDERS = ['Male', 'Female', 'Transgender', UNKNOWN];

/** Turns raw participant codes (M/F/T, Y/N, free-text category/type) into display labels. */
export function normaliseParticipantRow(r: DashboardParticipantRow): DashboardParticipantRow {
  const text = (v: string | null) => (v || '').trim().toUpperCase();
  const g = text(r.gender);
  const gender = g === 'M' || g === 'MALE' ? 'Male'
    : g === 'F' || g === 'FEMALE' ? 'Female'
      : ['T', 'O', 'TRANSGENDER', 'OTHER', 'OTHERS'].includes(g) ? 'Transgender'
        : UNKNOWN;
  return {
    ...r,
    agencyName: r.agencyName || UNKNOWN,
    gender,
    category: text(r.category) || UNKNOWN,
    disability: ['Y', 'YES', '1', 'TRUE'].includes(text(r.disability)) ? 'Yes' : 'No',
    organizationType: r.aspirant ? ASPIRANT : (text(r.organizationType) || UNKNOWN),
    participants: Number(r.participants) || 0
  };
}

/** One row from GET /dashboard/expenditure (direct program bills + bulk allocations). */
export interface DashboardExpenditureRow {
  agencyName: string | null;
  activityName: string | null;
  expenseHead: string | null;
  source: string | null;
  expenditureType: string | null;
  billStatus: string | null;
  paymentMode: string | null;
  month: string | null;
  bills: number;
  amount: number;
}

export const BILL_STATUSES = ['Approved', 'Pending review', 'Need clarification', 'Rejected'];

/**
 * Decodes stored enum values (JPA ordinals or names) into labels:
 * ExpenditureType PRE=0/POST=1; BillRemarksStatus APPROVED=0/REJECTED=1/NEED_CLARIFICATION=2, empty = not reviewed yet.
 */
export function normaliseExpenditureRow(r: DashboardExpenditureRow): DashboardExpenditureRow {
  const code = (v: string | null) => (v || '').trim().toUpperCase();
  const t = code(r.expenditureType);
  return {
    ...r,
    agencyName: r.agencyName || UNKNOWN,
    activityName: r.activityName || UNKNOWN,
    expenseHead: (r.expenseHead || '').trim() || UNKNOWN,
    source: r.source || UNKNOWN,
    expenditureType: t === '0' || t === 'PRE' ? 'Pre-program'
      : t === '1' || t === 'POST' ? 'Post-program'
        : r.source === 'Bulk allocation' ? 'Bulk' : UNKNOWN,
    billStatus: decodeBillStatus(r.billStatus),
    paymentMode: decodePaymentMode(r.paymentMode),
    bills: Number(r.bills) || 0,
    amount: Number(r.amount) || 0
  };
}

/** BillRemarksStatus stored as ordinal or name: APPROVED=0, REJECTED=1, NEED_CLARIFICATION=2; empty = not reviewed yet. */
export function decodeBillStatus(v: string | null): string {
  const s = (v || '').trim().toUpperCase();
  return s === '0' || s === 'APPROVED' ? 'Approved'
    : s === '1' || s === 'REJECTED' ? 'Rejected'
      : s === '2' || s === 'NEED_CLARIFICATION' ? 'Need clarification'
        : 'Pending review';
}

/** Free-text payment modes, or the PaymentType enum (CASH=0, BANK_TRANSFER=1, UPI=2, CHEQUE=3) used by travel bills. */
export function decodePaymentMode(v: string | null): string {
  const raw = (v || '').trim();
  const byOrdinal = ['Cash', 'Bank transfer', 'UPI', 'Cheque'];
  if (/^[0-3]$/.test(raw)) return byOrdinal[Number(raw)];
  if (!raw) return UNKNOWN;
  if (raw.toUpperCase() === 'UPI') return 'UPI';
  const words = raw.replace(/_/g, ' ').toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** One row from GET /dashboard/non-training: spend per agency/activity/sub-activity/category/status/mode/month. */
export interface DashboardNonTrainingRow {
  agencyName: string | null;
  activityName: string | null;
  subActivityName: string | null;
  category: string | null;
  billStatus: string | null;
  paymentMode: string | null;
  month: string | null;
  entries: number;
  amount: number;
  /** Financial year start (e.g. 2025 for FY 2025-26), derived from the spend month. */
  fy?: number | null;
}

/** Annual non-training budget per agency/activity/sub-activity/financial year. */
export interface DashboardBudgetRow {
  agencyName: string | null;
  activityName: string | null;
  subActivityName: string | null;
  financialYear: string | null;
  budget: number;
  fy?: number | null;
}

export const NON_TRAINING_CATEGORIES = ['Expenditure bills', 'Resource salaries', 'Travel & transport', 'Consumables'];

/** Indian financial year start for a yyyy-MM month (April starts the year). */
export function fyOfMonth(ym: string | null): number | null {
  if (!ym) return null;
  const [y, m] = ym.split('-').map(Number);
  return m >= 4 ? y : y - 1;
}

/** Parses stored financial-year text ("2025-26", "FY 2025-2026", "25-26") to its start year. */
export function parseFinancialYear(v: string | null): number | null {
  const s = (v || '').trim();
  const four = s.match(/(\d{4})/);
  if (four) return Number(four[1]);
  const two = s.match(/(\d{2})\D+\d{2}/);
  return two ? 2000 + Number(two[1]) : null;
}

export function fyLabel(start: number): string {
  return `FY ${start}-${String((start + 1) % 100).padStart(2, '0')}`;
}

export function normaliseNonTrainingRow(r: DashboardNonTrainingRow): DashboardNonTrainingRow {
  return {
    ...r,
    agencyName: r.agencyName || UNKNOWN,
    activityName: r.activityName || UNKNOWN,
    subActivityName: r.subActivityName || UNKNOWN,
    category: r.category || UNKNOWN,
    billStatus: decodeBillStatus(r.billStatus),
    paymentMode: decodePaymentMode(r.paymentMode),
    entries: Number(r.entries) || 0,
    amount: Number(r.amount) || 0,
    fy: fyOfMonth(r.month)
  };
}

export function normaliseBudgetRow(r: DashboardBudgetRow): DashboardBudgetRow {
  return {
    ...r,
    agencyName: r.agencyName || UNKNOWN,
    activityName: r.activityName || UNKNOWN,
    subActivityName: r.subActivityName || UNKNOWN,
    budget: Number(r.budget) || 0,
    fy: parseFinancialYear(r.financialYear)
  };
}
