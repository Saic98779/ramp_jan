import { AfterViewInit, Component, ElementRef, NgZone, OnDestroy, OnInit, ViewChild } from '@angular/core';
import { exportParams, writeExport } from './export.utils';
import { CommonServiceService } from '@app/_services/common-service.service';
import { APIS } from '@app/constants/constants';
import { ToastrService } from 'ngx-toastr';
import {
  alpha, compactInr, compactNumber, echarts, escapeHtml, fillMonths, formatCount, formatInr, gradient, hudTooltip, INK, mix,
  inTrendWindow, monthLabel, NEON, onAxisClick, OTHER_GRAY, selectedLine, SERIES, tooltipHint, tooltipLine, TREND_MONTHS
} from './hud-chart.utils';
import {
  AGENCY_ROLES, APPROVED_STAGE, countedPrograms, DashboardFact, DashboardParticipantRow, normaliseParticipantRow, PIPELINE, UNKNOWN
} from './dashboard.models';

type Dim = 'agencyName' | 'activityName' | 'subActivityName' | 'district' | 'status';
type Metric = 'programs' | 'participants' | 'expenditure';
type ChartKey = 'agencyPrograms' | 'agencyTreemap' | 'pipeline' | 'gauge' | 'trend' | 'flow'
  | 'activityParticipants' | 'district' | 'statusPrograms' | 'typePrograms' | 'sparkPrograms' | 'sparkParticipants' | 'sparkExpenditure';

interface Group { label: string; programs: number; participants: number; expenditure: number; }
interface TableRow extends Group { agencyName: string; activityName: string; subActivityName: string; }

// Activity nodes carry a zero-width-space suffix so they never collide with an agency node of the same name.
const ACTIVITY_SUFFIX = '\u200b';
const OTHER_ACTIVITIES = 'Other activities' + ACTIVITY_SUFFIX;
const OTHER_TYPES = 'Other types';

@Component({
  selector: 'app-dashboard-copy',
  templateUrl: './dashboard-copy.component.html',
  styleUrls: ['./dashboard-copy.component.css']
})
export class DashboardCopyComponent implements OnInit, AfterViewInit, OnDestroy {

  @ViewChild('agencyProgramsChart') agencyProgramsEl!: ElementRef<HTMLDivElement>;
  @ViewChild('agencyTreemapChart') agencyTreemapEl!: ElementRef<HTMLDivElement>;
  @ViewChild('pipelineChart') pipelineEl!: ElementRef<HTMLDivElement>;
  @ViewChild('gaugeChart') gaugeEl!: ElementRef<HTMLDivElement>;
  @ViewChild('trendChart') trendEl!: ElementRef<HTMLDivElement>;
  @ViewChild('flowChart') flowEl!: ElementRef<HTMLDivElement>;
  @ViewChild('activityParticipantsChart') activityParticipantsEl!: ElementRef<HTMLDivElement>;
  @ViewChild('districtChart') districtEl!: ElementRef<HTMLDivElement>;
  @ViewChild('statusProgramsChart') statusProgramsEl!: ElementRef<HTMLDivElement>;
  @ViewChild('typeProgramsChart') typeProgramsEl!: ElementRef<HTMLDivElement>;
  @ViewChild('sparkPrograms') sparkProgramsEl!: ElementRef<HTMLDivElement>;
  @ViewChild('sparkParticipants') sparkParticipantsEl!: ElementRef<HTMLDivElement>;
  @ViewChild('sparkExpenditure') sparkExpenditureEl!: ElementRef<HTMLDivElement>;
  @ViewChild('clock') clockEl!: ElementRef<HTMLSpanElement>;

  loginsessionDetails: any;
  isAgencyUser = false;
  dashboardTitle = 'Dashboard';
  userName = '';

  view: 'overview' | 'agency' | 'participants' | 'schedule' | 'expenditure' | 'nonTraining' | 'targetAchievement' = 'overview';

  loading = false;
  error = '';
  lastUpdated: Date | null = null;
  today = new Date();

  facts: DashboardFact[] = [];
  /** Participant demographics for the summary tabs; loaded with the facts for the same date range. */
  demographics: DashboardParticipantRow[] = [];
  loadingDemographics = false;
  filtered: DashboardFact[] = [];

  dateFrom = '';
  dateTo = '';
  activePreset = 'all';
  presets = [
    { key: 'all', label: 'All time' },
    { key: 'fy', label: 'This FY' },
    { key: '90d', label: '90 days' },
    { key: '30d', label: '30 days' }
  ];

  filters: Record<Dim, string | null> = { agencyName: null, activityName: null, subActivityName: null, district: null, status: null };
  options: Record<Dim, string[]> = { agencyName: [], activityName: [], subActivityName: [], district: [], status: [] };
  filterLabels: Record<Dim, string> = {
    agencyName: 'Agency', activityName: 'Activity', subActivityName: 'Sub activity', district: 'District', status: 'Status'
  };
  dims: Dim[] = ['agencyName', 'activityName', 'subActivityName', 'district', 'status'];

  kpis = { agencies: 0, activities: 0, subActivities: 0, programs: 0, participants: 0, expenditure: 0 };
  totals = { agencies: 0, activities: 0, subActivities: 0 };
  animatedKpis = { ...this.kpis };
  avgParticipants = 0;
  approvedRate = 0;

  agencyLogScale = true;
  /** Month (yyyy-MM) picked on the trend or a sparkline; filters every other chart. */
  selectedMonth: string | null = null;
  readonly monthLabel = monthLabel;
  flowHeight = 460;
  trendMetric: Metric = 'programs';
  trendMetrics: { key: Metric; label: string }[] = [
    { key: 'programs', label: 'Programs' },
    { key: 'participants', label: 'Participants' },
    { key: 'expenditure', label: 'Expenditure' }
  ];

  // Activity information table (view cached; recomputed only when inputs change)
  tableRows: TableRow[] = [];
  visibleTableRows: TableRow[] = [];
  pagedTableRows: TableRow[] = [];
  pageCount = 1;
  tableSearch = '';
  sortKey: keyof TableRow = 'programs';
  sortDir: 'asc' | 'desc' = 'desc';
  page = 0;
  pageSize = 10;

  private charts = {} as Record<ChartKey, echarts.ECharts>;
  private trendMonths: string[] = [];
  private sparkMonths: string[] = [];
  private resizeObserver?: ResizeObserver;
  private kpiAnimation = 0;
  private clockTimer: any;


