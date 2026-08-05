import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest';
import { createDispatch, createNotifiers } from '../../src/notifications/dispatch';
import { Notifier } from '../../src/notifications/notifier';
import { Payload } from '../../src/notifications/payload';
import type { MonitorEvent } from '../../src/notifications/event';

const EVENT: MonitorEvent = {
  kind: 'up',
  target: 'https://spqr.app/api/_health',
  at: new Date('2026-08-03T12:00:00.000Z'),
};

class FakePayload extends Payload {
  constructor(private readonly destination: string) {
    super();
  }
  summary(): string {
    return this.destination;
  }
}

/** Succeeds or fails on demand, and records the events it was sent. */
class FakeNotifier extends Notifier<FakePayload> {
  readonly received: MonitorEvent[] = [];

  constructor(
    readonly name: string,
    private readonly failure: Error | null = null,
  ) {
    super();
  }

  protected render(event: MonitorEvent): FakePayload {
    this.received.push(event);
    return new FakePayload(`${this.name}-destination`);
  }

  protected deliver(): Promise<void> {
    return this.failure ? Promise.reject(this.failure) : Promise.resolve();
  }
}

describe('createDispatch', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  test('sends the event to every notifier', async () => {
    const a = new FakeNotifier('a');
    const b = new FakeNotifier('b');
    await createDispatch([a, b])(EVENT);
    expect(a.received).toEqual([EVENT]);
    expect(b.received).toEqual([EVENT]);
  });

  test('resolves when every notifier succeeds', async () => {
    await expect(createDispatch([new FakeNotifier('a')])(EVENT)).resolves.toBeUndefined();
  });

  test('resolves when only some notifiers fail', async () => {
    const dispatch = createDispatch([
      new FakeNotifier('a'),
      new FakeNotifier('b', new Error('502')),
    ]);
    await expect(dispatch(EVENT)).resolves.toBeUndefined();
  });

  test('logs each failure even when it resolves', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const dispatch = createDispatch([
      new FakeNotifier('a'),
      new FakeNotifier('b', new Error('502')),
      new FakeNotifier('c', new Error('timeout')),
    ]);
    await dispatch(EVENT);
    expect(spy).toHaveBeenCalledTimes(2);
  });

  // The AggregateError carries these to the caller, which logs them there.
  // Logging in both places is two full stack dumps per notifier per cycle for
  // as long as a total outage lasts.
  test('does not log individually when every notifier failed', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const dispatch = createDispatch([
      new FakeNotifier('a', new Error('502')),
      new FakeNotifier('b', new Error('timeout')),
    ]);
    await expect(dispatch(EVENT)).rejects.toBeInstanceOf(AggregateError);
    expect(spy).not.toHaveBeenCalled();
  });

  test('still delivers to healthy notifiers when one fails', async () => {
    const healthy = new FakeNotifier('a');
    const dispatch = createDispatch([new FakeNotifier('b', new Error('502')), healthy]);
    await dispatch(EVENT);
    expect(healthy.received).toEqual([EVENT]);
  });

  test('throws an AggregateError when every notifier fails', async () => {
    const dispatch = createDispatch([
      new FakeNotifier('a', new Error('502')),
      new FakeNotifier('b', new Error('timeout')),
    ]);
    await expect(dispatch(EVENT)).rejects.toBeInstanceOf(AggregateError);
  });

  test('keeps every cause in the AggregateError', async () => {
    const dispatch = createDispatch([
      new FakeNotifier('a', new Error('502')),
      new FakeNotifier('b', new Error('timeout')),
    ]);
    await dispatch(EVENT).then(
      () => expect.unreachable('should have thrown'),
      (err: unknown) => {
        expect(err).toBeInstanceOf(AggregateError);
        expect((err as AggregateError).errors).toHaveLength(2);
      },
    );
  });

  test('resolves with no notifiers configured', async () => {
    // Promise.allSettled([]).every(rejected) is true for an empty array, so a
    // naive "all failed" check would throw on every single cycle here.
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    await expect(createDispatch([])(EVENT)).resolves.toBeUndefined();
  });

  // The startup warning promises status changes "will only be logged", so the
  // empty branch has to actually log them.
  test('logs the event when no notifiers are configured', async () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    await createDispatch([])(EVENT);
    expect(spy).toHaveBeenCalledTimes(1);
    const line = String(spy.mock.calls[0]?.[0]);
    expect(line).toContain('up');
    expect(line).toContain('https://spqr.app/api/_health');
  });
});

