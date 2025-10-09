export async function checkStatus(): Promise<boolean> {
    const signal = AbortSignal.timeout(5000);
    try {
        const resp = await fetch('https://spqr.app/api/_health', { signal });
        return resp.ok;
    } catch (err) {
        console.error('status check failed:', err);
        return false;
    }
}