  constructor(
    private commonService: CommonServiceService,
    private toastr: ToastrService,
    private zone: NgZone
  ) { }

  ngOnInit(): void {
    this.loginsessionDetails = JSON.parse(sessionStorage.getItem('user') || '{}');
    this.isAgencyUser = AGENCY_ROLES.includes(this.loginsessionDetails?.userRole);
    const role: string = this.loginsessionDetails?.userRole || 'ADMIN';
    this.userName = this.loginsessionDetails?.firstName || this.loginsessionDetails?.userName || '';
    this.dashboardTitle = this.isAgencyUser
      ? `${this.loginsessionDetails?.agencyName || 'Agency'} Dashboard`
      : `${['SPIU', 'DIC'].includes(role) ? role : this.titleCase(role)} Dashboard`;
  }

  ngAfterViewInit(): void {
    const els: Record<ChartKey, ElementRef<HTMLDivElement>> = {
      agencyPrograms: this.agencyProgramsEl, agencyTreemap: this.agencyTreemapEl, pipeline: this.pipelineEl,
      gauge: this.gaugeEl, trend: this.trendEl, flow: this.flowEl,
      activityParticipants: this.activityParticipantsEl, district: this.districtEl,
      statusPrograms: this.statusProgramsEl, typePrograms: this.typeProgramsEl,
      sparkPrograms: this.sparkProgramsEl, sparkParticipants: this.sparkParticipantsEl, sparkExpenditure: this.sparkExpenditureEl
    };
    this.zone.runOutsideAngular(() => {
      (Object.keys(els) as ChartKey[]).forEach(k => this.charts[k] = echarts.init(els[k].nativeElement, undefined, { renderer: 'canvas' }));
      this.resizeObserver = new ResizeObserver(() => Object.values(this.charts).forEach(c => c.resize()));
      Object.values(els).forEach(el => this.resizeObserver!.observe(el.nativeElement));
      // Live clock writes straight to the DOM so it never triggers change detection.
      const tick = () => this.clockEl.nativeElement.textContent =
        new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
      tick();
      this.clockTimer = setInterval(tick, 1000);
    });
    this.bindChartClicks();
    this.loadData();
  }

  ngOnDestroy(): void {
    cancelAnimationFrame(this.kpiAnimation);
    clearInterval(this.clockTimer);
    this.resizeObserver?.disconnect();
    Object.values(this.charts).forEach(c => c.dispose());
  }

  // ---------- data ----------

  loadData(): void {
    const agencyId = this.isAgencyUser ? (this.loginsessionDetails?.agencyId ?? -1) : -1;
    let params = `?agencyId=${agencyId}`;
    if (this.dateFrom) params += `&fromDate=${this.dateFrom}`;
    if (this.dateTo) params += `&toDate=${this.dateTo}`;
    const url = APIS.dashboard.overview + params;
    this.loadDemographics(APIS.dashboard.participants + params);

    this.loading = true;
    this.error = '';
    this.commonService.getDataByUrl(url).subscribe({
      next: (res: any) => {
        this.loading = false;
        this.facts = (res?.data?.rows || []).map((r: DashboardFact) => ({
          ...r,
          agencyName: r.agencyName || UNKNOWN,
          activityName: r.activityName || UNKNOWN,
          subActivityName: r.subActivityName || UNKNOWN,
          district: r.district || UNKNOWN,
          status: r.status || UNKNOWN,
          programs: countedPrograms(r.status, Number(r.programs) || 0),
          scheduled: Number(r.programs) || 0,
          participants: Number(r.participants) || 0,
          expenditure: Number(r.expenditure) || 0
        }));
        this.totals = {
          agencies: this.distinct(this.facts, 'agencyId'),
          activities: this.distinct(this.facts, 'activityId'),
          subActivities: this.distinct(this.facts, 'subActivityId')
        };
        this.lastUpdated = new Date();
        this.applyFilters();
      },
      error: (err: any) => {
        this.loading = false;
        this.error = err?.error?.message || err?.message || 'Unable to load dashboard data.';
        this.toastr.error(this.error, 'Dashboard');
      }
    });
  }

  private loadDemographics(url: string): void {
    this.loadingDemographics = true;
    this.commonService.getDataByUrl(url).subscribe({
      next: (res: any) => {
        this.loadingDemographics = false;
        this.demographics = (res?.data?.rows || []).map(normaliseParticipantRow);
      },
      error: (err: any) => {
        this.loadingDemographics = false;
        this.toastr.error(err?.error?.message || err?.message || 'Unable to load participant data.', 'Dashboard');
      }
    });
  }

  // ---------- filters ----------

  applyPreset(key: string): void {
    this.activePreset = key;
    const today = new Date();
    const daysAgo = (n: number) => new Date(today.getFullYear(), today.getMonth(), today.getDate() - n);
    let start: Date | null = null;
    if (key === 'fy') {
      // Indian financial year starts 1 April.
      start = new Date(today.getMonth() >= 3 ? today.getFullYear() : today.getFullYear() - 1, 3, 1);
    } else if (key === '90d') {
      start = daysAgo(90);
    } else if (key === '30d') {
      start = daysAgo(30);
    }
    this.dateFrom = start ? this.isoDate(start) : '';
    this.dateTo = start ? this.isoDate(today) : '';
    this.loadData();
  }

  onDateChange(): void {
    // Wait for both ends so a half-picked range doesn't trigger a fetch.
    if ((this.dateFrom && this.dateTo) || (!this.dateFrom && !this.dateTo)) {
      this.activePreset = this.dateFrom ? 'custom' : 'all';
      this.loadData();
    }
  }

  setFilter(dim: Dim, value: string | null): void {
    this.filters[dim] = value || null;
    // A sub-activity only makes sense inside its activity.
    if (dim === 'activityName') this.filters.subActivityName = null;
    this.page = 0;
    this.applyFilters();
  }

  toggleFilter(dim: Dim, value: string): void {
    this.setFilter(dim, this.filters[dim] === value ? null : value);
  }

  clearFilters(): void {
    this.dims.forEach(d => this.filters[d] = null);
    this.selectedMonth = null;
    this.page = 0;
    this.applyFilters();
  }

  get activeFilters(): { dim: Dim; value: string }[] {
    return this.dims.filter(d => this.filters[d]).map(d => ({ dim: d, value: this.filters[d] as string }));
  }

  toggleMonth(month: string | null): void {
    this.selectedMonth = !month || this.selectedMonth === month ? null : month;
    this.page = 0;
    this.applyFilters();
  }

