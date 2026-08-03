import { initSlack, slackSendMessage } from "./slack.js";
import { checkStatus } from "./check-status.js";
import { getSecret } from "./secrets.js";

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
    let lastState = true;
    await slackSendMessage(channel, 'external-monitor starting up and checking status...');
    if (mentionUserId) {
        await slackSendMessage(channel, `Will mention <@${mentionUserId}> when spqr.app goes down.`);
    }
    const runCheck = async (): Promise<void> => {
        console.log('checking status...');
        const ok = await checkStatus();
        if (ok) {
            if (!lastState) {
                await slackSendMessage(channel, ':white_check_mark: spqr.app is back online!');
            }
        } else {
            await slackSendMessage(channel, `:warning: ${mentionText}spqr.app seems to be down! :warning:`);
        }
        lastState = ok;
    };

    timer = setInterval(() => {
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
