# Notification Framework Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the Slack-only alerting path with a notifier contract, so Slack, ntfy.sh and a generic JSON webhook are interchangeable backends and `src/monitor.ts` holds no channel-specific formatting.

**Architecture:** An abstract `Notifier<TPayload extends Payload>` base class splits sending into a pure `render(event)` and an IO-performing `deliver(payload)`, joined by a concrete `send()` template method. The monitor emits semantic `MonitorEvent`s; each backend renders them for its own channel. A dispatcher fans out to every configured backend in parallel and rejects only when all of them fail.

**Tech Stack:** TypeScript 7 (typecheck) / TypeScript 6 (lint), ESM, Node 24, Vitest 4, esbuild, `@slack/bolt` 4 in socket mode.

**Spec:** `docs/superpowers/specs/2026-08-03-notification-framework-design.md`

## Global Constraints

- **No `any`.** `@typescript-eslint/no-explicit-any` is an error. `unknown` is acceptable only for caught error values, where it is the honest type.
- **2-space indent, semicolons always.** Enforced by ESLint.
- **Relative imports carry no file extension** (`./slack`, never `./slack.js`). `moduleResolution` is `bundler`; esbuild resolves them.
- **`verbatimModuleSyntax` is on** — type-only imports must use `import type` or inline `type`.
- **`noUncheckedIndexedAccess` is on** — indexing a record yields `T | undefined`.
- **`exactOptionalPropertyTypes` is on** — do not pass `undefined` to an optional property; omit it.
- **`noUnusedLocals` / `noUnusedParameters` are on** — prefix intentionally unused parameters with `_`.
- **Tests live in `tests/`**, never beside source. New notification tests go in `tests/notifications/`.
- **Nothing is mocked at the module level.** No `vi.mock`. Collaborators are injected; `fetch` is stubbed via `vi.stubGlobal`.
- **Any test touching `process.env` must snapshot and restore it**, because `getSecret` caches resolved `_FILE` values back into the environment.
- **A `const` narrowed by an early guard keeps its narrowing inside a nested arrow function but not inside a hoisted `function` declaration.** Use arrows.
- **Verification gate for every task:** `npm run lint && npm run typecheck && npm test && npm run build` must all pass before committing.
- **Do not commit without explicit approval from the user.** Each task's commit step is written out, but ask before running it.

## Task order rationale

Tasks 1–6 are purely additive: they add new files without touching `src/monitor.ts`, `src/index.ts` or the existing `src/slack.ts`. This keeps lint, typecheck, tests and build green after every task. Task 7 is the single swap that rewires the monitor and entry point and deletes the old `src/slack.ts`. Task 8 documents the result.

---

### Task 1: The notifier contract

**Files:**
- Create: `src/notifications/event.ts`
- Create: `src/notifications/payload.ts`
- Create: `src/notifications/notifier.ts`
- Test: `tests/notifications/notifier.test.ts`

**Interfaces:**
- Consumes: nothing.
- Produces:
  - `type EventKind = 'startup' | 'down' | 'up'`
  - `interface MonitorEvent { kind: EventKind; target: string; at: Date }`
  - `type Dispatch = (event: MonitorEvent) => Promise<void>`
  - `function eventHost(event: MonitorEvent): string`
  - `abstract class Payload { abstract summary(): string }`
  - `abstract class Notifier<TPayload extends Payload>` with `abstract readonly name: string`, `protected abstract render(event: MonitorEvent): TPayload`, `protected abstract deliver(payload: TPayload): Promise<void>`, and concrete `send(event: MonitorEvent): Promise<void>`

- [ ] **Step 1: Write the failing test**

Create `tests/notifications/notifier.test.ts`:

```ts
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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/notifications/notifier.test.ts`
Expected: FAIL — cannot resolve `../../src/notifications/notifier`.

- [ ] **Step 3: Write the implementation**

Create `src/notifications/event.ts`:

```ts
export type EventKind = 'startup' | 'down' | 'up';

export interface MonitorEvent {
  /** What happened. */
  kind: EventKind;
  /** The URL being monitored, e.g. https://spqr.app/api/_health */
  target: string;
  /** When the event was produced. */
  at: Date;
}

/** Sends one event to every configured backend. Rejects only if all of them fail. */
export type Dispatch = (event: MonitorEvent) => Promise<void>;

/**
 * The host used in human-readable message text: 'spqr.app' from
 * 'https://spqr.app/api/_health'. Notifiers derive this rather than
 * hardcoding the monitored site.
 */
export function eventHost(event: MonitorEvent): string {
  return new URL(event.target).hostname;
}
```

Create `src/notifications/payload.ts`:

```ts
/**
 * A rendered, channel-specific message, ready to deliver.
 *
 * summary() exists for two reasons: it names the concrete destination in log
 * lines, and it gives this class a member. An empty abstract class would be a
 * decorative type bound — TypeScript is structural, so `T extends EmptyClass`
 * is satisfied by any object at all.
 */
export abstract class Payload {
  /** Names the destination in log lines: 'slack #dev', 'ntfy spqr-alerts'. */
  abstract summary(): string;
}
```

Create `src/notifications/notifier.ts`:

```ts
import type { MonitorEvent } from './event';
import type { Payload } from './payload';

/**
 * The contract every notification backend implements.
 *
 * render() and deliver() are protected on purpose, and must stay that way.
 * TypeScript compares method parameters bivariantly, which is what lets a
 * Notifier<Payload>[] hold notifiers with different payload types without
 * erasing anything to unknown. That bivariance is also a soundness hole: a
 * *public* deliver() could be called with the wrong payload type and still
 * compile, then crash at runtime. Protected makes the hole unreachable,
 * because send() is the only public entry point.
 */
export abstract class Notifier<TPayload extends Payload> {
  /** Short backend name, used in log lines. */
  abstract readonly name: string;

  /**
   * Event in, channel-specific payload out. Must be pure — tests call the
   * render path with no network stubbing at all.
   */
  protected abstract render(event: MonitorEvent): TPayload;

  /** Performs the IO. Must throw on any delivery failure. */
  protected abstract deliver(payload: TPayload): Promise<void>;

  async send(event: MonitorEvent): Promise<void> {
    const payload = this.render(event);
    try {
      await this.deliver(payload);
    } catch (err) {
      throw new Error(`${this.name} failed sending to ${payload.summary()}`, { cause: err });
    }
  }
}
```

