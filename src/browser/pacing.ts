import type { AccountPace, Pacing as PacingSettings } from '../shared/bridge';
import { pacingLimits } from '../shared/validation';

/** Time source. Tests supply a virtual clock so limits can be exercised without waiting. */
export interface Clock {
  now(): number;
  sleep(ms: number, signal?: AbortSignal): Promise<void>;
  random(): number;
}
export const systemClock: Clock = {
  now: () => Date.now(),
  random: () => Math.random(),
  sleep: (ms, signal) =>
    new Promise<void>((resolve, reject) => {
      if (signal?.aborted) return reject(new Error('Cancelled.'));
      const timer = setTimeout(
        () => {
          signal?.removeEventListener('abort', abort);
          resolve();
        },
        Math.max(0, ms),
      );
      const abort = () => {
        clearTimeout(timer);
        reject(new Error('Cancelled.'));
      };
      signal?.addEventListener('abort', abort, { once: true });
    }),
};
export interface PaceStore {
  get<T>(key: string, fallback: T): T;
  set(key: string, value: unknown): void;
}
interface PaceState {
  /** Page-load times in the last day, oldest first (epoch ms). */
  loads: number[];
  /** The random part of the delay before the next load, drawn once. */
  jitterMs?: number;
}
const HOUR = 3_600_000;
const localDay = (ms: number) => {
  const d = new Date(ms);
  return d.getFullYear() * 10_000 + (d.getMonth() + 1) * 100 + d.getDate();
};
const clamp = (value: number, limit: { min: number; max: number; initial: number }) =>
  Number.isFinite(value) ? Math.min(limit.max, Math.max(limit.min, value)) : limit.initial;

/**
 * Human-like pacing for one user. Every automated page load waits here first. The limits are
 * clamped again on each use, so no caller, setting or tool argument can exceed the hard bounds.
 */
export class Pacing {
  private waiting = new Map<string, number>();
  constructor(
    private store: PaceStore,
    private settings: () => PacingSettings,
    private clock: Clock = systemClock,
    private changed: () => void = () => {},
  ) {}
  config(): PacingSettings {
    const s = this.settings();
    return {
      minDelaySec: clamp(s.minDelaySec, pacingLimits.minDelaySec),
      jitterSec: clamp(s.jitterSec, pacingLimits.jitterSec),
      maxPerHour: clamp(s.maxPerHour, pacingLimits.maxPerHour),
      maxPerDay: clamp(s.maxPerDay, pacingLimits.maxPerDay),
      intraChapterDelayMs: clamp(s.intraChapterDelayMs, pacingLimits.intraChapterDelayMs),
      activeWorkers: clamp(s.activeWorkers, pacingLimits.activeWorkers),
    };
  }
  private key(accountId: string) {
    return 'pace:' + accountId;
  }
  private state(accountId: string): PaceState {
    const saved = this.store.get<PaceState>(this.key(accountId), { loads: [] });
    const now = this.clock.now();
    return {
      loads: (Array.isArray(saved.loads) ? saved.loads : [])
        .filter((t) => typeof t === 'number' && now - t < 24 * HOUR)
        // A load stamped later than now means the clock was set back. It still happened: count
        // it as just now, so no limit is forgotten.
        .map((t) => Math.min(t, now)),
      jitterMs: typeof saved.jitterMs === 'number' ? saved.jitterMs : undefined,
    };
  }
  /** The earliest time the account may load another page (epoch ms). */
  nextAllowedAt(accountId: string): number {
    const c = this.config(),
      s = this.state(accountId),
      now = this.clock.now();
    let at = now;
    const last = s.loads[s.loads.length - 1];
    if (last !== undefined) {
      if (s.jitterMs === undefined) {
        s.jitterMs = Math.round(this.clock.random() * c.jitterSec * 1000);
        this.store.set(this.key(accountId), s);
      }
      at = Math.max(at, last + c.minDelaySec * 1000 + s.jitterMs);
    }
    const lastHour = s.loads.filter((t) => now - t < HOUR);
    if (lastHour.length >= c.maxPerHour)
      at = Math.max(at, lastHour[lastHour.length - c.maxPerHour]! + HOUR);
    const today = s.loads.filter((t) => localDay(t) === localDay(now));
    if (today.length >= c.maxPerDay) {
      const midnight = new Date(now);
      midnight.setHours(24, 0, 5, 0);
      at = Math.max(at, midnight.getTime());
    }
    return at;
  }
  /** Wait until the account may load a page, then count the load. */
  async beforeLoad(accountId: string, signal?: AbortSignal): Promise<void> {
    for (;;) {
      if (signal?.aborted) throw new Error('Cancelled.');
      const at = this.nextAllowedAt(accountId),
        now = this.clock.now();
      if (at <= now) break;
      this.waiting.set(accountId, at);
      this.changed();
      try {
        await this.clock.sleep(at - now, signal);
      } finally {
        this.waiting.delete(accountId);
      }
    }
    const s = this.state(accountId);
    s.loads.push(this.clock.now());
    s.jitterMs = undefined;
    this.store.set(this.key(accountId), s);
    this.changed();
  }
  /** The short settle between two extractions from one loaded chapter. Not a page load. */
  async intraChapter(_accountId: string, signal?: AbortSignal): Promise<void> {
    await this.clock.sleep(this.config().intraChapterDelayMs, signal);
  }
  snapshot(accountId: string): AccountPace {
    const s = this.state(accountId),
      now = this.clock.now();
    const waiting = this.waiting.get(accountId);
    return {
      nextLoadAt: waiting && waiting > now ? new Date(waiting).toISOString() : undefined,
      loadsLastHour: s.loads.filter((t) => now - t < HOUR).length,
      loadsToday: s.loads.filter((t) => localDay(t) === localDay(now)).length,
    };
  }
  forget(accountId: string) {
    this.store.set(this.key(accountId), { loads: [] });
  }
}

/** The time one step of a scroll through a page is allowed for: the move, and a wait for more. */
const SCROLL_STEP_ALLOWANCE_MS = 1500;
/**
 * How long a scroll through a page may take. Every page gets `baseMs`. A page that is many
 * windows high gets the time its steps need, each step moving `stepShare` of a window, and never
 * more than `maxMs`: a fixed limit could not be met by a long chapter however well it loaded, and
 * every pull of it then ended unfinished.
 */
export function scrollBudget(
  page: { height: number; view: number },
  baseMs: number,
  maxMs: number,
  stepShare = 0.85,
): number {
  const step = Math.max(200, Math.floor(page.view * stepShare));
  const steps = Math.ceil(Math.max(0, page.height - page.view) / step) + 4;
  const needed = Number.isFinite(steps) ? steps * SCROLL_STEP_ALLOWANCE_MS + 30_000 : baseMs;
  return Math.max(baseMs, Math.min(Math.max(maxMs, baseMs), needed));
}