  private matches(f: DashboardFact, except?: Dim | 'month'): boolean {
    return (except === 'month' || !this.selectedMonth || f.month === this.selectedMonth)
      && this.dims.every(d => d === except || !this.filters[d] || f[d] === this.filters[d]);
  }

  /** Rows for the time charts: every filter except the picked month, so the whole timeline stays visible. */
  private timelineRows(): DashboardFact[] {
    return this.facts.filter(f => this.matches(f, 'month'));
  }

  applyFilters(): void {
    // A month picked before the date range changed may no longer exist.
    if (this.selectedMonth && !this.facts.some(f => f.month === this.selectedMonth)) this.selectedMonth = null;
    this.filtered = this.facts.filter(f => this.matches(f));

    // Each dropdown lists the values still reachable under the *other* filters.
    this.dims.forEach(d => {
      const values = new Set(this.facts.filter(f => this.matches(f, d)).map(f => f[d] as string));
      this.options[d] = Array.from(values).sort((a, b) => a.localeCompare(b));
    });

    this.kpis = {
      agencies: this.distinct(this.filtered, 'agencyId'),
      activities: this.distinct(this.filtered, 'activityId'),
      subActivities: this.distinct(this.filtered, 'subActivityId'),
      programs: this.sum(this.filtered, 'programs'),
      participants: this.sum(this.filtered, 'participants'),
      expenditure: this.sum(this.filtered, 'expenditure')
    };
    this.avgParticipants = this.kpis.programs ? this.kpis.participants / this.kpis.programs : 0;
    const approved = this.filtered
      .filter(f => PIPELINE.indexOf(f.status as string) >= APPROVED_STAGE)
      .reduce((a, f) => a + f.programs, 0);
    this.approvedRate = this.kpis.programs ? (approved / this.kpis.programs) * 100 : 0;

    this.animateKpis();
    this.buildTable();
    this.renderCharts();
  }

  // ---------- aggregation helpers ----------

  private sum(rows: DashboardFact[], key: Metric): number {
    return rows.reduce((acc, r) => acc + (r[key] || 0), 0);
  }

  private distinct(rows: DashboardFact[], key: keyof DashboardFact): number {
    return new Set(rows.map(f => f[key]).filter(v => v !== null && v !== undefined)).size;
  }

  private groupBy(rows: DashboardFact[], key: keyof DashboardFact): Group[] {
    const map = new Map<string, Group>();
    rows.forEach(r => {
      const label = String(r[key] ?? UNKNOWN);
      const g = map.get(label) || { label, programs: 0, participants: 0, expenditure: 0 };
      g.programs += r.programs;
      g.participants += r.participants;
      g.expenditure += r.expenditure;
      map.set(label, g);
    });
    return Array.from(map.values());
  }

  /** Rows for a breakdown chart: ignore the chart's own dimension so the selected item stays visible among its peers. */
  private rowsFor(dim: Dim): DashboardFact[] {
    return this.facts.filter(f => this.matches(f, dim));
  }

  // ---------- KPI count-up ----------

  private animateKpis(): void {
    cancelAnimationFrame(this.kpiAnimation);
    const from = { ...this.animatedKpis };
    const to = { ...this.kpis };
    const keys = Object.keys(to) as (keyof typeof to)[];
    const duration = 900;
    const start = performance.now();
    this.zone.runOutsideAngular(() => {
      const step = (now: number) => {
        const t = Math.min(1, (now - start) / duration);
        const ease = 1 - Math.pow(1 - t, 4);
        this.zone.run(() => keys.forEach(k => this.animatedKpis[k] = from[k] + (to[k] - from[k]) * ease));
        if (t < 1) this.kpiAnimation = requestAnimationFrame(step);
      };
      this.kpiAnimation = requestAnimationFrame(step);
    });
  }

  share(part: number, whole: number): number {
    return whole ? Math.min(100, (part / whole) * 100) : 0;
  }

  // ---------- table ----------

  private buildTable(): void {
    const map = new Map<string, TableRow>();
    this.filtered.forEach(f => {
      const key = `${f.agencyName}|${f.activityName}|${f.subActivityName}`;
      const row = map.get(key) || {
        label: key, agencyName: f.agencyName as string, activityName: f.activityName as string,
        subActivityName: f.subActivityName as string, programs: 0, participants: 0, expenditure: 0
      };
      row.programs += f.programs;
      row.participants += f.participants;
      row.expenditure += f.expenditure;
      map.set(key, row);
    });
    this.tableRows = Array.from(map.values());
    this.refreshTableView();
  }

  refreshTableView(): void {
    const q = this.tableSearch.trim().toLowerCase();
    const rows = q
      ? this.tableRows.filter(r => `${r.agencyName} ${r.activityName} ${r.subActivityName}`.toLowerCase().includes(q))
      : [...this.tableRows];
    const dir = this.sortDir === 'asc' ? 1 : -1;
    rows.sort((a, b) => {
      const av = a[this.sortKey], bv = b[this.sortKey];
      return (typeof av === 'number' && typeof bv === 'number' ? av - bv : String(av).localeCompare(String(bv))) * dir;
    });
    this.visibleTableRows = rows;
    this.pageCount = Math.max(1, Math.ceil(rows.length / this.pageSize));
    this.page = Math.min(this.page, this.pageCount - 1);
    this.pagedTableRows = rows.slice(this.page * this.pageSize, (this.page + 1) * this.pageSize);
  }

  get maxTableExpenditure(): number {
    return this.visibleTableRows.reduce((m, r) => Math.max(m, r.expenditure), 0);
  }

  sortBy(key: keyof TableRow): void {
    if (this.sortKey === key) {
      this.sortDir = this.sortDir === 'asc' ? 'desc' : 'asc';
    } else {
      this.sortKey = key;
      this.sortDir = typeof this.tableRows[0]?.[key] === 'number' ? 'desc' : 'asc';
    }
    this.page = 0;
    this.refreshTableView();
  }

  goToPage(page: number): void {
    this.page = page;
    this.refreshTableView();
  }

  onSearchChange(): void {
    this.page = 0;
    this.refreshTableView();
  }

