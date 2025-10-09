import { initSlack, slackSendMessage } from "./slack.js";
import { checkStatus } from "./check-status.js";
import { getSecret } from "./secrets.js";

let timer: NodeJS.Timeout | null = null;

async function main() {
    const channelId = getSecret('SLACK_CHANNEL_ID');
    if (!channelId) {
        throw new Error('missing SLACK_CHANNEL_ID env var');
    }
    await initSlack();
    console.log('Slack initialized.');
    console.log('Starting status checks...');
    await slackSendMessage(channelId, 'external-monitor starting up and checking status...');
    timer = setInterval(async () => {
        console.log('checking status...');
        const ok = await checkStatus();
        if (!ok) {
            await slackSendMessage(channelId, ':warning: spqr.app seems to be down! :warning:');
        }
    }, 5 * 60 * 1000);
}

main().catch(err => {
    console.error('fatal error:', err);
    if (timer) {
        clearInterval(timer);
    }
    process.exit(1);
});
