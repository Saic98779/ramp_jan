import { Component, ElementRef, HostListener, Input, OnDestroy, OnInit } from '@angular/core';
import { DashboardFact, DashboardParticipantRow } from '../dashboard.models';

/**
 * Floating AI assistant: a launcher button on every dashboard page and a full-screen panel holding AI Insights.
 * The host element is moved to <body> so the panel floats above the app shell (sidebar, header) regardless
 * of the layout's stacking contexts. The insights stay mounted after the first open, so the last answer survives.
 */
@Component({
  selector: 'app-ai-assistant',
  template: `
    <button type="button" class="ai-fab" *ngIf="!isOpen" (click)="open()" title="Ask RAMP AI (Ctrl + K)" aria-label="Open RAMP AI Insights">
      <span class="fab-halo" aria-hidden="true"></span>
      <span class="ai-orb small" aria-hidden="true"><span></span></span>
      <span class="fab-text">
        <strong>Ask RAMP AI</strong>
        <small>Insights · Ctrl K</small>
      </span>
    </button>

    <div class="ai-overlay" *ngIf="mounted" [class.open]="isOpen" [attr.aria-hidden]="!isOpen">
      <div class="ai-backdrop" (click)="close()"></div>
      <section class="ai-window" role="dialog" aria-modal="true" aria-labelledby="ai-window-title">
        <header class="ai-window-head">
          <div class="ai-brand">
            <span class="ai-orb" aria-hidden="true"><span></span></span>
            <div>
              <h1 id="ai-window-title">RAMP <span>AI Insights</span></h1>
              <p>Ask in plain words · answers from the monthly progress report and the RAMP portal</p>
            </div>
          </div>
          <div class="ai-window-tools">
            <span class="kbd-hint"><kbd>Esc</kbd> to close</span>
            <button type="button" class="ai-close" (click)="close()" title="Close" aria-label="Close AI Insights">
              <i class="fas fa-times"></i></button>
          </div>
        </header>
        <div class="ai-window-body">
          <app-ai-insights [facts]="facts" [demographics]="demographics" [loading]="loading"></app-ai-insights>
        </div>
      </section>
    </div>
  `,
  styleUrls: ['./ai-assistant.component.css']
})
export class AiAssistantComponent implements OnInit, OnDestroy {
  @Input() facts: DashboardFact[] = [];
  @Input() demographics: DashboardParticipantRow[] = [];
  @Input() loading = false;

  isOpen = false;
  /** Created on first open, then kept so the conversation is not lost on close. */
  mounted = false;

  constructor(private host: ElementRef<HTMLElement>) { }

  ngOnInit(): void {
    document.body.appendChild(this.host.nativeElement);
  }

  ngOnDestroy(): void {
    this.unlockScroll();
    this.host.nativeElement.remove();
  }

  open(): void {
    this.mounted = true;
    this.isOpen = true;
    document.body.style.overflow = 'hidden';
    // Focus the question box once the panel is painted.
    setTimeout(() => (this.host.nativeElement.querySelector('.ai-window input[name="query"]') as HTMLInputElement | null)?.focus(), 250);
  }

  close(): void {
    this.isOpen = false;
    this.unlockScroll();
  }

  @HostListener('document:keydown', ['$event'])
  onKey(e: KeyboardEvent): void {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      this.isOpen ? this.close() : this.open();
    } else if (e.key === 'Escape' && this.isOpen) {
      this.close();
    }
  }

  private unlockScroll(): void {
    document.body.style.overflow = '';
  }
}
