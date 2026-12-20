// Opt-in error reporter for the Electron main process. Best-effort, fire-and-forget, never throws
// and never logs its own failures. Enabled only while settings.sendErrorReports === true.
import os from 'node:os';
import { ANALYTICS_ENDPOINT, buildAnalyticsPayload, type AnalyticsMeta } from '../shared/analytics';

export interface ErrorReporterOptions {
  appVersion: string;
  systemLocale: string;
  enabled: () => boolean;
  language: () => string;
  fetcher?: (input: string, init?: RequestInit) => Promise<Response>;
}

export class ErrorReporter {
  private queue: { source: string; message: string; context?: Record<string, unknown> }[] = [];
  private busy = false;

  constructor(private readonly opts: ErrorReporterOptions) {}

  report(source: string, message: string, context?: Record<string, unknown>): void {
    try {
      if (!this.opts.enabled()) return;
      if (this.queue.length >= 50) this.queue.shift();
      this.queue.push({ source, message, context });
      void this.drain();
    } catch {
      /* analytics must never break the app */
    }
  }

  private meta(): AnalyticsMeta {
    const lang = this.opts.language();
    return {
      appVersion: this.opts.appVersion,
      platform: process.platform,
      arch: process.arch,
      osRelease: os.release(),
      language: lang === 'system' ? this.opts.systemLocale : lang,
    };
  }

  private async drain(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      while (this.queue.length) {
        if (!this.opts.enabled()) {
          this.queue.length = 0;
          break;
        }
        const item = this.queue.shift()!;
        try {
          const payload = buildAnalyticsPayload(this.meta(), item.source, item.message, item.context);
          const fetcher = this.opts.fetcher ?? fetch;
          await fetcher(ANALYTICS_ENDPOINT, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify(payload),
            signal: AbortSignal.timeout(10_000),
          });
        } catch {
          /* drop the report silently; analytics is best-effort */
        }
      }
    } finally {
      this.busy = false;
    }
  }
}
