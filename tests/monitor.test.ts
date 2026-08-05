import { describe, test, expect } from 'vitest';
import { createRunCheck } from '../src/monitor';
import type { EventKind, MonitorEvent } from '../src/notifications/event';

const TARGET = 'https://spqr.app/api/_health';

/** Drives createRunCheck through a scripted sequence of health results. */
function harness() {
  const sent: MonitorEvent[] = [];
  let healthy = true;

  const runCheck = createRunCheck({
    check: () => Promise.resolve(healthy),
    notify: event => {
      sent.push(event);
      return Promise.resolve();
    },
    target: TARGET,
  });

  return {
    sent,
    kinds: (): EventKind[] => sent.map(e => e.kind),
    /** Runs one cycle with the service in the given state. */
    async cycle(isHealthy: boolean): Promise<void> {
      healthy = isHealthy;
      await runCheck();
    },
  };
}

describe('createRunCheck', () => {
  test('stays silent while the service is healthy', async () => {
    const h = harness();
    await h.cycle(true);
    await h.cycle(true);
    expect(h.kinds()).toEqual([]);
  });

  test('alerts on the first failure', async () => {
    const h = harness();
    await h.cycle(false);
    expect(h.kinds()).toEqual(['down']);
  });

  test('repeats the down alert every cycle while still down', async () => {
    const h = harness();
    await h.cycle(false);
    await h.cycle(false);
    await h.cycle(false);
    expect(h.kinds()).toEqual(['down', 'down', 'down']);
  });

  test('announces recovery exactly once', async () => {
    const h = harness();
    await h.cycle(false);
    await h.cycle(true);
    await h.cycle(true);
    expect(h.kinds()).toEqual(['down', 'up']);
  });

  test('handles repeated down/up flapping', async () => {
    const h = harness();
    await h.cycle(false);
    await h.cycle(true);
    await h.cycle(false);
    await h.cycle(true);
    expect(h.kinds()).toEqual(['down', 'up', 'down', 'up']);
  });

  test('starts in the up state, so a healthy first check is not a recovery', async () => {
    const h = harness();
    await h.cycle(true);
    expect(h.kinds()).toEqual([]);
  });

  test('never emits a startup event; that is the entry point\'s job', async () => {
    const h = harness();
    await h.cycle(false);
    await h.cycle(true);
    expect(h.kinds()).not.toContain('startup');
  });

  test('stamps every event with the target and a timestamp', async () => {
    const h = harness();
    await h.cycle(false);
    expect(h.sent[0]?.target).toBe(TARGET);
    expect(h.sent[0]?.at).toBeInstanceOf(Date);
  });

  test('propagates notifier failures to the caller', async () => {
    const runCheck = createRunCheck({
      check: () => Promise.resolve(false),
      notify: () => Promise.reject(new Error('all notifiers failed')),
      target: TARGET,
    });
    await expect(runCheck()).rejects.toThrow('all notifiers failed');
  });

  test('does not advance state when the check itself throws', async () => {
    const sent: MonitorEvent[] = [];
    let shouldThrow = true;
    const runCheck = createRunCheck({
      check: () => (shouldThrow ? Promise.reject(new Error('boom')) : Promise.resolve(false)),
      notify: event => {
        sent.push(event);
        return Promise.resolve();
      },
      target: TARGET,
    });

    await expect(runCheck()).rejects.toThrow('boom');
    expect(sent).toEqual([]);

    shouldThrow = false;
    await runCheck();
    expect(sent.map(e => e.kind)).toEqual(['down']);
  });

  test('retries the recovery when the up notification fails', async () => {
    const kinds: EventKind[] = [];
    let healthy = false;
    let failNotify = false;
    const runCheck = createRunCheck({
      check: () => Promise.resolve(healthy),
      notify: event => {
        if (failNotify) {
          return Promise.reject(new Error('all notifiers failed'));
        }
        kinds.push(event.kind);
        return Promise.resolve();
      },
      target: TARGET,
    });

    await runCheck();                              // down, delivered
    expect(kinds).toEqual(['down']);

    healthy = true;
    failNotify = true;
    await expect(runCheck()).rejects.toThrow();    // recovery failed to deliver

    failNotify = false;
    await runCheck();                              // still healthy: recovery retried
    expect(kinds).toEqual(['down', 'up']);
  });

  test('does not announce a recovery for an outage that was never delivered', async () => {
    const kinds: EventKind[] = [];
    let healthy = false;
    let failNotify = true;
    const runCheck = createRunCheck({
      check: () => Promise.resolve(healthy),
      notify: event => {
        if (failNotify) {
          return Promise.reject(new Error('all notifiers failed'));
        }
        kinds.push(event.kind);
        return Promise.resolve();
      },
      target: TARGET,
    });

    // The down alert never reached anyone, so there is nothing to recover from
    // as far as any notification channel is concerned.
    await expect(runCheck()).rejects.toThrow();
    healthy = true;
    failNotify = false;
    await runCheck();
    expect(kinds).toEqual([]);
  });
});
