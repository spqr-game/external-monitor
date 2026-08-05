import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest';
import { SlackNotifier } from '../../src/notifications/slack';
import { slackCredsFromEnv } from '../../src/notifications/slack-client';
import type { MessagePoster } from '../../src/notifications/slack-client';
import type { MonitorEvent } from '../../src/notifications/event';

const AT = new Date('2026-08-03T12:00:00.000Z');
const MENTION = 'U8ABDBD1P';

function event(kind: MonitorEvent['kind']): MonitorEvent {
  return { kind, target: 'https://spqr.app/api/_health', at: AT };
}

/** Collects what would have been posted. */
function fakePoster(): { posted: { channel: string; text: string }[]; poster: MessagePoster } {
  const posted: { channel: string; text: string }[] = [];
  return {
    posted,
    poster: args => {
      posted.push(args);
      return Promise.resolve();
    },
  };
}

/** render() is protected; tests reach it through a narrow subclass. */
class ProbeSlack extends SlackNotifier {
  probe(e: MonitorEvent) {
    return this.render(e);
  }

  /**
   * Renders with a notifier the test did not construct — fromEnv() returns a
   * plain SlackNotifier, and render() stays protected. Borrowing the one probe
   * method is narrower than widening visibility.
   */
  static renderOf(n: SlackNotifier, e: MonitorEvent) {
    return ProbeSlack.prototype.probe.call(n as ProbeSlack, e);
  }
}

function notifier(mentionUserId: string | null = null, poster: MessagePoster = () => Promise.resolve()) {
  return new ProbeSlack(() => Promise.resolve(poster), '#dev', mentionUserId);
}

describe('SlackNotifier.render', () => {
  test('renders a down alert with warning emoji', () => {
    const p = notifier().probe(event('down'));
    expect(p.channel).toBe('#dev');
    expect(p.text).toBe(':warning: spqr.app seems to be down! :warning:');
  });

  test('includes the mention in down alerts when configured', () => {
    expect(notifier(MENTION).probe(event('down')).text).toBe(
      `:warning: Hey <@${MENTION}>!  spqr.app seems to be down! :warning:`,
    );
  });

  test('renders a recovery message', () => {
    expect(notifier().probe(event('up')).text).toBe(':white_check_mark: spqr.app is back online!');
  });

  test('never mentions in a recovery message', () => {
    expect(notifier(MENTION).probe(event('up')).text).not.toContain(MENTION);
  });

  test('renders a single startup message', () => {
    expect(notifier().probe(event('startup')).text).toBe(
      'external-monitor starting up and checking spqr.app.',
    );
  });

  test('folds the mention note into the startup message when configured', () => {
    expect(notifier(MENTION).probe(event('startup')).text).toBe(
      `external-monitor starting up and checking spqr.app. Will mention <@${MENTION}> when it goes down.`,
    );
  });

  test('summary names the channel', () => {
    expect(notifier().probe(event('down')).summary()).toBe('slack #dev');
  });
});

describe('SlackNotifier.send', () => {
  test('posts the rendered text to the channel', async () => {
    const { posted, poster } = fakePoster();
    await notifier(null, poster).send(event('down'));
    expect(posted).toEqual([
      { channel: '#dev', text: ':warning: spqr.app seems to be down! :warning:' },
    ]);
  });

  test('throws with the destination when the poster rejects', async () => {
    const failing: MessagePoster = () => Promise.reject(new Error('channel_not_found'));
    await expect(notifier(null, failing).send(event('down'))).rejects.toThrow(
      'slack failed sending to slack #dev',
    );
  });

  test('preserves the underlying Slack error as cause', async () => {
    const original = new Error('channel_not_found');
    const failing: MessagePoster = () => Promise.reject(original);
    await expect(notifier(null, failing).send(event('down'))).rejects.toMatchObject({
      cause: original,
    });
  });
});

