import { Component, Input, OnChanges, SimpleChanges } from '@angular/core';
import { CommonServiceService } from '@app/_services/common-service.service';
import { APIS } from '@app/constants/constants';
import { ToastrService } from 'ngx-toastr';
import { exportParams, writeExport } from '../export.utils';
import { compactInr, formatCount, formatInr } from '../hud-chart.utils';

export interface FinancialAchievement {
  approved: number;
  rejected: number;
  needClarification: number;
  sumOfAllThree: number;
}

export interface PhysicalAchievement {
  programCount: number | null;
  participantCount: number | null;
}

export interface ExpenditureRow {
  agencyName: string;
  activityName: string;
  subActivityName: string;
  physicalTarget: number;
  physicalAchievement: PhysicalAchievement | null;
  financialTarget: number;
  financialAchievement: FinancialAchievement | null;
}

interface Summary {
  totalTarget: { physicalTarget: number; financialTarget: number };
  totalAchievement: { physicalAchievement: number; financialAchievement: number };
  trainingExpenditure: ExpenditureRow[];
  nonTrainingExpenditure: ExpenditureRow[];
}

type SortKey = keyof ExpenditureRow | 'approved' | 'rejected' | 'needClarification' | 'finTotal' | 'programs' | 'participants';

@Component({
  selector: 'app-target-achievement',
  templateUrl: './target-achievement.component.html',
  styleUrls: ['../dashboard-copy.component.css', './target-achievement.component.css']
})
export class TargetAchievementComponent implements OnChanges {

  @Input() isAgencyUser = false;
  @Input() agencyId: number | null = null;

  loading = false;
  section: 'training' | 'nonTraining' = 'training';

  summary: Summary | null = null;

  trainingAll: ExpenditureRow[] = [];
  nonTrainingAll: ExpenditureRow[] = [];

  // Training table state
  tSearch = '';
  tPage = 0;
  tPageCount = 1;
  tSortKey: SortKey = 'agencyName';
  tSortDir: 'asc' | 'desc' = 'asc';
  tPaged: ExpenditureRow[] = [];

  // Non-training table state
  ntSearch = '';
  ntPage = 0;
  ntPageCount = 1;
  ntSortKey: SortKey = 'agencyName';
  ntSortDir: 'asc' | 'desc' = 'asc';
  ntPaged: ExpenditureRow[] = [];

  readonly pageSize = 15;
  readonly formatInr = formatInr;
  readonly compactInr = compactInr;
  readonly formatCount = formatCount;

