import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest';
import { checkStatus } from '../src/check-status';

const HEALTH_URL = 'https://spqr.app/api/_health';

type FetchArgs = { url: string; init: RequestInit | undefined };

/** Replaces global fetch with a scripted responder and records its arguments. */
function stubFetch(responder: () => Promise<Response>): FetchArgs[] {
  const calls: FetchArgs[] = [];
  vi.stubGlobal('fetch', (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    calls.push({ url, init });
    return responder();
  });
  return calls;
}

describe('checkStatus', () => {
  beforeEach(() => {
    // checkStatus logs on the failure paths; keep the test output readable.
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  test('returns true for a 2xx response', async () => {
    stubFetch(() => Promise.resolve(new Response(null, { status: 200 })));
    await expect(checkStatus()).resolves.toBe(true);
  });

  test('returns false for a 5xx response', async () => {
    stubFetch(() => Promise.resolve(new Response(null, { status: 503 })));
    await expect(checkStatus()).resolves.toBe(false);
  });

  test('returns false for a 404, not just server errors', async () => {
    stubFetch(() => Promise.resolve(new Response(null, { status: 404 })));
    await expect(checkStatus()).resolves.toBe(false);
  });

  test('returns false when the request rejects', async () => {
    stubFetch(() => Promise.reject(new TypeError('network unreachable')));
    await expect(checkStatus()).resolves.toBe(false);
  });

  test('returns false when the request times out', async () => {
    stubFetch(() => Promise.reject(new DOMException('aborted', 'TimeoutError')));
    await expect(checkStatus()).resolves.toBe(false);
  });

  test('logs the reason on failure rather than swallowing it', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    stubFetch(() => Promise.reject(new TypeError('network unreachable')));
    await checkStatus();
    expect(spy).toHaveBeenCalledOnce();
  });

  test('requests the health endpoint with an abort signal attached', async () => {
    const calls = stubFetch(() => Promise.resolve(new Response(null, { status: 200 })));
    await checkStatus();
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(HEALTH_URL);
    expect(calls[0]?.init?.signal).toBeInstanceOf(AbortSignal);
  });
});
