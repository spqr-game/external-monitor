import { Notifier } from './notifier';
import { Payload } from './payload';
import { eventHost, type MonitorEvent } from './event';
import { slackCredsFromEnv, startSlack, type MessagePoster } from './slack-client';
import { getSecret } from '../secrets';

export class SlackPayload extends Payload {
  constructor(
    readonly channel: string,
    readonly text: string,
  ) {
    super();
  }

  summary(): string {
    return `slack ${this.channel}`;
  }
}

export class SlackNotifier extends Notifier<SlackPayload> {
  readonly name = 'slack';

  constructor(
    private readonly poster: MessagePoster,
    private readonly channel: string,
    private readonly mentionUserId: string | null,
  ) {
    super();
  }

  /**
   * Async because Slack has to start Bolt before it can post. Config is
   * checked first so a misconfigured Slack never opens a socket.
   */
  static async fromEnv(): Promise<SlackNotifier | null> {
    const channel = getSecret('SLACK_CHANNEL');
    const creds = slackCredsFromEnv();
    if (!creds) {
      return null;
    }
    if (!channel) {
      console.error('slack credentials are set but SLACK_CHANNEL is missing; slack disabled');
      return null;
    }
    const poster = await startSlack(creds);
    if (!poster) {
      return null;
    }
    return new SlackNotifier(poster, channel, getSecret('SLACK_MENTION_USER'));
  }

  protected render(event: MonitorEvent): SlackPayload {
    const host = eventHost(event);
    switch (event.kind) {
    case 'down': {
      const mention = this.mentionUserId ? `Hey <@${this.mentionUserId}>!  ` : '';
      return new SlackPayload(this.channel, `:warning: ${mention}${host} seems to be down! :warning:`);
    }
    case 'up':
      return new SlackPayload(this.channel, `:white_check_mark: ${host} is back online!`);
    case 'startup': {
      const note = this.mentionUserId
        ? ` Will mention <@${this.mentionUserId}> when it goes down.`
        : '';
      return new SlackPayload(
        this.channel,
        `external-monitor starting up and checking ${host}.${note}`,
      );
    }
    }
  }

  protected deliver(payload: SlackPayload): Promise<void> {
    return this.poster({ channel: payload.channel, text: payload.text });
  }
}
