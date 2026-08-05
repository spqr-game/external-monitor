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
}

function notifier(mentionUserId: string | null = null, poster: MessagePoster = () => Promise.resolve()) {
  return new ProbeSlack(poster, '#dev', mentionUserId);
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

  // Neither case may start Bolt, which is why these are safe to run with no
  // network: fromEnv checks config first and returns before startSlack().
  test('returns null when SLACK_CHANNEL is missing, without starting Bolt', async () => {
    process.env.SLACK_BOT_TOKEN = 'xoxb-1';
    process.env.SLACK_APP_TOKEN = 'xapp-1';
    process.env.SLACK_SIGNING_SECRET = 'sig';
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await expect(SlackNotifier.fromEnv()).resolves.toBeNull();
    expect(spy).toHaveBeenCalled();
  });

  test('returns null when credentials are missing', async () => {
    process.env.SLACK_CHANNEL = '#dev';
    await expect(SlackNotifier.fromEnv()).resolves.toBeNull();
  });
});
