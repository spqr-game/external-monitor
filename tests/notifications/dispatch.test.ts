import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest';
import { createDispatch } from '../../src/notifications/dispatch';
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

  test('resolves silently with no notifiers configured', async () => {
    // Promise.allSettled([]).every(rejected) is true for an empty array, so a
    // naive "all failed" check would throw on every single cycle here.
    await expect(createDispatch([])(EVENT)).resolves.toBeUndefined();
  });
});
