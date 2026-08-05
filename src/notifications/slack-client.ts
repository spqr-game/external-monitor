import { App, type StringIndexed } from '@slack/bolt';
import { getSecret } from '../secrets';

/** The single Slack capability a notifier needs. Keeps Bolt out of the notifier. */
export type MessagePoster = (args: { channel: string; text: string }) => Promise<void>;

export interface SlackCredentials {
  token: string;
  appToken: string;
  signingSecret: string;
}

/**
 * All three credentials or nothing. Warns when only some are present, since
 * that is an inconsistent deployment rather than a deliberate opt-out.
 */
export function slackCredsFromEnv(): SlackCredentials | null {
  const token = getSecret('SLACK_BOT_TOKEN');
  const appToken = getSecret('SLACK_APP_TOKEN');
  const signingSecret = getSecret('SLACK_SIGNING_SECRET');

  if (token && appToken && signingSecret) {
    return { token, appToken, signingSecret };
  }
  if (token || appToken || signingSecret) {
    console.error('missing slack auth info:');
    console.error('have token:', !!token);
    console.error('have appToken:', !!appToken);
    console.error('have signingSecret:', !!signingSecret);
  }
  return null;
}

/**
 * Starts Bolt in socket mode and returns a poster, or null if the start
 * fails. Socket mode means no inbound webhook URL or public port is needed;
 * the app exists only to obtain a client for chat.postMessage.
 *
 * clientOptions bounds how long a post can take. WebClient defaults to no
 * timeout and roughly 30 minutes of retries, which would let one Slack call
 * outlast the 5-minute check interval, overlap the next cycle and write
 * lastState out of order. ntfy and webhook are capped at 5s by
 * postWithTimeout; this keeps Slack in the same order of magnitude.
 */
export async function startSlack(creds: SlackCredentials): Promise<MessagePoster | null> {
  const app: App<StringIndexed> = new App({
    token: creds.token,
    appToken: creds.appToken,
    signingSecret: creds.signingSecret,
    socketMode: true,
    clientOptions: { timeout: 10_000, retryConfig: { retries: 1 } },
  });

  try {
    await app.start();
    console.log('slack connected');
  } catch (err) {
    console.error('failed to start slack:', err);
    return null;
  }

  return async ({ channel, text }) => {
    await app.client.chat.postMessage({ channel, text });
  };
}
