import type { Dispatch, MonitorEvent } from './event';
import type { Notifier } from './notifier';
import type { Payload } from './payload';
import { SlackNotifier } from './slack';
import { NtfyNotifier } from './ntfy';
import { WebhookNotifier } from './webhook';

/**
 * Builds every backend whose config is present. A backend with no config sits
 * out silently; partial config warns from inside that backend's fromEnv.
 */
export async function createNotifiers(): Promise<Notifier<Payload>[]> {
  const notifiers: Notifier<Payload>[] = [];

  const slack = await SlackNotifier.fromEnv();
  if (slack) {
    notifiers.push(slack);
  }
  const ntfy = NtfyNotifier.fromEnv();
  if (ntfy) {
    notifiers.push(ntfy);
  }
  const webhook = WebhookNotifier.fromEnv();
  if (webhook) {
    notifiers.push(webhook);
  }

  if (notifiers.length === 0) {
    console.warn(
      'no notifiers configured: status changes will only be logged. ' +
        'Set the SLACK_* vars, NTFY_TOPIC or WEBHOOK_URL to enable notifications.',
    );
  } else {
    console.log(`notifiers enabled: ${notifiers.map(n => n.name).join(', ')}`);
  }
  return notifiers;
}

/**
 * Fans one event out to every notifier in parallel and rejects only if all of
 * them failed. Rejecting propagates to the monitor, which then leaves
 * lastState unadvanced so a lost recovery is retried next cycle. Resolving
 * after a partial failure is what stops the healthy channels receiving a
 * duplicate recovery.
 */
export function createDispatch(notifiers: readonly Notifier<Payload>[]): Dispatch {
  return async (event: MonitorEvent): Promise<void> => {
    // Promise.allSettled([]).every(rejected) is true, so without this an
    // unconfigured deployment would throw on every cycle.
    if (notifiers.length === 0) {
      return;
    }

    const results = await Promise.allSettled(notifiers.map(n => n.send(event)));
    const errors: unknown[] = results
      .filter((r): r is PromiseRejectedResult => r.status === 'rejected')
      .map(r => r.reason as unknown);

    for (const err of errors) {
      console.error('notifier failed:', err);
    }

    if (errors.length === notifiers.length) {
      throw new AggregateError(
        errors,
        `all ${notifiers.length} notifiers failed to send the ${event.kind} event`,
      );
    }
  };
}
