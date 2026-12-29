import { AfterViewInit, Component, ElementRef, Input, NgZone, OnChanges, OnDestroy, SimpleChanges, ViewChild } from '@angular/core';
import { exportParams, writeExport } from '../export.utils';
import { CommonServiceService } from '@app/_services/common-service.service';
import { APIS } from '@app/constants/constants';
import { ToastrService } from 'ngx-toastr';
import { BILL_STATUSES, DashboardExpenditureRow, normaliseExpenditureRow, UNKNOWN } from '../dashboard.models';
import {
  alpha, BILL_STATUS_COLORS, compactInr, echarts, formatCount, formatInr, gradient, hudTooltip, INK, monthLabel, NEON, OTHER_GRAY, SERIES,
  onAxisClick, selectedLine, tooltipHint, tooltipLine, tooltipTitle, TREND_MONTHS
} from '../hud-chart.utils';

type Dim = 'agencyName' | 'activityName' | 'expenseHead' | 'source' | 'expenditureType' | 'billStatus' | 'paymentMode';
type ChartKey = 'agencyHead' | 'source' | 'head' | 'agency' | 'status' | 'trend';

interface MatrixRow {
  agencyName: string;
  expenseHead: string;
  programBills: number;
  bulk: number;
  amount: number;
  bills: number;
  approved: number;
}

const OTHER = 'Other heads';
const MAX_HEADS = 7; // one categorical slot each in the stacked chart; the rest fold into "Other heads"

const STATUS_COLORS = BILL_STATUS_COLORS;
const SOURCE_COLORS: Record<string, string> = { 'Program bill': NEON.emerald[0], 'Bulk allocation': NEON.cyan[0] };

@Component({
  selector: 'app-expenditure-summary',
  templateUrl: './expenditure-summary.component.html',
  styleUrls: ['../dashboard-copy.component.css', './expenditure-summary.component.css']
})
export class ExpenditureSummaryComponent implements OnChanges, AfterViewInit, OnDestroy {

  @Input() dateFrom = '';
  @Input() dateTo = '';
  @Input() isAgencyUser = false;
  @Input() agencyId: number | null = null;

  @ViewChild('agencyHeadChart') agencyHeadEl!: ElementRef<HTMLDivElement>;
  @ViewChild('sourceChart') sourceEl!: ElementRef<HTMLDivElement>;
  @ViewChild('headChart') headEl!: ElementRef<HTMLDivElement>;
  @ViewChild('agencyChart') agencyEl!: ElementRef<HTMLDivElement>;
  @ViewChild('statusChart') statusEl!: ElementRef<HTMLDivElement>;
  @ViewChild('trendChart') trendEl!: ElementRef<HTMLDivElement>;

  loading = false;
  rows: DashboardExpenditureRow[] = [];

  filters: Record<Dim, string | null> = {
    agencyName: null, activityName: null, expenseHead: null, source: null, expenditureType: null, billStatus: null, paymentMode: null
  };
  filterLabels: Record<Dim, string> = {
    agencyName: 'Agency', activityName: 'Activity', expenseHead: 'Head of expense', source: 'Source',
    expenditureType: 'Type', billStatus: 'Bill status', paymentMode: 'Payment mode'
  };
  dims: Dim[] = ['agencyName', 'activityName', 'expenseHead', 'source', 'expenditureType', 'billStatus', 'paymentMode'];
  options: Record<Dim, string[]> = {
    agencyName: [], activityName: [], expenseHead: [], source: [], expenditureType: [], billStatus: [], paymentMode: []
  };

  kpis = { total: 0, programBills: 0, bulk: 0, approved: 0, flagged: 0, bills: 0, pre: 0, post: 0 };

  // Agency x head table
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
  readonly statusColors = STATUS_COLORS;
  readonly billStatuses = BILL_STATUSES;

