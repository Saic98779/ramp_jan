import { AfterViewInit, Component, ElementRef, EventEmitter, Input, NgZone, OnChanges, OnDestroy, Output, ViewChild } from '@angular/core';
import { writeExport } from '../export.utils';
import { compactInr, compactNumber, echarts, formatCount, formatInr, gradient, hudTooltip, INK, NEON, SERIES, tooltipLine, tooltipTitle } from '../hud-chart.utils';
import { ChartResult, ChartSpec, DATASETS, describeFilters } from './ai-chart.models';

/** One generated chart: the question, the model's chart spec and the locally aggregated result. */
export interface AiCard {
  id: number;
  query: string;
  spec: ChartSpec;
  result: ChartResult;
  createdAt: Date;
}

@Component({
  selector: 'app-ai-chart-card',
  template: `
    <div class="panel ai-card">
      <div class="panel-head">
        <div>
          <h2>{{ card.spec.title }}</h2>
          <p>
            <i class="fas fa-magic"></i> “{{ card.query }}”
            <ng-container *ngIf="filters.length"> · {{ filterText }}</ng-container>
            <ng-container *ngIf="card.spec.limit && card.result.shownOf > card.result.labels.length">
              · top {{ card.result.labels.length }} of {{ card.result.shownOf }}</ng-container>
          </p>
        </div>
        <div class="card-tools">
          <button type="button" class="hud-btn" *ngIf="card.spec.chart !== 'kpi'" (click)="showData = !showData"
                  [title]="showData ? 'Show chart' : 'Show data'" [attr.aria-label]="showData ? 'Show chart' : 'Show data'">
            <i class="fas" [ngClass]="showData ? 'fa-chart-bar' : 'fa-table'"></i></button>
          <button type="button" class="hud-btn" (click)="exportCard()" title="Export to Excel" aria-label="Export to Excel">
            <i class="fas fa-file-excel"></i></button>
          <button type="button" class="hud-btn" (click)="remove.emit(card.id)" title="Remove" aria-label="Remove chart">
            <i class="fas fa-times"></i></button>
        </div>
      </div>

      <div class="ai-kpi" *ngIf="card.spec.chart === 'kpi'">
        <div class="kpi-value">{{ format(card.result.total) }}</div>
        <div class="kpi-foot">{{ metricLabel }}</div>
      </div>

      <div #chart class="chart h-340" [hidden]="card.spec.chart === 'kpi' || card.spec.chart === 'table' || showData"></div>

      <div class="table-wrap" *ngIf="card.spec.chart === 'table' || showData">
        <table class="hud-table">
          <thead>
            <tr>
              <th>{{ groupLabel }}</th>
              <th class="num" *ngFor="let s of card.result.series">{{ s.name }}</th>
            </tr>
          </thead>
          <tbody>
            <tr *ngFor="let l of card.result.labels; let i = index">
              <td>{{ l }}</td>
              <td class="num" *ngFor="let s of card.result.series">{{ format(s.values[i]) }}</td>
            </tr>
          </tbody>
        </table>
      </div>

      <p class="ai-explain" *ngIf="card.spec.explanation"><i class="fas fa-info-circle"></i> {{ card.spec.explanation }}</p>
    </div>
  `,
  styleUrls: ['../dashboard-copy.component.css', './ai-insights.component.css']
})
export class AiChartCardComponent implements OnChanges, AfterViewInit, OnDestroy {
  @Input() card!: AiCard;
  @Output() remove = new EventEmitter<number>();
  @ViewChild('chart') chartEl!: ElementRef<HTMLDivElement>;

  showData = false;
  private chart?: echarts.ECharts;
  private resizeObserver?: ResizeObserver;

  constructor(private zone: NgZone) { }

  get filters(): [string, string][] { return describeFilters(this.card.spec); }
  get filterText(): string { return this.filters.map(([k, v]) => `${k}: ${v}`).join(' · '); }
  get metricLabel(): string { return DATASETS[this.card.spec.dataset].metrics[this.card.spec.metric]; }
  get groupLabel(): string {
    const g = this.card.spec.groupBy;
    return g ? DATASETS[this.card.spec.dataset].dimensions[g] : '';
  }

  ngOnChanges(): void {
    this.render();
  }

  ngAfterViewInit(): void {
    this.zone.runOutsideAngular(() => {
      this.chart = echarts.init(this.chartEl.nativeElement, undefined, { renderer: 'canvas' });
      this.resizeObserver = new ResizeObserver(() => this.chart?.resize());
      this.resizeObserver.observe(this.chartEl.nativeElement);
    });
    this.render();
  }

  ngOnDestroy(): void {
    this.resizeObserver?.disconnect();
    this.chart?.dispose();
  }

  format(v: number): string {
    return this.card.spec.metric === 'expenditure' ? formatInr(v) : formatCount(v);
  }

  private compact(v: number): string {
    return this.card.spec.metric === 'expenditure' ? compactInr(v) : compactNumber(v);
  }

  exportCard(): void {
    const { spec, result } = this.card;
    const params: [string, string][] = [['Question', this.card.query], ['Dataset', DATASETS[spec.dataset].label], ...this.filters];
    if (spec.chart === 'kpi') {
      writeExport('AI_Chart.xlsx', 'AI Chart', spec.title, params, [this.metricLabel], [[result.total]]);
      return;
    }
    const header = [this.groupLabel, ...result.series.map(s => s.name)];
    const body = result.labels.map((l, i) => [l, ...result.series.map(s => Math.round(s.values[i] * 100) / 100)]);
    writeExport('AI_Chart.xlsx', 'AI Chart', spec.title, params, header, body);
  }

