import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest';
import { WebhookNotifier } from '../../src/notifications/webhook';
import type { MonitorEvent } from '../../src/notifications/event';
import { stubFetch } from '../helpers/stub-fetch';

const AT = new Date('2026-08-03T12:00:00.000Z');
const HOOK = 'https://example.test/hooks/T0000/secret-path';

function event(kind: MonitorEvent['kind']): MonitorEvent {
  return { kind, target: 'https://spqr.app/api/_health', at: AT };
}

/** render() is protected; tests reach it through a narrow subclass. */
class ProbeWebhook extends WebhookNotifier {
  probe(e: MonitorEvent) {
    return this.render(e);
  }
}

function notifier(token: string | null = null): ProbeWebhook {
  return new ProbeWebhook(HOOK, token);
}

describe('WebhookNotifier.render', () => {
  test('posts JSON to the configured URL', () => {
    const p = notifier().probe(event('down'));
    expect(p.url).toBe(HOOK);
    expect(p.headers['Content-Type']).toBe('application/json');
  });

  test('serialises the event with an ISO timestamp', () => {
    const body: unknown = JSON.parse(notifier().probe(event('down')).body);
    expect(body).toEqual({
      kind: 'down',
      target: 'https://spqr.app/api/_health',
      at: '2026-08-03T12:00:00.000Z',
    });
  });

  test('carries the event kind through for up and startup', () => {
    for (const kind of ['up', 'startup'] as const) {
      const body: unknown = JSON.parse(notifier().probe(event(kind)).body);
      expect(body).toMatchObject({ kind });
    }
  });

  test('omits the auth header when no token is configured', () => {
    expect(notifier().probe(event('down')).headers['Authorization']).toBeUndefined();
  });

  test('sends a bearer token when configured', () => {
    expect(notifier('hunter2').probe(event('down')).headers['Authorization']).toBe('Bearer hunter2');
  });

  test('summary names only the host, so a secret in the path stays out of logs', () => {
    const summary = notifier().probe(event('down')).summary();
    expect(summary).toBe('webhook example.test');
    expect(summary).not.toContain('secret-path');
  });

  // summary() runs inside Notifier.send()'s catch; throwing there would
  // destroy the original cause.
  test('summary does not throw on an unparseable URL', () => {
    const p = new ProbeWebhook('example.test/hooks', null).probe(event('down'));
    expect(() => p.summary()).not.toThrow();
    expect(p.summary()).toBe('webhook <invalid-url>');
  });
});

describe('WebhookNotifier.send', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test('delivers over HTTP', async () => {
    const calls = stubFetch(() => Promise.resolve(new Response(null, { status: 202 })));
    await notifier().send(event('up'));
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(HOOK);
    expect(calls[0]?.init?.method).toBe('POST');
  });

  test('throws with the destination when delivery fails', async () => {
    stubFetch(() => Promise.resolve(new Response('nope', { status: 500 })));
    await expect(notifier().send(event('down'))).rejects.toThrow(
      'webhook failed sending to webhook example.test',
    );
  });
});

describe('WebhookNotifier.fromEnv', () => {
  let envBackup: NodeJS.ProcessEnv;

  beforeEach(() => {
    envBackup = { ...process.env };
    delete process.env.WEBHOOK_URL;
    delete process.env.WEBHOOK_TOKEN;
  });

  afterEach(() => {
    process.env = envBackup;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  test('returns null when WEBHOOK_URL is absent', () => {
    expect(WebhookNotifier.fromEnv()).toBeNull();
  });

  // Failing at boot beats failing silently every five minutes, and beats
  // letting summary() throw inside the error handler.
  test('returns null and logs when WEBHOOK_URL has no scheme', () => {
    process.env.WEBHOOK_URL = 'hooks.example.com/spqr';
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(WebhookNotifier.fromEnv()).toBeNull();
    expect(spy).toHaveBeenCalled();
  });

  test('does not put the malformed URL in the log line', () => {
    process.env.WEBHOOK_URL = 'hooks.example.com/spqr/hunter2';
    const logged: string[] = [];
    vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      logged.push(JSON.stringify(args));
    });
    WebhookNotifier.fromEnv();
    expect(logged).toHaveLength(1);
    expect(logged.join('\n')).not.toContain('hunter2');
  });

  test('activates on WEBHOOK_URL alone and posts there', async () => {
    process.env.WEBHOOK_URL = HOOK;
    const calls = stubFetch(() => Promise.resolve(new Response(null, { status: 200 })));
    await WebhookNotifier.fromEnv()?.send(event('down'));
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(HOOK);
  });

  test('sends the token configured in the environment', async () => {
    process.env.WEBHOOK_URL = HOOK;
    process.env.WEBHOOK_TOKEN = 'hunter2';
    const calls = stubFetch(() => Promise.resolve(new Response(null, { status: 200 })));
    await WebhookNotifier.fromEnv()?.send(event('down'));
    expect(calls).toHaveLength(1);
    const headers = calls[0]?.init?.headers as Record<string, string> | undefined;
    expect(headers?.['Authorization']).toBe('Bearer hunter2');
  });
});