  exportTable(): void {
    const rows = this.visibleTableRows;
    if (!rows.length) {
      this.toastr.info('No rows to export.');
      return;
    }
    const header = ['S.No', 'Agency', 'Activity', 'Sub Activity', 'No of Programs', 'No of Participants', 'Total Expenditure (INR)'];
    const body = rows.map((r, i) => [i + 1, r.agencyName, r.activityName, r.subActivityName, r.programs, r.participants, Math.round(r.expenditure * 100) / 100]);
    const dims = this.isAgencyUser ? this.dims.filter(d => d !== 'agencyName') : this.dims;
    const params = exportParams(this.dateFrom, this.dateTo, dims, this.filters, this.filterLabels, this.tableSearch);
    if (this.selectedMonth) params.push(['Month', monthLabel(this.selectedMonth)]);
    writeExport('Activity_Information.xlsx', 'Activity Information', 'Dashboard - Activity Information', params, header, body);
  }

  // ---------- charts ----------

  private bindChartClicks(): void {
    const bind = (key: ChartKey, dim: Dim) =>
      this.charts[key].on('click', (p: any) => {
        if (p.componentType === 'series' && p.name) this.zone.run(() => this.toggleFilter(dim, p.name));
      });
    if (!this.isAgencyUser) {
      bind('agencyPrograms', 'agencyName');
      bind('agencyTreemap', 'agencyName');
    }
    bind('pipeline', 'status');
    bind('activityParticipants', 'activityName');
    bind('district', 'district');
    bind('statusPrograms', 'status');
    this.charts.typePrograms.on('click', (p: any) => {
      if (p.componentType === 'series' && p.name && p.name !== OTHER_TYPES) this.zone.run(() => this.toggleFilter('activityName', p.name));
    });
    this.charts.gauge.on('click', () => this.zone.run(() => this.toggleFilter('status', PIPELINE[APPROVED_STAGE])));
    onAxisClick(this.charts.trend, i => this.zone.run(() => this.toggleMonth(this.trendMonths[i] ?? null)));
    (['sparkPrograms', 'sparkParticipants', 'sparkExpenditure'] as ChartKey[]).forEach(k =>
      onAxisClick(this.charts[k], i => this.zone.run(() => this.toggleMonth(this.sparkMonths[i] ?? null))));
    this.charts.flow.on('click', (p: any) => {
      if (p.dataType !== 'node' || p.name === OTHER_ACTIVITIES) return;
      if (p.name.endsWith(ACTIVITY_SUFFIX)) this.zone.run(() => this.toggleFilter('activityName', p.name.replace(ACTIVITY_SUFFIX, '')));
      else if (!this.isAgencyUser) this.zone.run(() => this.toggleFilter('agencyName', p.name));
    });
  }

  toggleAgencyScale(): void {
    this.agencyLogScale = !this.agencyLogScale;
    this.renderAgencyPrograms();
  }

  setTrendMetric(metric: Metric): void {
    this.trendMetric = metric;
    this.renderTrend();
  }

  private renderCharts(): void {
    if (!this.charts.trend) return;
    this.renderAgencyPrograms();
    this.renderAgencyTreemap();
    this.renderPipeline();
    this.renderGauge();
    this.renderTrend();
    this.renderFlow();
    this.renderActivityParticipants();
    this.renderDistrict();
    this.renderStatusPrograms();
    this.renderTypePrograms();
    this.renderSparklines();
  }



  private groupTooltip(g: Group, metric: Metric | null, selected: boolean): string {
    return `<div style="font-weight:600;margin-bottom:6px;color:#fff">${escapeHtml(g.label)}</div>
      ${tooltipLine('Programs', formatCount(g.programs), metric === 'programs')}
      ${tooltipLine('Participants', formatCount(g.participants), metric === 'participants')}
      ${tooltipLine('Expenditure', formatInr(g.expenditure), metric === 'expenditure')}
      ${metric ? `<div style="color:${INK.muted};margin-top:6px;font-size:11px">Click to ${selected ? 'clear filter' : 'filter'}</div>` : ''}`;
  }

  private renderAgencyPrograms(): void {
    const groups = this.groupBy(this.rowsFor('agencyName'), 'agencyName').sort((a, b) => b.programs - a.programs);
    this.charts.agencyPrograms.setOption(this.glowBars(groups, 'programs', 'agencyName', NEON.cyan, this.agencyLogScale), true);
  }

  private renderActivityParticipants(): void {
    const groups = this.groupBy(this.rowsFor('activityName'), 'activityName').sort((a, b) => b.participants - a.participants);
    this.charts.activityParticipants.setOption(this.glowBars(groups, 'participants', 'activityName', NEON.violet, false), true);
  }

  /** Horizontal neon bars, largest on top, with a faint track behind each bar. */
  private glowBars(groups: Group[], metric: Metric, dim: Dim, stops: string[], log: boolean): any {
    const selected = this.filters[dim];
    const data = [...groups].reverse();
    const fmt = (v: number) => this.formatMetric(metric, v, true);
    const max = Math.max(1, ...data.map(g => g[metric]));
    return {
      animationDuration: 900,
      animationEasing: 'cubicOut',
      animationDelay: (i: number) => (data.length - i) * 40,
      grid: { left: 8, right: 70, top: 4, bottom: 4, containLabel: true },
      tooltip: hudTooltip({
        trigger: 'item',
        formatter: (p: any) => this.groupTooltip(data[p.dataIndex], metric, selected === data[p.dataIndex].label)
      }),
      xAxis: {
        type: log ? 'log' : 'value',
        min: log ? 1 : 0,
        max: log ? undefined : max,
        show: false
      },
      yAxis: {
        type: 'category',
        data: data.map(g => g.label),
        axisTick: { show: false },
        axisLine: { show: false },
        axisLabel: { color: INK.secondary, fontSize: 12, width: 140, overflow: 'truncate' }
      },
      dataZoom: data.length > 12
        ? [{ type: 'inside', yAxisIndex: 0, startValue: data.length - 12, endValue: data.length - 1, zoomOnMouseWheel: false, moveOnMouseWheel: true }]
        : [],
      series: [{
        type: 'bar',
        barWidth: 12,
        cursor: 'pointer',
        showBackground: true,
        backgroundStyle: { color: 'rgba(148,163,184,0.07)', borderRadius: 6 },
        data: data.map(g => ({
          value: log ? Math.max(g[metric], 1) : g[metric],
          itemStyle: {
            color: gradient(stops),
            borderRadius: 6,
            shadowBlur: 12,
            shadowColor: stops[0] + '88',
            opacity: selected && selected !== g.label ? 0.25 : 1
          }
        })),
        label: {
          show: true,
          position: 'right',
          distance: 8,
          color: INK.primary,
          fontSize: 11,
          fontWeight: 600,
          formatter: (p: any) => fmt(data[p.dataIndex][metric])
        },
        emphasis: { itemStyle: { shadowBlur: 22, shadowColor: stops[0] } }
      }]
    };
  }

