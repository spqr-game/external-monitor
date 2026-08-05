import { vi } from 'vitest';

export type FetchArgs = { url: string; init: RequestInit | undefined };

/** Replaces global fetch with a scripted responder and records its arguments. */
export function stubFetch(responder: () => Promise<Response>): FetchArgs[] {
  const calls: FetchArgs[] = [];
  vi.stubGlobal('fetch', (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    calls.push({ url, init });
    return responder();
  });
  return calls;
}