  private render(): void {
    if (!this.chart || !this.card) return;
    const { spec, result } = this.card;
    if (spec.chart === 'kpi' || spec.chart === 'table') return;
    const labels = result.labels;
    const total = result.total;
    const pct = (v: number) => (total ? `${((v / total) * 100).toFixed(1)}%` : '0%');
    const multi = result.series.length > 1;
    const color = (i: number) => (multi ? SERIES[i % SERIES.length] : NEON.cyan[0]);
    const tooltip = hudTooltip({
      trigger: spec.chart === 'pie' ? 'item' : 'axis',
      axisPointer: { type: 'shadow', shadowStyle: { color: 'rgba(34,211,238,0.06)' } },
      formatter: (ps: any) => {
        const list = Array.isArray(ps) ? ps : [ps];
        return tooltipTitle(list[0].name)
          + list.filter(p => p.value).map(p => tooltipLine(p.seriesName, `${this.format(p.value)} (${pct(p.value)})`, !multi)).join('');
      }
    });

    if (spec.chart === 'pie') {
      this.chart.setOption({
        animationDuration: 900,
        tooltip,
        legend: {
          type: 'scroll', orient: 'vertical', right: 0, top: 'middle', icon: 'circle', itemWidth: 8, itemHeight: 8,
          pageTextStyle: { color: INK.muted },
          textStyle: { color: INK.secondary, fontSize: 11, width: 200, overflow: 'truncate' },
          formatter: (name: string) => {
            const v = result.series[0].values[labels.indexOf(name)] || 0;
            return `${name}  ${this.compact(v)} (${pct(v)})`;
          }
        },
        series: [{
          type: 'pie',
          name: result.series[0].name,
          radius: ['46%', '72%'],
          center: ['28%', '50%'],
          itemStyle: { borderColor: '#0d162d', borderWidth: 2 },
          label: { show: true, position: 'center', color: INK.primary, fontSize: 13, fontWeight: 600, formatter: () => `${this.compact(total)}\n${this.metricLabel.toLowerCase()}` },
          emphasis: { scale: true, scaleSize: 6 },
          data: labels.map((l, i) => ({ name: l, value: result.series[0].values[i], itemStyle: { color: SERIES[i % SERIES.length] } }))
        }]
      }, true);
      return;
    }

    const horizontal = spec.chart === 'horizontalBar';
    const stacked = spec.chart === 'stackedBar';
    const line = spec.chart === 'line';
    const categoryAxis = {
      type: 'category',
      data: horizontal ? [...labels].reverse() : labels,
      axisTick: { show: false },
      axisLine: { lineStyle: { color: INK.axis } },
      boundaryGap: !line,
      axisLabel: horizontal
        ? { color: INK.secondary, fontSize: 11, width: 150, overflow: 'break', lineHeight: 14, margin: 10 }
        : { color: INK.secondary, fontSize: 11, rotate: labels.length > 8 ? 35 : 0, interval: 0, width: 100, overflow: 'truncate' }
    };
    const valueAxis = {
      type: 'value',
      axisLabel: { color: INK.muted, fontSize: 11, formatter: (v: number) => this.compact(v) },
      splitLine: { lineStyle: { color: INK.grid, type: 'dashed' } }
    };
    const showLabels = !multi && labels.length <= 24;
    this.chart.setOption({
      animationDuration: 900,
      tooltip,
      legend: multi ? { type: 'scroll', top: 0, icon: 'roundRect', itemWidth: 12, itemHeight: 8, textStyle: { color: INK.secondary, fontSize: 11 }, pageTextStyle: { color: INK.muted } } : undefined,
      grid: { left: horizontal ? 16 : 8, right: horizontal ? 90 : 20, top: multi ? 34 : 24, bottom: 8, containLabel: true },
      xAxis: horizontal ? valueAxis : categoryAxis,
      yAxis: horizontal ? categoryAxis : valueAxis,
      dataZoom: !horizontal && labels.length > 24 ? [{ type: 'inside' }, { type: 'slider', height: 16, bottom: 4, showDetail: false }] : [],
      series: result.series.map((s, i) => ({
        name: s.name,
        type: line ? 'line' : 'bar',
        stack: stacked ? 'total' : undefined,
        data: horizontal ? [...s.values].reverse() : s.values,
        smooth: line ? 0.3 : undefined,
        showSymbol: line ? labels.length <= 24 : undefined,
        barMaxWidth: 26,
        itemStyle: line
          ? { color: color(i) }
          : { color: multi ? color(i) : gradient(NEON.cyan, horizontal), borderRadius: stacked ? 0 : (horizontal ? [0, 6, 6, 0] : [6, 6, 0, 0]) },
        lineStyle: line ? { width: 3, color: color(i), shadowBlur: 12, shadowColor: color(i) } : undefined,
        areaStyle: line && !multi ? { color: 'rgba(34,211,238,0.12)' } : undefined,
        label: showLabels
          ? { show: true, position: horizontal ? 'right' : 'top', color: INK.primary, fontSize: 10, formatter: (p: any) => `${this.compact(p.value)} (${pct(p.value)})` }
          : undefined,
        emphasis: { focus: 'series' }
      }))
    }, true);
  }
}
