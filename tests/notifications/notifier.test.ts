import { describe, test, expect } from 'vitest';
import { Notifier } from '../../src/notifications/notifier';
import { Payload } from '../../src/notifications/payload';
import { eventHost, type MonitorEvent } from '../../src/notifications/event';

const AT = new Date('2026-08-03T12:00:00.000Z');

function event(kind: MonitorEvent['kind']): MonitorEvent {
  return { kind, target: 'https://example.test/api/_health', at: AT };
}

class TestPayload extends Payload {
  constructor(readonly destination: string) {
    super();
  }
  summary(): string {
    return this.destination;
  }
}

/** Records the order render/deliver were called in, and can fail delivery. */
class TestNotifier extends Notifier<TestPayload> {
  readonly name = 'test';
  readonly calls: string[] = [];

  constructor(private readonly failure: Error | null = null) {
    super();
  }

  protected render(e: MonitorEvent): TestPayload {
    this.calls.push(`render:${e.kind}`);
    return new TestPayload('test-destination');
  }

  protected deliver(payload: TestPayload): Promise<void> {
    this.calls.push(`deliver:${payload.destination}`);
    return this.failure ? Promise.reject(this.failure) : Promise.resolve();
  }
}

describe('eventHost', () => {
  test('reduces the monitored URL to a bare hostname', () => {
    expect(eventHost(event('down'))).toBe('example.test');
  });
});

describe('Notifier.send', () => {
  test('renders before delivering', async () => {
    const n = new TestNotifier();
    await n.send(event('down'));
    expect(n.calls).toEqual(['render:down', 'deliver:test-destination']);
  });

  test('resolves when delivery succeeds', async () => {
    await expect(new TestNotifier().send(event('up'))).resolves.toBeUndefined();
  });

  test('wraps a delivery failure with the notifier name and destination', async () => {
    const n = new TestNotifier(new Error('502 bad gateway'));
    await expect(n.send(event('down'))).rejects.toThrow('test failed sending to test-destination');
  });

  test('preserves the original error as cause', async () => {
    const original = new Error('502 bad gateway');
    const n = new TestNotifier(original);
    await expect(n.send(event('down'))).rejects.toMatchObject({ cause: original });
  });

  test('does not call deliver when render throws', async () => {
    class Broken extends Notifier<TestPayload> {
      readonly name = 'broken';
      delivered = false;
      protected render(): TestPayload {
        throw new Error('bad event');
      }
      protected deliver(): Promise<void> {
        this.delivered = true;
        return Promise.resolve();
      }
    }
    const b = new Broken();
    await expect(b.send(event('down'))).rejects.toThrow('bad event');
    expect(b.delivered).toBe(false);
  });
});

describe('heterogeneous notifier arrays', () => {
  test('a Notifier<Payload>[] holds notifiers with different payload types', () => {
    class OtherPayload extends Payload {
      summary(): string {
        return 'other';
      }
    }
    class OtherNotifier extends Notifier<OtherPayload> {
      readonly name = 'other';
      protected render(): OtherPayload {
        return new OtherPayload();
      }
      protected deliver(): Promise<void> {
        return Promise.resolve();
      }
    }
    // The point of this test is that it typechecks at all.
    const all: Notifier<Payload>[] = [new TestNotifier(), new OtherNotifier()];
    expect(all.map(n => n.name)).toEqual(['test', 'other']);
  });
});