- [ ] **Step 4: Run the full verification gate**

Run: `npm run lint && npm run typecheck && npm test && npm run build`
Expected: all pass. The notifier suite adds 8 tests; the existing 26 keep passing.

- [ ] **Step 5: Commit** (ask for approval first)

```bash
git add src/notifications tests/notifications
git commit -m "add the notifier contract

An abstract Notifier<TPayload extends Payload> splits sending into a pure
render() and an IO-performing deliver(), joined by a concrete send() that
wraps failures with the destination that broke.

render and deliver are protected because TypeScript compares method
parameters bivariantly: that is what allows a Notifier<Payload>[] to hold
mixed payload types without an unknown, and it is also a soundness hole
that only protected access makes unreachable."
```

---

### Task 2: HTTP helper and shared fetch stub

**Files:**
- Create: `src/notifications/http.ts`
- Create: `tests/helpers/stub-fetch.ts`
- Modify: `tests/check-status.test.ts` (delete its local `stubFetch`, import the shared one, import `HEALTH_URL`)
- Modify: `src/check-status.ts` (export `HEALTH_URL`)
- Test: `tests/notifications/http.test.ts`

**Interfaces:**
- Consumes: nothing from Task 1.
- Produces:
  - `function postWithTimeout(url: string, init: RequestInit): Promise<void>`
  - `const HEALTH_URL = 'https://spqr.app/api/_health'` from `src/check-status.ts`
  - `function stubFetch(responder: () => Promise<Response>): FetchArgs[]` and `type FetchArgs = { url: string; init: RequestInit | undefined }` from `tests/helpers/stub-fetch.ts`

- [ ] **Step 1: Extract the shared fetch stub**

Create `tests/helpers/stub-fetch.ts`. This is the existing helper from `check-status.test.ts`, moved verbatim so three new suites can use it. Vitest's default glob only collects `*.test.ts`, so this file is not picked up as a suite:

```ts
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
```

In `tests/check-status.test.ts`, delete the local `FetchArgs` type and `stubFetch` function (lines 6–17) and the local `HEALTH_URL` const, then replace the imports at the top with:

```ts
import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest';
import { checkStatus, HEALTH_URL } from '../src/check-status';
import { stubFetch } from './helpers/stub-fetch';
```

- [ ] **Step 2: Write the failing test**

Create `tests/notifications/http.test.ts`:

```ts
import { describe, test, expect, afterEach, vi } from 'vitest';
import { postWithTimeout } from '../../src/notifications/http';
import { stubFetch } from '../helpers/stub-fetch';

const URL_UNDER_TEST = 'https://ntfy.test/spqr-alerts';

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
```

- [ ] **Step 3: Run test to verify it fails**

Run: `npx vitest run tests/notifications/http.test.ts`
Expected: FAIL — cannot resolve `../../src/notifications/http`.

- [ ] **Step 4: Write the implementation**

Create `src/notifications/http.ts`:

```ts
const TIMEOUT_MS = 5000;
const MAX_BODY_CHARS = 200;

/**
 * POSTs and discards the response body. Throws on a non-2xx status, a network
 * error or a timeout — every caller relies on a rejection meaning "not
 * delivered".
 *
 * Any signal on the supplied init is replaced with the timeout signal.
 */
export async function postWithTimeout(url: string, init: RequestInit): Promise<void> {
  const resp = await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (resp.ok) {
    return;
  }
  const body = await readBodyForError(resp);
  throw new Error(`POST ${url} failed: ${resp.status}${body ? ` ${body}` : ''}`);
}

/** Best-effort body text for the error message; never throws. */
async function readBodyForError(resp: Response): Promise<string> {
  try {
    const text = await resp.text();
    return text.trim().slice(0, MAX_BODY_CHARS);
  } catch {
    return '';
  }
}
```

Modify `src/check-status.ts` to export the URL that `index.ts` will need as the event target:

```ts
export const HEALTH_URL = 'https://spqr.app/api/_health';

export async function checkStatus(): Promise<boolean> {
  const signal = AbortSignal.timeout(5000);
  try {
    const resp = await fetch(HEALTH_URL, { signal });
    return resp.ok;
  } catch (err) {
    console.error('status check failed:', err);
    return false;
  }
}
```

- [ ] **Step 5: Run the full verification gate**

Run: `npm run lint && npm run typecheck && npm test && npm run build`
Expected: all pass. `check-status.test.ts` must still pass its 7 tests using the shared stub.

- [ ] **Step 6: Commit** (ask for approval first)

```bash
git add src/notifications/http.ts src/check-status.ts tests/helpers tests/notifications/http.test.ts tests/check-status.test.ts
git commit -m "add postWithTimeout and share the fetch stub

Both HTTP notifiers need the same 5s timeout, non-2xx-throws behavior, so it
lives in one place. The fetch stub moves out of check-status.test.ts because
three new suites need it; check-status.ts now exports HEALTH_URL so the
monitor can carry it as the event target."
```

---

### Task 3: ntfy notifier

**Files:**
- Create: `src/notifications/ntfy.ts`
- Test: `tests/notifications/ntfy.test.ts`

**Interfaces:**
- Consumes: `Notifier`, `Payload`, `MonitorEvent`, `EventKind`, `eventHost` (Task 1); `postWithTimeout` (Task 2); `getSecret` from `src/secrets`.
- Produces:
  - `class NtfyPayload extends Payload` with `constructor(topic: string, url: string, headers: Record<string, string>, body: string)` and public readonly fields of those names
  - `class NtfyNotifier extends Notifier<NtfyPayload>` with `name = 'ntfy'`, `constructor(topic: string, server: string, token: string | null)`, and `static fromEnv(): NtfyNotifier | null`

Note: the payload holds the outgoing `url`, `headers` and `body` rather than semantic fields. This makes the wire format directly assertable in tests without stubbing `fetch` at all, and reduces `deliver()` to a single call.

- [ ] **Step 1: Write the failing test**

Create `tests/notifications/ntfy.test.ts`:

```ts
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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/notifications/ntfy.test.ts`
Expected: FAIL — cannot resolve `../../src/notifications/ntfy`.