  private renderAgencyTreemap(): void {
    const selected = this.filters.agencyName;
    const groups = this.groupBy(this.rowsFor('agencyName'), 'agencyName')
      .filter(g => g.expenditure > 0)
      .sort((a, b) => b.expenditure - a.expenditure);
    const total = groups.reduce((a, g) => a + g.expenditure, 0);
    this.charts.agencyTreemap.setOption({
      animationDurationUpdate: 700,
      tooltip: hudTooltip({
        formatter: (p: any) => {
          const g = groups.find(x => x.label === p.name);
          return g ? `${this.groupTooltip(g, 'expenditure', selected === g.label)}
            <div style="color:${INK.secondary};font-size:11px">${this.share(g.expenditure, total).toFixed(1)}% of total</div>` : '';
        }
      }),
      series: [{
        type: 'treemap',
        roam: false,
        nodeClick: false,
        breadcrumb: { show: false },
        left: 0, right: 0, top: 0, bottom: 0,
        cursor: 'pointer',
        // Sequential single hue: brighter = more spend.
        colorMappingBy: 'value',
        color: ['#0b3b4a', '#0e7490', '#0891b2', '#22d3ee'],
        itemStyle: { borderColor: '#060b18', borderWidth: 3, gapWidth: 3, borderRadius: 8 },
        label: {
          show: true,
          formatter: (p: any) => `{name|${p.name}}\n{value|${this.compactInr(p.value)}}`,
          rich: {
            name: { color: '#ffffff', fontSize: 13, fontWeight: 600, lineHeight: 18 },
            value: { color: 'rgba(255,255,255,0.8)', fontSize: 12, lineHeight: 16 }
          }
        },
        upperLabel: { show: false },
        emphasis: { itemStyle: { shadowBlur: 20, shadowColor: 'rgba(34,211,238,0.6)' } },
        data: groups.map(g => ({
          name: g.label,
          value: g.expenditure,
          itemStyle: { opacity: selected && selected !== g.label ? 0.3 : 1 }
        }))
      }]
    }, true);
  }

  private renderPipeline(): void {
    const selected = this.filters.status;
    const rows = this.rowsFor('status');
    const atStage = PIPELINE.map(s => rows.filter(r => r.status === s).reduce((a, r) => a + (r.scheduled || 0), 0));
    // Cumulative: programs that have reached this stage or any later one.
    const reached = atStage.map((_, i) => atStage.slice(i).reduce((a, v) => a + v, 0));
    const top = Math.max(1, reached[0]);
    this.charts.pipeline.setOption({
      animationDuration: 900,
      tooltip: hudTooltip({
        trigger: 'item',
        formatter: (p: any) => {
          const i = p.dataIndex;
          return `<div style="font-weight:600;margin-bottom:6px;color:#fff">${PIPELINE[i]}</div>
            ${tooltipLine('Reached this stage', `${formatCount(reached[i])} (${this.share(reached[i], top).toFixed(1)}%)`, true)}
            ${tooltipLine('Currently at this stage', formatCount(atStage[i]), false)}
            <div style="color:${INK.muted};margin-top:6px;font-size:11px">Click to ${selected === PIPELINE[i] ? 'clear filter' : 'show programs currently at this stage'}</div>`;
        }
      }),
      series: [{
        type: 'funnel',
        sort: 'none',
        left: '4%', right: '4%', top: 4, bottom: 4,
        minSize: '18%',
        gap: 3,
        cursor: 'pointer',
        label: {
          show: true,
          position: 'inside',
          color: '#ffffff',
          fontSize: 11,
          formatter: (p: any) => `${PIPELINE[p.dataIndex]}  ·  ${formatCount(reached[p.dataIndex])}`
        },
        itemStyle: { borderWidth: 0, shadowBlur: 14, shadowColor: 'rgba(99,102,241,0.45)' },
        emphasis: { label: { fontWeight: 700 } },
        data: PIPELINE.map((s, i) => ({
          name: s,
          value: reached[i],
          itemStyle: {
            // One hue stepping light -> dark down the funnel (ordinal ramp).
            color: gradient([mix('#22d3ee', '#6366f1', i / (PIPELINE.length - 1)), mix('#0ea5e9', '#4338ca', i / (PIPELINE.length - 1))]),
            opacity: selected && selected !== s ? 0.3 : 1
          }
        }))
      }]
    }, true);
  }

  private renderGauge(): void {
    const value = Math.round(this.approvedRate * 10) / 10;
    const stage = PIPELINE[APPROVED_STAGE];
    const on = this.filters.status === stage;
    this.charts.gauge.setOption({
      tooltip: hudTooltip({
        trigger: 'item',
        formatter: () => `<div style="font-weight:600;margin-bottom:6px;color:#fff">Expenditure approval rate</div>`
          + tooltipLine('Approved or beyond', `${value}%`, true)
          + tooltipHint(on ? 'Click to clear the status filter' : `Click to show programs at "${stage}"`)
      }),
      series: [
        {
          type: 'gauge',
          startAngle: 220,
          endAngle: -40,
          min: 0,
          max: 100,
          radius: '92%',
          center: ['50%', '56%'],
          progress: {
            show: true,
            width: 14,
            roundCap: true,
            itemStyle: {
              color: new echarts.graphic.LinearGradient(0, 0, 1, 0, [{ offset: 0, color: NEON.emerald[1] }, { offset: 1, color: NEON.emerald[0] }]),
              shadowBlur: 18,
              shadowColor: 'rgba(52,211,153,0.7)'
            }
          },
          axisLine: { roundCap: true, lineStyle: { width: 14, color: [[1, 'rgba(148,163,184,0.12)']] } },
          pointer: { show: false },
          axisTick: { distance: -26, length: 4, lineStyle: { color: 'rgba(148,163,184,0.35)', width: 1 } },
          splitLine: { distance: -30, length: 8, lineStyle: { color: 'rgba(148,163,184,0.5)', width: 2 } },
          axisLabel: { distance: -14, color: INK.muted, fontSize: 10 },
          anchor: { show: false },
          title: { offsetCenter: [0, '34%'], color: INK.secondary, fontSize: 12 },
          detail: {
            valueAnimation: true,
            offsetCenter: [0, '0%'],
            fontSize: 34,
            fontWeight: 700,
            color: '#ffffff',
            formatter: '{value}%',
            textShadowColor: 'rgba(52,211,153,0.8)',
            textShadowBlur: 16
          },
          cursor: 'pointer',
          data: [{ value, name: on ? 'filtered: approved' : 'expenditure approved' }]
        },
        {
          // Decorative outer HUD ring.
          type: 'gauge',
          startAngle: 0,
          endAngle: 360,
          radius: '100%',
          center: ['50%', '56%'],
          axisLine: { lineStyle: { width: 1, color: [[1, 'rgba(34,211,238,0.25)']] } },
          splitLine: { show: false },
          axisTick: { show: true, splitNumber: 2, distance: 0, length: 3, lineStyle: { color: 'rgba(34,211,238,0.35)' } },
          axisLabel: { show: false },
          pointer: { show: false },
          detail: { show: false },
          silent: true,
          data: []
        }
      ]
    }, true);
  }

