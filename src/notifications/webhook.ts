import { Notifier } from './notifier';
import { Payload } from './payload';
import type { MonitorEvent } from './event';
import { postWithTimeout, urlHost } from './http';
import { getSecret } from '../secrets';

export class WebhookPayload extends Payload {
  constructor(
    readonly url: string,
    readonly headers: Record<string, string>,
    readonly body: string,
  ) {
    super();
  }

  /**
   * Host only. Webhook URLs routinely carry a secret in the path, and this
   * string goes into log lines. urlHost never throws: summary() is called from
   * inside Notifier.send()'s catch, where a second throw would destroy the
   * original cause.
   */
  summary(): string {
    return `webhook ${urlHost(this.url)}`;
  }
}

export class WebhookNotifier extends Notifier<WebhookPayload> {
  readonly name = 'webhook';

  constructor(
    private readonly url: string,
    private readonly token: string | null,
  ) {
    super();
  }

  /**
   * The URL is parsed here so a malformed one fails loudly once at boot rather
   * than making fetch throw silently every five minutes. Only the fact that it
   * is unparseable is logged — the value itself may contain a secret.
   */
  static fromEnv(): WebhookNotifier | null {
    const url = getSecret('WEBHOOK_URL');
    if (!url) {
      return null;
    }
    if (!URL.canParse(url)) {
      console.error('WEBHOOK_URL is not a valid absolute URL; webhook disabled');
      return null;
    }
    return new WebhookNotifier(url, getSecret('WEBHOOK_TOKEN'));
  }

  protected render(event: MonitorEvent): WebhookPayload {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (this.token) {
      headers['Authorization'] = `Bearer ${this.token}`;
    }
    const body = JSON.stringify({
      kind: event.kind,
      target: event.target,
      at: event.at.toISOString(),
    });
    return new WebhookPayload(this.url, headers, body);
  }

  protected deliver(payload: WebhookPayload): Promise<void> {
    return postWithTimeout(payload.url, {
      method: 'POST',
      headers: payload.headers,
      body: payload.body,
    });
  }
}
