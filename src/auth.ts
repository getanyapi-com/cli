import { lock } from 'proper-lockfile';
import { AnyApiClient } from './api.js';
import { API_KEY_ENV } from './constants.js';
import { getConfigPath, mergeConfig, readConfig } from './config.js';
import { ApiError, CliError } from './errors.js';
import { connectionConfigFromToken, resolveOAuthEndpoints } from './oauth.js';
import type { AnyApiConfig, FetchLike } from './types.js';

const REFRESH_WINDOW_MS = 60_000;
// LOCK_RETRY_MS is how long a process that found the refresh lock held waits
// before reading the config again. It is the minTimeout default of `retry`, the
// backoff proper-lockfile itself retries with.
const LOCK_RETRY_MS = 1_000;

export type AuthSource = 'flag' | 'env' | 'config' | 'missing';

export interface AuthResolution {
  apiKey?: string;
  source: AuthSource;
  config: AnyApiConfig;
}

export interface ResolveAuthOptions {
  apiKey?: string;
  env?: NodeJS.ProcessEnv;
  configPath?: string;
  fetchImpl?: FetchLike;
  now?: () => number;
}

interface RefreshPlan {
  refreshToken: string;
  oauthClientId: string;
}

export async function resolveApiKey(options: ResolveAuthOptions = {}): Promise<AuthResolution> {
  const flagKey = cleanKey(options.apiKey);
  if (flagKey) {
    return { apiKey: flagKey, source: 'flag', config: {} };
  }

  const envKey = cleanKey((options.env ?? process.env)[API_KEY_ENV]);
  if (envKey) {
    return { apiKey: envKey, source: 'env', config: {} };
  }

  let config = await readConfig(options.configPath);
  if (cleanKey(config.apiKey)) {
    const now = options.now?.() ?? Date.now();
    if (refreshPlan(config, now)) {
      config = await refreshUnderLock(options, now);
    }
    return { apiKey: cleanKey(config.apiKey), source: 'config', config };
  }

  return { source: 'missing', config };
}

// refreshUnderLock rotates the OAuth session while holding a lock on the config
// file. The gateway rotates refresh tokens and revokes the whole grant when one
// is used twice, so parallel CLI processes must never send the same refresh
// token. Whoever takes the lock reads the config again first: if another
// process already rotated, its fresh token is used and nothing is sent. A
// process that finds the lock held waits, and returns as soon as the config it
// reads no longer needs a refresh.
async function refreshUnderLock(options: ResolveAuthOptions, now: number): Promise<AnyApiConfig> {
  const configPath = options.configPath ?? getConfigPath();
  for (;;) {
    let release: (() => Promise<void>) | undefined;
    try {
      release = await lock(configPath, { realpath: false });
    } catch (error) {
      if (!isLocked(error)) throw error;
    }
    if (release) {
      try {
        const fresh = await readConfig(configPath);
        const plan = refreshPlan(fresh, now);
        return plan ? await refresh(options, plan, now) : fresh;
      } finally {
        await release();
      }
    }
    await delay(LOCK_RETRY_MS);
    const fresh = await readConfig(configPath);
    if (!refreshPlan(fresh, now)) return fresh;
  }
}

async function refresh(options: ResolveAuthOptions, plan: RefreshPlan, now: number): Promise<AnyApiConfig> {
  const client = new AnyApiClient({ fetchImpl: options.fetchImpl });
  const endpoints = await resolveOAuthEndpoints(client);
  let token;
  try {
    token = await client.exchangeToken(endpoints.tokenEndpoint, {
      grant_type: 'refresh_token',
      refresh_token: plan.refreshToken,
      client_id: plan.oauthClientId,
    });
  } catch (error) {
    if (error instanceof ApiError && error.status >= 400 && error.status < 500) {
      throw new CliError(
        `Your AnyAPI sign-in has expired or was revoked (${error.message}). Run anyapi login to sign in again.`,
      );
    }
    throw error;
  }
  return mergeConfig(connectionConfigFromToken(token, new Date(now), plan.oauthClientId), options.configPath ?? getConfigPath());
}

// refreshPlan returns what a refresh needs when the saved OAuth access token is
// within the refresh window of expiry, and undefined otherwise.
function refreshPlan(config: AnyApiConfig, now: number): RefreshPlan | undefined {
  const configKey = cleanKey(config.apiKey);
  const refreshToken = cleanKey(config.refreshToken);
  const oauthClientId = cleanKey(config.oauthClientId)
    ?? (configKey?.startsWith('aa_at_')
      ? cleanKey(config.clientId) ?? cleanKey(config.cliClientId)
      : undefined);
  const expiresAt = parseExpiry(config.accessTokenExpiresAt);
  if (!configKey || !refreshToken || !oauthClientId || expiresAt === undefined) return undefined;
  return expiresAt <= now + REFRESH_WINDOW_MS ? { refreshToken, oauthClientId } : undefined;
}

function isLocked(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'ELOCKED';
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function parseExpiry(value: unknown): number | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function cleanKey(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}