  private renderTrend(): void {
    const metric = this.trendMetric;
    const byMonth = this.groupBy(this.timelineRows().filter(f => f.month), 'month').sort((a, b) => a.label.localeCompare(b.label));
    const months = TREND_MONTHS;
    this.trendMonths = months;
    const lookup = new Map(byMonth.map(g => [g.label, g]));
    const values = months.map(m => lookup.get(m)?.[metric] || 0);
    const stops = metric === 'expenditure' ? NEON.emerald : metric === 'participants' ? NEON.violet : NEON.cyan;
    const fmt = (v: number) => this.formatMetric(metric, v, true);
    const peak = values.length ? values.indexOf(Math.max(...values)) : -1;

    this.charts.trend.setOption({
      animationDuration: 1200,
      grid: { left: 8, right: 24, top: 28, bottom: months.length > 12 ? 52 : 8, containLabel: true },
      tooltip: hudTooltip({
        trigger: 'axis',
        axisPointer: { type: 'line', lineStyle: { color: stops[0], type: 'dashed', opacity: 0.6 } },
        formatter: (ps: any[]) => {
          const m = months[ps[0].dataIndex];
          const g = lookup.get(m) || { label: m, programs: 0, participants: 0, expenditure: 0 };
          return this.groupTooltip({ ...g, label: monthLabel(m) }, null, false)
            + tooltipHint(this.selectedMonth === m ? 'Click to clear the month filter' : 'Click to filter the dashboard to this month');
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
        axisLabel: { color: INK.muted, fontSize: 11, formatter: fmt },
        splitLine: { lineStyle: { color: INK.grid, type: 'dashed' } }
      },
      dataZoom: months.length > 12
        ? [
          { type: 'inside', startValue: 0, endValue: months.length - 1 },
          {
            type: 'slider', height: 20, bottom: 10, startValue: 0, endValue: months.length - 1,
            borderColor: 'rgba(148,163,184,0.15)', backgroundColor: 'rgba(15,23,42,0.6)',
            fillerColor: 'rgba(34,211,238,0.12)', handleStyle: { color: stops[0], borderColor: stops[0] },
            moveHandleStyle: { color: stops[0] }, dataBackground: { lineStyle: { color: stops[0], opacity: 0.4 }, areaStyle: { color: stops[0], opacity: 0.1 } },
            textStyle: { color: INK.muted }, labelFormatter: (_: number, m: string) => monthLabel(m)
          }
        ]
        : [],
      series: [{
        type: 'line',
        data: values,
        smooth: 0.35,
        symbol: 'circle',
        symbolSize: 8,
        showSymbol: false,
        lineStyle: { width: 3, color: gradient(stops), shadowBlur: 16, shadowColor: stops[0] },
        itemStyle: { color: stops[0], borderColor: '#060b18', borderWidth: 2 },
        emphasis: { scale: 1.6 },
        markLine: selectedLine(this.selectedMonth, stops[0], this.selectedMonth ? monthLabel(this.selectedMonth) : ''),
        areaStyle: {
          color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
            { offset: 0, color: alpha(stops[0], 0.35) },
            { offset: 1, color: alpha(stops[1], 0) }
          ])
        },
        markPoint: peak >= 0 && values[peak] > 0 ? {
          symbol: 'pin',
          symbolSize: 44,
          itemStyle: { color: stops[1], shadowBlur: 12, shadowColor: stops[0] },
          label: { color: '#fff', fontSize: 10, fontWeight: 600, formatter: () => fmt(values[peak]) },
          data: [{ coord: [peak, values[peak]], name: 'Peak' }]
        } : undefined
      }]
    }, true);
  }

