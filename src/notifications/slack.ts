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

/** Opens a Slack connection on demand, or resolves null if it cannot. */
export type SlackConnect = () => Promise<MessagePoster | null>;

export class SlackNotifier extends Notifier<SlackPayload> {
  readonly name = 'slack';

  /** Cached after the first successful connect; null until then. */
  private poster: MessagePoster | null = null;

  constructor(
    private readonly connect: SlackConnect,
    private readonly channel: string,
    private readonly mentionUserId: string | null,
  ) {
    super();
  }

  /**
   * Synchronous, and deliberately does not connect. Bolt's socket-mode
   * app.start() retries essentially without bound, so awaiting it at startup
   * could hang main() forever — no interval, nothing monitored. Connecting
   * lazily also means a container that booted during a Slack outage
   * self-heals: deliver() retries the connect on the next cycle.
   */
  static fromEnv(): SlackNotifier | null {
    const channel = getSecret('SLACK_CHANNEL');
    const creds = slackCredsFromEnv();
    if (!creds) {
      return null;
    }
    if (!channel) {
      console.error('slack credentials are set but SLACK_CHANNEL is missing; slack disabled');
      return null;
    }
    return new SlackNotifier(() => startSlack(creds), channel, getSecret('SLACK_MENTION_USER'));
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

  protected async deliver(payload: SlackPayload): Promise<void> {
    const poster = await this.posterOrThrow();
    await poster({ channel: payload.channel, text: payload.text });
  }

  /**
   * Connects on first use and caches the result. A failed connect throws so
   * dispatch logs it and leaves the poster unset — the next notification tries
   * again, which is how a boot-time Slack outage heals itself.
   */
  private async posterOrThrow(): Promise<MessagePoster> {
    if (this.poster) {
      return this.poster;
    }
    const poster = await this.connect();
    if (!poster) {
      throw new Error('could not connect to slack');
    }
    this.poster = poster;
    return poster;
  }
}
