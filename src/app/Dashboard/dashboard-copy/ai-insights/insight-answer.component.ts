import { HttpClient } from '@angular/common/http';
import { ChangeDetectorRef, Component, Input, NgZone, OnChanges, OnDestroy } from '@angular/core';
import { APIS } from '@app/constants/constants';
import { Subscription } from 'rxjs';
import { formatUnit } from './insight-chart.component';
import { Figure, Insight } from './insight.models';

const CHARS_PER_TICK = 2;
const TICK_MS = 16;
const COUNT_UP_MS = 900;

/** Narration audio from the server, by chunk text, so replaying an answer costs no second request. */
const audioCache = new Map<string, string>();
/** Later narration chunks are batched up to this size; the first chunk is one sentence so playback starts quickly. */
const SPEECH_CHUNK_CHARS = 400;

/**
 * One answer, revealed in order: the narrative is typed out, then the figures count up,
 * then letters / suggestions and charts appear. "Skip" shows everything at once.
 */
@Component({
  selector: 'app-insight-answer',
  template: `
    <div class="panel insight-answer">
      <div class="panel-head">
        <div>
          <h2>{{ insight.title }}</h2>
          <p><i class="fas fa-magic"></i> “{{ insight.question }}”</p>
        </div>
        <div class="card-tools">
          <button type="button" class="hud-btn" *ngIf="speechSupported" (click)="toggleSpeech()"
                  [title]="speaking ? 'Stop reading' : 'Read aloud'" [attr.aria-label]="speaking ? 'Stop reading' : 'Read aloud'">
            <i class="fas" [ngClass]="speaking ? 'fa-stop' : 'fa-volume-up'"></i></button>
          <button type="button" class="hud-btn" *ngIf="stage < 3" (click)="skip()" title="Show the full answer now" aria-label="Skip animation">
            <i class="fas fa-forward"></i></button>
        </div>
      </div>

      <div class="insight-text" aria-live="polite">
        <p *ngFor="let line of typed; let i = index">{{ line }}<span class="caret" *ngIf="stage === 0 && i === typed.length - 1"></span></p>
      </div>

      <div class="insight-figures" *ngIf="stage >= 1">
        <div class="insight-figure" *ngFor="let f of insight.figures; let i = index" [ngClass]="f.tone || ''" [style.animation-delay.ms]="i * 90">
          <div class="fig-label">{{ f.label }}</div>
          <div class="fig-value">{{ display(f, shown[i]) }}</div>
          <div class="fig-bar" *ngIf="f.progress !== undefined"><span [style.width.%]="barWidth(f.progress) * countUp"></span></div>
          <div class="fig-sub" *ngIf="f.sub">{{ f.sub }}</div>
        </div>
      </div>

      <div class="insight-letters" *ngIf="stage >= 2 && insight.letters?.length">
        <article class="insight-letter" *ngFor="let l of insight.letters; let i = index" [style.animation-delay.ms]="i * 120">
          <div class="letter-head">
            <span class="letter-tag"><i class="fas fa-award"></i> {{ l.category }}</span>
            <span class="letter-score">{{ l.highlight }}</span>
          </div>
          <p class="letter-to">To the team at <strong>{{ l.agency }}</strong>,</p>
          <p *ngFor="let b of l.body">{{ b }}</p>
          <p class="letter-sign">With appreciation,<br>State Project Implementation Unit, RAMP Telangana</p>
        </article>
      </div>

      <div class="insight-suggestions" *ngIf="stage >= 2 && insight.suggestions?.length">
        <article class="insight-suggestion" *ngFor="let s of insight.suggestions; let i = index" [style.animation-delay.ms]="i * 120">
          <div class="letter-head">
            <strong>{{ s.agency }}</strong>
            <span class="letter-score">{{ s.headline }}</span>
          </div>
          <ul><li *ngFor="let p of s.points">{{ p }}</li></ul>
        </article>
      </div>

      <div class="insight-charts" *ngIf="stage >= 3">
        <!-- A lone chart spans the full width instead of leaving an empty column beside it. -->
        <app-insight-chart *ngFor="let c of insight.charts" [block]="c" [class.wide]="c.wide || insight.charts.length === 1"></app-insight-chart>
      </div>

      <p class="ai-explain" *ngIf="stage >= 3"><i class="fas fa-database"></i> Sources: {{ insight.sources.join(' · ') }}</p>
    </div>
  `,
  styleUrls: ['../dashboard-copy.component.css', './ai-insights.component.css']
})
export class InsightAnswerComponent implements OnChanges, OnDestroy {
  @Input() insight!: Insight;
  /** Read the narrative aloud as soon as the answer appears. */
  @Input() autoSpeak = false;

