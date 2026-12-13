import { AfterViewInit, Component, ElementRef, Input, NgZone, OnChanges, OnDestroy, SimpleChanges, ViewChild } from '@angular/core';
import { exportParams, writeExport } from '../export.utils';
import { CommonServiceService } from '@app/_services/common-service.service';
import { APIS } from '@app/constants/constants';
import { ToastrService } from 'ngx-toastr';
import { DashboardProgramRow, PIPELINE, UNKNOWN } from '../dashboard.models';
import { echarts, formatCount, gradient, hudTooltip, INK, mix, NEON, tooltipHint, tooltipLine, tooltipTitle } from '../hud-chart.utils';

type Dim = 'agencyName' | 'activityName' | 'subActivityName' | 'district' | 'status';
type Window = 'all' | 'today' | 'week' | 'upcoming' | 'running' | 'past' | 'overdue';
type ChartKey = 'calendar' | 'weekday';

/** A schedule row with parsed dates and timing helpers. */
interface ScheduleRow extends DashboardProgramRow {
  start: Date | null;
  end: Date | null;
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const WEEKDAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
// Monday-first order reads more naturally for a work schedule.
const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0];
const DAY_MS = 86400000;

@Component({
  selector: 'app-programs-schedule',
  templateUrl: './programs-schedule.component.html',
  styleUrls: ['../dashboard-copy.component.css', './programs-schedule.component.css']
})
export class ProgramsScheduleComponent implements OnChanges, AfterViewInit, OnDestroy {

  @Input() dateFrom = '';
  @Input() dateTo = '';
  @Input() isAgencyUser = false;
  @Input() agencyId: number | null = null;

  @ViewChild('calendarChart') calendarEl!: ElementRef<HTMLDivElement>;
  @ViewChild('weekdayChart') weekdayEl!: ElementRef<HTMLDivElement>;

  loading = false;
  rows: ScheduleRow[] = [];

  filters: Record<Dim, string | null> = { agencyName: null, activityName: null, subActivityName: null, district: null, status: null };
  filterLabels: Record<Dim, string> = {
    agencyName: 'Agency', activityName: 'Activity', subActivityName: 'Sub activity', district: 'District', status: 'Status'
  };
  dims: Dim[] = ['agencyName', 'activityName', 'subActivityName', 'district', 'status'];
  options: Record<Dim, string[]> = { agencyName: [], activityName: [], subActivityName: [], district: [], status: [] };

  windows: { key: Window; label: string }[] = [
    { key: 'all', label: 'All' },
    { key: 'today', label: 'Today' },
    { key: 'week', label: 'Next 7 days' },
    { key: 'upcoming', label: 'Upcoming' },
    { key: 'running', label: 'Running now' },
    { key: 'past', label: 'Completed' },
    { key: 'overdue', label: 'Overdue' }
  ];
  window: Window = 'all';
  selectedDay: string | null = null;
  /** Weekday (0 = Sunday) picked on the weekday chart; narrows the table. */
  selectedWeekday: number | null = null;
  readonly weekdayNames = WEEKDAY_NAMES;

  kpis = { total: 0, today: 0, week: 0, running: 0, past: 0, overdue: 0 };

  // Program status summary (same source as the View Programs status cards)
  readonly statusCards: { key: string; label: string; icon: string; c1: string; c2: string }[] = [
    { key: 'programScheduled', label: 'Total programs scheduled', icon: 'fa-calendar-check', c1: '#22d3ee', c2: '#3b82f6' },
    { key: 'programOverDue', label: 'Programs over due', icon: 'fa-exclamation-triangle', c1: '#f87171', c2: '#dc2626' },
    { key: 'programYetBegin', label: 'Programs yet to begin', icon: 'fa-hourglass-start', c1: '#67e8f9', c2: '#0891b2' },
    { key: 'programInProcess', label: 'Programs in-progress', icon: 'fa-play-circle', c1: '#94a3b8', c2: '#475569' },
    { key: 'programsCompletedDataPending', label: 'Completed - data pending', icon: 'fa-clipboard-list', c1: '#fb923c', c2: '#ea580c' },
    { key: 'programsCompleted', label: 'Completed & data uploaded', icon: 'fa-check-double', c1: '#34d399', c2: '#059669' },
    { key: 'programExpenditureApproved', label: 'Expenditure verified', icon: 'fa-rupee-sign', c1: '#c084fc', c2: '#9333ea' }
  ];
  statusSummary: Record<string, number> = {};
  summaryLoading = false;
  agenda: ScheduleRow[] = [];
  agendaIsPast = false;

