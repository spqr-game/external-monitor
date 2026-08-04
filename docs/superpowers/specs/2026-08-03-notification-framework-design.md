# Notification framework design

Date: 2026-08-03
Status: approved, not yet implemented

## Problem

`external-monitor` can only notify through Slack, and Slack is not merely one
implementation among several — it is baked into the monitoring logic. The
alert strings carry Slack emoji codes (`:warning:`, `:white_check_mark:`) and
Slack mention syntax (`<@U8ABDBD1P>`), and `createRunCheck` in `src/monitor.ts`
accepts a `mentionText` option that exists only because Slack has mentions.
Adding a second delivery mechanism today would mean either sending Slack-shaped
text to a channel that cannot render it, or threading a second set of
formatting rules through the monitor.

## Goals

- An abstract base class that defines the contract every notification backend
  implements.
- Slack refactored to sit behind that contract with no loss of current behavior.
- Two new backends: ntfy.sh and a generic JSON webhook.
- `src/monitor.ts` carries no channel-specific formatting.
- Existing Slack-only deployments keep working with no config change.

## Non-goals

Excluded deliberately, as speculative:

- Retries or backoff inside notifiers. The 5-minute check cycle already retries.
- More than one instance of a given backend (two webhooks, two ntfy topics).
- Per-notifier event filtering (e.g. "webhook gets down but not startup").
- A dry-run mode.

## Decisions

### Notifiers receive a semantic event, not a formatted string

The monitor emits a `MonitorEvent` describing what happened. Each notifier
renders that event for its own channel. Slack keeps emoji and mentions, ntfy
maps event kind onto its priority and tags headers, and the webhook serializes
the event as JSON.

The alternative — one pre-formatted string sent verbatim everywhere — was
rejected because Slack emoji codes would appear literally as `:warning:` in
ntfy notifications and webhook payloads, and mentions could not work per
channel.

### Backends are enabled by config presence

Each notifier declares the config keys it requires. If they all resolve through
`getSecret()`, that notifier is active; otherwise it sits out. This extends the
existing all-or-nothing Slack credential pattern to every backend, needs no new
config format, and every key keeps its `_FILE` variant for free.

Partial config warns loudly, matching what `initSlack()` does today. If *no*
notifier is configured, the service logs a loud warning at startup and runs
anyway.

Rejected: an explicit `NOTIFIERS=slack,ntfy` list (breaks the current
deployment unless the var is added), and a single `NOTIFIERS_JSON` blob
(puts secrets inline in one variable, fighting the per-key `_FILE` Docker
secret pattern the repo is built around).

### Dispatch fails only when every notifier fails

Events go to all active notifiers in parallel via `Promise.allSettled`. Every
failure is logged individually. The dispatch rejects only when every notifier
failed.

This preserves the useful property that a rejected notification leaves
`lastState` unadvanced, so a failed *recovery* message is retried on the next
cycle — while avoiding duplicate recovery messages on channels that already
succeeded. The cost is that one dead channel silently misses one recovery,
which is the right trade.

Rejected: rejecting when *any* notifier fails (guarantees delivery per channel
but duplicates recoveries on healthy channels), and never rejecting (a recovery
lost to a transient 502 is lost permanently).

### `TPayload` is bounded by an abstract `Payload` class

The base class splits sending into `render(event): TPayload` and
`deliver(payload)`, with a concrete `send()` template method. This makes
rendering a pure function that is testable without any HTTP stubbing.

The obvious problem with a generic base is the dispatcher's heterogeneous
array. `TPayload` appears covariantly in `render`'s return type and
contravariantly in `deliver`'s parameter, which would normally make
`Notifier<T>` invariant and force the payload type to be erased to `unknown`
at the dispatcher boundary.

It does not, and this was verified against TypeScript 7 before committing to
the design:

1. `Notifier<Payload>[]` holding a `SlackNotifier` and an `NtfyNotifier`
   typechecks clean. `strictFunctionTypes` does not apply to *method*
   declarations, so TypeScript compares those parameters bivariantly and the
   assignment is allowed. No `unknown` anywhere.
