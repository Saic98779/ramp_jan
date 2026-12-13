import { AfterViewInit, Component, ElementRef, Input, NgZone, OnChanges, OnDestroy, SimpleChanges, ViewChild } from '@angular/core';
import { DashboardParticipantRow, GENDERS, UNKNOWN } from '../dashboard.models';
import {
  compactNumber, echarts, formatCount, GENDER_COLORS, gradient, hudTooltip, INK, NEON, OTHER_GRAY, SERIES,
  tooltipHint, tooltipLine, tooltipTitle
} from '../hud-chart.utils';

type Dim = 'agencyName' | 'gender' | 'category' | 'disability' | 'organizationType';
type ChartKey = 'orgType' | 'category' | 'disability' | 'gender' | 'agency' | 'heatmap';

const OTHER = 'Other';
const MAX_SLICES = 7; // one categorical slot each; the rest fold into "Other"

@Component({
  selector: 'app-participants-summary',
  templateUrl: './participants-summary.component.html',
  styleUrls: ['../dashboard-copy.component.css', './participants-summary.component.css']
})
export class ParticipantsSummaryComponent implements OnChanges, AfterViewInit, OnDestroy {

  /** Date-filtered participant demographics, loaded by the parent dashboard. */
  @Input() demographics: DashboardParticipantRow[] = [];
  @Input() loading = false;
  @Input() isAgencyUser = false;

  @ViewChild('orgTypeChart') orgTypeEl!: ElementRef<HTMLDivElement>;
  @ViewChild('categoryChart') categoryEl!: ElementRef<HTMLDivElement>;
  @ViewChild('disabilityChart') disabilityEl!: ElementRef<HTMLDivElement>;
  @ViewChild('genderChart') genderEl!: ElementRef<HTMLDivElement>;
  @ViewChild('agencyChart') agencyEl!: ElementRef<HTMLDivElement>;
  @ViewChild('heatmapChart') heatmapEl!: ElementRef<HTMLDivElement>;

  filters: Record<Dim, string | null> = { agencyName: null, gender: null, category: null, disability: null, organizationType: null };
  filterLabels: Record<Dim, string> = {
    agencyName: 'Agency', gender: 'Gender', category: 'Category', disability: 'Disability', organizationType: 'Organization type'
  };
  dims: Dim[] = ['agencyName', 'gender', 'category', 'disability', 'organizationType'];
  options: Record<Dim, string[]> = { agencyName: [], gender: [], category: [], disability: [], organizationType: [] };

  kpis = { total: 0, women: 0, pwd: 0, aspirants: 0, enterprises: 0, categories: 0 };

  readonly formatCount = formatCount;

  private filtered: DashboardParticipantRow[] = [];
  private categoryColors = new Map<string, string>();
  private charts = {} as Record<ChartKey, echarts.ECharts>;
  private heatCats: string[] = [];
  private heatTypes: string[] = [];
  private resizeObserver?: ResizeObserver;
  private viewReady = false;

