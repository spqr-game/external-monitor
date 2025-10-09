import 'dotenv/config';
import { readFileSync } from 'node:fs';

export function getSecret(name: string): string | null {
    const v = process.env[name];
    if (v) {
        return v;
    }
    const f = process.env[`${name}_FILE`];
    if (f) {
        try {
            const s = readFileSync(f, 'utf8').trim();
            if (s) {
                process.env[name] = s;
                return s;
            }
        } catch (err) {
            console.error(`failed to read secret file for ${name} at ${f}:`, err);
            return null;
        }
    }
    return null;
}
