import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest';
import { NtfyNotifier } from '../../src/notifications/ntfy';
import type { MonitorEvent } from '../../src/notifications/event';
import { stubFetch } from '../helpers/stub-fetch';

const AT = new Date('2026-08-03T12:00:00.000Z');

function event(kind: MonitorEvent['kind']): MonitorEvent {
  return { kind, target: 'https://spqr.app/api/_health', at: AT };
}

/** render() is protected; tests reach it through a narrow subclass. */
class ProbeNtfy extends NtfyNotifier {
  probe(e: MonitorEvent) {
    return this.render(e);
  }
}

function notifier(server = 'https://ntfy.sh', token: string | null = null): ProbeNtfy {
  return new ProbeNtfy('spqr-alerts', server, token);
}

describe('NtfyNotifier.render', () => {
  test('posts to server/topic', () => {
    expect(notifier().probe(event('down')).url).toBe('https://ntfy.sh/spqr-alerts');
  });

  test('honours a self-hosted server', () => {
    expect(notifier('https://ntfy.example.com').probe(event('down')).url).toBe(
      'https://ntfy.example.com/spqr-alerts',
    );
  });

  test('maps down to urgent priority and a warning tag', () => {
    const p = notifier().probe(event('down'));
    expect(p.headers['Priority']).toBe('urgent');
    expect(p.headers['Tags']).toBe('warning');
    expect(p.headers['Title']).toBe('spqr.app is down');
    expect(p.body).toBe('spqr.app seems to be down');
  });

  test('maps up to default priority and a check tag', () => {
    const p = notifier().probe(event('up'));
    expect(p.headers['Priority']).toBe('default');
    expect(p.headers['Tags']).toBe('white_check_mark');
    expect(p.headers['Title']).toBe('spqr.app is back online');
    expect(p.body).toBe('spqr.app is responding again');
  });

  test('maps startup to low priority with no tags', () => {
    const p = notifier().probe(event('startup'));
    expect(p.headers['Priority']).toBe('low');
    expect(p.headers['Tags']).toBeUndefined();
    expect(p.headers['Title']).toBe('external-monitor started');
    expect(p.body).toBe('now checking spqr.app');
  });

  test('keeps titles free of non-ASCII, since ntfy sends them as headers', () => {
    for (const kind of ['down', 'up', 'startup'] as const) {
      const title = notifier().probe(event(kind)).headers['Title'] ?? '';
      expect(title).toMatch(/^[\x20-\x7E]+$/);
    }
  });

  test('omits the auth header when no token is configured', () => {
    expect(notifier().probe(event('down')).headers['Authorization']).toBeUndefined();
  });

  test('sends a bearer token when configured', () => {
    expect(notifier('https://ntfy.sh', 'tk_secret').probe(event('down')).headers['Authorization']).toBe(
      'Bearer tk_secret',
    );
  });

  test('summary names the topic without leaking the token', () => {
    expect(notifier('https://ntfy.sh', 'tk_secret').probe(event('down')).summary()).toBe(
      'ntfy spqr-alerts',
    );
  });
});

describe('NtfyNotifier.send', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test('delivers over HTTP', async () => {
    const calls = stubFetch(() => Promise.resolve(new Response(null, { status: 200 })));
    await notifier().send(event('down'));
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe('https://ntfy.sh/spqr-alerts');
    expect(calls[0]?.init?.method).toBe('POST');
  });

  test('throws with the destination when delivery fails', async () => {
    stubFetch(() => Promise.resolve(new Response('bad topic', { status: 400 })));
    await expect(notifier().send(event('down'))).rejects.toThrow('ntfy failed sending to ntfy spqr-alerts');
  });
});

describe('NtfyNotifier.fromEnv', () => {
  let envBackup: NodeJS.ProcessEnv;

  beforeEach(() => {
    envBackup = { ...process.env };
    delete process.env.NTFY_TOPIC;
    delete process.env.NTFY_SERVER;
    delete process.env.NTFY_TOKEN;
  });

  afterEach(() => {
    process.env = envBackup;
    vi.unstubAllGlobals();
  });

  test('returns null when NTFY_TOPIC is absent', () => {
    expect(NtfyNotifier.fromEnv()).toBeNull();
  });

  // These assert through send() rather than a hand-built probe, so they
  // actually exercise what fromEnv produced. The toHaveLength(1) guards stop
  // the optional-chained send() from making a null notifier pass vacuously.
  test('activates on NTFY_TOPIC alone, defaulting to ntfy.sh', async () => {
    process.env.NTFY_TOPIC = 'spqr-alerts';
    const calls = stubFetch(() => Promise.resolve(new Response(null, { status: 200 })));
    await NtfyNotifier.fromEnv()?.send(event('down'));
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe('https://ntfy.sh/spqr-alerts');
  });

  test('trims a trailing slash off NTFY_SERVER, avoiding a double slash', async () => {
    process.env.NTFY_TOPIC = 'spqr-alerts';
    process.env.NTFY_SERVER = 'https://ntfy.example.com/';
    const calls = stubFetch(() => Promise.resolve(new Response(null, { status: 200 })));
    await NtfyNotifier.fromEnv()?.send(event('down'));
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe('https://ntfy.example.com/spqr-alerts');
  });

  test('sends the token configured in the environment', async () => {
    process.env.NTFY_TOPIC = 'spqr-alerts';
    process.env.NTFY_TOKEN = 'tk_from_env';
    const calls = stubFetch(() => Promise.resolve(new Response(null, { status: 200 })));
    await NtfyNotifier.fromEnv()?.send(event('down'));
    expect(calls).toHaveLength(1);
    const headers = calls[0]?.init?.headers as Record<string, string> | undefined;
    expect(headers?.['Authorization']).toBe('Bearer tk_from_env');
  });
});
