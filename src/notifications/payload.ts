/**
 * A rendered, channel-specific message, ready to deliver.
 *
 * summary() exists for two reasons: it names the concrete destination in log
 * lines, and it gives this class a member. An empty abstract class would be a
 * decorative type bound — TypeScript is structural, so `T extends EmptyClass`
 * is satisfied by any object at all.
 */
export abstract class Payload {
  /** Names the destination in log lines: 'slack #dev', 'ntfy spqr-alerts'. */
  abstract summary(): string;
}