  constructor(private zone: NgZone) { }

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['demographics']) {
      this.assignCategoryColors();
      this.applyFilters();
    }
  }

  ngAfterViewInit(): void {
    const els: Record<ChartKey, ElementRef<HTMLDivElement>> = {
      orgType: this.orgTypeEl, category: this.categoryEl, disability: this.disabilityEl,
      gender: this.genderEl, agency: this.agencyEl, heatmap: this.heatmapEl
    };
    this.zone.runOutsideAngular(() => {
      (Object.keys(els) as ChartKey[]).forEach(k => this.charts[k] = echarts.init(els[k].nativeElement, undefined, { renderer: 'canvas' }));
      this.resizeObserver = new ResizeObserver(() => Object.values(this.charts).forEach(c => c.resize()));
      Object.values(els).forEach(el => this.resizeObserver!.observe(el.nativeElement));
    });
    const bind = (key: ChartKey, dim: Dim) => this.charts[key].on('click', (p: any) => {
      if (p.componentType === 'series' && p.name && p.name !== OTHER) this.zone.run(() => this.toggleFilter(dim, p.name));
    });
    bind('orgType', 'organizationType');
    bind('category', 'category');
    bind('disability', 'disability');
    bind('gender', 'gender');
    if (!this.isAgencyUser) bind('agency', 'agencyName');
    this.charts.heatmap.on('click', (p: any) => {
      if (p.componentType !== 'series') return;
      this.zone.run(() => this.selectCell(this.heatCats[p.value[1]], this.heatTypes[p.value[0]]));
    });
    this.viewReady = true;
    this.renderCharts();
  }

  ngOnDestroy(): void {
    this.resizeObserver?.disconnect();
    Object.values(this.charts).forEach(c => c.dispose());
  }

  // ---------- filters ----------

  setFilter(dim: Dim, value: string | null): void {
    this.filters[dim] = value || null;
    this.applyFilters();
  }

  toggleFilter(dim: Dim, value: string): void {
    this.setFilter(dim, this.filters[dim] === value ? null : value);
  }

  /** Heatmap click: focus on one category x organization type pair, or clear it when clicked again. */
  selectCell(category: string, orgType: string): void {
    const same = this.filters.category === category && this.filters.organizationType === orgType;
    this.filters.category = same ? null : category;
    this.filters.organizationType = same ? null : orgType;
    this.applyFilters();
  }

  clearFilters(): void {
    this.dims.forEach(d => this.filters[d] = null);
    this.applyFilters();
  }

  get activeFilters(): { dim: Dim; value: string }[] {
    return this.dims.filter(d => this.filters[d]).map(d => ({ dim: d, value: this.filters[d] as string }));
  }

  private matches(r: DashboardParticipantRow, except?: Dim): boolean {
    return this.dims.every(d => d === except || !this.filters[d] || r[d] === this.filters[d]);
  }

  private applyFilters(): void {
    this.filtered = this.demographics.filter(r => this.matches(r));
    this.dims.forEach(d => {
      const values = new Set(this.demographics.filter(r => this.matches(r, d)).map(r => r[d] as string));
      this.options[d] = Array.from(values).sort((a, b) => a.localeCompare(b));
    });

    const sum = (pred: (r: DashboardParticipantRow) => boolean) => this.filtered.filter(pred).reduce((a, r) => a + r.participants, 0);
    this.kpis = {
      total: sum(() => true),
      women: sum(r => r.gender === 'Female'),
      pwd: sum(r => r.disability === 'Yes'),
      aspirants: sum(r => r.aspirant),
      enterprises: sum(r => !r.aspirant),
      categories: new Set(this.filtered.map(r => r.category).filter(c => c !== UNKNOWN)).size
    };
    this.renderCharts();
  }

  share(part: number, whole: number): number {
    return whole ? Math.min(100, (part / whole) * 100) : 0;
  }

  // ---------- aggregation ----------

  /** Rows for a breakdown chart: ignore the chart's own dimension so the selected item stays visible among its peers. */
  private rowsFor(dim: Dim): DashboardParticipantRow[] {
    return this.demographics.filter(r => this.matches(r, dim));
  }

  private totalsBy(rows: DashboardParticipantRow[], dim: Dim): [string, number][] {
    const map = new Map<string, number>();
    rows.forEach(r => map.set(r[dim] as string, (map.get(r[dim] as string) || 0) + r.participants));
    return Array.from(map.entries()).sort((a, b) => b[1] - a[1]);
  }

  private assignCategoryColors(): void {
    // Color follows the category, fixed by its rank in the unfiltered data, so filtering never repaints a slice.
    this.categoryColors.clear();
    this.totalsBy(this.demographics, 'category')
      .filter(([c]) => c !== UNKNOWN)
      .slice(0, MAX_SLICES)
      .forEach(([c], i) => this.categoryColors.set(c, SERIES[i]));
  }

  // ---------- charts ----------

  private renderCharts(): void {
    if (!this.viewReady) return;
    this.renderOrgType();
    this.renderCategory();
    this.renderDisability();
    this.renderGender();
    this.renderAgency();
    this.renderHeatmap();
  }

  private renderOrgType(): void {
    this.charts.orgType.setOption(this.glowBars(this.totalsBy(this.rowsFor('organizationType'), 'organizationType'),
      'organizationType', NEON.cyan), true);
  }

  private renderAgency(): void {
    this.charts.agency.setOption(this.glowBars(this.totalsBy(this.rowsFor('agencyName'), 'agencyName'),
      'agencyName', NEON.violet), true);
  }

  private glowBars(rows: [string, number][], dim: Dim, stops: string[]): any {
    const selected = this.filters[dim];
    const total = rows.reduce((a, r) => a + r[1], 0);
    const data = [...rows].reverse(); // largest on top
    const clickable = dim !== 'agencyName' || !this.isAgencyUser;
    return {
      animationDuration: 900,
      animationDelay: (i: number) => (data.length - i) * 40,
      grid: { left: 8, right: 90, top: 4, bottom: 4, containLabel: true },
      tooltip: hudTooltip({
        trigger: 'item',
        formatter: (p: any) => tooltipTitle(p.name)
          + tooltipLine('Participants', formatCount(p.value), true)
          + tooltipLine('Share', `${this.share(p.value, total).toFixed(1)}%`, false)
          + (clickable ? tooltipHint(selected === p.name ? 'Click to clear filter' : 'Click to filter') : '')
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
        cursor: clickable ? 'pointer' : 'default',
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
          formatter: (p: any) => `${compactNumber(p.value)}  {s|${this.share(p.value, total).toFixed(1)}%}`,
          rich: { s: { color: INK.muted, fontSize: 10, fontWeight: 400 } }
        },
        emphasis: { itemStyle: { shadowBlur: 22, shadowColor: stops[0] } }
      }]
    };
  }

  private renderCategory(): void {
    const selected = this.filters.category;
    const rows = this.totalsBy(this.rowsFor('category'), 'category');
    // Named categories keep their slot; anything without one (incl. "Not specified") folds into "Other".
    const named = rows.filter(([c]) => this.categoryColors.has(c));
    const rest = rows.filter(([c]) => !this.categoryColors.has(c)).reduce((a, r) => a + r[1], 0);
    const slices = [...named.map(([name, value]) => ({ name, value, color: this.categoryColors.get(name)! }))];
    if (rest) slices.push({ name: OTHER, value: rest, color: OTHER_GRAY });
    const total = slices.reduce((a, s) => a + s.value, 0);
    this.charts.category.setOption(this.donut(slices, total, selected, 'participants'), true);
  }

  private renderGender(): void {
    const selected = this.filters.gender;
    const rows = this.totalsBy(this.rowsFor('gender'), 'gender');
    const slices = GENDERS.filter(g => rows.some(r => r[0] === g))
      .map(g => ({ name: g, value: rows.find(r => r[0] === g)![1], color: GENDER_COLORS[g] }));
    const total = slices.reduce((a, s) => a + s.value, 0);
    this.charts.gender.setOption(this.donut(slices, total, selected, 'participants'), true);
  }

  private donut(slices: { name: string; value: number; color: string }[], total: number, selected: string | null, unit: string): any {
    return {
      animationDuration: 900,
      tooltip: hudTooltip({
        trigger: 'item',
        formatter: (p: any) => tooltipTitle(p.name)
          + tooltipLine('Participants', `${formatCount(p.value)} (${p.percent}%)`, true)
          + (p.name === OTHER ? '' : tooltipHint(selected === p.name ? 'Click to clear filter' : 'Click to filter'))
      }),
      legend: {
        type: 'scroll',
        orient: 'vertical',
        right: 4,
        top: 'middle',
        icon: 'circle',
        itemWidth: 10,
        itemHeight: 10,
        itemGap: 12,
        textStyle: { color: INK.secondary, fontSize: 12 },
        formatter: (name: string) => {
          const s = slices.find(x => x.name === name);
          return s ? `${name}   ${this.share(s.value, total).toFixed(1)}%` : name;
        }
      },
      graphic: [{
        type: 'text',
        left: '33%',
        top: 'middle',
        silent: true,
        style: {
          text: `${compactNumber(total)}\n${unit}`,
          align: 'center',
          verticalAlign: 'middle',
          fill: '#e0faff',
          fontSize: 16,
          fontWeight: 600,
          lineHeight: 20,
          textShadowColor: 'rgba(34,211,238,0.8)',
          textShadowBlur: 10
        }
      }],
      series: [{
        type: 'pie',
        radius: ['50%', '74%'],
        center: ['33%', '50%'],
        padAngle: 2,
        cursor: 'pointer',
        label: { show: false },
        itemStyle: { borderRadius: 6, borderColor: '#0d162d', borderWidth: 2 },
        emphasis: { scale: true, scaleSize: 8, itemStyle: { shadowBlur: 20, shadowColor: 'rgba(34,211,238,0.5)' } },
        data: slices.map(s => ({
          name: s.name,
          value: s.value,
          itemStyle: { color: s.color, shadowBlur: 10, shadowColor: s.color, opacity: selected && selected !== s.name ? 0.3 : 1 }
        }))
      }]
    };
  }

  private renderDisability(): void {
    const selected = this.filters.disability;
    const rows = this.totalsBy(this.rowsFor('disability'), 'disability');
    const yes = rows.find(r => r[0] === 'Yes')?.[1] || 0;
    const no = rows.find(r => r[0] === 'No')?.[1] || 0;
    const pct = this.share(yes, yes + no);
    this.charts.disability.setOption({
      animationDuration: 900,
      tooltip: hudTooltip({
        trigger: 'item',
        formatter: (p: any) => tooltipTitle(p.name === 'Yes' ? 'Persons with disability' : 'Without disability')
          + tooltipLine('Participants', `${formatCount(p.value)} (${p.percent}%)`, true)
          + tooltipHint(selected === p.name ? 'Click to clear filter' : 'Click to filter')
      }),
      graphic: [
        {
          type: 'text', left: 'center', top: '50%', silent: true,
          style: {
            text: `${pct.toFixed(pct < 10 ? 2 : 1)}%`, align: 'center', fill: '#ffffff', fontSize: 30, fontWeight: 700,
            textShadowColor: 'rgba(52,211,153,0.8)', textShadowBlur: 16
          }
        },
        {
          type: 'text', left: 'center', top: '66%', silent: true,
          style: { text: `${formatCount(yes)} persons with disability`, align: 'center', fill: INK.secondary, fontSize: 12 }
        }
      ],
      series: [{
        type: 'pie',
        radius: ['78%', '100%'],
        center: ['50%', '72%'],
        startAngle: 180,
        endAngle: 360,
        padAngle: 1,
        cursor: 'pointer',
        label: { show: false },
        itemStyle: { borderRadius: 6 },
        emphasis: { scale: true, scaleSize: 5 },
        data: [
          {
            name: 'Yes', value: yes,
            itemStyle: { color: gradient(NEON.emerald), shadowBlur: 16, shadowColor: NEON.emerald[0], opacity: selected && selected !== 'Yes' ? 0.3 : 1 }
          },
          {
            name: 'No', value: no,
            itemStyle: { color: 'rgba(148,163,184,0.18)', opacity: selected && selected !== 'No' ? 0.3 : 1 }
          }
        ]
      }]
    }, true);
  }

  private renderHeatmap(): void {
    // Social category x organization type, over the fully filtered rows. Brighter = more participants.
    const cats = this.totalsBy(this.filtered, 'category').map(r => r[0]);
    const types = this.totalsBy(this.filtered, 'organizationType').map(r => r[0]);
    this.heatCats = cats;
    this.heatTypes = types;
    const focused = this.filters.category && this.filters.organizationType;
    const cell = new Map<string, number>();
    this.filtered.forEach(r => {
      const k = `${r.category}|${r.organizationType}`;
      cell.set(k, (cell.get(k) || 0) + r.participants);
    });
    const data: [number, number, number][] = [];
    types.forEach((t, x) => cats.forEach((c, y) => data.push([x, y, cell.get(`${c}|${t}`) || 0])));
    const max = Math.max(1, ...data.map(d => d[2]));

    this.charts.heatmap.setOption({
      animationDuration: 700,
      grid: { left: 8, right: 16, top: 8, bottom: 56, containLabel: true },
      tooltip: hudTooltip({
        trigger: 'item',
        formatter: (p: any) => tooltipTitle(`${cats[p.value[1]]} · ${types[p.value[0]]}`)
          + tooltipLine('Participants', formatCount(p.value[2]), true)
          + tooltipLine('Share of all shown', `${this.share(p.value[2], this.kpis.total).toFixed(1)}%`, false)
          + tooltipHint(focused ? 'Click to clear the category and organization type filters' : 'Click to filter to this combination')
      }),
      xAxis: {
        type: 'category',
        data: types,
        splitArea: { show: false },
        axisTick: { show: false },
        axisLine: { show: false },
        axisLabel: { color: INK.secondary, fontSize: 11, interval: 0, width: 110, overflow: 'truncate', rotate: types.length > 6 ? 25 : 0 }
      },
      yAxis: {
        type: 'category',
        data: cats,
        axisTick: { show: false },
        axisLine: { show: false },
        axisLabel: { color: INK.secondary, fontSize: 12 }
      },
      visualMap: {
        min: 0,
        max,
        calculable: false,
        orient: 'horizontal',
        left: 'center',
        bottom: 0,
        itemWidth: 12,
        itemHeight: 220,
        text: [compactNumber(max), '0'],
        textStyle: { color: INK.muted, fontSize: 11 },
        // Sequential single hue: near-surface navy -> bright cyan.
        inRange: { color: ['#0b1730', '#0e4a63', '#0891b2', '#22d3ee', '#a5f3fc'] }
      },
      series: [{
        type: 'heatmap',
        cursor: 'pointer',
        data,
        itemStyle: { borderColor: '#0d162d', borderWidth: 3, borderRadius: 6 },
        label: {
          show: true,
          color: '#e6edf7',
          fontSize: 11,
          formatter: (p: any) => (p.value[2] ? compactNumber(p.value[2]) : '')
        },
        emphasis: { itemStyle: { shadowBlur: 16, shadowColor: 'rgba(34,211,238,0.7)' } }
      }]
    }, true);
  }
}