2. That bivariance is a genuine soundness hole. With a **public** `deliver`,
   `n.deliver(new WrongPayload())` on a `Notifier<Payload>` compiles and would
   crash at runtime.
3. Declaring `render` and `deliver` as `protected` makes the hole unreachable:
   external code cannot call them at all (`TS2445`), and the only public entry
   point, `send(event)`, is type-safe.
4. An *empty* abstract class is a decorative bound — TypeScript is structural,
   so `T extends EmptyPayload` is satisfied by any object. `Payload` therefore
   needs at least one member to constrain anything.

Point 4 is turned into an advantage: `Payload` declares
`abstract summary(): string`, naming the concrete destination (`slack #dev`,
`ntfy spqr-alerts`). The base class uses it to wrap every delivery failure with
the specific destination that broke, rather than just the backend kind. Today
that detail exists only as bespoke code inside `slackSendMessage`.

**Any future change making `render` or `deliver` public silently reopens the
soundness hole.** This must stay documented in `CLAUDE.md`.

### No intermediate `HttpNotifier` class

ntfy and webhook share their fetch-plus-timeout logic through a plain
`postWithTimeout()` function rather than a shared abstract subclass. A third
level of generic abstract class buys no polymorphism, since there is nothing to
dispatch on at the HTTP level.

## Architecture

### File layout

```
src/
  notifications/
    event.ts         MonitorEvent + EventKind
    payload.ts       abstract Payload
    notifier.ts      abstract Notifier<TPayload extends Payload>
    http.ts          postWithTimeout()
    slack-client.ts  Bolt adapter -> MessagePoster
    slack.ts         SlackNotifier + SlackPayload
    ntfy.ts          NtfyNotifier + NtfyPayload
    webhook.ts       WebhookNotifier + WebhookPayload
    dispatch.ts      createNotifiers() + createDispatch()
  check-status.ts    unchanged behavior, now also exports HEALTH_URL
  monitor.ts         takes events instead of strings
  secrets.ts         unchanged
  index.ts           wiring
```

`src/slack.ts` is deleted; it becomes `notifications/slack.ts` plus
`notifications/slack-client.ts`.

### The contract

```ts
// event.ts
export type EventKind = 'startup' | 'down' | 'up';

export interface MonitorEvent {
  kind: EventKind;
  /** The URL being monitored, e.g. https://spqr.app/api/_health */
  target: string;
  at: Date;
}

// payload.ts
export abstract class Payload {
  /** Names the destination in log lines: 'slack #dev', 'ntfy spqr-alerts'. */
  abstract summary(): string;
}

// notifier.ts
export abstract class Notifier<TPayload extends Payload> {
  abstract readonly name: string;

  /** Pure: event in, channel-specific payload out. Never performs IO. */
  protected abstract render(event: MonitorEvent): TPayload;

  /** Performs the IO. Throws on any delivery failure. */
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

Each concrete notifier adds a `static fromEnv()` returning `null` when its
required keys are absent. `NtfyNotifier.fromEnv()` and
`WebhookNotifier.fromEnv()` are synchronous; `SlackNotifier.fromEnv()` is
`async` because it must start Bolt. It checks `SLACK_CHANNEL` and the three
credentials *before* starting Bolt, so a misconfigured Slack never opens a
socket.

Constructors take their collaborators directly — `SlackNotifier` takes
`(poster, channel, mentionUserId)` — so tests build notifiers with fakes and
never go through `fromEnv()`. `fromEnv()` is the only place that reads config.

### Deriving the host

Every notifier that renders human-readable text derives the host from the
event rather than hardcoding it: `new URL(event.target).hostname` yields
`spqr.app` from `https://spqr.app/api/_health`. This keeps the current wording
("spqr.app seems to be down") while removing the last hardcoded mention of the
monitored site from the message text.

### Data flow

```
setInterval -> runCheck() -> checkStatus() -> boolean
                   |
                   +- on transition -> MonitorEvent
                                            |
                                  createDispatch(notifiers)
                                            |
                     +----------------------+----------------------+
                SlackNotifier          NtfyNotifier         WebhookNotifier
                   .send()                .send()               .send()
                render+deliver         render+deliver        render+deliver
              Bolt postMessage         POST ntfy.sh          POST JSON
```

