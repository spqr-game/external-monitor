import { initSlack, slackSendMessage } from './slack';
import { checkStatus } from './check-status';
import { getSecret } from './secrets';
import { createRunCheck } from './monitor';

let timer: NodeJS.Timeout | null = null;

async function main() {
  const channel = getSecret('SLACK_CHANNEL');
  if (!channel) {
    throw new Error('missing SLACK_CHANNEL env var');
  }
  const mentionUserId = getSecret('SLACK_MENTION_USER');
  let mentionText = '';
  if (mentionUserId) {
    mentionText = `Hey <@${mentionUserId}>!  `;
  }
  await initSlack();
  console.log('Slack initialized.');
  console.log('Starting status checks...');
  await slackSendMessage(channel, 'external-monitor starting up and checking status...');
  if (mentionUserId) {
    await slackSendMessage(channel, `Will mention <@${mentionUserId}> when spqr.app goes down.`);
  }
  const runCheck = createRunCheck({
    check: checkStatus,
    // slackSendMessage's boolean says whether Slack was configured at all;
    // the monitor has nothing to do with that, so it is discarded here.
    notify: async text => {
      await slackSendMessage(channel, text);
    },
    mentionText,
  });

  timer = setInterval(() => {
    console.log('checking status...');
    // setInterval ignores the returned promise, so a rejection here would be
    // an unhandled rejection rather than reaching main()'s catch.
    runCheck().catch(err => {
      console.error('status check cycle failed:', err);
    });
  }, 5 * 60 * 1000);
}

main().catch(err => {
  console.error('fatal error:', err);
  if (timer) {
    clearInterval(timer);
  }
  process.exit(1);
});
