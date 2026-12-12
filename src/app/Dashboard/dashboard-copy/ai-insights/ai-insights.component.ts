import { HttpClient } from '@angular/common/http';
import { Component, Input, NgZone, OnDestroy, OnInit } from '@angular/core';
import { CommonServiceService } from '@app/_services/common-service.service';
import { APIS } from '@app/constants/constants';
import { DashboardFact, DashboardParticipantRow } from '../dashboard.models';
import { AiCard } from './ai-chart-card.component';
import { buildContext, runSpec, validateSpec } from './ai-chart.models';
import { answer } from './insight-engine';
import { Insight, InsightData, INSIGHTS_DATA_URL } from './insight.models';

const MAX_QUERY = 500;
const MAX_HISTORY = 8;
/** How long the "analysing" steps show before a computed answer appears. */
const THINK_MS = 1100;

/** The answer on screen: a computed insight, or an AI-specified chart for free-form questions. */
type Answer = { id: number; insight?: Insight; card?: AiCard };

interface Suggestion { icon: string; title: string; hint: string; question: string; tone: string; }

@Component({
  selector: 'app-ai-insights',
  templateUrl: './ai-insights.component.html',
  styleUrls: ['../dashboard-copy.component.css', './ai-insights.component.css']
})
export class AiInsightsComponent implements OnInit, OnDestroy {

  /** Date-filtered rows already loaded by the parent dashboard; program and participant counts come from these. */
  @Input() facts: DashboardFact[] = [];
  @Input() demographics: DashboardParticipantRow[] = [];
  @Input() loading = false;

  query = '';
  asking = false;
  thinking = false;
  thinkStep = 0;
  error = '';
  current: Answer | null = null;
  history: string[] = [];
  voice = false;
  listening = false;
  data: InsightData | null = null;
  readonly maxQuery = MAX_QUERY;
  readonly thinkSteps = ['Reading the monthly progress report', 'Matching RAMP portal records', 'Composing your answer'];
  readonly speechInput = typeof window !== 'undefined' && !!((window as any).SpeechRecognition || (window as any).webkitSpeechRecognition);

  readonly suggestions: Suggestion[] = [
    { icon: 'fa-flag', title: "Telangana's achievement", hint: 'Programs, beneficiaries and expenditure vs target', question: 'Achievement of Telangana: programs, expenditure, beneficiaries', tone: 'cyan' },
    { icon: 'fa-building', title: 'Agency performance', hint: 'Every IA as a % of its own target', question: 'Performance of implementing agencies', tone: 'blue' },
    { icon: 'fa-chalkboard-teacher', title: 'Training vs target', hint: 'Programs completed and remaining', question: 'Training performance: completed vs target', tone: 'violet' },
    { icon: 'fa-female', title: 'Women coverage', hint: 'Share of women, by agency, caste and SHGs', question: 'Coverage of women compared to overall', tone: 'pink' },
    { icon: 'fa-users', title: 'SC / ST coverage', hint: 'Totals, agency-wise and within SHGs', question: 'SC / ST coverage by agency', tone: 'amber' },
    { icon: 'fa-rupee-sign', title: 'Expenditure split', hint: 'Training, salaries and other components', question: 'Expenditure split: training, salaries and others', tone: 'emerald' },
    { icon: 'fa-tasks', title: 'Non-training outputs', hint: 'Studies, platforms and handholding vs target', question: 'Non-training performance vs target', tone: 'violet' },
    { icon: 'fa-map-marked-alt', title: 'Udyam growth', hint: 'District-wise registrations since RAMP began', question: 'District-wise Udyam registration growth', tone: 'cyan' },
    { icon: 'fa-map-pin', title: 'Udyam: one district', hint: 'A district compared with the state', question: 'Udyam growth in Adilabad district', tone: 'pink' },
    { icon: 'fa-balance-scale', title: 'Compare districts', hint: 'Two or more districts side by side', question: 'Mulugu vs Nalgonda comparison', tone: 'amber' },
    { icon: 'fa-search', title: 'Agency deep-dive', hint: 'Figures and graphs for one IA', question: 'How is ALEAP performing?', tone: 'blue' },
    { icon: 'fa-award', title: 'Appreciation letters', hint: 'Recognise the best performers', question: 'Generate appreciation letters for good performers', tone: 'emerald' },
    { icon: 'fa-lightbulb', title: 'Suggestions', hint: 'Specific actions for weaker performers', question: 'Suggestions for weak performers', tone: 'amber' }
  ];

