# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

A single-purpose Node service: poll `https://spqr.app/api/_health` every 5 minutes and post to Slack when the site goes down or recovers. Four source files, no framework, no HTTP server of its own.

## Commands

```sh
npm install
npm run lint       # eslint .
npm run lint:fix   # eslint . --fix
npm run typecheck  # tsc --noEmit
npm run build      # tsc -> dist/
node dist/index.js # run (no start script)
```

Docker: `docker build -t external-monitor .` (multi-stage; runtime stage runs `node dist/index.js`).

CI does not run lint or typecheck — `.github/workflows/docker-build.yml` only builds the image, and a `tsc` failure there surfaces as a failed Docker build. Run both locally.

### Gap to know about

**No test runner and no tests.** `npm test` is the default `exit 1` stub. Any new feature needing tests requires wiring up a runner first — `node --test` fits the zero-dep ESM setup.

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
- **Alert cadence is asymmetric.** The down message fires on *every* failed check (once per 5 min, indefinitely); the recovery message fires once, guarded by `lastState`. Changing this means touching the `lastState` logic in `src/index.ts`.
- **`checkStatus()` conflates "unhealthy" and "unreachable"** — non-2xx, a 5s `AbortSignal.timeout`, and network errors all return `false`.
- The interval is created after two startup messages are posted, so a crash during Slack init means no monitoring and a non-zero exit.
- **Async work scheduled from a timer must handle its own rejections.** `setInterval` discards the returned promise, so an `async` callback turns any rejection into an unhandled rejection that never reaches `main()`'s catch and takes the process down. The check cycle is therefore a `runCheck` arrow function invoked with an explicit `.catch()`; `@typescript-eslint/no-misused-promises` enforces this.

## Conventions

- 2-space indent, semicolons always, both enforced by ESLint.
- No `any`. `@typescript-eslint/no-explicit-any` is an error.
- `@typescript-eslint/consistent-type-imports` is on, so type-only imports must say so.

`tsconfig.json` is NodeNext ESM with `"type": "module"`, and stricter than default:

- Relative imports **must** carry the `.js` extension even when importing a `.ts` file (`./slack.js`).
- `verbatimModuleSyntax` — type-only imports need `import type` / inline `type` (see `import { App, type StringIndexed }`).
- `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `noUnusedLocals`, `noUnusedParameters` are all on.

ESLint uses type-aware rules (`projectService`), so it needs a valid `tsconfig.json` and will be slower than a syntax-only lint.

Narrowing note: a `const` narrowed by an early guard keeps that narrowing inside a nested arrow function, but **not** inside a hoisted `function` declaration. Converting one to the other reintroduces `string | null` errors — this is why `runCheck` is an arrow.

## Deploy

`.github/workflows/docker-build.yml` builds on push/PR to `main` and pushes to `ghcr.io/spqr-game/external-monitor` (pushes skipped for PRs), tagging `latest` on the default branch.

`docker-compose.yaml` runs the service as `spqr-check`, pulling that ghcr image and mounting the three Slack secrets from `spqr-secrets/*.txt`.
