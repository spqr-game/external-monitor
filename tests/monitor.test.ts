import { describe, test, expect } from 'vitest';
import { createRunCheck } from '../src/monitor';

const DOWN = ':warning: spqr.app seems to be down! :warning:';
const UP = ':white_check_mark: spqr.app is back online!';

/** Drives createRunCheck through a scripted sequence of health results. */
function harness(mentionText = '') {
  const sent: string[] = [];
  let healthy = true;

  const runCheck = createRunCheck({
    check: () => Promise.resolve(healthy),
    notify: (text: string) => {
      sent.push(text);
      return Promise.resolve();
    },
    mentionText,
  });

  return {
    sent,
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
    expect(h.sent).toEqual([]);
  });

  test('alerts on the first failure', async () => {
    const h = harness();
    await h.cycle(false);
    expect(h.sent).toEqual([DOWN]);
  });

  test('repeats the down alert every cycle while still down', async () => {
    const h = harness();
    await h.cycle(false);
    await h.cycle(false);
    await h.cycle(false);
    expect(h.sent).toEqual([DOWN, DOWN, DOWN]);
  });

  test('announces recovery exactly once', async () => {
    const h = harness();
    await h.cycle(false);
    await h.cycle(true);
    await h.cycle(true);
    expect(h.sent).toEqual([DOWN, UP]);
  });

  test('handles repeated down/up flapping', async () => {
    const h = harness();
    await h.cycle(false);
    await h.cycle(true);
    await h.cycle(false);
    await h.cycle(true);
    expect(h.sent).toEqual([DOWN, UP, DOWN, UP]);
  });

  test('starts in the up state, so a healthy first check is not a recovery', async () => {
    const h = harness();
    await h.cycle(true);
    expect(h.sent).toEqual([]);
  });

  test('includes the mention only in down alerts', async () => {
    const h = harness('Hey <@U123>!  ');
    await h.cycle(false);
    await h.cycle(true);
    expect(h.sent).toEqual([
      ':warning: Hey <@U123>!  spqr.app seems to be down! :warning:',
      UP,
    ]);
  });

  test('propagates notifier failures to the caller', async () => {
    const runCheck = createRunCheck({
      check: () => Promise.resolve(false),
      notify: () => Promise.reject(new Error('slack exploded')),
      mentionText: '',
    });
    await expect(runCheck()).rejects.toThrow('slack exploded');
  });

  test('does not advance state when the check itself throws', async () => {
    const sent: string[] = [];
    let shouldThrow = true;
    const runCheck = createRunCheck({
      check: () => (shouldThrow ? Promise.reject(new Error('boom')) : Promise.resolve(false)),
      notify: (text: string) => {
        sent.push(text);
        return Promise.resolve();
      },
      mentionText: '',
    });

    await expect(runCheck()).rejects.toThrow('boom');
    expect(sent).toEqual([]);

    shouldThrow = false;
    await runCheck();
    expect(sent).toEqual([DOWN]);
  });
});
