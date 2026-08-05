import type { MonitorEvent } from './event';
import type { Payload } from './payload';

/**
 * The contract every notification backend implements.
 *
 * render() and deliver() are protected on purpose, and must stay that way.
 * TypeScript compares method parameters bivariantly, which is what lets a
 * Notifier<Payload>[] hold notifiers with different payload types without
 * erasing anything to unknown. That bivariance is also a soundness hole: a
 * *public* deliver() could be called with the wrong payload type and still
 * compile, then crash at runtime. Protected makes the hole unreachable,
 * because send() is the only public entry point.
 */
export abstract class Notifier<TPayload extends Payload> {
  /** Short backend name, used in log lines. */
  abstract readonly name: string;

  /**
   * Event in, channel-specific payload out. Must be pure — tests call the
   * render path with no network stubbing at all.
   */
  protected abstract render(event: MonitorEvent): TPayload;

  /** Performs the IO. Must throw on any delivery failure. */
  protected abstract deliver(payload: TPayload): Promise<void>;

  async send(event: MonitorEvent): Promise<void> {
    const payload = this.render(event);
    try {
      await this.deliver(payload);
    } catch (err) {
      throw new Error(`${this.name} failed sending to ${payload.summary()}`, { cause: err });
    }
  }
}
