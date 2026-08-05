export const HEALTH_URL = 'https://spqr.app/api/_health';

export async function checkStatus(): Promise<boolean> {
  const signal = AbortSignal.timeout(5000);
  try {
    const resp = await fetch(HEALTH_URL, { signal });
    return resp.ok;
  } catch (err) {
    console.error('status check failed:', err);
    return false;
  }
}
