// Live traffic aggregation: 1 Hz Clash API /traffic samples → speed history (5 min ring),
// session totals, today's totals and 30-day daily buckets (persisted).
import type { DailyTraffic, TrafficPoint, TrafficState } from '../../shared/types';
import type { ClashClient } from './clash';

function todayKey(ts: number): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export class TrafficCollector {
  private history: TrafficPoint[] = [];
  private sessionUp = 0;
  private sessionDown = 0;
  private daily: DailyTraffic[];
  private todayKey: string;
  private upBps = 0;
  private downBps = 0;
  private stopStream: (() => void) | null = null;
  private attached = false;
  private lastSampleAt = 0;
  private dirty = false;
  private saveTimer: NodeJS.Timeout | null = null;
  private sessionActive = false;

  constructor(
    private opts: {
      loadDaily: () => DailyTraffic[];
      saveDaily: (daily: DailyTraffic[]) => void;
      onState: (s: TrafficState) => void;
      isSessionActive: () => boolean;
    },
  ) {
    // keep last 14+ days; store provides up to 30
    this.daily = opts.loadDaily();
    this.todayKey = todayKey(Date.now());
  }

  attach(client: ClashClient | null): void {
    this.detach();
    if (!client) return;
    this.attached = true;
    this.stopStream = client.trafficStream(
      (up, down) => this.onSample(up, down),
      (connected) => {
        if (!connected) this.upBps = this.downBps = 0;
      },
    );
  }

  detach(): void {
    if (this.stopStream) {
      try {
        this.stopStream();
      } catch {
        /* ignore */
      }
      this.stopStream = null;
    }
    if (this.attached) {
      this.attached = false;
      const hadSpeed = this.upBps !== 0 || this.downBps !== 0;
      this.upBps = 0;
      this.downBps = 0;
      // Publish the zeroed speed; otherwise the Stats screen keeps showing the last value after disconnect.
      if (hadSpeed) this.opts.onState(this.getState());
    }
  }

  /** Called when the tunnel session starts/stops so session counters reset exactly on connect. */
  setSessionActive(active: boolean): void {
    if (active && !this.sessionActive) {
      this.sessionUp = 0;
      this.sessionDown = 0;
    }
    this.sessionActive = active;
    this.opts.isSessionActive();
  }

  resetSession(): void {
    this.sessionUp = 0;
    this.sessionDown = 0;
  }

  private onSample(up: number, down: number): void {
    const now = Date.now();
    this.lastSampleAt = now;
    const u = Math.max(0, Math.round(up));
    const d = Math.max(0, Math.round(down));
    this.upBps = u;
    this.downBps = d;
    this.history.push({ t: now, up: u, down: d });
    if (this.history.length > 300) this.history.splice(0, this.history.length - 300);

    const active = this.opts.isSessionActive();
    if (active) {
      this.sessionUp += u;
      this.sessionDown += d;
    }
    const key = todayKey(now);
    if (key !== this.todayKey) {
      this.todayKey = key;
      if (!this.daily.some((x) => x.date === key)) this.daily.push({ date: key, up: 0, down: 0 });
      if (this.daily.length > 30) this.daily = this.daily.slice(-30);
    }
    let day = this.daily.find((x) => x.date === key);
    if (!day) {
      day = { date: key, up: 0, down: 0 };
      this.daily.push(day);
    }
    day.up += u;
    day.down += d;
    this.dirty = true;
    if (!this.saveTimer) {
      this.saveTimer = setTimeout(() => {
        this.saveTimer = null;
        this.flushDaily();
      }, 30_000);
    }
    this.opts.onState(this.getState());
  }

  flushDaily(): void {
    if (!this.dirty) return;
    this.dirty = false;
    try {
      this.opts.saveDaily(this.daily.map((d) => ({ ...d })));
    } catch {
      /* best effort */
    }
  }

  getState(): TrafficState {
    // Ensure the 14-day window ends today even if no traffic was recorded yet.
    const map = new Map(this.daily.map((d) => [d.date, d]));
    const daily: DailyTraffic[] = [];
    const now = new Date();
    for (let i = 29; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
      const k = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      const hit = map.get(k);
      daily.push(hit ? { ...hit } : { date: k, up: 0, down: 0 });
    }
    const today = daily[daily.length - 1];
    return {
      upBps: this.upBps,
      downBps: this.downBps,
      sessionUp: this.sessionUp,
      sessionDown: this.sessionDown,
      todayUp: today.up,
      todayDown: today.down,
      history: [...this.history],
      daily,
    };
  }

  dispose(): void {
    this.detach();
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.flushDaily();
  }
}
