# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

A single-purpose Node service: poll `https://spqr.app/api/_health` every 5
minutes and notify when the site goes down or recovers. Slack, ntfy.sh and a
generic JSON webhook are interchangeable backends behind one contract.
Thirteen source files, no framework, no HTTP server of its own.

## Commands

```sh
npm install
npm run lint       # eslint .
npm run lint:fix   # eslint . --fix
npm run typecheck  # tsc --noEmit (TypeScript 7)
npm test           # vitest run
npm run test:watch # vitest
npx vitest run tests/monitor.test.ts          # a single file
npx vitest run -t 'announces recovery'        # a single test by name
npm run bundle     # esbuild -> dist/index.js
npm run build      # typecheck, then bundle
node dist/index.js # run (no start script)
```

**esbuild does the emit, not `tsc`.** `tsconfig.json` sets `noEmit`, so `tsc` only type-checks. `npm run bundle` bundles `src/` into a single `dist/index.js` with `--packages=external`, which keeps `@slack/bolt`, `dotenv` and node builtins as real imports resolved from `node_modules` at runtime — the runtime Docker stage's `npm install --production` is what supplies them. Do not bundle dependencies in; Bolt has dynamic requires.

Docker: `docker build -t external-monitor .` (multi-stage; runtime stage runs `node dist/index.js`).

## Testing

Vitest, with tests in `tests/` rather than beside the source. Vitest is used instead of `node --test` for one hard reason: the source uses extensionless relative imports, which Node's own loader cannot resolve (`ERR_MODULE_NOT_FOUND`). Vitest resolves them through Vite/esbuild, matching how the app is actually built. Do not switch the runner to `node --test` without also solving that.

Nothing is mocked at the module level. `src/monitor.ts` takes its `check` and `notify` collaborators as parameters, so the alerting logic is tested with plain hand-written fakes. `checkStatus` is tested by stubbing global `fetch` via `vi.stubGlobal`, and `getSecret` against real temp files. Keep new code injectable in the same way rather than reaching for `vi.mock`.

`getSecret` mutates `process.env` by design, so its tests snapshot and restore `process.env` around every case. Any new test that touches env must do the same or it will leak into others.

`render()` on every notifier is a pure function from event to payload, so
rendering is asserted directly with no `fetch` stubbing. Because `render` is
`protected`, tests reach it through a one-method subclass rather than by
loosening its visibility. Delivery is covered separately with `stubFetch` from
`tests/helpers/stub-fetch.ts`, and Slack with an injected fake `connect` that
resolves a fake `MessagePoster`.

No test may open a real network connection. `SlackNotifier.fromEnv()` is safe
to call in a test because it does not connect; calling `send()` on the notifier
it returns would, so the `createNotifiers` and `fromEnv` suites assert on
`name` and on `render` (borrowed through `ProbeSlack`) instead.

## Configuration

All config comes through `getSecret()` in `src/secrets.ts`, which resolves in this order:

1. `process.env[NAME]`
2. the file at `process.env[NAME_FILE]` (Docker/Swarm secrets), whose trimmed contents are then cached back into `process.env[NAME]`

`dotenv/config` is imported there, so a local `.env` works for development.

| Name | Required | Notes |
| --- | --- | --- |
| `SLACK_CHANNEL` | for Slack | Channel name or ID, e.g. `#dev`. Missing means Slack sits out; it no longer throws. |
| `SLACK_BOT_TOKEN` / `SLACK_APP_TOKEN` / `SLACK_SIGNING_SECRET` | for Slack | All three or none. Partial config warns. |
| `SLACK_MENTION_USER` | no | User ID mentioned in down alerts, and named in the startup message. |
| `NTFY_TOPIC` | for ntfy | Presence activates the ntfy backend. |
| `NTFY_SERVER` | no | Defaults to `https://ntfy.sh`. Trailing slashes are trimmed. |
| `NTFY_TOKEN` | no | Sent as `Authorization: Bearer`. |
| `WEBHOOK_URL` | for webhook | Presence activates the webhook backend. Must be an absolute URL; an unparseable value logs an error at startup and disables the backend. |
| `WEBHOOK_TOKEN` | no | Sent as `Authorization: Bearer`. |

Every variable also accepts a `_FILE` suffix variant. No backend is required:
with none configured the service warns loudly at startup, logs each event it
would have sent, and keeps monitoring.

## Architecture notes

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
  `Promise.allSettled` and throws an `AggregateError` only if none succeeded. A
  rejection leaves `lastState` unadvanced in `createRunCheck`, so a lost
  recovery is retried next cycle; resolving after a partial failure is what
  stops healthy channels getting a duplicate recovery. Individual failures are
  logged **only on the resolving path** — when everything failed the
  `AggregateError` carries them to `index.ts`, which logs them there, and
  logging in both places produced two stack dumps per notifier per cycle for as
  long as an outage lasted. Note that `Promise.allSettled([]).every(rejected)`
  is `true`, so an empty notifier list short-circuits before that check; that
  branch logs the event's kind and target, which is the only record a
  deployment with no backends gets.
