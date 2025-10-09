import { initSlack, slackSendMessage } from "./slack.js";
import { checkStatus } from "./check-status.js";
import { getSecret } from "./secrets.js";

let timer: NodeJS.Timeout | null = null;

async function main() {
    const channel = getSecret('SLACK_CHANNEL');
    if (!channel) {
        throw new Error('missing SLACK_CHANNEL env var');
    }
    await initSlack();
    console.log('Slack initialized.');
    console.log('Starting status checks...');
    let lastState = true;
    await slackSendMessage(channel, 'external-monitor starting up and checking status...');
    timer = setInterval(async () => {
        console.log('checking status...');
        const ok = await checkStatus();
        if (ok) {
            if (!lastState) {
                await slackSendMessage(channel, ':white_check_mark: spqr.app is back online!');
            }
        } else {
            await slackSendMessage(channel, ':warning: spqr.app seems to be down! :warning:');
        }
        lastState = ok;
    }, 5 * 60 * 1000);
}

main().catch(err => {
    console.error('fatal error:', err);
    if (timer) {
        clearInterval(timer);
    }
    process.exit(1);
});