  private renderFlow(): void {
    // Agency -> activity flow sized by programs. Every agency keeps its own node; the top 10 activities
    // keep theirs and the rest fold into "Other activities".
    const rows = this.filtered.filter(f => f.programs > 0);
    const topOf = (key: 'agencyName' | 'activityName', n: number) => new Set(
      this.groupBy(rows, key).sort((a, b) => b.programs - a.programs).slice(0, n).map(g => g.label));
    const topActivities = topOf('activityName', 10);

    const links = new Map<string, { source: string; target: string; value: number; participants: number; expenditure: number }>();
    rows.forEach(f => {
      const source = f.agencyName as string;
      // Activity names repeat across agencies (e.g. "Training"); they merge into one node by design.
      const target = topActivities.has(f.activityName as string) ? f.activityName + ACTIVITY_SUFFIX : OTHER_ACTIVITIES;
      const key = source + '|' + target;
      const l = links.get(key) || { source, target, value: 0, participants: 0, expenditure: 0 };
      l.value += f.programs;
      l.participants += f.participants;
      l.expenditure += f.expenditure;
      links.set(key, l);
    });
    const linkList = Array.from(links.values());
    const nodeTotal = (name: string, side: 'source' | 'target') =>
      linkList.filter(l => l[side] === name).reduce((a, l) => a + l.value, 0);
    const isOther = (n: string) => n === OTHER_ACTIVITIES;
    const sortByTotal = (names: string[], side: 'source' | 'target') =>
      names.sort((a, b) => (isOther(a) ? 1 : 0) - (isOther(b) ? 1 : 0) || nodeTotal(b, side) - nodeTotal(a, side));
    const sources = sortByTotal(Array.from(new Set(linkList.map(l => l.source))), 'source');
    const targets = sortByTotal(Array.from(new Set(linkList.map(l => l.target))), 'target');
    const agencyColor = new Map(sources.map((s, i) => [s, SERIES[i % SERIES.length]]));
    // Grow the chart with the agency count so every agency node keeps a readable label.
    this.flowHeight = Math.max(460, sources.length * 24 + 16);
    const clean = (n: string) => n.replace(ACTIVITY_SUFFIX, '');
    const selAgency = this.filters.agencyName, selActivity = this.filters.activityName;

    this.charts.flow.setOption({
      animationDuration: 1000,
      tooltip: hudTooltip({
        trigger: 'item',
        formatter: (p: any) => {
          if (p.dataType === 'edge') {
            const l = p.data;
            return `<div style="font-weight:600;margin-bottom:6px;color:#fff">${escapeHtml(l.source)} → ${escapeHtml(clean(l.target))}</div>
              ${tooltipLine('Programs', formatCount(l.value), true)}
              ${tooltipLine('Participants', formatCount(l.participants), false)}
              ${tooltipLine('Expenditure', formatInr(l.expenditure), false)}`;
          }
          const side = sources.includes(p.name) ? 'source' : 'target';
          return `<div style="font-weight:600;margin-bottom:6px;color:#fff">${escapeHtml(clean(p.name))}</div>
            ${tooltipLine('Programs', formatCount(nodeTotal(p.name, side)), true)}
            ${isOther(p.name) ? '' : `<div style="color:${INK.muted};margin-top:6px;font-size:11px">Click to filter by this ${side === 'source' ? 'agency' : 'activity'}</div>`}`;
        }
      }),
      series: [{
        type: 'sankey',
        left: 8,
        right: 8,
        top: 8,
        bottom: 8,
        nodeWidth: 14,
        nodeGap: 10,
        nodeAlign: 'justify',
        layoutIterations: 0, // keep the sorted order (largest at the top)
        draggable: false,
        cursor: 'pointer',
        emphasis: { focus: 'adjacency', lineStyle: { opacity: 0.65 } },
        label: {
          color: INK.primary,
          fontSize: 12,
          formatter: (p: any) => `${clean(p.name)}  {v|${compactNumber(nodeTotal(p.name, sources.includes(p.name) ? 'source' : 'target'))}}`,
          rich: { v: { color: INK.secondary, fontSize: 11 } }
        },
        levels: [
          { depth: 0, label: { position: 'right' } },
          { depth: 1, label: { position: 'left' } }
        ],
        lineStyle: { color: 'gradient', curveness: 0.5, opacity: 0.32 },
        data: [
          ...sources.map(name => ({
            name,
            itemStyle: {
              color: agencyColor.get(name),
              borderWidth: 0,
              shadowBlur: 12,
              shadowColor: agencyColor.get(name),
              opacity: selAgency && selAgency !== name ? 0.35 : 1
            }
          })),
          ...targets.map(name => ({
            name,
            itemStyle: {
              color: name === OTHER_ACTIVITIES ? OTHER_GRAY : '#22d3ee',
              borderWidth: 0,
              shadowBlur: 12,
              shadowColor: '#22d3ee',
              opacity: selActivity && selActivity !== clean(name) ? 0.35 : 1
            }
          }))
        ],
        links: linkList
      }]
    }, true);
  }

  private renderDistrict(): void {
    const selected = this.filters.district;
    const groups = this.groupBy(this.rowsFor('district'), 'district').sort((a, b) => b.programs - a.programs);
    this.charts.district.setOption({
      animationDuration: 900,
      animationDelay: (i: number) => i * 25,
      grid: { left: 8, right: 16, top: 28, bottom: groups.length > 16 ? 48 : 8, containLabel: true },
      tooltip: hudTooltip({
        trigger: 'item',
        formatter: (p: any) => this.groupTooltip(groups[p.dataIndex], 'programs', selected === groups[p.dataIndex].label)
      }),
      xAxis: {
        type: 'category',
        data: groups.map(g => g.label),
        axisTick: { show: false },
        axisLine: { lineStyle: { color: INK.axis } },
        axisLabel: { color: INK.secondary, fontSize: 11, rotate: 35, interval: 0, width: 90, overflow: 'truncate' }
      },
      yAxis: {
        type: 'value',
        axisLabel: { color: INK.muted, fontSize: 11 },
        splitLine: { lineStyle: { color: INK.grid, type: 'dashed' } }
      },
      dataZoom: groups.length > 16
        ? [
          { type: 'inside', startValue: 0, endValue: 15 },
          { type: 'slider', height: 16, bottom: 8, startValue: 0, endValue: 15, showDetail: false,
            borderColor: 'rgba(148,163,184,0.15)', backgroundColor: 'rgba(15,23,42,0.6)', fillerColor: 'rgba(251,191,36,0.15)',
            handleStyle: { color: NEON.amber[0], borderColor: NEON.amber[0] }, moveHandleStyle: { color: NEON.amber[0] } }
        ]
        : [],
      series: [{
        type: 'bar',
        barMaxWidth: 22,
        cursor: 'pointer',
        data: groups.map(g => ({
          value: g.programs,
          itemStyle: {
            color: gradient(NEON.amber, false),
            borderRadius: [6, 6, 0, 0],
            shadowBlur: 10,
            shadowColor: NEON.amber[0] + '66',
            opacity: selected && selected !== g.label ? 0.25 : 1
          }
        })),
        label: { show: groups.length <= 20, position: 'top', color: INK.primary, fontSize: 10 },
        emphasis: { itemStyle: { shadowBlur: 22, shadowColor: NEON.amber[0] } }
      }]
    }, true);
  }

  /** Programs currently at each status, in lifecycle order (unknown statuses last). */
  private renderStatusPrograms(): void {
    const selected = this.filters.status;
    // Lifecycle view like the funnel: counts every scheduled program, not just those past "Participants Added".
    const groups = this.groupBy(this.rowsFor('status').map(r => ({ ...r, programs: r.scheduled || 0 })), 'status');
    const rank = (s: string) => { const i = PIPELINE.indexOf(s); return i < 0 ? PIPELINE.length : i; };
    groups.sort((a, b) => rank(a.label) - rank(b.label) || b.programs - a.programs);
    const total = groups.reduce((a, g) => a + g.programs, 0);
    const steps = Math.max(1, groups.length - 1);
    const data = groups.map((g, i) => ({ g, t: i / steps })).reverse();   // first stage at the top
    this.charts.statusPrograms.setOption({
      animationDuration: 900,
      grid: { left: 8, right: 110, top: 4, bottom: 4, containLabel: true },
      tooltip: hudTooltip({
        trigger: 'item',
        formatter: (p: any) => {
          const g = data[p.dataIndex].g;
          return this.groupTooltip(g, 'programs', selected === g.label)
            + tooltipLine('Share of programs', `${this.share(g.programs, total).toFixed(1)}%`, false);
        }
      }),
      xAxis: { type: 'value', show: false },
      yAxis: {
        type: 'category',
        data: data.map(d => d.g.label),
        axisTick: { show: false },
        axisLine: { show: false },
        axisLabel: {
          fontSize: 11,
          width: 170,
          overflow: 'truncate',
          color: (name: string) => (selected && name === selected ? '#ffffff' : INK.secondary)
        }
      },
      series: [{
        type: 'bar',
        barWidth: 14,
        cursor: 'pointer',
        showBackground: true,
        backgroundStyle: { color: 'rgba(148,163,184,0.07)', borderRadius: 6 },
        label: {
          show: true,
          position: 'right',
          color: INK.primary,
          fontSize: 11,
          fontWeight: 600,
          formatter: (p: any) => `${formatCount(p.value)} (${this.share(p.value, total).toFixed(1)}%)`
        },
        data: data.map(({ g, t }) => ({
          value: g.programs,
          itemStyle: {
            // Same ordinal ramp as the pipeline funnel: light early stages, dark late ones.
            color: gradient([mix('#0ea5e9', '#4338ca', t), mix('#22d3ee', '#6366f1', t)]),
            borderRadius: 6,
            opacity: selected && selected !== g.label ? 0.25 : 1
          }
        }))
      }]
    }, true);
  }