- [ ] **Step 3: Write the implementation**

Create `src/notifications/ntfy.ts`:

```ts
import { Notifier } from './notifier';
import { Payload } from './payload';
import { eventHost, type EventKind, type MonitorEvent } from './event';
import { postWithTimeout } from './http';
import { getSecret } from '../secrets';

const DEFAULT_SERVER = 'https://ntfy.sh';

type NtfyPriority = 'low' | 'default' | 'urgent';

interface Presentation {
  title: string;
  body: string;
  priority: NtfyPriority;
  tags: string[];
}

/**
 * Titles must stay ASCII: ntfy transmits them as an HTTP header value, so
 * emoji there is a bad idea. Tags carry the iconography instead.
 */
function present(kind: EventKind, host: string): Presentation {
  switch (kind) {
    case 'down':
      return {
        title: `${host} is down`,
        body: `${host} seems to be down`,
        priority: 'urgent',
        tags: ['warning'],
      };
    case 'up':
      return {
        title: `${host} is back online`,
        body: `${host} is responding again`,
        priority: 'default',
        tags: ['white_check_mark'],
      };
    case 'startup':
      return {
        title: 'external-monitor started',
        body: `now checking ${host}`,
        priority: 'low',
        tags: [],
      };
  }
}

export class NtfyPayload extends Payload {
  constructor(
    readonly topic: string,
    readonly url: string,
    readonly headers: Record<string, string>,
    readonly body: string,
  ) {
    super();
  }

  summary(): string {
    return `ntfy ${this.topic}`;
  }
}

export class NtfyNotifier extends Notifier<NtfyPayload> {
  readonly name = 'ntfy';

  constructor(
    private readonly topic: string,
    private readonly server: string,
    private readonly token: string | null,
  ) {
    super();
  }

  static fromEnv(): NtfyNotifier | null {
    const topic = getSecret('NTFY_TOPIC');
    if (!topic) {
      return null;
    }
    const server = getSecret('NTFY_SERVER') ?? DEFAULT_SERVER;
    return new NtfyNotifier(topic, server.replace(/\/+$/, ''), getSecret('NTFY_TOKEN'));
  }

  protected render(event: MonitorEvent): NtfyPayload {
    const { title, body, priority, tags } = present(event.kind, eventHost(event));
    const headers: Record<string, string> = { Title: title, Priority: priority };
    if (tags.length > 0) {
      headers['Tags'] = tags.join(',');
    }
    if (this.token) {
      headers['Authorization'] = `Bearer ${this.token}`;
    }
    return new NtfyPayload(this.topic, `${this.server}/${this.topic}`, headers, body);
  }

  protected deliver(payload: NtfyPayload): Promise<void> {
    return postWithTimeout(payload.url, {
      method: 'POST',
      headers: payload.headers,
      body: payload.body,
    });
  }
}
```

- [ ] **Step 4: Run the full verification gate**

Run: `npm run lint && npm run typecheck && npm test && npm run build`
Expected: all pass.

- [ ] **Step 5: Commit** (ask for approval first)

```bash
git add src/notifications/ntfy.ts tests/notifications/ntfy.test.ts
git commit -m "add the ntfy.sh notifier

Event kind maps onto ntfy's Priority and Tags headers rather than emoji in
the text, because ntfy sends the title as an HTTP header value and only
ASCII belongs there. Supports a self-hosted server and an optional bearer
token; the payload carries the outgoing url/headers/body so the wire format
is assertable without stubbing fetch."
```

---

### Task 4: Webhook notifier

**Files:**
- Create: `src/notifications/webhook.ts`
- Test: `tests/notifications/webhook.test.ts`

**Interfaces:**
- Consumes: `Notifier`, `Payload`, `MonitorEvent` (Task 1); `postWithTimeout` (Task 2); `getSecret` from `src/secrets`.
- Produces:
  - `class WebhookPayload extends Payload` with `constructor(url: string, headers: Record<string, string>, body: string)`
  - `class WebhookNotifier extends Notifier<WebhookPayload>` with `name = 'webhook'`, `constructor(url: string, token: string | null)`, and `static fromEnv(): WebhookNotifier | null`

Note: `summary()` returns only the URL's host, never the full URL. Webhook URLs routinely carry a secret in the path, and `summary()` goes into log lines.

- [ ] **Step 1: Write the failing test**

Create `tests/notifications/webhook.test.ts`:

```ts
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
  });

  test('returns null when WEBHOOK_URL is absent', () => {
    expect(WebhookNotifier.fromEnv()).toBeNull();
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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/notifications/webhook.test.ts`
Expected: FAIL — cannot resolve `../../src/notifications/webhook`.

- [ ] **Step 3: Write the implementation**

Create `src/notifications/webhook.ts`:

```ts
import { Notifier } from './notifier';
import { Payload } from './payload';
import type { MonitorEvent } from './event';
import { postWithTimeout } from './http';
import { getSecret } from '../secrets';

export class WebhookPayload extends Payload {
  constructor(
    readonly url: string,
    readonly headers: Record<string, string>,
    readonly body: string,
  ) {
    super();
  }

  /**
   * Host only. Webhook URLs routinely carry a secret in the path, and this
   * string goes into log lines.
   */
  summary(): string {
    return `webhook ${new URL(this.url).host}`;
  }
}

export class WebhookNotifier extends Notifier<WebhookPayload> {
  readonly name = 'webhook';

  constructor(
    private readonly url: string,
    private readonly token: string | null,
  ) {
    super();
  }

  static fromEnv(): WebhookNotifier | null {
    const url = getSecret('WEBHOOK_URL');
    if (!url) {
      return null;
    }
    return new WebhookNotifier(url, getSecret('WEBHOOK_TOKEN'));
  }

  protected render(event: MonitorEvent): WebhookPayload {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (this.token) {
      headers['Authorization'] = `Bearer ${this.token}`;
    }
    const body = JSON.stringify({
      kind: event.kind,
      target: event.target,
      at: event.at.toISOString(),
    });
    return new WebhookPayload(this.url, headers, body);
  }

  protected deliver(payload: WebhookPayload): Promise<void> {
    return postWithTimeout(payload.url, {
      method: 'POST',
      headers: payload.headers,
      body: payload.body,
    });
  }
}
```

