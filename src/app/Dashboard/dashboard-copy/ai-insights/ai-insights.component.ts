import { Component, Input } from '@angular/core';
import { CommonServiceService } from '@app/_services/common-service.service';
import { APIS } from '@app/constants/constants';
import { DashboardFact, DashboardParticipantRow } from '../dashboard.models';
import { AiCard } from './ai-chart-card.component';
import { buildContext, runSpec, validateSpec } from './ai-chart.models';

const MAX_QUERY = 500;

@Component({
  selector: 'app-ai-insights',
  templateUrl: './ai-insights.component.html',
  styleUrls: ['../dashboard-copy.component.css', './ai-insights.component.css']
})
export class AiInsightsComponent {

  /** Date-filtered rows already loaded by the parent dashboard; AI charts are built from these. */
  @Input() facts: DashboardFact[] = [];
  @Input() demographics: DashboardParticipantRow[] = [];
  @Input() loading = false;

  query = '';
  asking = false;
  error = '';
  cards: AiCard[] = [];
  readonly maxQuery = MAX_QUERY;

  readonly examples = [
    'Programs by district',
    'Top 10 agencies by participants',
    'Monthly expenditure trend',
    'Participants by gender and social category',
    'Share of programs by status',
    'Women participants by agency'
  ];

  private nextId = 1;

  constructor(private commonService: CommonServiceService) { }

  ask(question: string = this.query): void {
    const q = question.trim().slice(0, MAX_QUERY);
    if (!q || this.asking) return;
    if (!this.facts.length && !this.demographics.length) {
      this.error = 'Dashboard data is still loading. Try again in a moment.';
      return;
    }
    this.query = q;
    this.asking = true;
    this.error = '';
    this.commonService.add(APIS.dashboard.aiChart, { query: q, context: buildContext(this.facts, this.demographics) }).subscribe({
      next: (res: any) => {
        this.asking = false;
        const checked = validateSpec(res?.data, this.facts, this.demographics);
        if (!checked.spec) {
          this.error = checked.error || 'Could not build a chart for that question.';
          return;
        }
        const result = runSpec(checked.spec, this.facts, this.demographics);
        this.cards = [{ id: this.nextId++, query: q, spec: checked.spec, result, createdAt: new Date() }, ...this.cards];
        this.query = '';
      },
      error: (err: any) => {
        this.asking = false;
        // ErrorInterceptor rethrows the server message (or status text) as a plain string.
        const message = typeof err === 'string' ? err : err?.error?.message || err?.message;
        this.error = message
          ? `AI request failed: ${message}`
          : 'The AI endpoint did not respond. Check that /dashboard/ai/chart is deployed on the backend.';
      }
    });
  }

  remove(id: number): void {
    this.cards = this.cards.filter(c => c.id !== id);
  }

  clearAll(): void {
    this.cards = [];
  }

  trackById(_: number, c: AiCard): number {
    return c.id;
  }
}
