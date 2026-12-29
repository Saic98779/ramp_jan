import {
  AfterViewInit, Component, ElementRef, Input, NgZone, OnChanges, OnDestroy, SimpleChanges, ViewChild
} from '@angular/core';
import { APPROVED_STAGE, DashboardFact, DashboardParticipantRow, GENDERS, PIPELINE, UNKNOWN } from '../dashboard.models';
import {
  compactInr, compactNumber, echarts, formatCount, formatInr, GENDER_COLORS, gradient, hudTooltip, INK, NEON, SERIES,
  tooltipHint, tooltipLine, tooltipTitle
} from '../hud-chart.utils';

/** Everything the summary knows about one agency (or all agencies combined). */
export interface AgencyStats {
  name: string;
  programs: number;
  participants: number;
  expenditure: number;
  districts: number;
  activities: number;
  approvedRate: number;
  costPerParticipant: number;
  perProgram: number;
  women: number;
  womenShare: number;
  aspirantShare: number;
  pwdShare: number;
}

type ChartKey = 'radar' | 'gender' | 'category' | 'rings';
type Inclusion = 'Women' | 'Aspirants' | 'Persons with disability';

/** Which participants each inclusion ring counts. */
const INCLUSION: Record<Inclusion, (d: DashboardParticipantRow) => boolean> = {
  'Women': d => d.gender === 'Female',
  'Aspirants': d => d.aspirant,
  'Persons with disability': d => d.disability === 'Yes'
};
type SortKey = keyof AgencyStats;

const AVERAGE = 'Average agency';


@Component({
  selector: 'app-agency-summary',
  templateUrl: './agency-summary.component.html',
  styleUrls: ['../dashboard-copy.component.css', './agency-summary.component.css']
})
export class AgencySummaryComponent implements OnChanges, AfterViewInit, OnDestroy {

  /** Date-filtered program facts and participant demographics, loaded by the parent dashboard. */
  @Input() facts: DashboardFact[] = [];
  @Input() demographics: DashboardParticipantRow[] = [];
  @Input() loadingDemographics = false;
  @Input() isAgencyUser = false;

  @ViewChild('radarChart') radarEl!: ElementRef<HTMLDivElement>;
  @ViewChild('genderChart') genderEl!: ElementRef<HTMLDivElement>;
  @ViewChild('categoryChart') categoryEl!: ElementRef<HTMLDivElement>;
  @ViewChild('ringsChart') ringsEl!: ElementRef<HTMLDivElement>;

  selectedAgency: string | null = null;
  /** Participant filters picked on the Social category / Inclusion charts. */
  selectedCategory: string | null = null;
  selectedInclusion: Inclusion | null = null;
  /** Inclusion shares for the current agency + category selection (drives the rings and their legend). */
  ringShares: Record<Inclusion, number> = { 'Women': 0, 'Aspirants': 0, 'Persons with disability': 0 };
  readonly inclusions: Inclusion[] = ['Women', 'Aspirants', 'Persons with disability'];
  agencies: AgencyStats[] = [];
  scope: AgencyStats = this.emptyStats('All agencies');
  maxPrograms = 1;

  sortKey: SortKey = 'programs';
  sortDir: 'asc' | 'desc' = 'desc';
  league: AgencyStats[] = [];

  readonly formatInr = formatInr;
  readonly formatCount = formatCount;
  readonly compactInr = compactInr;

  private charts = {} as Record<ChartKey, echarts.ECharts>;
  private resizeObserver?: ResizeObserver;
  private viewReady = false;

