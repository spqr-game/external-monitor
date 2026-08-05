export type EventKind = 'startup' | 'down' | 'up';

export interface MonitorEvent {
  /** What happened. */
  kind: EventKind;
  /** The URL being monitored, e.g. https://spqr.app/api/_health */
  target: string;
  /** When the event was produced. */
  at: Date;
}

/** Sends one event to every configured backend. Rejects only if all of them fail. */
export type Dispatch = (event: MonitorEvent) => Promise<void>;

/**
 * The host used in human-readable message text: 'spqr.app' from
 * 'https://spqr.app/api/_health'. Notifiers derive this rather than
 * hardcoding the monitored site.
 */
export function eventHost(event: MonitorEvent): string {
  return new URL(event.target).hostname;
}