- [ ] **Step 4: Run the full verification gate**

Run: `npm run lint && npm run typecheck && npm test && npm run build`
Expected: all pass.

- [ ] **Step 5: Commit** (ask for approval first)

```bash
git add src/notifications/webhook.ts tests/notifications/webhook.test.ts
git commit -m "add the generic JSON webhook notifier

POSTs { kind, target, at } with an ISO timestamp and an optional bearer
token. summary() deliberately reports only the URL host, because webhook
URLs routinely carry a secret in the path and summary() is written to logs."
```

---

### Task 5: Slack notifier

**Files:**
- Create: `src/notifications/slack-client.ts`
- Create: `src/notifications/slack.ts`
- Test: `tests/notifications/slack.test.ts`
- Note: the old `src/slack.ts` stays in place and keeps working until Task 7.

**Interfaces:**
- Consumes: `Notifier`, `Payload`, `MonitorEvent`, `eventHost` (Task 1); `getSecret` from `src/secrets`.
- Produces:
  - From `slack-client.ts`: `type MessagePoster = (args: { channel: string; text: string }) => Promise<void>`, `interface SlackCredentials { token: string; appToken: string; signingSecret: string }`, `function slackCredsFromEnv(): SlackCredentials | null`, `function startSlack(creds: SlackCredentials): Promise<MessagePoster | null>`
  - From `slack.ts`: `class SlackPayload extends Payload` with `constructor(channel: string, text: string)`; `class SlackNotifier extends Notifier<SlackPayload>` with `name = 'slack'`, `constructor(poster: MessagePoster, channel: string, mentionUserId: string | null)`, `static fromEnv(): Promise<SlackNotifier | null>`

`MessagePoster` lives in `slack-client.ts`, not `slack.ts`, so the dependency runs one way: `slack.ts` imports from `slack-client.ts` and never the reverse.

- [ ] **Step 1: Write the failing test**

Create `tests/notifications/slack.test.ts`:

```ts
import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest';
import { SlackNotifier } from '../../src/notifications/slack';
import { slackCredsFromEnv } from '../../src/notifications/slack-client';
import type { MessagePoster } from '../../src/notifications/slack-client';
import type { MonitorEvent } from '../../src/notifications/event';

const AT = new Date('2026-08-03T12:00:00.000Z');
const MENTION = 'U8ABDBD1P';

function event(kind: MonitorEvent['kind']): MonitorEvent {
  return { kind, target: 'https://spqr.app/api/_health', at: AT };
}

/** Collects what would have been posted. */
function fakePoster(): { posted: { channel: string; text: string }[]; poster: MessagePoster } {
  const posted: { channel: string; text: string }[] = [];
  return {
    posted,
    poster: args => {
      posted.push(args);
      return Promise.resolve();
    },
  };
}

/** render() is protected; tests reach it through a narrow subclass. */
class ProbeSlack extends SlackNotifier {
  probe(e: MonitorEvent) {
    return this.render(e);
  }
}

function notifier(mentionUserId: string | null = null, poster: MessagePoster = () => Promise.resolve()) {
  return new ProbeSlack(poster, '#dev', mentionUserId);
}

describe('SlackNotifier.render', () => {
  test('renders a down alert with warning emoji', () => {
    const p = notifier().probe(event('down'));
    expect(p.channel).toBe('#dev');
    expect(p.text).toBe(':warning: spqr.app seems to be down! :warning:');
  });

  test('includes the mention in down alerts when configured', () => {
    expect(notifier(MENTION).probe(event('down')).text).toBe(
      `:warning: Hey <@${MENTION}>!  spqr.app seems to be down! :warning:`,
    );
  });

  test('renders a recovery message', () => {
    expect(notifier().probe(event('up')).text).toBe(':white_check_mark: spqr.app is back online!');
  });

  test('never mentions in a recovery message', () => {
    expect(notifier(MENTION).probe(event('up')).text).not.toContain(MENTION);
  });

  test('renders a single startup message', () => {
    expect(notifier().probe(event('startup')).text).toBe(
      'external-monitor starting up and checking spqr.app.',
    );
  });

  test('folds the mention note into the startup message when configured', () => {
    expect(notifier(MENTION).probe(event('startup')).text).toBe(
      `external-monitor starting up and checking spqr.app. Will mention <@${MENTION}> when it goes down.`,
    );
  });

  test('summary names the channel', () => {
    expect(notifier().probe(event('down')).summary()).toBe('slack #dev');
  });
});

describe('SlackNotifier.send', () => {
  test('posts the rendered text to the channel', async () => {
    const { posted, poster } = fakePoster();
    await notifier(null, poster).send(event('down'));
    expect(posted).toEqual([
      { channel: '#dev', text: ':warning: spqr.app seems to be down! :warning:' },
    ]);
  });

  test('throws with the destination when the poster rejects', async () => {
    const failing: MessagePoster = () => Promise.reject(new Error('channel_not_found'));
    await expect(notifier(null, failing).send(event('down'))).rejects.toThrow(
      'slack failed sending to slack #dev',
    );
  });

  test('preserves the underlying Slack error as cause', async () => {
    const original = new Error('channel_not_found');
    const failing: MessagePoster = () => Promise.reject(original);
    await expect(notifier(null, failing).send(event('down'))).rejects.toMatchObject({
      cause: original,
    });
  });
});

describe('slackCredsFromEnv', () => {
  let envBackup: NodeJS.ProcessEnv;

  beforeEach(() => {
    envBackup = { ...process.env };
    delete process.env.SLACK_BOT_TOKEN;
    delete process.env.SLACK_APP_TOKEN;
    delete process.env.SLACK_SIGNING_SECRET;
  });

  afterEach(() => {
    process.env = envBackup;
    vi.restoreAllMocks();
  });

  test('returns null and stays quiet when none are set', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(slackCredsFromEnv()).toBeNull();
    expect(spy).not.toHaveBeenCalled();
  });

  test('returns all three when all are set', () => {
    process.env.SLACK_BOT_TOKEN = 'xoxb-1';
    process.env.SLACK_APP_TOKEN = 'xapp-1';
    process.env.SLACK_SIGNING_SECRET = 'sig';
    expect(slackCredsFromEnv()).toEqual({
      token: 'xoxb-1',
      appToken: 'xapp-1',
      signingSecret: 'sig',
    });
  });

  test('warns loudly on partial credentials, then degrades', () => {
    process.env.SLACK_BOT_TOKEN = 'xoxb-1';
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(slackCredsFromEnv()).toBeNull();
    expect(spy).toHaveBeenCalled();
  });
});

describe('SlackNotifier.fromEnv', () => {
  let envBackup: NodeJS.ProcessEnv;

  beforeEach(() => {
    envBackup = { ...process.env };
    delete process.env.SLACK_CHANNEL;
    delete process.env.SLACK_BOT_TOKEN;
    delete process.env.SLACK_APP_TOKEN;
    delete process.env.SLACK_SIGNING_SECRET;
    delete process.env.SLACK_MENTION_USER;
  });

  afterEach(() => {
    process.env = envBackup;
    vi.restoreAllMocks();
  });

  // Neither case may start Bolt, which is why these are safe to run with no
  // network: fromEnv checks config first and returns before startSlack().
  test('returns null when SLACK_CHANNEL is missing, without starting Bolt', async () => {
    process.env.SLACK_BOT_TOKEN = 'xoxb-1';
    process.env.SLACK_APP_TOKEN = 'xapp-1';
    process.env.SLACK_SIGNING_SECRET = 'sig';
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await expect(SlackNotifier.fromEnv()).resolves.toBeNull();
    expect(spy).toHaveBeenCalled();
  });

  test('returns null when credentials are missing', async () => {
    process.env.SLACK_CHANNEL = '#dev';
    await expect(SlackNotifier.fromEnv()).resolves.toBeNull();
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/notifications/slack.test.ts`
Expected: FAIL — cannot resolve `../../src/notifications/slack`.

