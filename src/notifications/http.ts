const TIMEOUT_MS = 5000;
const MAX_BODY_CHARS = 200;

const INVALID_URL_HOST = '<invalid-url>';

/**
 * Host of a URL, for error messages and log lines. Never throws: a URL that
 * will not parse yields a placeholder, because every caller is already on an
 * error path and must not fail again there.
 *
 * Only the host is ever exposed. Webhook URLs routinely carry a secret in the
 * path, and these strings end up in `docker logs` — both directly and through
 * the `cause` chain Node prints for a wrapped error.
 */
export function urlHost(url: string): string {
  try {
    return new URL(url).host || INVALID_URL_HOST;
  } catch {
    return INVALID_URL_HOST;
  }
}

/**
 * POSTs and discards the response body. Throws on a non-2xx status, a network
 * error or a timeout — every caller relies on a rejection meaning "not
 * delivered".
 *
 * The thrown message names only the host, never the full URL: this error
 * becomes the `cause` of the wrapper thrown by Notifier.send(), which is
 * console.error'd, and Node prints `[cause]` chains.
 *
 * Any signal on the supplied init is replaced with the timeout signal.
 */
export async function postWithTimeout(url: string, init: RequestInit): Promise<void> {
  const resp = await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (resp.ok) {
    return;
  }
  const body = await readBodyForError(resp);
  throw new Error(`POST ${urlHost(url)} failed: ${resp.status}${body ? ` ${body}` : ''}`);
}

/** Best-effort body text for the error message; never throws. */
async function readBodyForError(resp: Response): Promise<string> {
  try {
    const text = await resp.text();
    return text.trim().slice(0, MAX_BODY_CHARS);
  } catch {
    return '';
  }
}
