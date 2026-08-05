import { checkStatus, HEALTH_URL } from './check-status';
import { createRunCheck } from './monitor';
import { createDispatch, createNotifiers } from './notifications/dispatch';

const CHECK_INTERVAL_MS = 5 * 60 * 1000;

let timer: NodeJS.Timeout | null = null;

async function main() {
  // Synchronous: no backend may block startup on a network call.
  const notifiers = createNotifiers();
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
