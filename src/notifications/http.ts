const TIMEOUT_MS = 5000;
const MAX_BODY_CHARS = 200;

/**
 * POSTs and discards the response body. Throws on a non-2xx status, a network
 * error or a timeout — every caller relies on a rejection meaning "not
 * delivered".
 *
 * Any signal on the supplied init is replaced with the timeout signal.
 */
export async function postWithTimeout(url: string, init: RequestInit): Promise<void> {
  const resp = await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (resp.ok) {
    return;
  }
  const body = await readBodyForError(resp);
  throw new Error(`POST ${url} failed: ${resp.status}${body ? ` ${body}` : ''}`);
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