  private nextId = 1;
  private thinkTimers: any[] = [];
  private recognition: any;

  constructor(private commonService: CommonServiceService, private http: HttpClient, private zone: NgZone) { }

  ngOnInit(): void {
    this.http.get<InsightData>(INSIGHTS_DATA_URL).subscribe({
      next: d => this.data = d,
      error: () => this.error = 'Could not load the MPR data file (assets/data/ramp-insights.json).'
    });
  }

  ngOnDestroy(): void {
    this.thinkTimers.forEach(t => clearTimeout(t));
    this.recognition?.abort();
  }

  get greeting(): string {
    const h = new Date().getHours();
    return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
  }

  get busy(): boolean {
    return this.asking || this.thinking;
  }

  ask(question: string = this.query): void {
    const q = question.trim().slice(0, MAX_QUERY);
    if (!q || this.busy) return;
    if (this.loading || !this.data) {
      this.error = 'Dashboard data is still loading. Try again in a moment.';
      return;
    }
    this.query = q;
    this.error = '';
    this.remember(q);

    const insight = answer(q, { data: this.data, facts: this.facts, demo: this.demographics });
    if (insight) {
      this.think(() => {
        // Replace the previous answer so its charts never linger under the new question.
        this.current = { id: this.nextId++, insight };
        this.query = '';
      });
      return;
    }
    this.askAi(q);
  }

  clear(): void {
    this.current = null;
    this.history = [];
    this.error = '';
  }

  toggleListening(): void {
    if (this.listening) {
      this.recognition?.stop();
      return;
    }
    const Recognition = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!Recognition) return;
    this.recognition = new Recognition();
    this.recognition.lang = 'en-IN';
    this.recognition.interimResults = true;
    this.recognition.onresult = (e: any) => this.zone.run(() => {
      this.query = Array.from(e.results).map((r: any) => r[0].transcript).join(' ');
      if (e.results[e.results.length - 1].isFinal) this.ask(this.query);
    });
    this.recognition.onerror = () => this.zone.run(() => this.listening = false);
    this.recognition.onend = () => this.zone.run(() => this.listening = false);
    this.listening = true;
    this.recognition.start();
  }

  trackByTitle(_: number, s: Suggestion): string {
    return s.title;
  }

  /** Short "analysing" sequence before showing a computed answer. */
  private think(done: () => void): void {
    this.thinking = true;
    this.thinkStep = 0;
    const step = THINK_MS / this.thinkSteps.length;
    this.thinkSteps.forEach((_, i) => this.thinkTimers.push(setTimeout(() => this.thinkStep = i, i * step)));
    this.thinkTimers.push(setTimeout(() => {
      this.thinking = false;
      done();
    }, THINK_MS));
  }

  private remember(q: string): void {
    this.history = [q, ...this.history.filter(h => h.toLowerCase() !== q.toLowerCase())].slice(0, MAX_HISTORY);
  }

  /** Free-form questions: the backend turns the question into a chart spec, aggregated here from the dashboard rows. */
  private askAi(q: string): void {
    if (!this.facts.length && !this.demographics.length) {
      this.error = 'Dashboard data is still loading. Try again in a moment.';
      return;
    }
    this.asking = true;
    this.commonService.add(APIS.dashboard.aiChart, { query: q, context: buildContext(this.facts, this.demographics) }).subscribe({
      next: (res: any) => {
        this.asking = false;
        const checked = validateSpec(res?.data, this.facts, this.demographics);
        if (!checked.spec) {
          this.error = checked.error || 'Could not build a chart for that question.';
          return;
        }
        const result = runSpec(checked.spec, this.facts, this.demographics);
        this.current = { id: this.nextId++, card: { id: this.nextId, query: q, spec: checked.spec, result, createdAt: new Date() } };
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
}
