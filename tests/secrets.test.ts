import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getSecret } from '../src/secrets';

const NAME = 'TEST_SECRET_VALUE';
const FILE_NAME = `${NAME}_FILE`;

let dir: string;
let envBackup: NodeJS.ProcessEnv;

/** Writes a secret file and returns its path. */
async function secretFile(contents: string, name = 'secret.txt'): Promise<string> {
  const path = join(dir, name);
  await writeFile(path, contents, 'utf8');
  return path;
}

beforeEach(async () => {
  envBackup = { ...process.env };
  delete process.env[NAME];
  delete process.env[FILE_NAME];
  dir = await mkdtemp(join(tmpdir(), 'external-monitor-secrets-'));
});

afterEach(async () => {
  process.env = envBackup;
  vi.restoreAllMocks();
  await rm(dir, { recursive: true, force: true });
});

describe('getSecret', () => {
  test('returns the environment variable when set', () => {
    process.env[NAME] = 'from-env';
    expect(getSecret(NAME)).toBe('from-env');
  });

  test('returns null when neither the variable nor a file is set', () => {
    expect(getSecret(NAME)).toBeNull();
  });

  test('reads the value from the _FILE path', async () => {
    process.env[FILE_NAME] = await secretFile('from-file');
    expect(getSecret(NAME)).toBe('from-file');
  });

  test('trims surrounding whitespace and newlines from file contents', async () => {
    process.env[FILE_NAME] = await secretFile('  from-file-padded \n');
    expect(getSecret(NAME)).toBe('from-file-padded');
  });

  test('caches the file value back into the environment', async () => {
    process.env[FILE_NAME] = await secretFile('cached-value');
    getSecret(NAME);
    expect(process.env[NAME]).toBe('cached-value');
  });

  test('prefers the environment variable over the _FILE path', async () => {
    process.env[NAME] = 'from-env';
    process.env[FILE_NAME] = await secretFile('from-file');
    expect(getSecret(NAME)).toBe('from-env');
  });

  test('returns null and logs when the file cannot be read', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    process.env[FILE_NAME] = join(dir, 'does-not-exist.txt');
    expect(getSecret(NAME)).toBeNull();
    expect(spy).toHaveBeenCalledOnce();
  });

  test('returns null for a file containing only whitespace', async () => {
    process.env[FILE_NAME] = await secretFile('   \n  ');
    expect(getSecret(NAME)).toBeNull();
  });

  test('does not cache anything when the file is empty', async () => {
    process.env[FILE_NAME] = await secretFile('');
    expect(getSecret(NAME)).toBeNull();
    expect(process.env[NAME]).toBeUndefined();
  });

  test('treats an empty-string environment variable as unset and falls back to the file', async () => {
    process.env[NAME] = '';
    process.env[FILE_NAME] = await secretFile('from-file');
    expect(getSecret(NAME)).toBe('from-file');
  });
});
