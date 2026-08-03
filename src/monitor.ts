export type StatusChecker = () => Promise<boolean>;
export type Notifier = (text: string) => Promise<void>;

export interface MonitorOptions {
  /** Returns true when the monitored service is healthy. */
  check: StatusChecker;
  /** Delivers an alert. Failures are the notifier's problem, not ours. */
  notify: Notifier;
  /** Prefix for down alerts only, e.g. "Hey <@U123>!  ". Pass '' for none. */
  mentionText: string;
}

/**
 * Builds the per-interval check. State starts as "up", so a first successful
 * check is silent and only a transition back from down announces a recovery.
 * Down alerts are deliberately not deduplicated — they repeat every cycle.
 */
export function createRunCheck({ check, notify, mentionText }: MonitorOptions): () => Promise<void> {
  let lastState = true;

  return async (): Promise<void> => {
    const ok = await check();
    if (ok) {
      if (!lastState) {
        await notify(':white_check_mark: spqr.app is back online!');
      }
    } else {
      await notify(`:warning: ${mentionText}spqr.app seems to be down! :warning:`);
    }
    lastState = ok;
  };
}