- [ ] **Step 3: Write the Bolt adapter**

Create `src/notifications/slack-client.ts`. This is the only file that knows Bolt exists:

```ts
import { App, type StringIndexed } from '@slack/bolt';
import { getSecret } from '../secrets';

/** The single Slack capability a notifier needs. Keeps Bolt out of the notifier. */
export type MessagePoster = (args: { channel: string; text: string }) => Promise<void>;

export interface SlackCredentials {
  token: string;
  appToken: string;
  signingSecret: string;
}

/**
 * All three credentials or nothing. Warns when only some are present, since
 * that is an inconsistent deployment rather than a deliberate opt-out.
 */
export function slackCredsFromEnv(): SlackCredentials | null {
  const token = getSecret('SLACK_BOT_TOKEN');
  const appToken = getSecret('SLACK_APP_TOKEN');
  const signingSecret = getSecret('SLACK_SIGNING_SECRET');

  if (token && appToken && signingSecret) {
    return { token, appToken, signingSecret };
  }
  if (token || appToken || signingSecret) {
    console.error('missing slack auth info:');
    console.error('have token:', !!token);
    console.error('have appToken:', !!appToken);
    console.error('have signingSecret:', !!signingSecret);
  }
  return null;
}

/**
 * Starts Bolt in socket mode and returns a poster, or null if the start
 * fails. Socket mode means no inbound webhook URL or public port is needed;
 * the app exists only to obtain a client for chat.postMessage.
 */
export async function startSlack(creds: SlackCredentials): Promise<MessagePoster | null> {
  const app: App<StringIndexed> = new App({
    token: creds.token,
    appToken: creds.appToken,
    signingSecret: creds.signingSecret,
    socketMode: true,
  });

  try {
    await app.start();
    console.log('slack connected');
  } catch (err) {
    console.error('failed to start slack:', err);
    return null;
  }

  return async ({ channel, text }) => {
    await app.client.chat.postMessage({ channel, text });
  };
}
```

- [ ] **Step 4: Write the notifier**

Create `src/notifications/slack.ts`:

```ts
import { Notifier } from './notifier';
import { Payload } from './payload';
import { eventHost, type MonitorEvent } from './event';
import { slackCredsFromEnv, startSlack, type MessagePoster } from './slack-client';
import { getSecret } from '../secrets';

export class SlackPayload extends Payload {
  constructor(
    readonly channel: string,
    readonly text: string,
  ) {
    super();
  }

  summary(): string {
    return `slack ${this.channel}`;
  }
}

export class SlackNotifier extends Notifier<SlackPayload> {
  readonly name = 'slack';

  constructor(
    private readonly poster: MessagePoster,
    private readonly channel: string,
    private readonly mentionUserId: string | null,
  ) {
    super();
  }

  /**
   * Async because Slack has to start Bolt before it can post. Config is
   * checked first so a misconfigured Slack never opens a socket.
   */
  static async fromEnv(): Promise<SlackNotifier | null> {
    const channel = getSecret('SLACK_CHANNEL');
    const creds = slackCredsFromEnv();
    if (!creds) {
      return null;
    }
    if (!channel) {
      console.error('slack credentials are set but SLACK_CHANNEL is missing; slack disabled');
      return null;
    }
    const poster = await startSlack(creds);
    if (!poster) {
      return null;
    }
    return new SlackNotifier(poster, channel, getSecret('SLACK_MENTION_USER'));
  }

  protected render(event: MonitorEvent): SlackPayload {
    const host = eventHost(event);
    switch (event.kind) {
      case 'down': {
        const mention = this.mentionUserId ? `Hey <@${this.mentionUserId}>!  ` : '';
        return new SlackPayload(this.channel, `:warning: ${mention}${host} seems to be down! :warning:`);
      }
      case 'up':
        return new SlackPayload(this.channel, `:white_check_mark: ${host} is back online!`);
      case 'startup': {
        const note = this.mentionUserId
          ? ` Will mention <@${this.mentionUserId}> when it goes down.`
          : '';
        return new SlackPayload(
          this.channel,
          `external-monitor starting up and checking ${host}.${note}`,
        );
      }
    }
  }

  protected deliver(payload: SlackPayload): Promise<void> {
    return this.poster({ channel: payload.channel, text: payload.text });
  }
}
```

- [ ] **Step 5: Run the full verification gate**

Run: `npm run lint && npm run typecheck && npm test && npm run build`
Expected: all pass. This closes the pre-existing gap where `src/slack.ts` had no tests at all.

- [ ] **Step 6: Commit** (ask for approval first)

