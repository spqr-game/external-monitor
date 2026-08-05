import type { Dispatch } from './notifications/event';

export type StatusChecker = () => Promise<boolean>;

export interface MonitorOptions {
  /** Returns true when the monitored service is healthy. */
  check: StatusChecker;
  /** Delivers one event to every configured backend. */
  notify: Dispatch;
  /** The URL being monitored; stamped onto every event. */
  target: string;
}

/**
 * Builds the per-interval check. State starts as "up", so a first successful
 * check is silent and only a transition back from down announces a recovery.
 * Down alerts are deliberately not deduplicated — they repeat every cycle.
 *
 * A rejected notification leaves lastState unadvanced on purpose: the
 * recovery is then retried on the next cycle rather than being lost.
 */
export function createRunCheck({ check, notify, target }: MonitorOptions): () => Promise<void> {
  let lastState = true;

  return async (): Promise<void> => {
    const ok = await check();
    if (ok) {
      if (!lastState) {
        await notify({ kind: 'up', target, at: new Date() });
      }
    } else {
      await notify({ kind: 'down', target, at: new Date() });
    }
    lastState = ok;
  };
}
