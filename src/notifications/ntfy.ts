import { Notifier } from './notifier';
import { Payload } from './payload';
import { eventHost, type EventKind, type MonitorEvent } from './event';
import { postWithTimeout } from './http';
import { getSecret } from '../secrets';

const DEFAULT_SERVER = 'https://ntfy.sh';

type NtfyPriority = 'low' | 'default' | 'urgent';

interface Presentation {
  title: string;
  body: string;
  priority: NtfyPriority;
  tags: string[];
}

/**
 * Titles must stay ASCII: ntfy transmits them as an HTTP header value, so
 * emoji there is a bad idea. Tags carry the iconography instead.
 */
function present(kind: EventKind, host: string): Presentation {
  switch (kind) {
  case 'down':
    return {
      title: `${host} is down`,
      body: `${host} seems to be down`,
      priority: 'urgent',
      tags: ['warning'],
    };
  case 'up':
    return {
      title: `${host} is back online`,
      body: `${host} is responding again`,
      priority: 'default',
      tags: ['white_check_mark'],
    };
  case 'startup':
    return {
      title: 'external-monitor started',
      body: `now checking ${host}`,
      priority: 'low',
      tags: [],
    };
  }
}

export class NtfyPayload extends Payload {
  constructor(
    readonly topic: string,
    readonly url: string,
    readonly headers: Record<string, string>,
    readonly body: string,
  ) {
    super();
  }

  summary(): string {
    return `ntfy ${this.topic}`;
  }
}

export class NtfyNotifier extends Notifier<NtfyPayload> {
  readonly name = 'ntfy';

  constructor(
    private readonly topic: string,
    private readonly server: string,
    private readonly token: string | null,
  ) {
    super();
  }

  static fromEnv(): NtfyNotifier | null {
    const topic = getSecret('NTFY_TOPIC');
    if (!topic) {
      return null;
    }
    const server = getSecret('NTFY_SERVER') ?? DEFAULT_SERVER;
    return new NtfyNotifier(topic, server.replace(/\/+$/, ''), getSecret('NTFY_TOKEN'));
  }

  protected render(event: MonitorEvent): NtfyPayload {
    const { title, body, priority, tags } = present(event.kind, eventHost(event));
    const headers: Record<string, string> = { Title: title, Priority: priority };
    if (tags.length > 0) {
      headers['Tags'] = tags.join(',');
    }
    if (this.token) {
      headers['Authorization'] = `Bearer ${this.token}`;
    }
    return new NtfyPayload(this.topic, `${this.server}/${this.topic}`, headers, body);
  }

  protected deliver(payload: NtfyPayload): Promise<void> {
    return postWithTimeout(payload.url, {
      method: 'POST',
      headers: payload.headers,
      body: payload.body,
    });
  }
}