```bash
git add src/notifications/slack.ts src/notifications/slack-client.ts tests/notifications/slack.test.ts
git commit -m "add the slack notifier behind the notifier contract

Bolt is confined to slack-client.ts, which returns a MessagePoster; the
notifier takes that poster injected, so the message rendering is testable
with a plain fake and Slack finally has tests. fromEnv checks the channel
and all three credentials before starting Bolt, so a misconfigured Slack
never opens a socket."
```

---

### Task 6: Dispatcher

**Files:**
- Create: `src/notifications/dispatch.ts`
- Test: `tests/notifications/dispatch.test.ts`

**Interfaces:**
- Consumes: `Notifier`, `Payload`, `MonitorEvent`, `Dispatch` (Task 1); `SlackNotifier` (Task 5); `NtfyNotifier` (Task 3); `WebhookNotifier` (Task 4).
- Produces:
  - `function createNotifiers(): Promise<Notifier<Payload>[]>`
  - `function createDispatch(notifiers: readonly Notifier<Payload>[]): Dispatch`

- [ ] **Step 1: Write the failing test**

Create `tests/notifications/dispatch.test.ts`:

```ts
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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/notifications/dispatch.test.ts`
Expected: FAIL — cannot resolve `../../src/notifications/dispatch`.

- [ ] **Step 3: Write the implementation**

Create `src/notifications/dispatch.ts`:

```ts
import type { Dispatch, MonitorEvent } from './event';
import type { Notifier } from './notifier';
import type { Payload } from './payload';
import { SlackNotifier } from './slack';
import { NtfyNotifier } from './ntfy';
import { WebhookNotifier } from './webhook';

/**
 * Builds every backend whose config is present. A backend with no config sits
 * out silently; partial config warns from inside that backend's fromEnv.
 */
export async function createNotifiers(): Promise<Notifier<Payload>[]> {
  const notifiers: Notifier<Payload>[] = [];

  const slack = await SlackNotifier.fromEnv();
  if (slack) {
    notifiers.push(slack);
  }
  const ntfy = NtfyNotifier.fromEnv();
  if (ntfy) {
    notifiers.push(ntfy);
  }
  const webhook = WebhookNotifier.fromEnv();
  if (webhook) {
    notifiers.push(webhook);
  }

  if (notifiers.length === 0) {
    console.warn(
      'no notifiers configured: status changes will only be logged. ' +
        'Set the SLACK_* vars, NTFY_TOPIC or WEBHOOK_URL to enable notifications.',
    );
  } else {
    console.log(`notifiers enabled: ${notifiers.map(n => n.name).join(', ')}`);
  }
  return notifiers;
}

/**
 * Fans one event out to every notifier in parallel and rejects only if all of
 * them failed. Rejecting propagates to the monitor, which then leaves
 * lastState unadvanced so a lost recovery is retried next cycle. Resolving
 * after a partial failure is what stops the healthy channels receiving a
 * duplicate recovery.
 */
export function createDispatch(notifiers: readonly Notifier<Payload>[]): Dispatch {
  return async (event: MonitorEvent): Promise<void> => {
    // Promise.allSettled([]).every(rejected) is true, so without this an
    // unconfigured deployment would throw on every cycle.
    if (notifiers.length === 0) {
      return;
    }

    const results = await Promise.allSettled(notifiers.map(n => n.send(event)));
    const errors: unknown[] = results
      .filter((r): r is PromiseRejectedResult => r.status === 'rejected')
      .map(r => r.reason as unknown);

    for (const err of errors) {
      console.error('notifier failed:', err);
    }

    if (errors.length === notifiers.length) {
      throw new AggregateError(
        errors,
        `all ${notifiers.length} notifiers failed to send the ${event.kind} event`,
      );
    }
  };
}
```

If ESLint's `no-unsafe-*` rules object to `r.reason` (typed `any` in the standard library), the `as unknown` cast shown above is the fix — keep it.

- [ ] **Step 4: Run the full verification gate**

Run: `npm run lint && npm run typecheck && npm test && npm run build`
Expected: all pass.

- [ ] **Step 5: Commit** (ask for approval first)

```bash
git add src/notifications/dispatch.ts tests/notifications/dispatch.test.ts
git commit -m "add the notifier dispatcher

Fans each event out in parallel and rejects only when every notifier failed,
which keeps the monitor's retry-the-recovery behavior for a total outage
without duplicating recoveries on channels that already succeeded. Empty
notifier lists short-circuit, because allSettled([]).every(rejected) is true
and would otherwise throw on every cycle."
```

---

### Task 7: Rewire the monitor and entry point

**Files:**
- Modify: `src/monitor.ts` (replace `mentionText` with `target`, emit events, drop the local `Notifier` type)
- Modify: `src/index.ts` (build notifiers, dispatch a startup event, pass `target`)
- Delete: `src/slack.ts`
- Modify: `tests/monitor.test.ts` (fakes collect events; drop the mention test, which now lives in `tests/notifications/slack.test.ts`)

**Interfaces:**
- Consumes: `Dispatch`, `MonitorEvent` (Task 1); `createNotifiers`, `createDispatch` (Task 6); `checkStatus`, `HEALTH_URL` (Task 2).
- Produces: `interface MonitorOptions { check: StatusChecker; notify: Dispatch; target: string }` and `function createRunCheck(options: MonitorOptions): () => Promise<void>`.

**One deliberate deviation from the spec.** The spec's error-handling table says
`main().catch` is fatal, and does not carve out the startup notification. Taken
literally, a transient 502 from ntfy at boot would exit the process with code 1
and, under `restart: unless-stopped`, put the container into a restart loop
while the monitored site is perfectly healthy. This plan therefore catches and
logs the startup dispatch failure instead of letting it reach `main().catch`.
Everything else in that table is implemented as written. Flag this if you would
rather the spec win.

- [ ] **Step 1: Rewrite the monitor tests**

Replace the whole of `tests/monitor.test.ts`:

```ts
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

  test('does not advance state when the notification fails, so recovery retries', async () => {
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

    await expect(runCheck()).rejects.toThrow();   // down, notification failed
    healthy = true;
    failNotify = false;
    await runCheck();
    expect(kinds).toEqual(['up']);                // recovery still announced
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/monitor.test.ts`
Expected: FAIL — `createRunCheck` still requires `mentionText` and passes strings to `notify`.

