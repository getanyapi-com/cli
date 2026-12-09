import { mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { getConfigPath, mergeConfig, readConfig, writeConfig } from '../src/config.js';

const tempDirs: string[] = [];

describe('config storage', () => {
  afterEach(async () => {
    await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
  });

  it('reads missing config as an empty object', async () => {
    const dir = await tempDir();
    await expect(readConfig(getConfigPath(dir))).resolves.toEqual({});
  });

  it('writes config JSON with owner-only file permissions', async () => {
    const dir = await tempDir();
    const configPath = getConfigPath(dir);
    await writeConfig({ apiKey: 'aa_live_test', clientId: 'aa_client_1' }, configPath);

    await expect(readConfig(configPath)).resolves.toEqual({
      apiKey: 'aa_live_test',
      clientId: 'aa_client_1',
    });

    if (process.platform !== 'win32') {
      const mode = (await stat(configPath)).mode & 0o777;
      expect(mode).toBe(0o600);
    }
  });

  it('replaces an existing config by rename, never by rewriting it in place', async () => {
    const dir = await tempDir();
    const configPath = getConfigPath(dir);
    await writeConfig({ apiKey: 'aa_live_first' }, configPath);
    const before = await stat(configPath);

    await writeConfig({ apiKey: 'aa_live_second' }, configPath);

    // A new inode means readers saw either the whole old file or the whole new one.
    expect((await stat(configPath)).ino).not.toBe(before.ino);
    expect(await readdir(dirname(configPath))).toEqual(['config.json']);
    await expect(readConfig(configPath)).resolves.toEqual({ apiKey: 'aa_live_second' });
    if (process.platform !== 'win32') {
      expect((await stat(configPath)).mode & 0o777).toBe(0o600);
    }
  });

  it('round-trips the OAuth connection fields via mergeConfig', async () => {
    const dir = await tempDir();
    const configPath = getConfigPath(dir);
    await writeConfig({ apiKey: 'aa_live_trial', clientId: 'aa_client_1' }, configPath);

    const merged = await mergeConfig(
      {
        apiKey: 'aa_at_access',
        refreshToken: 'aa_rt_refresh',
        accessTokenExpiresAt: '2026-07-10T00:00:00.000Z',
        scope: 'run balance:read',
      },
      configPath,
    );

    // The access token overwrites the trial key; the client id is preserved.
    expect(merged).toEqual({
      apiKey: 'aa_at_access',
      clientId: 'aa_client_1',
      refreshToken: 'aa_rt_refresh',
      accessTokenExpiresAt: '2026-07-10T00:00:00.000Z',
      scope: 'run balance:read',
    });
    await expect(readConfig(configPath)).resolves.toEqual(merged);
  });
});

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'anyapi-cli-'));
  tempDirs.push(dir);
  return dir;
}