- **Nothing in startup blocks on the network.** `createNotifiers()` is
  synchronous, and every `fromEnv()` reads config only. Bolt's socket-mode
  `app.start()` retries essentially without bound, so awaiting a Slack
  connection at startup could hang `main()` forever — no interval created,
  nothing monitored, container apparently healthy.
- **Alert cadence is asymmetric.** The down event fires on *every* failed check
  (once per 5 min, indefinitely); the recovery fires once, guarded by
  `lastState` in `createRunCheck`. The startup event is emitted by
  `src/index.ts`, not the monitor, and a failed startup announcement is logged
  rather than fatal.
- **Bolt is confined to `src/notifications/slack-client.ts`**, which starts it
  in socket mode (no inbound webhook URL or public port) and returns a
  `MessagePoster`. `SlackNotifier` takes an injected `connect: () =>
  Promise<MessagePoster | null>` rather than a live poster, which is why the
  Slack message rendering is testable without Bolt.
- **Slack connects lazily and reconnects.** `SlackNotifier.fromEnv()` is
  synchronous and never connects; `deliver()` calls `connect` on first use and
  caches the poster. A failed connect throws, dispatch logs it, the poster
  stays unset, and the next notification tries again — so a container that
  booted during a Slack outage heals itself instead of sitting Slack out for
  the life of the process. `startSlack` passes `clientOptions: { timeout:
  10_000, retryConfig: { retries: 1 } }`; without it `WebClient` defaults to no
  timeout and ~30 minutes of retries, long enough for one Slack call to outlast
  the 5-minute interval, overlap the next cycle and write `lastState` out of
  order.
- **Webhook URLs are host-only in every string that reaches a log.** They
  routinely carry a secret in the path. `WebhookPayload.summary()` reports only
  the host, and so does the error `postWithTimeout` throws — that error becomes
  the `cause` of the wrapper from `Notifier.send()`, which is `console.error`'d,
  and Node prints `[cause]` chains, so a full URL there would land in `docker
  logs` just the same. Both go through `urlHost()` in `http.ts`, which falls
  back to `<invalid-url>` rather than throwing: `summary()` runs inside
  `send()`'s catch, where a second throw would destroy the original cause.
  `WebhookNotifier.fromEnv()` also rejects an unparseable `WEBHOOK_URL` at boot
  (logging that it is invalid, never the value) so it fails loudly once instead
  of silently every five minutes.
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

## Conventions

- 2-space indent, semicolons always, both enforced by ESLint.
- No `any`. `@typescript-eslint/no-explicit-any` is an error.
- `@typescript-eslint/consistent-type-imports` is on, so type-only imports must say so.

- Relative imports carry **no file extension** (`./slack`, not `./slack.js` or `./slack.ts`). This only works because `moduleResolution` is `bundler` and esbuild resolves them at build time — Node's own ESM loader requires an extension and would fail with `ERR_MODULE_NOT_FOUND`. Anything that runs `src/` directly through Node rather than through esbuild will break on these imports.

`tsconfig.json` is ESM with `"type": "module"`, and stricter than default:

- `module: esnext`, `moduleResolution: bundler`, `noEmit: true`.
- `verbatimModuleSyntax` — type-only imports need `import type` / inline `type` (see `import { App, type StringIndexed }`).
- `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `noUnusedLocals`, `noUnusedParameters` are all on.

### TypeScript 6 and 7 side by side

typescript-eslint has no TS 7 support and *hard-errors at load* against it, so the two are installed side by side via npm aliases:

```json
"@typescript/native": "npm:typescript@^7.0.2",
"typescript": "npm:@typescript/typescript6@^6.0.2"
```

- `tsc` is TypeScript 7 (from `@typescript/native`) and is what `typecheck` runs.
- `tsc6` is TypeScript 6, and is what typescript-eslint picks up when it imports `typescript`.

Type-checking and linting therefore run on two different compiler versions. Collapse this back to a single `typescript` dependency once typescript-eslint ships TS 7 support ([tracking issue](https://github.com/typescript-eslint/typescript-eslint/issues/10940)). Do not "simplify" the aliases before then — pointing the `typescript` name at 7 makes `npm run lint` fail outright.

ESLint uses type-aware rules (`projectService`), so it needs a valid `tsconfig.json` and will be slower than a syntax-only lint.

Narrowing note: a `const` narrowed by an early guard keeps that narrowing inside a nested arrow function, but **not** inside a hoisted `function` declaration. Converting one to the other reintroduces `string | null` errors — this is why `runCheck` is an arrow.

## Deploy

Two workflows:

- `.github/workflows/ci.yml` runs lint, typecheck, test and build on Node 24 for PRs against `main` and pushes to `main`.
- `.github/workflows/docker-build.yml` builds on push/PR to `main` and pushes to `ghcr.io/spqr-game/external-monitor` (pushes skipped for PRs), tagging `latest` on the default branch.

CI uses `npm ci`, so `package-lock.json` must stay in sync with `package.json` or the run fails before any check.

`docker-compose.yaml` runs the service as `spqr-check`, pulling that ghcr image and mounting the three Slack secrets from `spqr-secrets/*.txt`.