- [ ] **Step 3: Rewrite the monitor**

Replace `src/monitor.ts` entirely:

```ts
import type { Dispatch } from './notifications/event';

export type StatusChecker = () => Promise<boolean>;

export interface MonitorOptions {
  /** Returns true when the monitored service is healthy. */
  check: StatusChecker;
  /** Delivers one event to every configured backend. */
  notify: Dispatch;
  /** The URL being monitored; stamped onto every event. */
  target: string;
}

/**
 * Builds the per-interval check. State starts as "up", so a first successful
 * check is silent and only a transition back from down announces a recovery.
 * Down alerts are deliberately not deduplicated — they repeat every cycle.
 *
 * A rejected notification leaves lastState unadvanced on purpose: the
 * recovery is then retried on the next cycle rather than being lost.
 */
export function createRunCheck({ check, notify, target }: MonitorOptions): () => Promise<void> {
  let lastState = true;

  return async (): Promise<void> => {
    const ok = await check();
    if (ok) {
      if (!lastState) {
        await notify({ kind: 'up', target, at: new Date() });
      }
    } else {
      await notify({ kind: 'down', target, at: new Date() });
    }
    lastState = ok;
  };
}
```

- [ ] **Step 4: Rewire the entry point and delete the old Slack module**

Replace `src/index.ts` entirely:

```ts
import { checkStatus, HEALTH_URL } from './check-status';
import { createRunCheck } from './monitor';
import { createDispatch, createNotifiers } from './notifications/dispatch';

const CHECK_INTERVAL_MS = 5 * 60 * 1000;

let timer: NodeJS.Timeout | null = null;

async function main() {
  const notifiers = await createNotifiers();
  const dispatch = createDispatch(notifiers);

  // A failed startup announcement must not stop the service from monitoring,
  // so this rejection is logged rather than reaching main()'s catch.
  await dispatch({ kind: 'startup', target: HEALTH_URL, at: new Date() }).catch(err => {
    console.error('startup notification failed:', err);
  });

  console.log('Starting status checks...');
  const runCheck = createRunCheck({ check: checkStatus, notify: dispatch, target: HEALTH_URL });

  timer = setInterval(() => {
    console.log('checking status...');
    // setInterval ignores the returned promise, so a rejection here would be
    // an unhandled rejection rather than reaching main()'s catch.
    runCheck().catch(err => {
      console.error('status check cycle failed:', err);
    });
  }, CHECK_INTERVAL_MS);
}

main().catch(err => {
  console.error('fatal error:', err);
  if (timer) {
    clearInterval(timer);
  }
  process.exit(1);
});
```

Then delete the superseded module:

```bash
git rm src/slack.ts
```

- [ ] **Step 5: Run the full verification gate**

Run: `npm run lint && npm run typecheck && npm test && npm run build`
Expected: all pass. `npm run typecheck` is the real check here — nothing may still import `./slack`.

- [ ] **Step 6: Smoke-test the built bundle with no config**

Run:

```bash
env -u SLACK_BOT_TOKEN -u SLACK_APP_TOKEN -u SLACK_SIGNING_SECRET \
    -u SLACK_CHANNEL -u NTFY_TOPIC -u WEBHOOK_URL \
    node dist/index.js
```

Expected: logs the "no notifiers configured" warning followed by `Starting status checks...`, and keeps running instead of exiting non-zero. This is the behavior change where a missing `SLACK_CHANNEL` no longer aborts startup. Stop it with Ctrl-C.

- [ ] **Step 7: Commit** (ask for approval first)

```bash
git add src/monitor.ts src/index.ts tests/monitor.test.ts
git rm --cached src/slack.ts 2>/dev/null || true
git commit -m "route the monitor through the notifier framework

createRunCheck emits MonitorEvents and takes the target instead of Slack
mention text, so no channel-specific formatting is left in it. The entry
point builds whichever backends are configured and dispatches a single
startup event; a failed startup announcement is logged rather than fatal,
because it must not stop the service from monitoring.

Missing SLACK_CHANNEL no longer aborts startup: Slack simply sits out, and
the service warns if nothing at all is configured. src/slack.ts is deleted;
it now lives in src/notifications as slack.ts plus slack-client.ts."
```

---

### Task 8: Documentation and deployment examples

**Files:**
- Modify: `CLAUDE.md`
- Modify: `docker-compose.yaml`

**Interfaces:**
- Consumes: everything from Tasks 1–7.
- Produces: no code.

- [ ] **Step 1: Add the ntfy and webhook examples to docker-compose**

In `docker-compose.yaml`, leave the existing Slack `environment` and `secrets` entries exactly as they are, and add these commented examples inside the `spqr-check` service's `environment` block:

```yaml
      # ntfy.sh: NTFY_TOPIC alone activates it against https://ntfy.sh
      # NTFY_TOPIC: spqr-alerts
      # NTFY_SERVER: https://ntfy.example.com
      # NTFY_TOKEN_FILE: /run/secrets/NTFY_TOKEN
      #
      # Generic JSON webhook: WEBHOOK_URL alone activates it
      # WEBHOOK_URL: https://example.com/hooks/spqr
      # WEBHOOK_TOKEN_FILE: /run/secrets/WEBHOOK_TOKEN
```

And these commented entries in the top-level `secrets:` block:

```yaml
  # NTFY_TOKEN:
  #   file: spqr-secrets/ntfy_token.txt
  # WEBHOOK_TOKEN:
  #   file: spqr-secrets/webhook_token.txt
```

- [ ] **Step 2: Update the configuration table in CLAUDE.md**

Replace the existing configuration table with:

```markdown
| Name | Required | Notes |
| --- | --- | --- |
| `SLACK_CHANNEL` | for Slack | Channel name or ID, e.g. `#dev`. Missing means Slack sits out; it no longer throws. |
| `SLACK_BOT_TOKEN` / `SLACK_APP_TOKEN` / `SLACK_SIGNING_SECRET` | for Slack | All three or none. Partial config warns. |
| `SLACK_MENTION_USER` | no | User ID mentioned in down alerts, and named in the startup message. |
| `NTFY_TOPIC` | for ntfy | Presence activates the ntfy backend. |
| `NTFY_SERVER` | no | Defaults to `https://ntfy.sh`. Trailing slashes are trimmed. |
| `NTFY_TOKEN` | no | Sent as `Authorization: Bearer`. |
| `WEBHOOK_URL` | for webhook | Presence activates the webhook backend. |
| `WEBHOOK_TOKEN` | no | Sent as `Authorization: Bearer`. |

