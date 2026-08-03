# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

A single-purpose Node service: poll `https://spqr.app/api/_health` every 5 minutes and post to Slack when the site goes down or recovers. Five source files, no framework, no HTTP server of its own.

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

## Configuration

All config comes through `getSecret()` in `src/secrets.ts`, which resolves in this order:

1. `process.env[NAME]`
2. the file at `process.env[NAME_FILE]` (Docker/Swarm secrets), whose trimmed contents are then cached back into `process.env[NAME]`

`dotenv/config` is imported there, so a local `.env` works for development.

| Name | Required | Notes |
| --- | --- | --- |
| `SLACK_CHANNEL` | yes | Missing throws at startup. Channel name or ID, e.g. `#dev`. |
| `SLACK_BOT_TOKEN` / `SLACK_APP_TOKEN` / `SLACK_SIGNING_SECRET` | all-or-nothing | See degraded mode below. |
| `SLACK_MENTION_USER` | no | User ID prepended as `<@id>` to down alerts only. |

Every variable also accepts a `_FILE` suffix variant.

## Architecture notes

- **Slack is optional at runtime.** `initSlack()` returns `null` unless all three Slack credentials are present; `slackSendMessage()` then logs what it *would* have sent and returns `false` instead of throwing. Partial credentials log a warning about the inconsistent state but still degrade. So the service runs end-to-end with no Slack setup at all — useful for local work, and easy to mistake for "messages sent" when reading logs.
- **Bolt runs in socket mode** (`socketMode: true`), so no inbound webhook URL or public port is needed. The app is started only to obtain a `client` for `chat.postMessage`; there are no event listeners.
- **Alert cadence is asymmetric.** The down message fires on *every* failed check (once per 5 min, indefinitely); the recovery message fires once, guarded by `lastState`. That logic lives in `createRunCheck` in `src/monitor.ts`, which owns `lastState` and starts it as "up" so a healthy first check is silent. `src/index.ts` only wires real collaborators into it and schedules it.
- **`checkStatus()` conflates "unhealthy" and "unreachable"** — non-2xx, a 5s `AbortSignal.timeout`, and network errors all return `false`.
- The interval is created after two startup messages are posted, so a crash during Slack init means no monitoring and a non-zero exit.
- **Async work scheduled from a timer must handle its own rejections.** `setInterval` discards the returned promise, so an `async` callback turns any rejection into an unhandled rejection that never reaches `main()`'s catch and takes the process down. The check cycle is therefore a `runCheck` arrow function invoked with an explicit `.catch()`; `@typescript-eslint/no-misused-promises` enforces this.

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