describe('createNotifiers', () => {
  let envBackup: NodeJS.ProcessEnv;
  let warnings: string[];
  let logs: string[];

  // getSecret caches resolved _FILE values back into process.env, so every
  // suite that touches env has to snapshot and restore it.
  beforeEach(() => {
    envBackup = { ...process.env };
    for (const name of [
      'SLACK_CHANNEL',
      'SLACK_BOT_TOKEN',
      'SLACK_APP_TOKEN',
      'SLACK_SIGNING_SECRET',
      'SLACK_MENTION_USER',
      'NTFY_TOPIC',
      'NTFY_SERVER',
      'NTFY_TOKEN',
      'WEBHOOK_URL',
      'WEBHOOK_TOKEN',
    ]) {
      delete process.env[name];
      delete process.env[`${name}_FILE`];
    }
    warnings = [];
    logs = [];
    vi.spyOn(console, 'warn').mockImplementation((...args: unknown[]) => {
      warnings.push(JSON.stringify(args));
    });
    vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      logs.push(JSON.stringify(args));
    });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    process.env = envBackup;
    vi.restoreAllMocks();
  });

  // Nothing here may open a socket. Slack's fromEnv is synchronous and does
  // not connect, and send() is never called on a Slack notifier below.
  function names(): string[] {
    return createNotifiers().map(n => n.name);
  }

  function configureSlack(): void {
    process.env.SLACK_CHANNEL = '#dev';
    process.env.SLACK_BOT_TOKEN = 'xoxb-1';
    process.env.SLACK_APP_TOKEN = 'xapp-1';
    process.env.SLACK_SIGNING_SECRET = 'sig';
  }

  test('returns nothing when no backend is configured', () => {
    expect(names()).toEqual([]);
  });

  test('warns loudly when no backend is configured', () => {
    createNotifiers();
    expect(warnings).toHaveLength(1);
    expect(warnings.join('\n')).toContain('no notifiers configured');
  });

  test('names the variables that would enable a backend', () => {
    createNotifiers();
    const text = warnings.join('\n');
    expect(text).toContain('NTFY_TOPIC');
    expect(text).toContain('WEBHOOK_URL');
  });

  test('enables ntfy on NTFY_TOPIC alone', () => {
    process.env.NTFY_TOPIC = 'spqr-alerts';
    expect(names()).toEqual(['ntfy']);
  });

  test('enables webhook on WEBHOOK_URL alone', () => {
    process.env.WEBHOOK_URL = 'https://hooks.example.test/spqr';
    expect(names()).toEqual(['webhook']);
  });

  test('enables slack on full slack config, without connecting', () => {
    configureSlack();
    expect(names()).toEqual(['slack']);
  });

  test('builds every configured backend in a stable order', () => {
    configureSlack();
    process.env.NTFY_TOPIC = 'spqr-alerts';
    process.env.WEBHOOK_URL = 'https://hooks.example.test/spqr';
    expect(names()).toEqual(['slack', 'ntfy', 'webhook']);
  });

  test('omits slack when its credentials are incomplete', () => {
    process.env.SLACK_CHANNEL = '#dev';
    process.env.SLACK_BOT_TOKEN = 'xoxb-1';
    process.env.NTFY_TOPIC = 'spqr-alerts';
    expect(names()).toEqual(['ntfy']);
  });

  test('omits webhook when WEBHOOK_URL will not parse', () => {
    process.env.WEBHOOK_URL = 'hooks.example.test/spqr';
    process.env.NTFY_TOPIC = 'spqr-alerts';
    expect(names()).toEqual(['ntfy']);
  });

  test('does not warn when at least one backend is configured', () => {
    process.env.NTFY_TOPIC = 'spqr-alerts';
    createNotifiers();
    expect(warnings).toEqual([]);
  });

  test('logs which backends are enabled', () => {
    process.env.NTFY_TOPIC = 'spqr-alerts';
    process.env.WEBHOOK_URL = 'https://hooks.example.test/spqr';
    createNotifiers();
    expect(logs.join('\n')).toContain('notifiers enabled: ntfy, webhook');
  });
});