### Changes to `monitor.ts`

- `mentionText` is removed from `MonitorOptions` and replaced by `target`,
  which the monitor needs in order to build events.
- The exported `Notifier` *function* type would collide with the `Notifier`
  class, so it is renamed:
  `export type Dispatch = (event: MonitorEvent) => Promise<void>;`
- The `lastState` up/down logic is otherwise untouched. It builds an event
  instead of a string.

The startup event is emitted by `index.ts`, not the monitor: it is a one-shot
at boot, not part of the check cycle.

## Per-notifier behavior

### Slack

`SlackNotifier` takes an injected
`MessagePoster = (args: { channel: string; text: string }) => Promise<void>`,
so Bolt never enters the notifier and it is testable with a plain fake.

`slack-client.ts` owns Bolt and nothing else:
`startSlack(creds): Promise<MessagePoster | null>` constructs the `App`, starts
socket mode, and returns a poster, or `null` if the start fails.

Config resolution lives in `SlackNotifier.fromEnv()`, which reads
`SLACK_CHANNEL` plus all three of `SLACK_BOT_TOKEN`, `SLACK_APP_TOKEN` and
`SLACK_SIGNING_SECRET` (optional: `SLACK_MENTION_USER`), warns on partial
credentials as `initSlack()` does today, and only calls `startSlack()` once
everything is present.

Rendering, preserving today's output:

| Kind | Text |
| --- | --- |
| `down` | `:warning: {mention}spqr.app seems to be down! :warning:` |
| `up` | `:white_check_mark: spqr.app is back online!` |
| `startup` | `external-monitor starting up and checking spqr.app.` plus ` Will mention <@id> when it goes down.` when a mention user is configured |

`spqr.app` above is the derived host, not a literal.

The mention appears in `down` alerts only. The two startup messages sent today
collapse into this single one.

If Bolt fails to start, `slack-client.ts` catches it and returns `null`, so the
Slack notifier is not created and the failure is logged loudly. This matches
current behavior.

### ntfy

Config: `NTFY_TOPIC` (required, activates the backend), `NTFY_SERVER`
(optional, defaults to `https://ntfy.sh`), `NTFY_TOKEN` (optional, sent as
`Authorization: Bearer`).

Kind maps onto ntfy headers:

| Kind | Priority | Tags |
| --- | --- | --- |
| `down` | `urgent` | `warning` |
| `up` | `default` | `white_check_mark` |
| `startup` | `low` | (none) |

Delivery POSTs the message body to `{server}/{topic}` with `Title`, `Priority`
and `Tags` headers. Title and body per kind, with the host derived from the
event:

| Kind | Title | Body |
| --- | --- | --- |
| `down` | `spqr.app is down` | `spqr.app seems to be down` |
| `up` | `spqr.app is back online` | `spqr.app is responding again` |
| `startup` | `external-monitor started` | `now checking spqr.app` |

Titles stay plain ASCII, with no emoji, because ntfy transmits them as HTTP
header values.

### Webhook

Config: `WEBHOOK_URL` (required, activates the backend), `WEBHOOK_TOKEN`
(optional, sent as `Authorization: Bearer`).

POSTs `Content-Type: application/json` with the event serialized as:

```json
{ "kind": "down", "target": "https://spqr.app/api/_health", "at": "2026-08-03T15:04:05.000Z" }
```

### Shared HTTP behavior

Both HTTP backends call
`postWithTimeout(url: string, init: RequestInit): Promise<void>`, which applies
a 5s `AbortSignal.timeout` (matching `checkStatus`) and throws on a non-2xx
response, including the status code and a response body truncated to 200
characters. It resolves with no value on success; neither backend inspects the
response.

## Error handling

