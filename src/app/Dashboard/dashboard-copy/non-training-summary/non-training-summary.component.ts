import { AfterViewInit, Component, ElementRef, Input, NgZone, OnChanges, OnDestroy, SimpleChanges, ViewChild } from '@angular/core';
import { exportParams, writeExport } from '../export.utils';
import { CommonServiceService } from '@app/_services/common-service.service';
import { APIS } from '@app/constants/constants';
import { ToastrService } from 'ngx-toastr';
import {
  BILL_STATUSES, DashboardBudgetRow, DashboardNonTrainingRow, fyLabel, NON_TRAINING_CATEGORIES, normaliseBudgetRow,
  normaliseNonTrainingRow
} from '../dashboard.models';
import {
  alpha, BILL_STATUS_COLORS, compactInr, echarts, formatCount, formatInr, gradient, hudTooltip, INK, monthLabel,
  NEON, OTHER_GRAY, SERIES,
  onAxisClick, selectedLine, tooltipHint, tooltipLine, tooltipTitle, TREND_MONTHS
} from '../hud-chart.utils';

type Dim = 'agencyName' | 'activityName' | 'subActivityName' | 'category' | 'billStatus' | 'paymentMode';
type ChartKey = 'agencyCategory' | 'category' | 'budget' | 'gauge' | 'subActivity' | 'trend' | 'status';

interface MatrixRow {
  agencyName: string;
  activityName: string;
  subActivityName: string;
  bills: number;
  salaries: number;
  travel: number;
  consumables: number;
  amount: number;
  entries: number;
}

// The four spend categories are identities: fixed categorical slots, never cycled.
const CATEGORY_COLORS: Record<string, string> = {
  'Expenditure bills': SERIES[0], 'Resource salaries': SERIES[6], 'Travel & transport': SERIES[1], 'Consumables': SERIES[2]
};

@Component({
  selector: 'app-non-training-summary',
  templateUrl: './non-training-summary.component.html',
  styleUrls: ['../dashboard-copy.component.css', './non-training-summary.component.css']
})
export class NonTrainingSummaryComponent implements OnChanges, AfterViewInit, OnDestroy {

  @Input() dateFrom = '';
  @Input() dateTo = '';
  @Input() isAgencyUser = false;
  @Input() agencyId: number | null = null;

  @ViewChild('agencyCategoryChart') agencyCategoryEl!: ElementRef<HTMLDivElement>;
  @ViewChild('categoryChart') categoryEl!: ElementRef<HTMLDivElement>;
  @ViewChild('budgetChart') budgetEl!: ElementRef<HTMLDivElement>;
  @ViewChild('gaugeChart') gaugeEl!: ElementRef<HTMLDivElement>;
  @ViewChild('subActivityChart') subActivityEl!: ElementRef<HTMLDivElement>;
  @ViewChild('trendChart') trendEl!: ElementRef<HTMLDivElement>;
  @ViewChild('statusChart') statusEl!: ElementRef<HTMLDivElement>;

  loading = false;
  rows: DashboardNonTrainingRow[] = [];
  budgets: DashboardBudgetRow[] = [];

  filters: Record<Dim, string | null> = {
    agencyName: null, activityName: null, subActivityName: null, category: null, billStatus: null, paymentMode: null
  };
  filterLabels: Record<Dim, string> = {
    agencyName: 'Agency', activityName: 'Activity', subActivityName: 'Sub activity', category: 'Category',
    billStatus: 'Bill status', paymentMode: 'Payment mode'
  };
  dims: Dim[] = ['agencyName', 'activityName', 'subActivityName', 'category', 'billStatus', 'paymentMode'];
  options: Record<Dim, string[]> = {
    agencyName: [], activityName: [], subActivityName: [], category: [], billStatus: [], paymentMode: []
  };

  // Financial year used for budget utilisation
  fys: number[] = [];
  fy: number | null = null;

  kpis = { total: 0, bills: 0, salaries: 0, travel: 0, consumables: 0, entries: 0 };
  utilisation = { budget: 0, spend: 0, pct: 0 };
  /** Budget chart groups by agency, or by activity once a single agency is in focus. */
  budgetBy: 'agencyName' | 'activityName' = 'agencyName';

  // Table
  matrix: MatrixRow[] = [];
  visibleMatrix: MatrixRow[] = [];
  pagedMatrix: MatrixRow[] = [];
  tableSearch = '';
  /** Month (yyyy-MM) picked on the monthly chart; filters every other chart and the table. */
  selectedMonth: string | null = null;
  readonly monthLabel = monthLabel;
  sortKey: keyof MatrixRow = 'amount';
  sortDir: 'asc' | 'desc' = 'desc';
  page = 0;
  pageSize = 10;
  pageCount = 1;