  private filtered: DashboardExpenditureRow[] = [];
  private headColors = new Map<string, string>();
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
      agencyHead: this.agencyHeadEl, source: this.sourceEl, head: this.headEl,
      agency: this.agencyEl, status: this.statusEl, trend: this.trendEl
    };
    this.zone.runOutsideAngular(() => {
      (Object.keys(els) as ChartKey[]).forEach(k => this.charts[k] = echarts.init(els[k].nativeElement, undefined, { renderer: 'canvas' }));
      this.resizeObserver = new ResizeObserver(() => Object.values(this.charts).forEach(c => c.resize()));
      Object.values(els).forEach(el => this.resizeObserver!.observe(el.nativeElement));
    });
    const bind = (key: ChartKey, dim: Dim, nameOf: (p: any) => string = p => p.name) =>
      this.charts[key].on('click', (p: any) => {
        const name = nameOf(p);
        if (p.componentType === 'series' && name && name !== OTHER) this.zone.run(() => this.toggleFilter(dim, name));
      });
    bind('head', 'expenseHead');
    bind('source', 'source');
    bind('status', 'billStatus');
    bind('agencyHead', 'expenseHead', p => p.seriesName);
    if (!this.isAgencyUser) bind('agency', 'agencyName');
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
    let url = `${APIS.dashboard.expenditure}?agencyId=${this.isAgencyUser ? (this.agencyId ?? -1) : -1}`;
    if (this.dateFrom) url += `&fromDate=${this.dateFrom}`;
    if (this.dateTo) url += `&toDate=${this.dateTo}`;
    this.loading = true;
    this.commonService.getDataByUrl(url).subscribe({
      next: (res: any) => {
        this.loading = false;
        this.rows = (res?.data?.rows || []).map(normaliseExpenditureRow);
        this.assignHeadColors();
        this.applyFilters();
      },
      error: (err: any) => {
        this.loading = false;
        this.toastr.error(err?.error?.message || err?.message || 'Unable to load expenditure.', 'Expenditure summary');
      }
    });
  }

  // ---------- filters ----------

  setFilter(dim: Dim, value: string | null): void {
    this.filters[dim] = value || null;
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

  get activeFilters(): { dim: Dim; value: string }[] {
    return this.dims.filter(d => this.filters[d]).map(d => ({ dim: d, value: this.filters[d] as string }));
  }

  private matches(r: DashboardExpenditureRow, except?: Dim | 'month'): boolean {
    return (except === 'month' || !this.selectedMonth || r.month === this.selectedMonth)
      && this.dims.every(d => d === except || !this.filters[d] || r[d] === this.filters[d]);
  }

  private applyFilters(): void {
    // A month picked before the date range changed may no longer exist.
    if (this.selectedMonth && !this.rows.some(r => r.month === this.selectedMonth)) this.selectedMonth = null;
    this.filtered = this.rows.filter(r => this.matches(r));
    this.dims.forEach(d => {
      const values = new Set(this.rows.filter(r => this.matches(r, d)).map(r => r[d] as string));
      this.options[d] = Array.from(values).sort((a, b) => a.localeCompare(b));
    });
    const sum = (pred: (r: DashboardExpenditureRow) => boolean) => this.filtered.filter(pred).reduce((a, r) => a + r.amount, 0);
    this.kpis = {
      total: sum(() => true),
      programBills: sum(r => r.source === 'Program bill'),
      bulk: sum(r => r.source === 'Bulk allocation'),
      approved: sum(r => r.billStatus === 'Approved'),
      flagged: sum(r => r.billStatus === 'Need clarification' || r.billStatus === 'Rejected'),
      bills: this.filtered.reduce((a, r) => a + r.bills, 0),
      pre: sum(r => r.expenditureType === 'Pre-program'),
      post: sum(r => r.expenditureType === 'Post-program')
    };
    this.buildMatrix();
    this.renderCharts();
  }

  share(part: number, whole: number): number {
    return whole ? Math.min(100, (part / whole) * 100) : 0;
  }

  // ---------- aggregation ----------

  private rowsFor(dim: Dim): DashboardExpenditureRow[] {
    return this.rows.filter(r => this.matches(r, dim));
  }

  private totalsBy(rows: DashboardExpenditureRow[], dim: Dim): [string, number][] {
    const map = new Map<string, number>();
    rows.forEach(r => map.set(r[dim] as string, (map.get(r[dim] as string) || 0) + r.amount));
    return Array.from(map.entries()).sort((a, b) => b[1] - a[1]);
  }

  private assignHeadColors(): void {
    // Color follows the head of expense, fixed by its rank in the unfiltered data.
    this.headColors.clear();
    this.totalsBy(this.rows, 'expenseHead')
      .filter(([h]) => h !== UNKNOWN)
      .slice(0, MAX_HEADS)
      .forEach(([h], i) => this.headColors.set(h, SERIES[i]));
  }

  private headKey(head: string): string {
    return this.headColors.has(head) ? head : OTHER;
  }

  // ---------- table ----------

  private buildMatrix(): void {
    const map = new Map<string, MatrixRow>();
    this.filtered.forEach(r => {
      const key = `${r.agencyName}|${r.expenseHead}`;
      const m = map.get(key) || {
        agencyName: r.agencyName as string, expenseHead: r.expenseHead as string,
        programBills: 0, bulk: 0, amount: 0, bills: 0, approved: 0
      };
      if (r.source === 'Bulk allocation') m.bulk += r.amount; else m.programBills += r.amount;
      m.amount += r.amount;
      m.bills += r.bills;
      if (r.billStatus === 'Approved') m.approved += r.amount;
      map.set(key, m);
    });
    this.matrix = Array.from(map.values());
    this.refreshTable();
  }

  refreshTable(): void {
    const q = this.tableSearch.trim().toLowerCase();
    const rows = q ? this.matrix.filter(m => `${m.agencyName} ${m.expenseHead}`.toLowerCase().includes(q)) : [...this.matrix];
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
      this.sortDir = key === 'agencyName' || key === 'expenseHead' ? 'asc' : 'desc';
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
    const header = ['S.No', 'Agency', 'Head of Expense', 'Program Bills (INR)', 'Bulk Allocation (INR)', 'Total (INR)', 'Bills', 'Approved (INR)', 'Share of Total %'];
    const body = this.visibleMatrix.map((m, i) => [i + 1, m.agencyName, m.expenseHead, round(m.programBills), round(m.bulk), round(m.amount),
      m.bills, round(m.approved), round(this.share(m.amount, this.kpis.total))]);
    const dims = this.isAgencyUser ? this.dims.filter(d => d !== 'agencyName') : this.dims;
    const params = exportParams(this.dateFrom, this.dateTo, dims, this.filters, this.filterLabels, this.tableSearch);
    if (this.selectedMonth) params.push(['Month', monthLabel(this.selectedMonth)]);
    writeExport('Training_Expenditure_Summary.xlsx', 'Training Expenditure', 'Dashboard - Training Expenditure Summary', params, header, body);
  }

  // ---------- charts ----------

  private renderCharts(): void {
    if (!this.viewReady) return;
    this.renderAgencyHead();
    this.renderSource();
    this.renderHead();
    this.renderAgency();
    this.renderStatus();
    this.renderTrend();
  }

  private renderAgencyHead(): void {
    // Agencies stacked by head of expense; the head filter is ignored here so the stack keeps its context.
    const rows = this.rowsFor('expenseHead');
    const agencies = this.totalsBy(rows, 'agencyName').map(r => r[0]).reverse(); // largest on top
    const heads = [...Array.from(this.headColors.keys()), OTHER]
      .filter(h => rows.some(r => this.headKey(r.expenseHead as string) === h));
    const cell = new Map<string, number>();
    rows.forEach(r => {
      const k = `${r.agencyName}|${this.headKey(r.expenseHead as string)}`;
      cell.set(k, (cell.get(k) || 0) + r.amount);
    });
    const selected = this.filters.expenseHead;

    this.charts.agencyHead.setOption({
      animationDuration: 900,
      legend: {
        type: 'scroll',
        top: 0,
        left: 0,
        right: 0,
        icon: 'roundRect',
        itemWidth: 12,
        itemHeight: 8,
        textStyle: { color: INK.secondary, fontSize: 11 },
        pageTextStyle: { color: INK.muted },
        pageIconColor: NEON.cyan[0],
        pageIconInactiveColor: INK.muted
      },
      grid: { left: 8, right: 24, top: 36, bottom: 4, containLabel: true },
      tooltip: hudTooltip({
        trigger: 'axis',
        axisPointer: { type: 'shadow', shadowStyle: { color: 'rgba(34,211,238,0.06)' } },
        formatter: (ps: any[]) => {
          const total = ps.reduce((a, p) => a + (p.value || 0), 0);
          return tooltipTitle(ps[0].name)
            + ps.filter(p => p.value).sort((a, b) => b.value - a.value)
              .map(p => tooltipLine(p.seriesName, `${compactInr(p.value)} · ${this.share(p.value, total).toFixed(1)}%`, false)).join('')
            + tooltipLine('Total', formatInr(total), true)
            + tooltipHint('Click a segment to filter by its head of expense');
        }
      }),
      xAxis: {
        type: 'value',
        axisLabel: { color: INK.muted, fontSize: 11, formatter: (v: number) => compactInr(v) },
        splitLine: { lineStyle: { color: INK.grid, type: 'dashed' } }
      },
      yAxis: {
        type: 'category',
        data: agencies,
        axisTick: { show: false },
        axisLine: { show: false },
        axisLabel: { color: INK.secondary, fontSize: 12, width: 110, overflow: 'truncate' }
      },
      dataZoom: agencies.length > 12
        ? [{ type: 'inside', yAxisIndex: 0, startValue: agencies.length - 12, endValue: agencies.length - 1, zoomOnMouseWheel: false, moveOnMouseWheel: true }]
        : [],
      series: heads.map((h, i) => ({
        name: h,
        type: 'bar',
        stack: 'heads',
        barWidth: 14,
        cursor: h === OTHER ? 'default' : 'pointer',
        itemStyle: {
          color: h === OTHER ? OTHER_GRAY : this.headColors.get(h),
          borderColor: '#0d162d',
          borderWidth: 1,
          borderRadius: i === heads.length - 1 ? [0, 6, 6, 0] : 0,
          opacity: selected && selected !== h ? 0.25 : 1
        },
        emphasis: { focus: 'series' },
        data: agencies.map(a => cell.get(`${a}|${h}`) || 0)
      }))
    }, true);
  }

  private renderSource(): void {
    const selected = this.filters.source;
    const rows = this.totalsBy(this.rowsFor('source'), 'source');
    const total = rows.reduce((a, r) => a + r[1], 0);
    this.charts.source.setOption({
      animationDuration: 900,
      tooltip: hudTooltip({
        trigger: 'item',
        formatter: (p: any) => tooltipTitle(p.name)
          + tooltipLine('Amount', formatInr(p.value), true)
          + tooltipLine('Share', `${p.percent}%`, false)
          + tooltipHint(selected === p.name ? 'Click to clear filter' : 'Click to filter')
      }),
      series: [{
        type: 'pie',
        radius: ['62%', '84%'],
        center: ['50%', '50%'],
        padAngle: 3,
        cursor: 'pointer',
        label: { show: false },
        itemStyle: { borderRadius: 8 },
        emphasis: { scale: true, scaleSize: 6 },
        data: rows.map(([name, value]) => {
          const c = SOURCE_COLORS[name] || OTHER_GRAY;
          return {
            name, value,
            itemStyle: { color: c, shadowBlur: 16, shadowColor: c, opacity: selected && selected !== name ? 0.3 : 1 }
          };
        })
      }],
      graphic: [{
        type: 'text', left: 'center', top: 'middle', silent: true,
        style: {
          text: `${compactInr(total)}\ntotal`, align: 'center', verticalAlign: 'middle', fill: '#ffffff', fontSize: 16, fontWeight: 700,
          lineHeight: 20, textShadowColor: alpha(NEON.emerald[0], 0.8), textShadowBlur: 12
        }
      }]
    }, true);
  }

  private renderHead(): void {
    this.charts.head.setOption(this.glowBars(this.totalsBy(this.rowsFor('expenseHead'), 'expenseHead'), 'expenseHead', NEON.amber), true);
  }

  private renderAgency(): void {
    this.charts.agency.setOption(this.glowBars(this.totalsBy(this.rowsFor('agencyName'), 'agencyName'), 'agencyName', NEON.emerald), true);
  }

  private glowBars(rows: [string, number][], dim: Dim, stops: string[]): any {
    const selected = this.filters[dim];
    const total = rows.reduce((a, r) => a + r[1], 0);
    const data = [...rows].reverse(); // largest on top
    return {
      animationDuration: 900,
      animationDelay: (i: number) => (data.length - i) * 40,
      grid: { left: 8, right: 96, top: 4, bottom: 4, containLabel: true },
      tooltip: hudTooltip({
        trigger: 'item',
        formatter: (p: any) => tooltipTitle(p.name)
          + tooltipLine('Amount', formatInr(p.value), true)
          + tooltipLine('Share', `${this.share(p.value, total).toFixed(1)}%`, false)
          + tooltipHint(selected === p.name ? 'Click to clear filter' : 'Click to filter')
      }),
      xAxis: { type: 'value', show: false },
      yAxis: {
        type: 'category',
        data: data.map(r => r[0]),
        axisTick: { show: false },
        axisLine: { show: false },
        axisLabel: { color: INK.secondary, fontSize: 12, width: 150, overflow: 'truncate' }
      },
      dataZoom: data.length > 10
        ? [{ type: 'inside', yAxisIndex: 0, startValue: data.length - 10, endValue: data.length - 1, zoomOnMouseWheel: false, moveOnMouseWheel: true }]
        : [],
      series: [{
        type: 'bar',
        barWidth: 12,
        cursor: 'pointer',
        showBackground: true,
        backgroundStyle: { color: 'rgba(148,163,184,0.07)', borderRadius: 6 },
        data: data.map(r => ({
          value: r[1],
          itemStyle: {
            color: gradient(stops),
            borderRadius: 6,
            shadowBlur: 12,
            shadowColor: stops[0] + '88',
            opacity: selected && selected !== r[0] ? 0.25 : 1
          }
        })),
        label: {
          show: true,
          position: 'right',
          color: INK.primary,
          fontSize: 11,
          fontWeight: 600,
          formatter: (p: any) => `${compactInr(p.value)}  {s|${this.share(p.value, total).toFixed(1)}%}`,
          rich: { s: { color: INK.muted, fontSize: 10, fontWeight: 400 } }
        },
        emphasis: { itemStyle: { shadowBlur: 22, shadowColor: stops[0] } }
      }]
    };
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
        formatter: (p: any) => tooltipTitle(p.name)
          + tooltipLine('Amount', formatInr(p.value), true)
          + tooltipLine('Share', `${p.percent}%`, false)
          + tooltipHint(selected === p.name ? 'Click to clear filter' : 'Click to filter')
      }),
      legend: {
        orient: 'vertical',
        right: 4,
        top: 'middle',
        icon: 'circle',
        itemWidth: 10,
        itemHeight: 10,
        itemGap: 14,
        textStyle: { color: INK.secondary, fontSize: 12 },
        formatter: (name: string) => `${name}   ${this.share(amount(name), total).toFixed(1)}%`
      },
      series: [{
        type: 'pie',
        radius: ['50%', '74%'],
        center: ['32%', '50%'],
        padAngle: 2,
        cursor: 'pointer',
        label: { show: false },
        itemStyle: { borderRadius: 6, borderColor: '#0d162d', borderWidth: 2 },
        emphasis: { scale: true, scaleSize: 7 },
        data: present.map(s => ({
          name: s,
          value: amount(s),
          itemStyle: { color: STATUS_COLORS[s], shadowBlur: 12, shadowColor: STATUS_COLORS[s], opacity: selected && selected !== s ? 0.3 : 1 }
        }))
      }],
      graphic: [{
        type: 'text', left: '32%', top: 'middle', silent: true,
        style: {
          text: `${this.share(amount('Approved'), total).toFixed(0)}%\napproved`, align: 'center', verticalAlign: 'middle',
          fill: '#ffffff', fontSize: 16, fontWeight: 700, lineHeight: 20, textShadowColor: 'rgba(12,163,12,0.8)', textShadowBlur: 12
        }
      }]
    }, true);
  }

  private renderTrend(): void {
    const map = new Map<string, number>();
    // Every filter except the picked month, so the whole timeline stays visible.
    this.rows.filter(r => this.matches(r, 'month'))
      .forEach(r => { if (r.month) map.set(r.month, (map.get(r.month) || 0) + r.amount); });
    const months = TREND_MONTHS;
    this.trendMonths = months;
    const values = months.map(m => map.get(m) || 0);
    const stops = NEON.emerald;
    this.charts.trend.setOption({
      animationDuration: 1200,
      grid: { left: 8, right: 20, top: 16, bottom: months.length > 12 ? 48 : 8, containLabel: true },
      tooltip: hudTooltip({
        trigger: 'axis',
        axisPointer: { type: 'line', lineStyle: { color: stops[0], type: 'dashed', opacity: 0.6 } },
        formatter: (ps: any[]) => tooltipTitle(monthLabel(months[ps[0].dataIndex]))
          + tooltipLine('Expenditure', formatInr(ps[0].value), true)
          + tooltipHint(this.selectedMonth === months[ps[0].dataIndex] ? 'Click to clear the month filter' : 'Click to filter to this month')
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
            borderColor: 'rgba(148,163,184,0.15)', backgroundColor: 'rgba(15,23,42,0.6)', fillerColor: 'rgba(52,211,153,0.15)',
            handleStyle: { color: stops[0], borderColor: stops[0] }, moveHandleStyle: { color: stops[0] }
          }
        ]
        : [],
      series: [{
        type: 'line',
        data: values,
        smooth: 0.35,
        showSymbol: false,
        symbol: 'circle',
        symbolSize: 8,
        lineStyle: { width: 3, color: gradient(stops), shadowBlur: 16, shadowColor: stops[0] },
        itemStyle: { color: stops[0], borderColor: '#060b18', borderWidth: 2 },
        markLine: selectedLine(this.selectedMonth, stops[0], this.selectedMonth ? monthLabel(this.selectedMonth) : ''),
        areaStyle: {
          color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
            { offset: 0, color: alpha(stops[0], 0.35) },
            { offset: 1, color: alpha(stops[1], 0) }
          ])
        }
      }]
    }, true);
  }
}