describe('SlackNotifier lazy connection', () => {
  test('does not connect until the first send', () => {
    let connects = 0;
    new SlackNotifier(
      () => {
        connects += 1;
        return Promise.resolve(() => Promise.resolve());
      },
      '#dev',
      null,
    );
    expect(connects).toBe(0);
  });

  test('connects once and reuses the poster across sends', async () => {
    let connects = 0;
    const { posted, poster } = fakePoster();
    const n = new SlackNotifier(
      () => {
        connects += 1;
        return Promise.resolve(poster);
      },
      '#dev',
      null,
    );
    await n.send(event('down'));
    await n.send(event('up'));
    expect(connects).toBe(1);
    expect(posted).toHaveLength(2);
  });

  test('throws when the connection cannot be established', async () => {
    const n = new SlackNotifier(() => Promise.resolve(null), '#dev', null);
    await expect(n.send(event('down'))).rejects.toThrow('slack failed sending to slack #dev');
  });

  test('keeps the failed-connect reason as cause', async () => {
    const n = new SlackNotifier(() => Promise.resolve(null), '#dev', null);
    await expect(n.send(event('down'))).rejects.toMatchObject({
      cause: expect.objectContaining({ message: 'could not connect to slack' }) as unknown,
    });
  });

  test('propagates a rejecting connect', async () => {
    const boom = new Error('socket mode handshake failed');
    const n = new SlackNotifier(() => Promise.reject(boom), '#dev', null);
    await expect(n.send(event('down'))).rejects.toMatchObject({ cause: boom });
  });

  // The whole point of Fix 2: a container that booted during a Slack outage
  // must heal itself rather than sitting out for the life of the process.
  test('retries the connection on the next send after a failure', async () => {
    const { posted, poster } = fakePoster();
    let attempts = 0;
    const n = new SlackNotifier(
      () => {
        attempts += 1;
        return Promise.resolve(attempts === 1 ? null : poster);
      },
      '#dev',
      null,
    );
    await expect(n.send(event('down'))).rejects.toThrow();
    await n.send(event('up'));
    expect(attempts).toBe(2);
    expect(posted).toEqual([{ channel: '#dev', text: ':white_check_mark: spqr.app is back online!' }]);
  });
});

describe('slackCredsFromEnv', () => {
  let envBackup: NodeJS.ProcessEnv;

  beforeEach(() => {
    envBackup = { ...process.env };
    delete process.env.SLACK_BOT_TOKEN;
    delete process.env.SLACK_APP_TOKEN;
    delete process.env.SLACK_SIGNING_SECRET;
  });

  afterEach(() => {
    process.env = envBackup;
    vi.restoreAllMocks();
  });

  test('returns null and stays quiet when none are set', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(slackCredsFromEnv()).toBeNull();
    expect(spy).not.toHaveBeenCalled();
  });

  test('returns all three when all are set', () => {
    process.env.SLACK_BOT_TOKEN = 'xoxb-1';
    process.env.SLACK_APP_TOKEN = 'xapp-1';
    process.env.SLACK_SIGNING_SECRET = 'sig';
    expect(slackCredsFromEnv()).toEqual({
      token: 'xoxb-1',
      appToken: 'xapp-1',
      signingSecret: 'sig',
    });
  });

  test('warns loudly on partial credentials, then degrades', () => {
    process.env.SLACK_BOT_TOKEN = 'xoxb-1';
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(slackCredsFromEnv()).toBeNull();
    expect(spy).toHaveBeenCalled();
  });
});

describe('SlackNotifier.fromEnv', () => {
  let envBackup: NodeJS.ProcessEnv;

  beforeEach(() => {
    envBackup = { ...process.env };
    delete process.env.SLACK_CHANNEL;
    delete process.env.SLACK_BOT_TOKEN;
    delete process.env.SLACK_APP_TOKEN;
    delete process.env.SLACK_SIGNING_SECRET;
    delete process.env.SLACK_MENTION_USER;
  });

  afterEach(() => {
    process.env = envBackup;
    vi.restoreAllMocks();
  });

  // No case here may open a socket: fromEnv is synchronous and never connects,
  // so even the success case is safe to run with no network.
  test('returns null when SLACK_CHANNEL is missing', () => {
    process.env.SLACK_BOT_TOKEN = 'xoxb-1';
    process.env.SLACK_APP_TOKEN = 'xapp-1';
    process.env.SLACK_SIGNING_SECRET = 'sig';
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(SlackNotifier.fromEnv()).toBeNull();
    expect(spy).toHaveBeenCalled();
  });

  test('returns null when credentials are missing', () => {
    process.env.SLACK_CHANNEL = '#dev';
    expect(SlackNotifier.fromEnv()).toBeNull();
  });

  test('builds a notifier without connecting when fully configured', () => {
    process.env.SLACK_CHANNEL = '#dev';
    process.env.SLACK_BOT_TOKEN = 'xoxb-1';
    process.env.SLACK_APP_TOKEN = 'xapp-1';
    process.env.SLACK_SIGNING_SECRET = 'sig';
    // send() is deliberately never called here: that would open a real socket.
    const n = SlackNotifier.fromEnv();
    expect(n).toBeInstanceOf(SlackNotifier);
    expect(n?.name).toBe('slack');
  });

  test('renders with the channel and mention taken from the environment', () => {
    process.env.SLACK_CHANNEL = '#ops';
    process.env.SLACK_BOT_TOKEN = 'xoxb-1';
    process.env.SLACK_APP_TOKEN = 'xapp-1';
    process.env.SLACK_SIGNING_SECRET = 'sig';
    process.env.SLACK_MENTION_USER = MENTION;
    const n = SlackNotifier.fromEnv();
    if (!n) {
      expect.unreachable('fromEnv should have built a notifier');
    }
    // Reach render through the probe rather than send(), which would connect.
    const p = ProbeSlack.renderOf(n, event('down'));
    expect(p.channel).toBe('#ops');
    expect(p.text).toContain(`<@${MENTION}>`);
  });
});
