import { App, type StringIndexed } from '@slack/bolt';
import { getSecret } from './secrets.js';

let slack: App<StringIndexed> | null = null;
export async function initSlack(): Promise<App<StringIndexed> | null> {
    const token = getSecret('SLACK_BOT_TOKEN');
    const appToken = getSecret('SLACK_APP_TOKEN');
    const signingSecret = getSecret('SLACK_SIGNING_SECRET');

    // if (process.env.NODE_ENV !== 'production') {
    //     return null;
    // }

    if (slack) {
        return slack;
    }
    if (!token || !appToken || !signingSecret) {
        // if at least one of them is missing  and at least one is present, then complain; that's an inconsistent state
        if (token || appToken || signingSecret) {
            console.error('missing slack auth info:');
            console.error('have token:', !!token);
            console.error('have appToken:', !!appToken);
            console.error('have signingSecret:', !!signingSecret);
        }
        return null;
    }

    slack = new App({
        signingSecret,
        appToken,
        token,
        socketMode: true,
    });

    try {
        await slack.start();
        console.log('slack connected');
        return slack;
    } catch (err) {
        console.error('failed to start slack:', err);
        slack = null;
        return null;
    }
}

export async function slackSendMessage(channelId: string, text: string): Promise<boolean> {
    await initSlack();
    if (!slack) {
        console.log(`no slack, would've sent message to channel "${channelId}" of "${text}"`);
        return false;
    }

    try {
        await slack.client.chat.postMessage({
            text,
            channel: channelId,
        });
    } catch (e) {
        const err = e as {data?: { error?: string } };
        if (err.data?.error) {
            console.log(`Couldn't send slack message to channel (${channelId}) of "${text}": ${err.data.error}`);
        }
        // console.log(`call failed, would've sent message to user (${toUserId}) of "${text}"`, err);
        return false;
    }
    return true;
}