  typed: string[] = [];
  shown: number[] = [];
  countUp = 0;
  stage = 0;   // 0 typing, 1 figures, 2 letters & suggestions, 3 charts
  speaking = false;
  readonly speechSupported = typeof window !== 'undefined' && ('Audio' in window || 'speechSynthesis' in window);

  private timer?: any;
  private timeouts: any[] = [];
  private audio?: HTMLAudioElement;
  private speechRequests: Subscription[] = [];
  private speechRun = 0;

  constructor(private zone: NgZone, private cdr: ChangeDetectorRef, private http: HttpClient) { }

  ngOnChanges(): void {
    this.stop();
    this.stopSpeech();
    this.typed = [''];
    this.shown = this.insight.figures.map(() => 0);
    this.countUp = 0;
    this.stage = 0;
    if (this.autoSpeak) this.speak();
    this.zone.runOutsideAngular(() => this.typeNext(0, 0));
  }

  ngOnDestroy(): void {
    this.stop();
    this.stopSpeech();
  }

  display(f: Figure, v: number): string {
    return formatUnit(v, f.unit);
  }

  barWidth(progress: number): number {
    return Math.max(2, Math.min(100, progress));
  }

  skip(): void {
    this.stop();
    this.typed = [...this.insight.lines];
    this.shown = this.insight.figures.map(f => f.value);
    this.countUp = 1;
    this.stage = 3;
  }

  toggleSpeech(): void {
    this.speaking ? this.stopSpeech() : this.speak();
  }

  private typeNext(line: number, pos: number): void {
    const lines = this.insight.lines;
    this.timer = setInterval(() => {
      pos = Math.min(lines[line].length, pos + CHARS_PER_TICK);
      this.typed[line] = lines[line].slice(0, pos);
      if (pos >= lines[line].length) {
        clearInterval(this.timer);
        if (line + 1 < lines.length) {
          this.typed.push('');
          this.later(() => this.typeNext(line + 1, 0), 180);
        } else {
          this.later(() => this.showFigures(), 250);
        }
      }
      this.cdr.detectChanges();
    }, TICK_MS);
  }

  private showFigures(): void {
    this.stage = 1;
    const start = performance.now();
    const step = () => {
      const t = Math.min(1, (performance.now() - start) / COUNT_UP_MS);
      this.countUp = 1 - Math.pow(1 - t, 3);
      this.shown = this.insight.figures.map(f => f.value * this.countUp);
      this.cdr.detectChanges();
      if (t < 1) this.timer = requestAnimationFrame(step);
      else {
        this.later(() => { this.stage = 2; this.cdr.detectChanges(); }, 150);
        this.later(() => this.zone.run(() => { this.stage = 3; }), 500);
      }
    };
    this.timer = requestAnimationFrame(step);
  }

  private later(fn: () => void, ms: number): void {
    this.timeouts.push(setTimeout(fn, ms));
  }

  private stop(): void {
    clearInterval(this.timer);
    cancelAnimationFrame(this.timer);
    this.timeouts.forEach(t => clearTimeout(t));
    this.timeouts = [];
  }

  /**
   * Natural voice from the server (OpenAI TTS); falls back to the browser's voice if that is unavailable.
   * Synthesis time grows with text length, so the narration is split into chunks that are all requested at once
   * and played in order: the first (one sentence) is ready in a second or two while the rest generate behind it.
   */
  private speak(): void {
    if (!this.speechSupported) return;
    // Rupee sign and "Cr" read poorly; spell them out for the voice.
    const text = this.insight.lines.join(' ').replace(/₹\s?([\d.,]+)\s?Cr/g, '$1 crore rupees').replace(/₹/g, 'rupees ');
    const chunks = splitForSpeech(text);
    if (!chunks.length) return;
    const run = ++this.speechRun;
    this.speaking = true;
    const urls = chunks.map(chunk => this.fetchAudio(chunk));
    urls.forEach(u => u.catch(() => undefined));   // failures are handled when that chunk's turn comes
    this.playChunk(run, chunks, urls, 0);
  }