  constructor(private zone: NgZone) { }

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['facts'] || changes['demographics']) {
      this.recompute();
    }
  }

  ngAfterViewInit(): void {
    const els: Record<ChartKey, ElementRef<HTMLDivElement>> = {
      radar: this.radarEl, gender: this.genderEl, category: this.categoryEl, rings: this.ringsEl
    };
    this.zone.runOutsideAngular(() => {
      (Object.keys(els) as ChartKey[]).forEach(k => this.charts[k] = echarts.init(els[k].nativeElement, undefined, { renderer: 'canvas' }));
      this.resizeObserver = new ResizeObserver(() => Object.values(this.charts).forEach(c => c.resize()));
      Object.values(els).forEach(el => this.resizeObserver!.observe(el.nativeElement));
    });
    this.charts.gender.on('click', (p: any) => {
      if (!this.isAgencyUser && p.componentType === 'series') this.zone.run(() => this.selectAgency(p.name));
    });
    this.charts.radar.on('click', (p: any) => {
      if (!this.isAgencyUser && p.componentType === 'series' && p.name && p.name !== AVERAGE) this.zone.run(() => this.selectAgency(p.name));
    });
    this.charts.category.on('click', (p: any) => {
      if (p.componentType === 'series' && p.name) this.zone.run(() => this.toggleCategory(p.name));
    });
    this.charts.rings.on('click', (p: any) => {
      if (p.componentType === 'series' && p.seriesName) this.zone.run(() => this.toggleInclusion(p.seriesName as Inclusion));
    });
    this.viewReady = true;
    this.renderCharts();
  }

  ngOnDestroy(): void {
    this.resizeObserver?.disconnect();
    Object.values(this.charts).forEach(c => c.dispose());
  }

  // ---------- data ----------

  // ---------- selection & aggregation ----------

  selectAgency(name: string | null): void {
    if (this.isAgencyUser) return;
    this.selectedAgency = this.selectedAgency === name ? null : name;
    this.recompute();
  }

  toggleCategory(category: string | null): void {
    this.selectedCategory = !category || this.selectedCategory === category ? null : category;
    this.renderCharts();
  }

  toggleInclusion(group: Inclusion | null): void {
    this.selectedInclusion = !group || this.selectedInclusion === group ? null : group;
    this.renderCharts();
  }

  clearParticipantFilters(): void {
    this.selectedCategory = null;
    this.selectedInclusion = null;
    this.renderCharts();
  }

  /** Demographics after the category / inclusion picks; `except` skips one so a chart keeps showing its peers. */
  private demoRows(except?: 'category' | 'inclusion'): DashboardParticipantRow[] {
    return this.demographics.filter(d =>
      (except === 'category' || !this.selectedCategory || d.category === this.selectedCategory)
      && (except === 'inclusion' || !this.selectedInclusion || INCLUSION[this.selectedInclusion](d)));
  }

  private recompute(): void {
    const names = Array.from(new Set(this.facts.map(f => f.agencyName as string)));
    this.agencies = names.map(n => this.statsFor(n, this.facts.filter(f => f.agencyName === n),
      this.demographics.filter(d => d.agencyName === n)));
    this.agencies.sort((a, b) => b.programs - a.programs);
    this.maxPrograms = Math.max(1, ...this.agencies.map(a => a.programs));

    if (this.isAgencyUser && this.agencies.length === 1) {
      this.selectedAgency = this.agencies[0].name;
    } else if (this.selectedAgency && !names.includes(this.selectedAgency)) {
      this.selectedAgency = null;
    }
    this.scope = this.selectedAgency
      ? this.agencies.find(a => a.name === this.selectedAgency)!
      : this.statsFor('All agencies', this.facts, this.demographics);
    this.refreshLeague();
    this.renderCharts();
  }

  private statsFor(name: string, facts: DashboardFact[], demo: DashboardParticipantRow[]): AgencyStats {
    const sum = (key: 'programs' | 'participants' | 'expenditure') => facts.reduce((a, f) => a + (f[key] || 0), 0);
    const programs = sum('programs');
    const participants = sum('participants');
    const expenditure = sum('expenditure');
    const approved = facts.filter(f => PIPELINE.indexOf(f.status as string) >= APPROVED_STAGE).reduce((a, f) => a + f.programs, 0);
    const demoTotal = demo.reduce((a, d) => a + d.participants, 0);
    const demoSum = (pred: (d: DashboardParticipantRow) => boolean) => demo.filter(pred).reduce((a, d) => a + d.participants, 0);
    const women = demoSum(d => d.gender === 'Female');
    const pct = (part: number, whole: number) => whole ? (part / whole) * 100 : 0;
    return {
      name,
      programs,
      participants,
      expenditure,
      districts: new Set(facts.map(f => f.district).filter(d => d && d !== UNKNOWN)).size,
      activities: new Set(facts.map(f => f.activityId).filter(a => a !== null && a !== undefined)).size,
      approvedRate: pct(approved, programs),
      costPerParticipant: participants ? expenditure / participants : 0,
      perProgram: programs ? participants / programs : 0,
      women,
      womenShare: pct(women, demoTotal),
      aspirantShare: pct(demoSum(d => d.aspirant), demoTotal),
      pwdShare: pct(demoSum(d => d.disability === 'Yes'), demoTotal)
    };
  }

  private emptyStats(name: string): AgencyStats {
    return {
      name, programs: 0, participants: 0, expenditure: 0, districts: 0, activities: 0, approvedRate: 0,
      costPerParticipant: 0, perProgram: 0, women: 0, womenShare: 0, aspirantShare: 0, pwdShare: 0
    };
  }

  // ---------- league table ----------

  sortBy(key: SortKey): void {
    if (this.sortKey === key) {
      this.sortDir = this.sortDir === 'asc' ? 'desc' : 'asc';
    } else {
      this.sortKey = key;
      this.sortDir = key === 'name' ? 'asc' : 'desc';
    }
    this.refreshLeague();
  }

  private refreshLeague(): void {
    const dir = this.sortDir === 'asc' ? 1 : -1;
    this.league = [...this.agencies].sort((a, b) => {
      const av = a[this.sortKey], bv = b[this.sortKey];
      return (typeof av === 'number' && typeof bv === 'number' ? av - bv : String(av).localeCompare(String(bv))) * dir;
    });
  }

  maxOf(key: SortKey): number {
    return Math.max(1, ...this.agencies.map(a => a[key] as number));
  }

  share(part: number, whole: number): number {
    return whole ? Math.min(100, (part / whole) * 100) : 0;
  }

  sortIcon(key: SortKey): string {
    return this.sortKey === key ? (this.sortDir === 'asc' ? 'fa-sort-up' : 'fa-sort-down') : 'fa-sort';
  }

  // ---------- charts ----------

  private renderCharts(): void {
    const ringBase = this.scopeDemographics(this.demoRows('inclusion'));
    const ringTotal = ringBase.reduce((a, d) => a + d.participants, 0);
    this.inclusions.forEach(g => this.ringShares[g] =
      this.share(ringBase.filter(INCLUSION[g]).reduce((a, d) => a + d.participants, 0), ringTotal));
    if (!this.viewReady) return;
    this.renderRadar();
    this.renderGender();
    this.renderCategory();
    this.renderRings();
  }

  private renderRadar(): void {
    // Every axis is scaled to the best agency on that measure (= 100), so shapes compare like-for-like.
    const axes: { key: keyof AgencyStats; label: string; fmt: (v: number) => string }[] = [
      { key: 'programs', label: 'Programs', fmt: formatCount },
      { key: 'participants', label: 'Participants', fmt: formatCount },
      { key: 'expenditure', label: 'Expenditure', fmt: compactInr },
      { key: 'districts', label: 'Districts', fmt: formatCount },
      { key: 'activities', label: 'Activities', fmt: formatCount },
      { key: 'approvedRate', label: 'Approval %', fmt: v => `${v.toFixed(1)}%` },
      { key: 'womenShare', label: 'Women %', fmt: v => `${v.toFixed(1)}%` }
    ];
    const max = axes.map(a => Math.max(1e-9, ...this.agencies.map(s => s[a.key] as number)));
    const scaled = (s: AgencyStats) => axes.map((a, i) => Math.round(((s[a.key] as number) / max[i]) * 1000) / 10);
    const average = this.emptyStats(AVERAGE);
    axes.forEach(a => (average as any)[a.key] = this.agencies.reduce((t, s) => t + (s[a.key] as number), 0) / Math.max(1, this.agencies.length));

    // Selected agency vs the average; with nothing selected, the three largest agencies.
    const subjects = this.selectedAgency
      ? [this.scope, average]
      : [...this.agencies.slice(0, 3)];
    const colors = this.selectedAgency ? [NEON.cyan[0], NEON.violet[0]] : [SERIES[0], SERIES[1], SERIES[2]];

    this.charts.radar.setOption({
      animationDuration: 900,
      color: colors,
      legend: {
        bottom: 0,
        icon: 'roundRect',
        itemWidth: 12,
        itemHeight: 6,
        textStyle: { color: INK.secondary, fontSize: 12 },
        data: subjects.map(s => s.name)
      },
      tooltip: hudTooltip({
        trigger: 'item',
        formatter: (p: any) => {
          const s = subjects[p.dataIndex];
          return tooltipTitle(s.name) + axes.map(a => tooltipLine(a.label, a.fmt(s[a.key] as number), false)).join('')
            + (this.isAgencyUser || s === average ? '' : tooltipHint(this.selectedAgency === s.name ? 'Click to clear selection' : 'Click to select this agency'));
        }
      }),
      radar: {
        center: ['50%', '48%'],
        radius: '66%',
        shape: 'polygon',
        splitNumber: 4,
        indicator: axes.map(a => ({ name: a.label, max: 100 })),
        axisName: { color: INK.secondary, fontSize: 11 },
        splitLine: { lineStyle: { color: 'rgba(34,211,238,0.15)' } },
        splitArea: { areaStyle: { color: ['rgba(34,211,238,0.02)', 'rgba(34,211,238,0.05)'] } },
        axisLine: { lineStyle: { color: 'rgba(34,211,238,0.2)' } }
      },
      series: [{
        type: 'radar',
        symbol: 'circle',
        symbolSize: 6,
        cursor: this.isAgencyUser ? 'default' : 'pointer',
        data: subjects.map((s, i) => ({
          name: s.name,
          value: scaled(s),
          lineStyle: { width: 2, color: colors[i], type: s === average ? 'dashed' : 'solid', shadowBlur: 10, shadowColor: colors[i] },
          itemStyle: { color: colors[i] },
          areaStyle: { color: colors[i], opacity: s === average ? 0.05 : 0.18 }
        }))
      }]
    }, true);
  }

  private renderGender(): void {
    const names = this.agencies.map(a => a.name);
    const data = [...names].reverse(); // largest on top
    const demo = this.demoRows();
    const cell = (agency: string, gender: string) => demo
      .filter(d => d.agencyName === agency && d.gender === gender)
      .reduce((a, d) => a + d.participants, 0);
    const present = GENDERS.filter(g => demo.some(d => d.gender === g));
    const selected = this.selectedAgency;

    this.charts.gender.setOption({
      animationDuration: 900,
      legend: {
        top: 0,
        right: 0,
        icon: 'roundRect',
        itemWidth: 12,
        itemHeight: 8,
        textStyle: { color: INK.secondary, fontSize: 12 }
      },
      grid: { left: 8, right: 24, top: 32, bottom: 4, containLabel: true },
      tooltip: hudTooltip({
        trigger: 'axis',
        axisPointer: { type: 'shadow', shadowStyle: { color: 'rgba(34,211,238,0.06)' } },
        formatter: (ps: any[]) => {
          const agency = ps[0].name;
          const total = ps.reduce((a, p) => a + (p.value || 0), 0);
          return tooltipTitle(agency)
            + ps.map(p => tooltipLine(p.seriesName, `${formatCount(p.value)} (${this.share(p.value, total).toFixed(1)}%)`, false)).join('')
            + tooltipLine('Total', formatCount(total), true)
            + (this.isAgencyUser ? '' : tooltipHint(selected === agency ? 'Click to clear selection' : 'Click to select this agency'));
        }
      }),
      xAxis: {
        type: 'value',
        axisLabel: { color: INK.muted, fontSize: 11, formatter: (v: number) => compactNumber(v) },
        splitLine: { lineStyle: { color: INK.grid, type: 'dashed' } }
      },
      yAxis: {
        type: 'category',
        data,
        axisTick: { show: false },
        axisLine: { show: false },
        axisLabel: {
          fontSize: 12,
          width: 120,
          overflow: 'truncate',
          color: (name: string) => (selected && name === selected ? '#ffffff' : INK.secondary)
        }
      },
      dataZoom: data.length > 12
        ? [{ type: 'inside', yAxisIndex: 0, startValue: data.length - 12, endValue: data.length - 1, zoomOnMouseWheel: false, moveOnMouseWheel: true }]
        : [],
      series: present.map((g, gi) => ({
        name: g,
        type: 'bar',
        stack: 'gender',
        barWidth: 14,
        cursor: this.isAgencyUser ? 'default' : 'pointer',
        itemStyle: {
          color: GENDER_COLORS[g],
          // Round only the outer end of the stack; a 2px dark seam separates segments.
          borderRadius: gi === present.length - 1 ? [0, 6, 6, 0] : 0,
          borderColor: '#0d162d',
          borderWidth: 1
        },
        emphasis: { focus: 'series' },
        data: data.map(a => ({ value: cell(a, g), itemStyle: { opacity: selected && selected !== a ? 0.25 : 1 } }))
      }))
    }, true);
  }

  private renderCategory(): void {
    const demo = this.scopeDemographics(this.demoRows('category'));
    const selected = this.selectedCategory;
    const map = new Map<string, number>();
    demo.forEach(d => map.set(d.category as string, (map.get(d.category as string) || 0) + d.participants));
    const rows = Array.from(map.entries()).sort((a, b) => b[1] - a[1]);
    const total = rows.reduce((a, r) => a + r[1], 0);
    const data = [...rows].reverse();

    this.charts.category.setOption({
      animationDuration: 900,
      grid: { left: 8, right: 110, top: 4, bottom: 4, containLabel: true },
      tooltip: hudTooltip({
        trigger: 'item',
        formatter: (p: any) => tooltipTitle(p.name)
          + tooltipLine('Participants', formatCount(p.value), true)
          + tooltipLine('Share', `${this.share(p.value, total).toFixed(1)}%`, false)
          + tooltipHint(selected === p.name ? 'Click to clear the category filter' : 'Click to filter participants to this category')
      }),
      xAxis: { type: 'value', show: false },
      yAxis: {
        type: 'category',
        data: data.map(r => r[0]),
        axisTick: { show: false },
        axisLine: { show: false },
        axisLabel: {
          fontSize: 12, width: 110, overflow: 'truncate',
          color: (name: string) => (selected && name === selected ? '#ffffff' : INK.secondary)
        }
      },
      series: [{
        type: 'bar',
        barWidth: 12,
        cursor: 'pointer',
        showBackground: true,
        backgroundStyle: { color: 'rgba(148,163,184,0.07)', borderRadius: 6 },
        itemStyle: { color: gradient(NEON.pink), borderRadius: 6, shadowBlur: 12, shadowColor: NEON.pink[0] + '88' },
        label: {
          show: true,
          position: 'right',
          color: INK.primary,
          fontSize: 11,
          fontWeight: 600,
          formatter: (p: any) => `${formatCount(p.value)} (${this.share(p.value, total).toFixed(1)}%)`
        },
        data: data.map(r => ({ value: r[1], itemStyle: { opacity: selected && selected !== r[0] ? 0.25 : 1 } }))
      }]
    }, true);
  }

  private renderRings(): void {
    // Three concentric progress rings, outermost first.
    const colors: Record<Inclusion, string[]> = { 'Women': NEON.pink, 'Aspirants': NEON.amber, 'Persons with disability': NEON.emerald };
    const rings = this.inclusions.map(name => ({ name, value: this.ringShares[name], color: colors[name] }));
    const selected = this.selectedInclusion;
    const width = 14;
    this.charts.rings.setOption({
      tooltip: hudTooltip({
        trigger: 'item',
        formatter: (p: any) => tooltipTitle(p.name) + tooltipLine('Share of participants', `${Number(p.value).toFixed(1)}%`, true)
          + tooltipHint(selected === p.name ? 'Click to clear the filter' : 'Click to filter participants to this group')
      }),
      series: rings.map((r, i) => ({
        type: 'gauge',
        name: r.name,
        startAngle: 90,
        endAngle: -270,
        min: 0,
        max: 100,
        radius: `${92 - i * 24}%`,
        center: ['50%', '50%'],
        pointer: { show: false },
        cursor: 'pointer',
        progress: {
          show: true,
          roundCap: true,
          width,
          itemStyle: {
            opacity: selected && selected !== r.name ? 0.3 : 1,
            color: new echarts.graphic.LinearGradient(0, 0, 1, 1, [{ offset: 0, color: r.color[0] }, { offset: 1, color: r.color[1] }]),
            shadowBlur: 14,
            shadowColor: r.color[0]
          }
        },
        axisLine: { lineStyle: { width, color: [[1, 'rgba(148,163,184,0.10)']] } },
        splitLine: { show: false },
        axisTick: { show: false },
        axisLabel: { show: false },
        anchor: { show: false },
        title: { show: false },
        detail: { show: false },
        data: [{ name: r.name, value: Math.round(r.value * 10) / 10 }]
      }))
    }, true);
  }

  private scopeDemographics(rows: DashboardParticipantRow[] = this.demographics): DashboardParticipantRow[] {
    return this.selectedAgency ? rows.filter(d => d.agencyName === this.selectedAgency) : rows;
  }
}