  readonly formatInr = formatInr;
  readonly compactInr = compactInr;
  readonly formatCount = formatCount;
  readonly fyLabel = fyLabel;
  readonly categoryColors = CATEGORY_COLORS;

  private filtered: DashboardNonTrainingRow[] = [];
  private charts = {} as Record<ChartKey, echarts.ECharts>;
  private trendMonths: string[] = [];
  private resizeObserver?: ResizeObserver;
  private viewReady = false;

  constructor(
    private commonService: CommonServiceService,
    private toastr: ToastrService,
    private zone: NgZone
  ) { }

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['dateFrom'] || changes['dateTo'] || changes['agencyId']) this.load();
  }

  ngAfterViewInit(): void {
    const els: Record<ChartKey, ElementRef<HTMLDivElement>> = {
      agencyCategory: this.agencyCategoryEl, category: this.categoryEl, budget: this.budgetEl, gauge: this.gaugeEl,
      subActivity: this.subActivityEl, trend: this.trendEl, status: this.statusEl
    };
    this.zone.runOutsideAngular(() => {
      (Object.keys(els) as ChartKey[]).forEach(k => this.charts[k] = echarts.init(els[k].nativeElement, undefined, { renderer: 'canvas' }));
      this.resizeObserver = new ResizeObserver(() => Object.values(this.charts).forEach(c => c.resize()));
      Object.values(els).forEach(el => this.resizeObserver!.observe(el.nativeElement));
    });
    const bind = (key: ChartKey, dim: Dim | (() => Dim), nameOf: (p: any) => string = p => p.name) =>
      this.charts[key].on('click', (p: any) => {
        const name = nameOf(p);
        if (p.componentType === 'series' && name) this.zone.run(() => this.toggleFilter(typeof dim === 'function' ? dim() : dim, name));
      });
    bind('category', 'category');
    bind('status', 'billStatus');
    bind('agencyCategory', 'category', p => p.seriesName);
    bind('budget', () => this.budgetBy);
    // Treemap: only leaves (sub-activities) filter; parents zoom natively.
    this.charts.subActivity.on('click', (p: any) => {
      if (p.data && !p.data.children) this.zone.run(() => this.toggleFilter('subActivityName', p.name));
    });
    this.charts.gauge.on('click', () => {
      const next = this.nextFy();
      if (next !== null) this.zone.run(() => this.setFy(next));
    });
    onAxisClick(this.charts.trend, i => this.zone.run(() => this.toggleMonth(this.trendMonths[i] ?? null)));
    this.viewReady = true;
    this.renderCharts();
  }

  ngOnDestroy(): void {
    this.resizeObserver?.disconnect();
    Object.values(this.charts).forEach(c => c.dispose());
  }

  // ---------- data ----------

  private load(): void {
    let url = `${APIS.dashboard.nonTraining}?agencyId=${this.isAgencyUser ? (this.agencyId ?? -1) : -1}`;
    if (this.dateFrom) url += `&fromDate=${this.dateFrom}`;
    if (this.dateTo) url += `&toDate=${this.dateTo}`;
    this.loading = true;
    this.commonService.getDataByUrl(url).subscribe({
      next: (res: any) => {
        this.loading = false;
        this.rows = (res?.data?.rows || []).map(normaliseNonTrainingRow);
        this.budgets = (res?.data?.budgets || []).map(normaliseBudgetRow);
        const years = new Set<number>();
        this.budgets.forEach(b => { if (b.fy) years.add(b.fy); });
        this.rows.forEach(r => { if (r.fy) years.add(r.fy); });
        this.fys = Array.from(years).sort();
        // Default to the current financial year when it has data, else the latest.
        const now = new Date();
        const currentFy = now.getMonth() >= 3 ? now.getFullYear() : now.getFullYear() - 1;
        if (this.fy === null || !this.fys.includes(this.fy)) {
          this.fy = this.fys.includes(currentFy) ? currentFy : (this.fys[this.fys.length - 1] ?? null);
        }
        this.applyFilters();
      },
      error: (err: any) => {
        this.loading = false;
        this.toastr.error(err?.error?.message || err?.message || 'Unable to load non-training expenditure.', 'Non-training expenditure');
      }
    });
  }

  // ---------- filters ----------

  setFilter(dim: Dim, value: string | null): void {
    this.filters[dim] = value || null;
    if (dim === 'activityName') this.filters.subActivityName = null;
    this.applyFilters();
  }

  toggleFilter(dim: Dim, value: string): void {
    this.setFilter(dim, this.filters[dim] === value ? null : value);
  }

  toggleMonth(month: string | null): void {
    this.selectedMonth = !month || this.selectedMonth === month ? null : month;
    this.applyFilters();
  }

  clearFilters(): void {
    this.dims.forEach(d => this.filters[d] = null);
    this.selectedMonth = null;
    this.applyFilters();
  }

  /** The financial year after the current one (wrapping), or null when there is only one. */
  private nextFy(): number | null {
    if (this.fys.length < 2 || this.fy === null) return null;
    return this.fys[(this.fys.indexOf(this.fy) + 1) % this.fys.length];
  }

  setFy(fy: number): void {
    this.fy = fy;
    this.computeUtilisation();
    this.renderBudget();
    this.renderGauge();
  }

  get activeFilters(): { dim: Dim; value: string }[] {
    return this.dims.filter(d => this.filters[d]).map(d => ({ dim: d, value: this.filters[d] as string }));
  }

  private matches(r: DashboardNonTrainingRow, except?: Dim | 'month'): boolean {
    return (except === 'month' || !this.selectedMonth || r.month === this.selectedMonth)
      && this.dims.every(d => d === except || !this.filters[d] || r[d] === this.filters[d]);
  }

  /** Budgets only carry agency/activity/sub-activity, so only those filters apply to them. */
  private budgetMatches(b: DashboardBudgetRow, except?: Dim): boolean {
    return (['agencyName', 'activityName', 'subActivityName'] as Dim[])
      .every(d => d === except || !this.filters[d] || (b as any)[d] === this.filters[d]);
  }

  private applyFilters(): void {
    // A month picked before the date range changed may no longer exist.
    if (this.selectedMonth && !this.rows.some(r => r.month === this.selectedMonth)) this.selectedMonth = null;
    this.filtered = this.rows.filter(r => this.matches(r));
    this.dims.forEach(d => {
      const values = new Set(this.rows.filter(r => this.matches(r, d)).map(r => r[d] as string));
      this.options[d] = Array.from(values).sort((a, b) => a.localeCompare(b));
    });
    const sum = (pred: (r: DashboardNonTrainingRow) => boolean) => this.filtered.filter(pred).reduce((a, r) => a + r.amount, 0);
    this.kpis = {
      total: sum(() => true),
      bills: sum(r => r.category === 'Expenditure bills'),
      salaries: sum(r => r.category === 'Resource salaries'),
      travel: sum(r => r.category === 'Travel & transport'),
      consumables: sum(r => r.category === 'Consumables'),
      entries: this.filtered.reduce((a, r) => a + r.entries, 0)
    };
    this.budgetBy = this.isAgencyUser || this.filters.agencyName ? 'activityName' : 'agencyName';
    this.computeUtilisation();
    this.buildMatrix();
    this.renderCharts();
  }

  private computeUtilisation(): void {
    const budget = this.budgets.filter(b => b.fy === this.fy && this.budgetMatches(b)).reduce((a, b) => a + b.budget, 0);
    const spend = this.rows.filter(r => r.fy === this.fy && this.matches(r, 'month')).reduce((a, r) => a + r.amount, 0);
    this.utilisation = { budget, spend, pct: budget ? (spend / budget) * 100 : 0 };
  }

  share(part: number, whole: number): number {
    return whole ? Math.min(100, (part / whole) * 100) : 0;
  }

  // ---------- table ----------

  private buildMatrix(): void {
    const map = new Map<string, MatrixRow>();
    this.filtered.forEach(r => {
      const key = `${r.agencyName}|${r.activityName}|${r.subActivityName}`;
      const m = map.get(key) || {
        agencyName: r.agencyName as string, activityName: r.activityName as string, subActivityName: r.subActivityName as string,
        bills: 0, salaries: 0, travel: 0, consumables: 0, amount: 0, entries: 0
      };
      if (r.category === 'Expenditure bills') m.bills += r.amount;
      else if (r.category === 'Resource salaries') m.salaries += r.amount;
      else if (r.category === 'Travel & transport') m.travel += r.amount;
      else if (r.category === 'Consumables') m.consumables += r.amount;
      m.amount += r.amount;
      m.entries += r.entries;
      map.set(key, m);
    });
    this.matrix = Array.from(map.values());
    this.refreshTable();
  }

  refreshTable(): void {
    const q = this.tableSearch.trim().toLowerCase();
    const rows = q
      ? this.matrix.filter(m => `${m.agencyName} ${m.activityName} ${m.subActivityName}`.toLowerCase().includes(q))
      : [...this.matrix];
    const dir = this.sortDir === 'asc' ? 1 : -1;
    rows.sort((a, b) => {
      const av = a[this.sortKey], bv = b[this.sortKey];
      return (typeof av === 'number' && typeof bv === 'number' ? av - bv : String(av).localeCompare(String(bv))) * dir;
    });
    this.visibleMatrix = rows;
    this.pageCount = Math.max(1, Math.ceil(rows.length / this.pageSize));
    this.page = Math.min(this.page, this.pageCount - 1);
    this.pagedMatrix = rows.slice(this.page * this.pageSize, (this.page + 1) * this.pageSize);
  }

  onSearchChange(): void {
    this.page = 0;
    this.refreshTable();
  }

  sortBy(key: keyof MatrixRow): void {
    if (this.sortKey === key) {
      this.sortDir = this.sortDir === 'asc' ? 'desc' : 'asc';
    } else {
      this.sortKey = key;
      this.sortDir = ['agencyName', 'activityName', 'subActivityName'].includes(key) ? 'asc' : 'desc';
    }
    this.page = 0;
    this.refreshTable();
  }

  sortIcon(key: keyof MatrixRow): string {
    return this.sortKey === key ? (this.sortDir === 'asc' ? 'fa-sort-up' : 'fa-sort-down') : 'fa-sort';
  }

  goToPage(p: number): void {
    this.page = p;
    this.refreshTable();
  }

  get maxMatrixAmount(): number {
    return this.visibleMatrix.reduce((m, r) => Math.max(m, r.amount), 0);
  }

  exportTable(): void {
    if (!this.visibleMatrix.length) {
      this.toastr.info('No rows to export.');
      return;
    }
    const round = (v: number) => Math.round(v * 100) / 100;
    const header = ['S.No', 'Agency', 'Activity', 'Sub Activity', 'Expenditure Bills (INR)', 'Resource Salaries (INR)',
      'Travel & Transport (INR)', 'Consumables (INR)', 'Total (INR)', 'Entries'];
    const body = this.visibleMatrix.map((m, i) => [i + 1, m.agencyName, m.activityName, m.subActivityName, round(m.bills),
      round(m.salaries), round(m.travel), round(m.consumables), round(m.amount), m.entries]);
    const dims = this.isAgencyUser ? this.dims.filter(d => d !== 'agencyName') : this.dims;
    const params = exportParams(this.dateFrom, this.dateTo, dims, this.filters, this.filterLabels, this.tableSearch);
    if (this.selectedMonth) params.push(['Month', monthLabel(this.selectedMonth)]);
    writeExport('Non_Training_Expenditure_Summary.xlsx', 'Non-Training Expenditure', 'Dashboard - Non-Training Expenditure Summary', params, header, body);
  }

  // ---------- charts ----------

  private renderCharts(): void {
    if (!this.viewReady) return;
    this.renderAgencyCategory();
    this.renderCategory();
    this.renderBudget();
    this.renderGauge();
    this.renderSubActivity();
    this.renderTrend();
    this.renderStatus();
  }

  private rowsFor(dim: Dim): DashboardNonTrainingRow[] {
    return this.rows.filter(r => this.matches(r, dim));
  }

  private totalsBy(rows: DashboardNonTrainingRow[], dim: Dim): [string, number][] {
    const map = new Map<string, number>();
    rows.forEach(r => map.set(r[dim] as string, (map.get(r[dim] as string) || 0) + r.amount));
    return Array.from(map.entries()).sort((a, b) => b[1] - a[1]);
  }

  private renderAgencyCategory(): void {
    // Agencies (or activities, for one agency) stacked by spend category; the category filter is ignored here.
    const by: Dim = this.budgetBy;
    const rows = this.rowsFor('category');
    const groups = this.totalsBy(rows, by).map(r => r[0]).reverse(); // largest on top
    const cats = NON_TRAINING_CATEGORIES.filter(c => rows.some(r => r.category === c));
    const cell = new Map<string, number>();
    rows.forEach(r => {
      const k = `${r[by]}|${r.category}`;
      cell.set(k, (cell.get(k) || 0) + r.amount);
    });
    const selected = this.filters.category;

    this.charts.agencyCategory.setOption({
      animationDuration: 900,
      legend: {
        top: 0,
        left: 0,
        icon: 'roundRect',
        itemWidth: 12,
        itemHeight: 8,
        textStyle: { color: INK.secondary, fontSize: 11 }
      },
      grid: { left: 8, right: 24, top: 36, bottom: 4, containLabel: true },
      tooltip: hudTooltip({
        trigger: 'axis',
        axisPointer: { type: 'shadow', shadowStyle: { color: 'rgba(34,211,238,0.06)' } },
        formatter: (ps: any[]) => {
          const total = ps.reduce((a, p) => a + (p.value || 0), 0);
          return tooltipTitle(ps[0].name)
            + ps.filter(p => p.value).map(p => tooltipLine(p.seriesName, `${compactInr(p.value)} · ${this.share(p.value, total).toFixed(1)}%`, false)).join('')
            + tooltipLine('Total', formatInr(total), true)
            + tooltipHint('Click a segment to filter by its category');
        }
      }),
      xAxis: {
        type: 'value',
        axisLabel: { color: INK.muted, fontSize: 11, formatter: (v: number) => compactInr(v) },
        splitLine: { lineStyle: { color: INK.grid, type: 'dashed' } }
      },
      yAxis: {
        type: 'category',
        data: groups,
        axisTick: { show: false },
        axisLine: { show: false },
        axisLabel: { color: INK.secondary, fontSize: 12, width: 130, overflow: 'truncate' }
      },
      dataZoom: groups.length > 12
        ? [{ type: 'inside', yAxisIndex: 0, startValue: groups.length - 12, endValue: groups.length - 1, zoomOnMouseWheel: false, moveOnMouseWheel: true }]
        : [],
      series: cats.map((c, i) => ({
        name: c,
        type: 'bar',
        stack: 'category',
        barWidth: 14,
        cursor: 'pointer',
        itemStyle: {
          color: CATEGORY_COLORS[c],
          borderColor: '#0d162d',
          borderWidth: 1,
          borderRadius: i === cats.length - 1 ? [0, 6, 6, 0] : 0,
          opacity: selected && selected !== c ? 0.25 : 1
        },
        emphasis: { focus: 'series' },
        data: groups.map(g => cell.get(`${g}|${c}`) || 0)
      }))
    }, true);
  }

  private renderCategory(): void {
    const selected = this.filters.category;
    const rows = this.totalsBy(this.rowsFor('category'), 'category');
    const total = rows.reduce((a, r) => a + r[1], 0);
    this.charts.category.setOption({
      animationDuration: 900,
      tooltip: hudTooltip({
        trigger: 'item',
        formatter: (p: any) => tooltipTitle(p.name) + tooltipLine('Amount', formatInr(p.value), true)
          + tooltipLine('Share', `${p.percent}%`, false) + tooltipHint(selected === p.name ? 'Click to clear filter' : 'Click to filter')
      }),
      legend: {
        bottom: 0,
        icon: 'circle',
        itemWidth: 10,
        itemHeight: 10,
        textStyle: { color: INK.secondary, fontSize: 11 },
        formatter: (name: string) => `${name} ${this.share(rows.find(r => r[0] === name)?.[1] || 0, total).toFixed(0)}%`
      },
      graphic: [{
        type: 'text', left: 'center', top: '40%', silent: true,
        style: {
          text: `${compactInr(total)}\ntotal`, align: 'center', verticalAlign: 'middle', fill: '#ffffff', fontSize: 16, fontWeight: 700,
          lineHeight: 20, textShadowColor: 'rgba(34,211,238,0.8)', textShadowBlur: 12
        }
      }],
      series: [{
        type: 'pie',
        radius: ['50%', '72%'],
        center: ['50%', '42%'],
        padAngle: 2,
        cursor: 'pointer',
        label: { show: false },
        itemStyle: { borderRadius: 6, borderColor: '#0d162d', borderWidth: 2 },
        emphasis: { scale: true, scaleSize: 7 },
        data: rows.map(([name, value]) => {
          const c = CATEGORY_COLORS[name] || OTHER_GRAY;
          return { name, value, itemStyle: { color: c, shadowBlur: 12, shadowColor: c, opacity: selected && selected !== name ? 0.3 : 1 } };
        })
      }]
    }, true);
  }

  private renderBudget(): void {
    // Bullet bars: the faint track is the FY budget, the neon bar is spend in that FY.
    const by = this.budgetBy;
    const spend = new Map<string, number>();
    this.rowsFor(by).filter(r => r.fy === this.fy).forEach(r => spend.set(r[by] as string, (spend.get(r[by] as string) || 0) + r.amount));
    const budget = new Map<string, number>();
    this.budgets.filter(b => b.fy === this.fy && this.budgetMatches(b, by))
      .forEach(b => budget.set((b as any)[by], (budget.get((b as any)[by]) || 0) + b.budget));
    const names = Array.from(new Set([...spend.keys(), ...budget.keys()]))
      .sort((a, b) => Math.max(budget.get(b) || 0, spend.get(b) || 0) - Math.max(budget.get(a) || 0, spend.get(a) || 0))
      .reverse();
    const selected = this.filters[by];
    const pct = (n: string) => (budget.get(n) ? ((spend.get(n) || 0) / budget.get(n)!) * 100 : null);

    this.charts.budget.setOption({
      animationDuration: 900,
      legend: {
        top: 0,
        left: 0,
        icon: 'roundRect',
        itemWidth: 12,
        itemHeight: 8,
        textStyle: { color: INK.secondary, fontSize: 11 },
        data: ['Budget', 'Spend']
      },
      grid: { left: 8, right: 70, top: 32, bottom: 4, containLabel: true },
      tooltip: hudTooltip({
        trigger: 'axis',
        axisPointer: { type: 'shadow', shadowStyle: { color: 'rgba(34,211,238,0.06)' } },
        formatter: (ps: any[]) => {
          const n = ps[0].name;
          const p = pct(n);
          return tooltipTitle(`${n} · ${this.fy ? fyLabel(this.fy) : ''}`)
            + tooltipLine('Budget', formatInr(budget.get(n) || 0), false)
            + tooltipLine('Spend', formatInr(spend.get(n) || 0), true)
            + tooltipLine('Utilisation', p === null ? 'No budget set' : `${p.toFixed(1)}%`, false)
            + tooltipHint(selected === n ? 'Click to clear filter' : 'Click to filter');
        }
      }),
      xAxis: {
        type: 'value',
        axisLabel: { color: INK.muted, fontSize: 11, formatter: (v: number) => compactInr(v) },
        splitLine: { lineStyle: { color: INK.grid, type: 'dashed' } }
      },
      yAxis: {
        type: 'category',
        data: names,
        axisTick: { show: false },
        axisLine: { show: false },
        axisLabel: { color: INK.secondary, fontSize: 12, width: 130, overflow: 'truncate' }
      },
      dataZoom: names.length > 10
        ? [{ type: 'inside', yAxisIndex: 0, startValue: names.length - 10, endValue: names.length - 1, zoomOnMouseWheel: false, moveOnMouseWheel: true }]
        : [],
      series: [
        {
          name: 'Budget',
          type: 'bar',
          barWidth: 18,
          cursor: 'pointer',
          itemStyle: { color: 'rgba(148,163,184,0.16)', borderColor: 'rgba(148,163,184,0.35)', borderWidth: 1, borderRadius: 6 },
          data: names.map(n => ({ value: budget.get(n) || 0, itemStyle: { opacity: selected && selected !== n ? 0.3 : 1 } }))
        },
        {
          name: 'Spend',
          type: 'bar',
          barWidth: 8,
          barGap: '-72%',
          cursor: 'pointer',
          data: names.map(n => ({
            value: spend.get(n) || 0,
            itemStyle: {
              // Over budget turns critical red; otherwise the emerald gradient.
              color: (pct(n) ?? 0) > 100 ? '#d03b3b' : gradient(NEON.emerald),
              borderRadius: 4,
              shadowBlur: 10,
              shadowColor: (pct(n) ?? 0) > 100 ? '#d03b3b' : NEON.emerald[0],
              opacity: selected && selected !== n ? 0.3 : 1
            }
          })),
          label: {
            show: true,
            position: 'right',
            distance: 30,
            color: INK.primary,
            fontSize: 11,
            fontWeight: 600,
            formatter: (p: any) => {
              const v = pct(names[p.dataIndex]);
              return v === null ? '—' : `${v.toFixed(0)}%`;
            }
          }
        }
      ]
    }, true);
  }

  private renderGauge(): void {
    const v = Math.round(this.utilisation.pct * 10) / 10;
    const over = v > 100;
    const stops = over ? ['#f87171', '#d03b3b'] : NEON.emerald;
    const next = this.nextFy();
    this.charts.gauge.setOption({
      tooltip: hudTooltip({
        trigger: 'item',
        formatter: () => tooltipTitle(`Budget utilisation · ${this.fy ? fyLabel(this.fy) : ''}`)
          + tooltipLine('Budget', formatInr(this.utilisation.budget), false)
          + tooltipLine('Spent', formatInr(this.utilisation.spend), false)
          + tooltipLine('Utilised', `${v}%`, true)
          + (next !== null ? tooltipHint(`Click to switch to ${fyLabel(next)}`) : '')
      }),
      series: [{
        cursor: next !== null ? 'pointer' : 'default',
        type: 'gauge',
        startAngle: 210,
        endAngle: -30,
        min: 0,
        max: Math.max(100, Math.ceil(v / 25) * 25),
        radius: '92%',
        center: ['50%', '58%'],
        progress: {
          show: true,
          width: 16,
          roundCap: true,
          itemStyle: {
            color: new echarts.graphic.LinearGradient(0, 0, 1, 0, [{ offset: 0, color: stops[1] }, { offset: 1, color: stops[0] }]),
            shadowBlur: 18,
            shadowColor: stops[0]
          }
        },
        axisLine: { roundCap: true, lineStyle: { width: 16, color: [[1, 'rgba(148,163,184,0.12)']] } },
        pointer: { show: false },
        axisTick: { distance: -28, length: 4, lineStyle: { color: 'rgba(148,163,184,0.35)' } },
        splitLine: { distance: -32, length: 8, lineStyle: { color: 'rgba(148,163,184,0.5)', width: 2 } },
        axisLabel: { distance: -14, color: INK.muted, fontSize: 10, formatter: (x: number) => `${x}%` },
        anchor: { show: false },
        title: { offsetCenter: [0, '32%'], color: INK.secondary, fontSize: 12 },
        detail: {
          valueAnimation: true,
          offsetCenter: [0, '0%'],
          fontSize: 34,
          fontWeight: 700,
          color: '#ffffff',
          formatter: '{value}%',
          textShadowColor: stops[0],
          textShadowBlur: 16
        },
        data: [{ value: v, name: this.utilisation.budget ? 'of budget spent' : 'no budget set' }]
      }]
    }, true);
  }

  private renderSubActivity(): void {
    // Activity -> sub-activity treemap sized by spend; brighter = more spend.
    const rows = this.rowsFor('subActivityName');
    const tree = new Map<string, Map<string, number>>();
    rows.forEach(r => {
      const a = tree.get(r.activityName as string) || new Map<string, number>();
      a.set(r.subActivityName as string, (a.get(r.subActivityName as string) || 0) + r.amount);
      tree.set(r.activityName as string, a);
    });
    const selected = this.filters.subActivityName;
    const data = Array.from(tree.entries()).map(([activity, subs]) => ({
      name: activity,
      children: Array.from(subs.entries()).filter(([, v]) => v > 0).map(([name, value]) => ({
        name, value, itemStyle: { opacity: selected && selected !== name ? 0.3 : 1 }
      }))
    })).filter(a => a.children.length);

    this.charts.subActivity.setOption({
      tooltip: hudTooltip({
        formatter: (p: any) => tooltipTitle(p.treePathInfo.slice(1).map((t: any) => t.name).join(' › '))
          + tooltipLine('Spend', formatInr(p.value), true)
          + (p.data && !p.data.children ? tooltipHint(selected === p.name ? 'Click to clear filter' : 'Click to filter by this sub-activity') : tooltipHint('Click to zoom in'))
      }),
      series: [{
        type: 'treemap',
        left: 0, right: 0, top: 0, bottom: 28,
        roam: false,
        nodeClick: 'zoomToNode',
        leafDepth: 2,
        breadcrumb: {
          show: true,
          bottom: 0,
          height: 20,
          itemStyle: { color: 'rgba(15,23,42,0.85)', borderColor: 'rgba(34,211,238,0.35)', textStyle: { color: INK.secondary } },
          emphasis: { itemStyle: { color: 'rgba(8,145,178,0.4)' } }
        },
        upperLabel: { show: true, height: 22, color: '#e0faff', fontSize: 11, fontWeight: 600 },
        label: {
          show: true,
          formatter: (p: any) => `{n|${p.name}}\n{v|${compactInr(p.value)}}`,
          rich: {
            n: { color: '#ffffff', fontSize: 11, fontWeight: 600, lineHeight: 15 },
            v: { color: 'rgba(255,255,255,0.75)', fontSize: 11, lineHeight: 14 }
          }
        },
        levels: [
          { itemStyle: { borderColor: '#060b18', borderWidth: 3, gapWidth: 3 } },
          {
            colorMappingBy: 'value',
            color: ['#2e1065', '#5b21b6', '#7c3aed', '#a78bfa'],
            itemStyle: { borderColor: 'rgba(167,139,250,0.35)', borderWidth: 2, gapWidth: 2, borderRadius: 6 }
          }
        ],
        data
      }]
    }, true);
  }

  private renderTrend(): void {
    // Monthly spend stacked by category (same scale, so one axis is honest).
    // Every filter except the picked month, so the whole timeline stays visible.
    const rows = this.rows.filter(r => this.matches(r, 'month'));
    const months = TREND_MONTHS;
    this.trendMonths = months;
    const cats = NON_TRAINING_CATEGORIES.filter(c => rows.some(r => r.category === c));
    const cell = new Map<string, number>();
    rows.forEach(r => {
      if (!r.month) return;
      const k = `${r.month}|${r.category}`;
      cell.set(k, (cell.get(k) || 0) + r.amount);
    });
    this.charts.trend.setOption({
      animationDuration: 1100,
      legend: { top: 0, left: 0, icon: 'roundRect', itemWidth: 12, itemHeight: 8, textStyle: { color: INK.secondary, fontSize: 11 } },
      grid: { left: 8, right: 20, top: 32, bottom: months.length > 12 ? 48 : 8, containLabel: true },
      tooltip: hudTooltip({
        trigger: 'axis',
        axisPointer: { type: 'line', lineStyle: { color: NEON.cyan[0], type: 'dashed', opacity: 0.6 } },
        formatter: (ps: any[]) => {
          const total = ps.reduce((a, p) => a + (p.value || 0), 0);
          return tooltipTitle(monthLabel(months[ps[0].dataIndex]))
            + ps.filter(p => p.value).map(p => tooltipLine(p.seriesName, compactInr(p.value), false)).join('')
            + tooltipLine('Total', formatInr(total), true)
            + tooltipHint(this.selectedMonth === months[ps[0].dataIndex] ? 'Click to clear the month filter' : 'Click to filter to this month');
        }
      }),
      xAxis: {
        type: 'category',
        boundaryGap: false,
        data: months,
        axisTick: { show: false },
        axisLine: { lineStyle: { color: INK.axis } },
        axisLabel: { color: INK.muted, fontSize: 11, formatter: (m: string) => monthLabel(m) }
      },
      yAxis: {
        type: 'value',
        axisLabel: { color: INK.muted, fontSize: 11, formatter: (v: number) => compactInr(v) },
        splitLine: { lineStyle: { color: INK.grid, type: 'dashed' } }
      },
      dataZoom: months.length > 12
        ? [
          { type: 'inside', startValue: 0, endValue: months.length - 1 },
          {
            type: 'slider', height: 18, bottom: 8, startValue: 0, endValue: months.length - 1, showDetail: false,
            borderColor: 'rgba(148,163,184,0.15)', backgroundColor: 'rgba(15,23,42,0.6)', fillerColor: 'rgba(34,211,238,0.12)',
            handleStyle: { color: NEON.cyan[0], borderColor: NEON.cyan[0] }, moveHandleStyle: { color: NEON.cyan[0] }
          }
        ]
        : [],
      series: cats.map((c, ci) => ({
        name: c,
        type: 'line',
        stack: 'spend',
        markLine: ci === cats.length - 1 ? selectedLine(this.selectedMonth, NEON.cyan[0], this.selectedMonth ? monthLabel(this.selectedMonth) : '') : undefined,
        smooth: 0.3,
        showSymbol: false,
        lineStyle: { width: 2, color: CATEGORY_COLORS[c] },
        itemStyle: { color: CATEGORY_COLORS[c] },
        areaStyle: {
          color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
            { offset: 0, color: alpha(CATEGORY_COLORS[c], 0.55) },
            { offset: 1, color: alpha(CATEGORY_COLORS[c], 0.12) }
          ])
        },
        emphasis: { focus: 'series' },
        data: months.map(m => cell.get(`${m}|${c}`) || 0)
      }))
    }, true);
  }

  private renderStatus(): void {
    const selected = this.filters.billStatus;
    const rows = this.totalsBy(this.rowsFor('billStatus'), 'billStatus');
    const amount = (s: string) => rows.find(r => r[0] === s)?.[1] || 0;
    const present = BILL_STATUSES.filter(s => amount(s) > 0);
    const total = present.reduce((a, s) => a + amount(s), 0);
    this.charts.status.setOption({
      animationDuration: 900,
      tooltip: hudTooltip({
        trigger: 'item',
        formatter: (p: any) => tooltipTitle(p.name) + tooltipLine('Amount', formatInr(p.value), true)
          + tooltipLine('Share', `${p.percent}%`, false) + tooltipHint(selected === p.name ? 'Click to clear filter' : 'Click to filter')
      }),
      legend: {
        bottom: 0,
        icon: 'circle',
        itemWidth: 10,
        itemHeight: 10,
        textStyle: { color: INK.secondary, fontSize: 11 },
        formatter: (name: string) => `${name} ${this.share(amount(name), total).toFixed(0)}%`
      },
      graphic: [{
        type: 'text', left: 'center', top: '40%', silent: true,
        style: {
          text: `${this.share(amount('Approved'), total).toFixed(0)}%\napproved`, align: 'center', verticalAlign: 'middle',
          fill: '#ffffff', fontSize: 16, fontWeight: 700, lineHeight: 20, textShadowColor: 'rgba(12,163,12,0.8)', textShadowBlur: 12
        }
      }],
      series: [{
        type: 'pie',
        radius: ['50%', '72%'],
        center: ['50%', '42%'],
        padAngle: 2,
        cursor: 'pointer',
        label: { show: false },
        itemStyle: { borderRadius: 6, borderColor: '#0d162d', borderWidth: 2 },
        emphasis: { scale: true, scaleSize: 7 },
        data: present.map(s => ({
          name: s, value: amount(s),
          itemStyle: { color: BILL_STATUS_COLORS[s], shadowBlur: 12, shadowColor: BILL_STATUS_COLORS[s], opacity: selected && selected !== s ? 0.3 : 1 }
        }))
      }]
    }, true);
  }
}