  private fetchAudio(chunk: string): Promise<string> {
    const cached = audioCache.get(chunk);
    if (cached) return Promise.resolve(cached);
    return new Promise((resolve, reject) => {
      this.speechRequests.push(this.http.post(APIS.dashboard.aiSpeech, { text: chunk }, { responseType: 'blob' }).subscribe({
        next: blob => {
          const url = URL.createObjectURL(blob);
          audioCache.set(chunk, url);
          resolve(url);
        },
        error: reject
      }));
    });
  }

  private playChunk(run: number, chunks: string[], urls: Promise<string>[], i: number): void {
    if (run !== this.speechRun) return;
    if (i >= chunks.length) { this.zone.run(() => { this.speaking = false; }); return; }
    const fallback = () => { if (run === this.speechRun) this.speakWithBrowser(chunks.slice(i).join(' ')); };
    urls[i].then(url => {
      if (run !== this.speechRun) return;
      const audio = new Audio(url);
      this.audio = audio;
      audio.onended = () => this.playChunk(run, chunks, urls, i + 1);
      audio.onerror = fallback;
      audio.play().catch(() => this.zone.run(() => { this.speaking = false; }));
    }, fallback);
  }

  private speakWithBrowser(text: string): void {
    if (!('speechSynthesis' in window)) { this.zone.run(() => { this.speaking = false; }); return; }
    const synth = window.speechSynthesis;
    synth.cancel();
    const u = new SpeechSynthesisUtterance(text);
    const voice = pickFemaleVoice(synth.getVoices());
    if (voice) { u.voice = voice; u.lang = voice.lang; } else { u.lang = 'en-IN'; }
    // A touch slower than default with neutral pitch reads as calm and professional.
    u.rate = 0.95;
    u.pitch = 1;
    u.volume = 1;
    u.onend = u.onerror = () => this.zone.run(() => { this.speaking = false; });
    synth.speak(u);
  }

  private stopSpeech(): void {
    this.speechRun++;
    this.speechRequests.forEach(r => r.unsubscribe());
    this.speechRequests = [];
    if (this.audio) { this.audio.onended = this.audio.onerror = null; this.audio.pause(); this.audio = undefined; }
    if ('speechSynthesis' in window) window.speechSynthesis.cancel();
    this.speaking = false;
  }
}

// Chrome populates voices asynchronously; touch the list early so it is ready by the first answer.
if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
  window.speechSynthesis.getVoices();
  window.speechSynthesis.addEventListener?.('voiceschanged', () => window.speechSynthesis.getVoices());
}

/**
 * The Web Speech API exposes no gender, so female voices are matched by name, best first:
 * natural Indian English (Edge/Windows), other Indian English, then neural and standard English voices.
 */
const FEMALE_VOICES = [
  'Neerja', 'Heera', 'Veena', 'Lekha', 'Isha',
  'Jenny', 'Aria', 'Sonia', 'Libby', 'Natasha', 'Clara', 'Emma', 'Ava',
  'Google UK English Female', 'Google US English', 'Zira', 'Hazel', 'Susan', 'Catherine',
  'Samantha', 'Serena', 'Karen', 'Moira', 'Tessa', 'Fiona', 'Victoria', 'female'
];

function pickFemaleVoice(voices: SpeechSynthesisVoice[]): SpeechSynthesisVoice | null {
  const english = voices.filter(v => v.lang.toLowerCase().startsWith('en'));
  const score = (v: SpeechSynthesisVoice) => {
    const i = FEMALE_VOICES.findIndex(n => v.name.toLowerCase().includes(n.toLowerCase()));
    if (i < 0) return -1;
    const natural = /natural|neural|online/i.test(v.name) ? 0 : 0.5;
    return i + natural;
  };
  const ranked = english.map(v => ({ v, s: score(v) })).filter(x => x.s >= 0).sort((a, b) => a.s - b.s);
  return ranked[0]?.v || null;
}

/** First sentence alone, then whole sentences grouped up to SPEECH_CHUNK_CHARS. */
function splitForSpeech(text: string): string[] {
  const sentences = text.split(/(?<=[.!?])\s+/).map(t => t.trim()).filter(Boolean);
  const chunks: string[] = sentences.length ? [sentences[0]] : [];
  let current = '';
  for (const sentence of sentences.slice(1)) {
    if (current && current.length + sentence.length + 1 > SPEECH_CHUNK_CHARS) { chunks.push(current); current = ''; }
    current = current ? `${current} ${sentence}` : sentence;
  }
  if (current) chunks.push(current);
  return chunks;
}