Every variable also accepts a `_FILE` suffix variant. No backend is required:
with none configured the service warns loudly at startup and keeps monitoring.
```

- [ ] **Step 3: Replace the Slack architecture notes in CLAUDE.md**

The existing "Slack is optional at runtime", "Bolt runs in socket mode" and "Alert cadence is asymmetric" bullets describe the old design. Replace that part of the **Architecture notes** section with:

```markdown
- **Notifications go through a contract, not through Slack.** `src/monitor.ts`
  emits a `MonitorEvent` (`kind` of `startup` / `down` / `up`, plus `target` and
  `at`); each backend in `src/notifications/` renders that event for its own
  channel. Adding a backend means extending `Notifier<TPayload>`, adding a
  `static fromEnv()`, and one line in `createNotifiers()`. Nothing else changes.
- **`render`/`deliver` are `protected`, and must stay that way.** TypeScript
  compares method parameters bivariantly, which is what lets
  `Notifier<Payload>[]` hold backends with different payload types without
  erasing anything to `unknown`. That same bivariance means a *public*
  `deliver()` could be called with the wrong payload type and still compile,
  then fail at runtime. Protected access makes it unreachable, because `send()`
  is the only public entry point. `Payload` carries `summary()` for the same
  class of reason: an empty abstract class is a decorative bound, since
  TypeScript is structural and any object would satisfy it.
- **Dispatch fails only when every backend fails.** `createDispatch` uses
  `Promise.allSettled`, logs each failure, and throws an `AggregateError` only
  if none succeeded. A rejection leaves `lastState` unadvanced in
  `createRunCheck`, so a lost recovery is retried next cycle; resolving after a
  partial failure is what stops healthy channels getting a duplicate recovery.
  Note that `Promise.allSettled([]).every(rejected)` is `true`, so an empty
  notifier list short-circuits before that check.
- **Alert cadence is asymmetric.** The down event fires on *every* failed check
  (once per 5 min, indefinitely); the recovery fires once, guarded by
  `lastState` in `createRunCheck`. The startup event is emitted by
  `src/index.ts`, not the monitor, and a failed startup announcement is logged
  rather than fatal.
- **Bolt is confined to `src/notifications/slack-client.ts`**, which starts it
  in socket mode (no inbound webhook URL or public port) and returns a
  `MessagePoster`. `SlackNotifier` takes that poster injected, which is why the
  Slack message rendering is testable without Bolt. If Bolt fails to start,
  `startSlack` returns `null` and Slack sits out.
- **`WebhookPayload.summary()` reports only the URL host**, deliberately:
  webhook URLs routinely carry a secret in the path, and `summary()` is written
  to log lines.
- **ntfy titles must stay ASCII.** ntfy transmits the title as an HTTP header
  value, so the iconography lives in `Tags`, not in the title text.
- **`checkStatus()` conflates "unhealthy" and "unreachable"** — non-2xx, a 5s
  `AbortSignal.timeout`, and network errors all return `false`.
- **Async work scheduled from a timer must handle its own rejections.**
  `setInterval` discards the returned promise, so an `async` callback turns any
  rejection into an unhandled rejection that never reaches `main()`'s catch and
  takes the process down. The check cycle is therefore a `runCheck` arrow
  invoked with an explicit `.catch()`; `@typescript-eslint/no-misused-promises`
  enforces this.
```

- [ ] **Step 4: Update the "What this is" and Testing sections of CLAUDE.md**

Change the opening line's file count. `src/` now holds four top-level files
(`index.ts`, `check-status.ts`, `monitor.ts`, `secrets.ts`) plus nine under
`notifications/` (`event.ts`, `payload.ts`, `notifier.ts`, `http.ts`,
`slack-client.ts`, `slack.ts`, `ntfy.ts`, `webhook.ts`, `dispatch.ts`) —
thirteen in total. Verify with `find src -name '*.ts' | wc -l` before writing
the number down:

```markdown
A single-purpose Node service: poll `https://spqr.app/api/_health` every 5
minutes and notify when the site goes down or recovers. Slack, ntfy.sh and a
generic JSON webhook are interchangeable backends behind one contract.
Thirteen source files, no framework, no HTTP server of its own.
```

Add to the **Testing** section:

```markdown
`render()` on every notifier is a pure function from event to payload, so
rendering is asserted directly with no `fetch` stubbing. Because `render` is
`protected`, tests reach it through a one-method subclass rather than by
loosening its visibility. Delivery is covered separately with `stubFetch` from
`tests/helpers/stub-fetch.ts`, and Slack with an injected fake `MessagePoster`.
```

- [ ] **Step 5: Verify the docs match the code**

Run: `npm run lint && npm run typecheck && npm test && npm run build`
Expected: all pass (docs-only changes, but the gate is cheap).

Then re-read the changed `CLAUDE.md` sections against `src/notifications/` and confirm every file, env var and behavior named there actually exists.

- [ ] **Step 6: Commit** (ask for approval first)

```bash
git add CLAUDE.md docker-compose.yaml
git commit -m "document the notification framework

Records the config surface for all three backends, how to add a fourth, and
the two non-obvious type constraints: render/deliver must stay protected or
the bivariance hole reopens, and Payload needs summary() because an empty
abstract class is a decorative bound."
```

---

## Verification checklist

Before opening a PR:

- [ ] `npm run lint` clean
- [ ] `npm run typecheck` clean
- [ ] `npm test` — expect roughly 60–70 tests across 9 files, all passing
- [ ] `npm run build` produces `dist/index.js`
- [ ] `grep -rn "from './slack'" src/` returns nothing — the old module is gone
- [ ] `grep -rn "mentionText" src/` returns nothing
- [ ] `grep -rn ": any" src/` returns nothing
- [ ] Slack-only config still works: set the four `SLACK_*` vars and confirm one startup message arrives in `#dev`
- [ ] No-config startup warns and keeps running rather than exiting 1
