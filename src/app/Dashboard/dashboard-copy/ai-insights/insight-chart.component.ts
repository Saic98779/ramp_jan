import { AfterViewInit, Component, ElementRef, Input, NgZone, OnDestroy, ViewChild } from '@angular/core';
import { writeExport } from '../export.utils';
import { compactNumber, echarts, formatCount, gradient, hudTooltip, INK, NEON, SERIES, tooltipLine, tooltipTitle } from '../hud-chart.utils';
import { ChartBlock, Unit } from './insight.models';

export function formatUnit(v: number, unit: Unit, compact = false): string {
  if (unit === 'cr') return `₹${(v || 0).toFixed(2)} Cr`;
  if (unit === 'pct') return `${Math.round(v || 0)}%`;
  return compact ? compactNumber(v) : formatCount(v);
}

/** Renders one ChartBlock from an insight answer. */
@Component({
  selector: 'app-insight-chart',
  template: `
    <div class="panel insight-chart" [class.wide]="block.wide">
      <div class="panel-head">
        <div>
          <h2>{{ block.title }}</h2>
          <p *ngIf="block.subtitle">{{ block.subtitle }}</p>
        </div>
        <button type="button" class="hud-btn" (click)="exportData()" title="Export to Excel" aria-label="Export chart data to Excel">
          <i class="fas fa-file-excel"></i></button>
      </div>
      <div #chart class="chart" [style.height.px]="height"></div>
    </div>
  `,
  styleUrls: ['../dashboard-copy.component.css', './ai-insights.component.css']
})
export class InsightChartComponent implements AfterViewInit, OnDestroy {
  @Input() block!: ChartBlock;
  @ViewChild('chart') chartEl!: ElementRef<HTMLDivElement>;

  private chart?: echarts.ECharts;
  private resizeObserver?: ResizeObserver;

  constructor(private zone: NgZone) { }

  get height(): number {
    const horizontal = ['hbar', 'groupedH', 'stackedH'].includes(this.block.kind);
    if (!horizontal) return 320;
    const rows = this.block.labels.length * (this.block.kind === 'groupedH' ? this.block.series.length : 1);
    return Math.max(260, Math.min(640, 60 + rows * (this.block.kind === 'groupedH' ? 12 : 30)));
  }

  ngAfterViewInit(): void {
    this.zone.runOutsideAngular(() => {
      this.chart = echarts.init(this.chartEl.nativeElement, undefined, { renderer: 'canvas' });
      this.resizeObserver = new ResizeObserver(() => this.chart?.resize());
      this.resizeObserver.observe(this.chartEl.nativeElement);
      this.chart.setOption(this.option(), true);
    });
  }

  ngOnDestroy(): void {
    this.resizeObserver?.disconnect();
    this.chart?.dispose();
  }

  exportData(): void {
    const b = this.block;
    const header = ['Category', ...b.series.map(s => s.name)];
    const body = b.labels.map((l, i) => [l, ...b.series.map(s => Math.round((s.values[i] || 0) * 100) / 100)]);
    const unit = b.unit === 'cr' ? 'Rs crore' : b.unit === 'pct' ? 'Percent' : 'Count';
    writeExport('AI_Insight.xlsx', 'AI Insight', b.title, [['Units', unit], ...(b.subtitle ? [['Note', b.subtitle] as [string, string]] : [])], header, body);
  }

  private fmt = (v: number, compact = false) => formatUnit(v, this.block.unit, compact);