  constructor(private svc: CommonServiceService, private toastr: ToastrService) {}

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['agencyId'] || changes['isAgencyUser']) this.load();
  }

  private load(): void {
    const id = this.isAgencyUser ? (this.agencyId ?? -1) : -1;
    this.loading = true;
    this.svc.getDataByUrl(`${APIS.progressMonitoring.expenditureSummary}?agencyId=${id}`).subscribe({
      next: (res: any) => {
        this.loading = false;
        const data: Summary = res?.data ?? res;
        this.summary = data;
        this.trainingAll = (data?.trainingExpenditure || []).map(r => this.normalise(r));
        this.nonTrainingAll = (data?.nonTrainingExpenditure || []).map(r => this.normalise(r));
        this.refreshTraining();
        this.refreshNonTraining();
      },
      error: (err: any) => {
        this.loading = false;
        this.toastr.error(err?.error?.message || err?.message || 'Unable to load target & achievement data.', 'Target & Achievement');
      }
    });
  }

  private normalise(r: ExpenditureRow): ExpenditureRow {
    return {
      ...r,
      physicalTarget: Number(r.physicalTarget) || 0,
      financialTarget: Number(r.financialTarget) || 0,
      physicalAchievement: {
        programCount: r.physicalAchievement?.programCount != null ? Number(r.physicalAchievement.programCount) : null,
        participantCount: Number(r.physicalAchievement?.participantCount) || 0
      },
      financialAchievement: {
        approved: Number(r.financialAchievement?.approved) || 0,
        rejected: Number(r.financialAchievement?.rejected) || 0,
        needClarification: Number(r.financialAchievement?.needClarification) || 0,
        sumOfAllThree: Number(r.financialAchievement?.sumOfAllThree) || 0
      }
    };
  }

  // ── Training table ──────────────────────────────────────────────────────────

  onTSearchChange(): void { this.tPage = 0; this.refreshTraining(); }

  tSortBy(key: SortKey): void {
    this.tSortDir = this.tSortKey === key ? (this.tSortDir === 'asc' ? 'desc' : 'asc') : 'desc';
    this.tSortKey = key;
    this.tPage = 0;
    this.refreshTraining();
  }

  tSortIcon(key: SortKey): string {
    return this.tSortKey === key ? (this.tSortDir === 'asc' ? 'fa-sort-up' : 'fa-sort-down') : 'fa-sort';
  }

  tGoTo(p: number): void { this.tPage = p; this.refreshTraining(); }

  refreshTraining(): void {
    const q = this.tSearch.trim().toLowerCase();
    let rows = q
      ? this.trainingAll.filter(r => `${r.agencyName} ${r.activityName} ${r.subActivityName}`.toLowerCase().includes(q))
      : [...this.trainingAll];
    rows = this.sortRows(rows, this.tSortKey, this.tSortDir);
    this.tPageCount = Math.max(1, Math.ceil(rows.length / this.pageSize));
    this.tPage = Math.min(this.tPage, this.tPageCount - 1);
    this.tPaged = rows.slice(this.tPage * this.pageSize, (this.tPage + 1) * this.pageSize);
  }

  // ── Non-training table ──────────────────────────────────────────────────────

  onNtSearchChange(): void { this.ntPage = 0; this.refreshNonTraining(); }

  ntSortBy(key: SortKey): void {
    this.ntSortDir = this.ntSortKey === key ? (this.ntSortDir === 'asc' ? 'desc' : 'asc') : 'desc';
    this.ntSortKey = key;
    this.ntPage = 0;
    this.refreshNonTraining();
  }

  ntSortIcon(key: SortKey): string {
    return this.ntSortKey === key ? (this.ntSortDir === 'asc' ? 'fa-sort-up' : 'fa-sort-down') : 'fa-sort';
  }

  ntGoTo(p: number): void { this.ntPage = p; this.refreshNonTraining(); }

  refreshNonTraining(): void {
    const q = this.ntSearch.trim().toLowerCase();
    let rows = q
      ? this.nonTrainingAll.filter(r => `${r.agencyName} ${r.activityName} ${r.subActivityName}`.toLowerCase().includes(q))
      : [...this.nonTrainingAll];
    rows = this.sortRows(rows, this.ntSortKey, this.ntSortDir);
    this.ntPageCount = Math.max(1, Math.ceil(rows.length / this.pageSize));
    this.ntPage = Math.min(this.ntPage, this.ntPageCount - 1);
    this.ntPaged = rows.slice(this.ntPage * this.pageSize, (this.ntPage + 1) * this.pageSize);
  }

  // ── Sorting ─────────────────────────────────────────────────────────────────

  private sortRows(rows: ExpenditureRow[], key: SortKey, dir: 'asc' | 'desc'): ExpenditureRow[] {
    const d = dir === 'asc' ? 1 : -1;
    return [...rows].sort((a, b) => {
      const av = this.sortVal(a, key), bv = this.sortVal(b, key);
      if (typeof av === 'number' && typeof bv === 'number') return (av - bv) * d;
      return String(av).localeCompare(String(bv)) * d;
    });
  }

  private sortVal(r: ExpenditureRow, key: SortKey): number | string {
    switch (key) {
      case 'agencyName': return r.agencyName || '';
      case 'activityName': return r.activityName || '';
      case 'subActivityName': return r.subActivityName || '';
      case 'physicalTarget': return r.physicalTarget;
      case 'financialTarget': return r.financialTarget;
      case 'programs': return r.physicalAchievement?.programCount ?? 0;
      case 'participants': return r.physicalAchievement?.participantCount ?? 0;
      case 'approved': return r.financialAchievement?.approved ?? 0;
      case 'rejected': return r.financialAchievement?.rejected ?? 0;
      case 'needClarification': return r.financialAchievement?.needClarification ?? 0;
      case 'finTotal': return r.financialAchievement?.sumOfAllThree ?? 0;
      default: return 0;
    }
  }

  // ── Helpers ─────────────────────────────────────────────────────────────────

  pct(a: number, b: number): number {
    return b ? Math.min(999, Math.round((a / b) * 100 * 10) / 10) : 0;
  }

  pctClass(p: number): string {
    return p >= 100 ? 'pct-green' : p >= 60 ? 'pct-amber' : 'pct-red';
  }

  get totalPhysTarget(): number { return this.summary?.totalTarget?.physicalTarget ?? 0; }
  get totalFinTarget(): number { return this.summary?.totalTarget?.financialTarget ?? 0; }
  get totalPhysAchievement(): number { return this.summary?.totalAchievement?.physicalAchievement ?? 0; }
  get totalFinAchievement(): number { return this.summary?.totalAchievement?.financialAchievement ?? 0; }
  get physPct(): number { return this.pct(this.totalPhysAchievement, this.totalPhysTarget); }
  get finPct(): number { return this.pct(this.totalFinAchievement, this.totalFinTarget); }

  // ── Export ───────────────────────────────────────────────────────────────────

  exportTraining(): void {
    if (!this.trainingAll.length) { this.toastr.info('No rows to export.'); return; }
    const header = ['S.No', 'Agency', 'Activity', 'Sub-Activity',
      'Physical Target', 'Programs', 'Participants', 'Phys. %',
      'Financial Target (₹)', 'Approved (₹)', 'Rejected (₹)', 'Need Clarification (₹)', 'Total Financial (₹)', 'Fin. %'];
    const body = this.trainingAll.map((r, i) => [
      i + 1, r.agencyName, r.activityName, r.subActivityName,
      r.physicalTarget,
      r.physicalAchievement?.programCount ?? '-',
      r.physicalAchievement?.participantCount ?? 0,
      this.pct(r.physicalAchievement?.participantCount ?? 0, r.physicalTarget),
      Math.round(r.financialTarget * 100) / 100,
      Math.round((r.financialAchievement?.approved ?? 0) * 100) / 100,
      Math.round((r.financialAchievement?.rejected ?? 0) * 100) / 100,
      Math.round((r.financialAchievement?.needClarification ?? 0) * 100) / 100,
      Math.round((r.financialAchievement?.sumOfAllThree ?? 0) * 100) / 100,
      this.pct(r.financialAchievement?.sumOfAllThree ?? 0, r.financialTarget)
    ]);
    writeExport('Training_Target_Achievement.xlsx', 'Training', 'Dashboard - Training Target & Achievement', [], header, body);
  }

  exportNonTraining(): void {
    if (!this.nonTrainingAll.length) { this.toastr.info('No rows to export.'); return; }
    const header = ['S.No', 'Agency', 'Activity', 'Sub-Activity',
      'Physical Target', 'Physical Achievement', 'Phys. %',
      'Financial Target (₹)', 'Approved (₹)', 'Rejected (₹)', 'Need Clarification (₹)', 'Total Financial (₹)', 'Fin. %'];
    const body = this.nonTrainingAll.map((r, i) => [
      i + 1, r.agencyName, r.activityName, r.subActivityName,
      r.physicalTarget,
      r.physicalAchievement?.participantCount ?? 0,
      this.pct(r.physicalAchievement?.participantCount ?? 0, r.physicalTarget),
      Math.round(r.financialTarget * 100) / 100,
      Math.round((r.financialAchievement?.approved ?? 0) * 100) / 100,
      Math.round((r.financialAchievement?.rejected ?? 0) * 100) / 100,
      Math.round((r.financialAchievement?.needClarification ?? 0) * 100) / 100,
      Math.round((r.financialAchievement?.sumOfAllThree ?? 0) * 100) / 100,
      this.pct(r.financialAchievement?.sumOfAllThree ?? 0, r.financialTarget)
    ]);
    writeExport('NonTraining_Target_Achievement.xlsx', 'Non-Training', 'Dashboard - Non-Training Target & Achievement', [], header, body);
  }

  range(n: number): number[] { return Array.from({ length: n }, (_, i) => i); }
}