| Layer | Behavior on failure |
| --- | --- |
| `postWithTimeout()` | Network error, timeout, or non-2xx throws with status and truncated body |
| `Notifier.send()` | Wraps a `deliver` rejection as `` `${name} failed sending to ${payload.summary()}` `` with the original as `cause` |
| `createDispatch()` | `allSettled`; logs each rejection; throws `AggregateError(errors)` only when every notifier failed |
| `createRunCheck()` | Propagates the rejection, so `lastState` does not advance and the recovery is retried next cycle |
| `index.ts` interval `.catch()` | Logs and keeps the process alive |
| `main().catch` | Fatal: clears the interval and exits 1 |

`AggregateError` is used for the all-failed case so that all N causes are
preserved rather than one being chosen arbitrarily.

### Empty-notifier edge case

`Promise.allSettled([]).every(r => r.status === 'rejected')` is `true` for an
empty array. A naive "all failed, therefore throw" would consequently throw on
every cycle when no notifier is configured. `createDispatch` short-circuits
when the notifier list is empty: warn once at startup, then resolve silently.

## Behavior changes to existing deployments

1. **`SLACK_CHANNEL` no longer aborts startup.** `index.ts` currently throws
   without it. Under presence-based enablement, a missing channel means Slack
   sits out; the service starts and warns.
2. **`createNotifiers()` is async**, because Slack must start Bolt before it can
   produce a poster. `index.ts` awaits it, as it awaits `initSlack()` today.
3. **A failed Slack post now throws instead of returning `false`.** Today the
   failure is swallowed, state advances, and the message is lost. Now it
   propagates, so when Slack is the only backend the recovery is retried on the
   next cycle.
4. **Slack receives one startup message instead of two.**

Existing Slack-only deployments need no config change. `docker-compose.yaml`'s
Slack block is unchanged.

## Testing

Rendering is a pure function from event to payload, so all rendering
assertions need no HTTP stubbing. Tests pass a fixed `at` Date for
determinism.

### Existing tests that change

`tests/monitor.test.ts`: `notify` becomes `(event) => Promise<void>`, so the
fakes collect events instead of strings and assertions compare event kinds.
Eight of its nine cases survive unchanged in intent; the mention test moves to
the Slack tests, where mention formatting now lives.

### New test files

- `notifier.test.ts` — base template method: `render` runs before `deliver`,
  failures are wrapped with name and summary, `cause` is preserved.
- `slack.test.ts` — `fromEnv()` presence and the partial-credential warning;
  `down` rendering with and without a mention; `up`; the folded startup note;
  the poster receives the right channel and text; a rejecting poster throws.
  This also closes the pre-existing gap that `src/slack.ts` had no tests.
- `ntfy.test.ts` — server default vs `NTFY_SERVER`; priority and tag mapping
  per kind; ASCII-only title; auth header present and absent; non-2xx throws.
- `webhook.test.ts` — JSON body shape, ISO `at`, bearer header, non-2xx throws.
- `http.test.ts` — timeout signal attached, status included in the message,
  body truncation.
- `dispatch.test.ts` — all succeed resolves; some fail resolves and logs each;
  all fail throws `AggregateError`; zero notifiers resolves silently.

### Test infrastructure

`stubFetch` currently lives inside `check-status.test.ts` and three new files
need it, so it moves to `tests/helpers/stub-fetch.ts`. Vitest's default glob
collects only `*.test.ts`, so a helpers file is not picked up as a suite.

Any test touching `process.env` must snapshot and restore it, as
`secrets.test.ts` already does, because `getSecret` caches resolved `_FILE`
values back into the environment.

## Documentation and deployment

- `docker-compose.yaml`: the Slack block is unchanged. Add commented-out ntfy
  and webhook examples, including `_FILE` variants for `NTFY_TOKEN` and
  `WEBHOOK_TOKEN`.
- `CLAUDE.md`: new config table rows; the notifier contract and how to add a
  fourth backend; the fail-only-when-all-fail semantics; the empty-notifier
  short-circuit; and the reason `render`/`deliver` are `protected`.
- `README.md`: left as-is (a 2-line stub).

## Verification

Per the repo's standard: `npm run lint`, `npm run typecheck`, `npm test` and
`npm run build` must all pass before the work is considered complete.
