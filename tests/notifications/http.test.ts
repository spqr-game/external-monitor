import { describe, test, expect, afterEach, vi } from 'vitest';
import { postWithTimeout, urlHost } from '../../src/notifications/http';
import { stubFetch } from '../helpers/stub-fetch';

const URL_UNDER_TEST = 'https://ntfy.test/spqr-alerts';
const SECRET_URL = 'https://hooks.example.test/services/T000/B000/hunter2';

describe('urlHost', () => {
  test('reduces a URL to its host', () => {
    expect(urlHost(SECRET_URL)).toBe('hooks.example.test');
  });

  test('keeps an explicit port', () => {
    expect(urlHost('http://ntfy.internal:8080/topic')).toBe('ntfy.internal:8080');
  });

  test('returns a placeholder instead of throwing on a malformed URL', () => {
    expect(urlHost('hooks.example.test/spqr')).toBe('<invalid-url>');
  });

  test('returns a placeholder for an empty string', () => {
    expect(urlHost('')).toBe('<invalid-url>');
  });
});

describe('postWithTimeout', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test('resolves on a 200', async () => {
    stubFetch(() => Promise.resolve(new Response('ok', { status: 200 })));
    await expect(postWithTimeout(URL_UNDER_TEST, { method: 'POST' })).resolves.toBeUndefined();
  });

  test('resolves on a 204 with no body', async () => {
    stubFetch(() => Promise.resolve(new Response(null, { status: 204 })));
    await expect(postWithTimeout(URL_UNDER_TEST, { method: 'POST' })).resolves.toBeUndefined();
  });

  test('throws on a non-2xx, naming the status', async () => {
    stubFetch(() => Promise.resolve(new Response('nope', { status: 503 })));
    await expect(postWithTimeout(URL_UNDER_TEST, { method: 'POST' })).rejects.toThrow('503');
  });

  test('includes the response body in the error', async () => {
    stubFetch(() => Promise.resolve(new Response('topic does not exist', { status: 404 })));
    await expect(postWithTimeout(URL_UNDER_TEST, { method: 'POST' })).rejects.toThrow(
      'topic does not exist',
    );
  });

  test('truncates a long response body to 200 characters', async () => {
    stubFetch(() => Promise.resolve(new Response('x'.repeat(500), { status: 500 })));
    await expect(postWithTimeout(URL_UNDER_TEST, { method: 'POST' })).rejects.toThrow(
      `500 ${'x'.repeat(200)}`,
    );
  });

  // This error becomes the `cause` of the wrapper Notifier.send() throws, and
  // Node prints [cause] chains, so a full URL here would put a path secret in
  // docker logs.
  test('names only the host in the error, never the path', async () => {
    stubFetch(() => Promise.resolve(new Response('nope', { status: 401 })));
    await postWithTimeout(SECRET_URL, { method: 'POST' }).then(
      () => expect.unreachable('should have thrown'),
      (err: unknown) => {
        const message = (err as Error).message;
        expect(message).toBe('POST hooks.example.test failed: 401 nope');
        expect(message).not.toContain('hunter2');
        expect(message).not.toContain('/services/');
      },
    );
  });

  test('falls back to a placeholder host rather than throwing again', async () => {
    stubFetch(() => Promise.resolve(new Response(null, { status: 500 })));
    await expect(postWithTimeout('not a url', { method: 'POST' })).rejects.toThrow(
      'POST <invalid-url> failed: 500',
    );
  });

  test('propagates a network rejection', async () => {
    stubFetch(() => Promise.reject(new TypeError('network unreachable')));
    await expect(postWithTimeout(URL_UNDER_TEST, { method: 'POST' })).rejects.toThrow(
      'network unreachable',
    );
  });

  test('attaches an abort signal and passes the init through', async () => {
    const calls = stubFetch(() => Promise.resolve(new Response(null, { status: 200 })));
    await postWithTimeout(URL_UNDER_TEST, {
      method: 'POST',
      headers: { Title: 'spqr.app is down' },
      body: 'spqr.app seems to be down',
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(URL_UNDER_TEST);
    expect(calls[0]?.init?.method).toBe('POST');
    expect(calls[0]?.init?.body).toBe('spqr.app seems to be down');
    expect(calls[0]?.init?.signal).toBeInstanceOf(AbortSignal);
  });
});