  years: number[] = [];
  year = new Date().getFullYear();

  // Table
  tableSearch = '';
  sortKey: keyof ScheduleRow = 'start';
  sortDir: 'asc' | 'desc' = 'desc';
  page = 0;
  pageSize = 10;
  visibleRows: ScheduleRow[] = [];
  pagedRows: ScheduleRow[] = [];
  pageCount = 1;

  readonly formatCount = formatCount;
  readonly todayLabel = new Date().toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'short' });

  private base: ScheduleRow[] = [];   // rows after dropdown filters (before window/day)
  private charts = {} as Record<ChartKey, echarts.ECharts>;
  private resizeObserver?: ResizeObserver;
  private viewReady = false;
  private today = this.startOfDay(new Date());

  constructor(
    private commonService: CommonServiceService,
    private toastr: ToastrService,
    private zone: NgZone
  ) { }

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['dateFrom'] || changes['dateTo'] || changes['agencyId']) this.load();
  }

  ngAfterViewInit(): void {
    this.zone.runOutsideAngular(() => {
      this.charts.calendar = echarts.init(this.calendarEl.nativeElement, undefined, { renderer: 'canvas' });
      this.charts.weekday = echarts.init(this.weekdayEl.nativeElement, undefined, { renderer: 'canvas' });
      this.resizeObserver = new ResizeObserver(() => Object.values(this.charts).forEach(c => c.resize()));
      [this.calendarEl, this.weekdayEl].forEach(el => this.resizeObserver!.observe(el.nativeElement));
    });
    this.charts.weekday.on('click', (p: any) => {
      if (p.componentType === 'series') this.zone.run(() => this.selectWeekday(WEEK_ORDER[p.dataIndex]));
    });
    this.charts.calendar.on('click', (p: any) => {
      if (p.componentType === 'series') this.zone.run(() => this.selectDay(p.value[0]));
    });
    this.viewReady = true;
    this.renderCharts();
  }

  ngOnDestroy(): void {
    this.resizeObserver?.disconnect();
    Object.values(this.charts).forEach(c => c.dispose());
  }

  // ---------- data ----------

  private load(): void {
    this.loadStatusSummary();
    let url = `${APIS.dashboard.schedule}?agencyId=${this.isAgencyUser ? (this.agencyId ?? -1) : -1}`;
    if (this.dateFrom) url += `&fromDate=${this.dateFrom}`;
    if (this.dateTo) url += `&toDate=${this.dateTo}`;
    this.loading = true;
    this.commonService.getDataByUrl(url).subscribe({
      next: (res: any) => {
        this.loading = false;
        this.rows = (res?.data?.rows || []).map((r: DashboardProgramRow) => ({
          ...r,
          agencyName: r.agencyName || UNKNOWN,
          activityName: r.activityName || UNKNOWN,
          subActivityName: r.subActivityName || UNKNOWN,
          district: r.district || UNKNOWN,
          status: r.status || UNKNOWN,
          participants: Number(r.participants) || 0,
          start: this.parseDate(r.startDate),
          end: this.parseDate(r.endDate) || this.parseDate(r.startDate)
        }));
        this.years = Array.from(new Set(this.rows.filter(r => r.start).map(r => r.start!.getFullYear()))).sort();
        if (!this.years.includes(this.year)) this.year = this.years[this.years.length - 1] ?? new Date().getFullYear();
        this.applyFilters();
      },
      error: (err: any) => {
        this.loading = false;
        this.toastr.error(err?.error?.message || err?.message || 'Unable to load the program schedule.', 'Programs schedule');
      }
    });
  }

  private loadStatusSummary(): void {
    // The summary API takes dd-MM-yyyy; the dashboard range is yyyy-MM-dd.
    const toApi = (iso: string) => iso.split('-').reverse().join('-');
    const params: string[] = [];
    if (this.dateFrom) params.push(`fromDate=${toApi(this.dateFrom)}`);
    if (this.dateTo) params.push(`toDate=${toApi(this.dateTo)}`);
    const agency = this.isAgencyUser ? (this.agencyId ?? -1) : -1;
    const url = APIS.programCreation.programSummary + agency + (params.length ? '?' + params.join('&') : '');
    this.summaryLoading = true;
    this.commonService.getDataByUrl(url).subscribe({
      next: (res: any) => {
        this.summaryLoading = false;
        const data = res?.data || {};
        this.statusSummary = {};
        this.statusCards.forEach(c => this.statusSummary[c.key] = Number(data[c.key]) || 0);
      },
      error: (err: any) => {
        this.summaryLoading = false;
        this.statusSummary = {};
        this.toastr.error(err?.error?.message || err?.message || 'Unable to load the program status summary.', 'Programs schedule');
      }
    });
  }

  /** Share of total scheduled programs, 0–100. */
  statusShare(key: string): number {
    const total = this.statusSummary['programScheduled'] || 0;
    return total ? Math.min(100, ((this.statusSummary[key] || 0) / total) * 100) : 0;
  }

  // ---------- filters ----------

  setFilter(dim: Dim, value: string | null): void {
    this.filters[dim] = value || null;
    if (dim === 'activityName') this.filters.subActivityName = null;
    this.applyFilters();
  }

  setWindow(w: Window): void {
    this.window = w;
    this.selectedDay = null;
    this.applyFilters();
  }

  selectDay(day: string | null): void {
    this.selectedDay = this.selectedDay === day ? null : day;
    if (this.selectedDay) this.window = 'all';
    this.applyFilters();
  }

  selectWeekday(day: number | null): void {
    this.selectedWeekday = day === null || this.selectedWeekday === day ? null : day;
    this.page = 0;
    this.refreshTable();
    this.renderWeekday();
  }

  setYear(y: number): void {
    this.year = y;
    this.renderCalendar();
  }

  clearFilters(): void {
    this.dims.forEach(d => this.filters[d] = null);
    this.window = 'all';
    this.selectedDay = null;
    this.selectedWeekday = null;
    this.applyFilters();
  }

  get windowLabel(): string {
    return this.windows.find(w => w.key === this.window)?.label || '';
  }

  get activeFilters(): { dim: Dim; value: string }[] {
    return this.dims.filter(d => this.filters[d]).map(d => ({ dim: d, value: this.filters[d] as string }));
  }

  private matches(r: ScheduleRow, except?: Dim): boolean {
    return this.dims.every(d => d === except || !this.filters[d] || r[d] === this.filters[d]);
  }

  private inWindow(r: ScheduleRow, w: Window): boolean {
    const t = this.today.getTime();
    const s = r.start?.getTime(), e = r.end?.getTime();
    switch (w) {
      case 'today': return s === t;
      case 'week': return s !== undefined && s >= t && s < t + 7 * DAY_MS;
      case 'upcoming': return s !== undefined && s > t;
      case 'running': return s !== undefined && e !== undefined && s <= t && e >= t;
      case 'past': return e !== undefined && e < t;
      case 'overdue': return r.overdue;
      default: return true;
    }
  }

  applyFilters(): void {
    this.base = this.rows.filter(r => this.matches(r));
    this.dims.forEach(d => {
      const values = new Set(this.rows.filter(r => this.matches(r, d)).map(r => r[d] as string));
      this.options[d] = Array.from(values).sort((a, b) => a.localeCompare(b));
    });
    const count = (w: Window) => this.base.filter(r => this.inWindow(r, w)).length;
    this.kpis = {
      total: this.base.length, today: count('today'), week: count('week'),
      running: count('running'), past: count('past'), overdue: count('overdue')
    };

    // Agenda: the next programs to start; if nothing is upcoming, the most recent ones.
    const upcoming = this.base.filter(r => r.start && r.start.getTime() >= this.today.getTime())
      .sort((a, b) => a.start!.getTime() - b.start!.getTime());
    this.agendaIsPast = !upcoming.length;
    this.agenda = (upcoming.length ? upcoming : this.base.filter(r => r.start).sort((a, b) => b.start!.getTime() - a.start!.getTime())).slice(0, 8);

    this.page = 0;
    this.refreshTable();
    this.renderCharts();
  }

  // ---------- table ----------

  refreshTable(): void {
    const q = this.tableSearch.trim().toLowerCase();
    let rows = this.base.filter(r => this.inWindow(r, this.window));
    if (this.selectedDay) rows = rows.filter(r => r.startDate === this.selectedDay);
    if (this.selectedWeekday !== null) rows = rows.filter(r => r.start?.getDay() === this.selectedWeekday);
    if (q) {
      rows = rows.filter(r => [r.programTitle, r.agencyName, r.activityName, r.subActivityName, r.locationName, r.district, r.spocName]
        .some(v => (v || '').toLowerCase().includes(q)));
    }
    const dir = this.sortDir === 'asc' ? 1 : -1;
    const key = this.sortKey;
    rows = [...rows].sort((a, b) => {
      const av: any = a[key], bv: any = b[key];
      if (av instanceof Date || bv instanceof Date) return ((av?.getTime() ?? 0) - (bv?.getTime() ?? 0)) * dir;
      return (typeof av === 'number' && typeof bv === 'number' ? av - bv : String(av ?? '').localeCompare(String(bv ?? ''))) * dir;
    });
    this.visibleRows = rows;
    this.pageCount = Math.max(1, Math.ceil(rows.length / this.pageSize));
    this.page = Math.min(this.page, this.pageCount - 1);
    this.pagedRows = rows.slice(this.page * this.pageSize, (this.page + 1) * this.pageSize);
  }

  onSearchChange(): void {
    this.page = 0;
    this.refreshTable();
  }

  sortBy(key: keyof ScheduleRow): void {
    if (this.sortKey === key) {
      this.sortDir = this.sortDir === 'asc' ? 'desc' : 'asc';
    } else {
      this.sortKey = key;
      this.sortDir = key === 'start' || key === 'end' || key === 'participants' ? 'desc' : 'asc';
    }
    this.page = 0;
    this.refreshTable();
  }

  sortIcon(key: keyof ScheduleRow): string {
    return this.sortKey === key ? (this.sortDir === 'asc' ? 'fa-sort-up' : 'fa-sort-down') : 'fa-sort';
  }

  goToPage(p: number): void {
    this.page = p;
    this.refreshTable();
  }

  exportTable(): void {
    if (!this.visibleRows.length) {
      this.toastr.info('No programs to export.');
      return;
    }
    const header = ['S.No', 'Start Date', 'End Date', 'Start Time', 'End Time', 'Program Title', 'Agency', 'Activity', 'Sub Activity',
      'Venue', 'District', 'Status', 'Overdue', 'SPOC Name', 'SPOC Contact', 'Participants'];
    const body = this.visibleRows.map((r, i) => [i + 1, this.displayDate(r.start), this.displayDate(r.end), r.startTime || '', r.endTime || '',
      r.programTitle || '', r.agencyName, r.activityName, r.subActivityName, r.locationName || '', r.district, r.status,
      r.overdue ? 'Yes' : 'No', r.spocName || '', r.spocContactNo || '', r.participants]);
    const dims = this.isAgencyUser ? this.dims.filter(d => d !== 'agencyName') : this.dims;
    const params = exportParams(this.dateFrom, this.dateTo, dims, this.filters, this.filterLabels, this.tableSearch);
    params.push(['Schedule window', this.windowLabel]);
    if (this.selectedDay) params.push(['Start day', this.displayDate(this.parseDate(this.selectedDay))]);
    if (this.selectedWeekday !== null) params.push(['Weekday', WEEKDAY_NAMES[this.selectedWeekday]]);
    writeExport('Programs_Schedule.xlsx', 'Programs Schedule', 'Dashboard - Programs Schedule', params, header, body);
  }

  // ---------- display helpers ----------

  displayDate(d: Date | null): string {
    return d ? d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '—';
  }

  dayNum(d: Date | null): string {
    return d ? String(d.getDate()).padStart(2, '0') : '--';
  }

  monthShort(d: Date | null): string {
    return d ? d.toLocaleString('en-IN', { month: 'short' }) : '';
  }

  countdown(r: ScheduleRow): string {
    if (!r.start) return '';
    const days = Math.round((r.start.getTime() - this.today.getTime()) / DAY_MS);
    if (days === 0) return 'Today';
    if (days === 1) return 'Tomorrow';
    if (days > 1) return `in ${days} days`;
    return days === -1 ? 'Yesterday' : `${-days} days ago`;
  }

  /** Lifecycle position 0..1 → colour from cyan (scheduled) to violet (closed); used for the status pills. */
  statusColor(status: string | null): string {
    const i = PIPELINE.indexOf(status as string);
    return i < 0 ? '#64748b' : mix('#22d3ee', '#a78bfa', i / (PIPELINE.length - 1));
  }

  // ---------- charts ----------

  private renderCharts(): void {
    if (!this.viewReady) return;
    this.renderCalendar();
    this.renderWeekday();
  }

  private renderCalendar(): void {
    const counts = new Map<string, number>();
    this.base.forEach(r => {
      if (r.start && r.start.getFullYear() === this.year) counts.set(r.startDate as string, (counts.get(r.startDate as string) || 0) + 1);
    });
    const data = Array.from(counts.entries());
    const max = Math.max(1, ...data.map(d => d[1]));
    const sel = this.selectedDay;

    this.charts.calendar.setOption({
      tooltip: hudTooltip({
        formatter: (p: any) => tooltipTitle(new Date(p.value[0]).toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }))
          + tooltipLine('Programs starting', formatCount(p.value[1]), true)
          + tooltipHint(sel === p.value[0] ? 'Click to clear the day filter' : 'Click to list these programs')
      }),
      visualMap: {
        show: true,
        min: 0,
        max,
        orient: 'horizontal',
        right: 8,
        top: 0,
        itemWidth: 10,
        itemHeight: 140,
        text: [String(max), '0'],
        textStyle: { color: INK.muted, fontSize: 11 },
        // Sequential single hue: dim navy -> bright cyan.
        inRange: { color: ['#0e3a52', '#0891b2', '#22d3ee', '#a5f3fc'] }
      },
      calendar: {
        top: 44,
        left: 40,
        right: 12,
        bottom: 8,
        cellSize: ['auto', 'auto'],
        range: String(this.year),
        itemStyle: { color: 'rgba(15,23,42,0.75)', borderColor: '#060b18', borderWidth: 3 },
        splitLine: { lineStyle: { color: 'rgba(34,211,238,0.25)', width: 1 } },
        yearLabel: { show: false },
        monthLabel: { color: INK.secondary, fontSize: 11, nameMap: 'en' },
        dayLabel: { color: INK.muted, fontSize: 10, firstDay: 1, nameMap: ['S', 'M', 'T', 'W', 'T', 'F', 'S'] }
      },
      series: [{
        type: 'heatmap',
        coordinateSystem: 'calendar',
        cursor: 'pointer',
        data: data.map(([day, n]) => ({
          value: [day, n],
          itemStyle: day === sel ? { borderColor: '#ffffff', borderWidth: 2, shadowBlur: 12, shadowColor: '#22d3ee' } : {}
        })),
        emphasis: { itemStyle: { borderColor: '#ffffff', borderWidth: 1, shadowBlur: 10, shadowColor: '#22d3ee' } }
      }]
    }, true);
  }

  private renderWeekday(): void {
    const order = WEEK_ORDER;
    const sel = this.selectedWeekday;
    const counts = order.map(d => this.base.filter(r => r.start && r.start.getDay() === d).length);
    const total = counts.reduce((a, c) => a + c, 0);
    this.charts.weekday.setOption({
      animationDuration: 900,
      tooltip: hudTooltip({
        trigger: 'item',
        formatter: (p: any) => tooltipTitle(WEEKDAY_NAMES[order[p.dataIndex]])
          + tooltipLine('Programs starting', formatCount(p.value), true)
          + tooltipLine('Share', `${total ? ((p.value / total) * 100).toFixed(1) : 0}%`, false)
          + tooltipHint(sel === order[p.dataIndex] ? 'Click to clear the weekday filter' : 'Click to list programs starting on this weekday')
      }),
      polar: { radius: ['18%', '82%'], center: ['50%', '52%'] },
      angleAxis: {
        type: 'category',
        data: order.map(d => WEEKDAYS[d]),
        startAngle: 90,
        axisLine: { lineStyle: { color: 'rgba(34,211,238,0.25)' } },
        axisTick: { show: false },
        axisLabel: { color: INK.secondary, fontSize: 12 },
        splitLine: { show: true, lineStyle: { color: 'rgba(148,163,184,0.08)' } }
      },
      radiusAxis: {
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: { show: false },
        splitLine: { lineStyle: { color: 'rgba(34,211,238,0.10)', type: 'dashed' } }
      },
      series: [{
        type: 'bar',
        coordinateSystem: 'polar',
        cursor: 'pointer',
        data: counts.map((value, i) => ({ value, itemStyle: { opacity: sel !== null && sel !== order[i] ? 0.3 : 1 } })),
        roundCap: true,
        barWidth: 18,
        itemStyle: { color: gradient(NEON.violet, false), shadowBlur: 14, shadowColor: NEON.violet[0] },
        label: { show: true, position: 'end', color: INK.primary, fontSize: 11, fontWeight: 600 },
        emphasis: { itemStyle: { shadowBlur: 24 } }
      }]
    }, true);
  }

  // ---------- dates ----------

  private parseDate(s: string | null): Date | null {
    if (!s) return null;
    const [y, m, d] = s.split('-').map(Number);
    return y ? new Date(y, (m || 1) - 1, d || 1) : null;
  }

  private startOfDay(d: Date): Date {
    return new Date(d.getFullYear(), d.getMonth(), d.getDate());
  }
}