  private option(): any {
    const b = this.block;
    const multi = b.series.length > 1;
    const color = (i: number) => SERIES[i % SERIES.length];

    if (b.kind === 'pie' || b.kind === 'donut') {
      const values = b.series[0].values;
      const total = values.reduce((a, v) => a + (v || 0), 0);
      const share = (v: number) => (total ? `${((v / total) * 100).toFixed(1)}%` : '0%');
      return {
        animationDuration: 1000,
        tooltip: hudTooltip({ trigger: 'item', formatter: (p: any) => tooltipTitle(p.name) + tooltipLine(b.series[0].name, `${this.fmt(p.value)} (${share(p.value)})`, true) }),
        legend: {
          type: 'scroll', orient: 'vertical', right: 0, top: 'middle', icon: 'circle', itemWidth: 8, itemHeight: 8,
          pageTextStyle: { color: INK.muted }, textStyle: { color: INK.secondary, fontSize: 11, width: 170, overflow: 'truncate' },
          formatter: (name: string) => `${name}  ${share(values[b.labels.indexOf(name)] || 0)}`
        },
        series: [{
          type: 'pie', name: b.series[0].name,
          radius: b.kind === 'donut' ? ['48%', '74%'] : ['0%', '72%'],
          center: ['30%', '50%'],
          itemStyle: { borderColor: '#0d162d', borderWidth: 2 },
          label: b.kind === 'donut'
            ? { show: true, position: 'center', color: INK.primary, fontSize: 13, fontWeight: 600, formatter: () => this.fmt(total, true) }
            : { show: true, color: INK.primary, fontSize: 11, formatter: (p: any) => `${p.percent.toFixed(0)}%` },
          labelLine: { show: b.kind === 'pie', length: 6, length2: 6 },
          emphasis: { scale: true, scaleSize: 6 },
          data: b.labels.map((l, i) => ({ name: l, value: values[i], itemStyle: { color: color(i) } }))
        }]
      };
    }

    const horizontal = ['hbar', 'groupedH', 'stackedH'].includes(b.kind);
    const stacked = b.kind === 'stackedH';
    const line = b.kind === 'line';
    const labels = horizontal ? [...b.labels].reverse() : b.labels;
    const categoryAxis = {
      type: 'category', data: labels, axisTick: { show: false }, axisLine: { lineStyle: { color: INK.axis } }, boundaryGap: !line,
      axisLabel: horizontal
        // Long names wrap onto a second line; truncated labels get mis-measured and clipped at the left edge.
        ? { color: INK.secondary, fontSize: 11, width: 170, overflow: 'break', lineHeight: 14, margin: 10 }
        : { color: INK.secondary, fontSize: 11, rotate: labels.length > 8 ? 35 : 0, interval: 0, width: 110, overflow: 'truncate' }
    };
    const valueAxis = {
      type: 'value', axisLabel: { color: INK.muted, fontSize: 11, formatter: (v: number) => this.fmt(v, true) },
      splitLine: { lineStyle: { color: INK.grid, type: 'dashed' } }
    };
    const showLabels = !stacked && b.labels.length * b.series.length <= 36;
    const ref = b.reference;
    return {
      animationDuration: 1000,
      tooltip: hudTooltip({
        trigger: 'axis', axisPointer: { type: 'shadow', shadowStyle: { color: 'rgba(34,211,238,0.06)' } },
        formatter: (ps: any) => {
          const list = Array.isArray(ps) ? ps : [ps];
          return tooltipTitle(list[0].name) + list.map((p: any) => tooltipLine(p.seriesName, this.fmt(p.value), !multi)).join('');
        }
      }),
      legend: multi ? { top: 0, icon: 'roundRect', itemWidth: 12, itemHeight: 8, textStyle: { color: INK.secondary, fontSize: 11 } } : undefined,
      grid: { left: horizontal ? 16 : 8, right: horizontal ? 70 : 20, top: multi ? 32 : 18, bottom: 8, containLabel: true },
      xAxis: horizontal ? valueAxis : categoryAxis,
      yAxis: horizontal ? categoryAxis : valueAxis,
      series: b.series.map((s, i) => ({
        name: s.name,
        type: line ? 'line' : 'bar',
        stack: stacked ? 'total' : undefined,
        data: horizontal ? [...s.values].reverse() : s.values,
        smooth: line ? 0.3 : undefined,
        barMaxWidth: multi ? 14 : 24,
        barGap: '15%',
        itemStyle: line
          ? { color: NEON.cyan[0] }
          : { color: multi ? color(i) : gradient(NEON.cyan, horizontal), borderRadius: stacked ? 0 : (horizontal ? [0, 5, 5, 0] : [5, 5, 0, 0]) },
        lineStyle: line ? { width: 3, color: NEON.cyan[0], shadowBlur: 12, shadowColor: NEON.cyan[0] } : undefined,
        areaStyle: line ? { color: 'rgba(34,211,238,0.12)' } : undefined,
        label: showLabels
          ? { show: true, position: horizontal ? 'right' : 'top', color: INK.primary, fontSize: 10, formatter: (p: any) => this.fmt(p.value, true) }
          : undefined,
        markLine: ref && i === 0 ? {
          silent: true, symbol: 'none', lineStyle: { color: NEON.amber[0], type: 'dashed', width: 1.5 },
          label: { color: NEON.amber[0], fontSize: 10, formatter: ref.label },
          data: [horizontal ? { xAxis: ref.value } : { yAxis: ref.value }]
        } : undefined,
        emphasis: { focus: 'series' }
      }))
    };
  }
}