  /** Share of programs by type of activity; the long tail folds into "Other types". */
  private renderTypePrograms(): void {
    const selected = this.filters.activityName;
    const groups = this.groupBy(this.rowsFor('activityName'), 'activityName').sort((a, b) => b.programs - a.programs);
    const total = groups.reduce((a, g) => a + g.programs, 0);
    const top = groups.slice(0, SERIES.length - 1);
    const rest = groups.slice(SERIES.length - 1).reduce((a, g) => a + g.programs, 0);
    const slices = [
      ...top.map((g, i) => ({ name: g.label, value: g.programs, color: SERIES[i] })),
      ...(rest ? [{ name: OTHER_TYPES, value: rest, color: OTHER_GRAY }] : [])
    ];
    this.charts.typePrograms.setOption({
      animationDuration: 900,
      tooltip: hudTooltip({
        trigger: 'item',
        formatter: (p: any) => {
          const g = groups.find(x => x.label === p.name);
          const head = g
            ? this.groupTooltip(g, 'programs', selected === g.label)
            : `<div style="font-weight:600;margin-bottom:6px;color:#fff">${escapeHtml(p.name)}</div>` + tooltipLine('Programs', formatCount(p.value), true);
          return head + tooltipLine('Share of programs', `${this.share(p.value, total).toFixed(1)}%`, false);
        }
      }),
      legend: {
        type: 'scroll',
        orient: 'vertical',
        right: 0,
        top: 'middle',
        icon: 'circle',
        itemWidth: 8,
        itemHeight: 8,
        pageTextStyle: { color: INK.muted },
        textStyle: { color: INK.secondary, fontSize: 11, width: 220, overflow: 'truncate' },
        formatter: (name: string) => {
          const v = slices.find(x => x.name === name)?.value || 0;
          return `${name}  ${formatCount(v)} (${this.share(v, total).toFixed(1)}%)`;
        }
      },
      series: [{
        type: 'pie',
        radius: ['48%', '74%'],
        center: ['26%', '50%'],
        cursor: 'pointer',
        itemStyle: { borderColor: '#0d162d', borderWidth: 2 },
        label: {
          show: true,
          position: 'center',
          color: INK.primary,
          fontSize: 13,
          fontWeight: 600,
          formatter: () => `${formatCount(total)}\nprograms`
        },
        labelLine: { show: false },
        emphasis: { scale: true, scaleSize: 6, label: { show: true } },
        data: slices.map(x => ({
          name: x.name,
          value: x.value,
          itemStyle: { color: x.color, opacity: selected && selected !== x.name ? 0.3 : 1 }
        }))
      }]
    }, true);
  }

  private renderSparklines(): void {
    const byMonth = this.groupBy(this.timelineRows().filter(f => f.month), 'month').sort((a, b) => a.label.localeCompare(b.label));
    const months = fillMonths(byMonth.map(g => g.label)).filter(inTrendWindow).slice(-12);
    this.sparkMonths = months;
    const lookup = new Map(byMonth.map(g => [g.label, g]));
    const spark = (key: ChartKey, metric: Metric, stops: string[]) => this.charts[key].setOption({
      animationDuration: 1000,
      grid: { left: 0, right: 0, top: 4, bottom: 0 },
      tooltip: hudTooltip({
        trigger: 'axis',
        axisPointer: { type: 'none' },
        formatter: (ps: any[]) => `${monthLabel(months[ps[0].dataIndex])}: <b>${this.formatMetric(metric, ps[0].value)}</b>`
          + tooltipHint('Click to filter to this month')
      }),
      xAxis: { type: 'category', show: false, boundaryGap: false, data: months },
      yAxis: { type: 'value', show: false, min: 0 },
      series: [{
        type: 'line',
        data: months.map(m => lookup.get(m)?.[metric] || 0),
        smooth: 0.4,
        showSymbol: false,
        lineStyle: { width: 2, color: stops[0], shadowBlur: 8, shadowColor: stops[0] },
        markLine: months.includes(this.selectedMonth as string) ? selectedLine(this.selectedMonth, stops[0]) : undefined,
        areaStyle: {
          color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
            { offset: 0, color: alpha(stops[0], 0.35) },
            { offset: 1, color: alpha(stops[0], 0) }
          ])
        }
      }]
    }, true);
    spark('sparkPrograms', 'programs', NEON.cyan);
    spark('sparkParticipants', 'participants', NEON.violet);
    spark('sparkExpenditure', 'expenditure', NEON.emerald);
  }

  // ---------- formatting ----------

  formatMetric(metric: Metric, value: number, compact = false): string {
    if (metric === 'expenditure') return compact ? this.compactInr(value) : formatInr(value);
    return compact ? compactNumber(value) : formatCount(Math.round(value));
  }

  formatInr(value: number): string {
    return formatInr(value);
  }

  formatCount(value: number): string {
    return formatCount(value);
  }

  compactInr(v: number): string {
    return compactInr(v);
  }








  /** yyyy-MM-dd for <input type="date">; the backend's DateUtil accepts this format. */
  private isoDate(d: Date): string {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  private titleCase(s: string): string {
    return s.toLowerCase().replace(/(^|_)(\w)/g, (_, sep, c) => (sep ? ' ' : '') + c.toUpperCase());
  }
}
