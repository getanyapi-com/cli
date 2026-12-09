import { execFile } from 'node:child_process';
import { AnyApiClient } from './api.js';
import { mergeConfig } from './config.js';
import {
  OAUTH_DEVICE_AUTHORIZATION_URL,
  OAUTH_METADATA_URL,
  OAUTH_REGISTER_URL,
  OAUTH_TOKEN_URL,
} from './constants.js';
import { CliError } from './errors.js';
import type { AnyApiConfig, TokenResponse } from './types.js';

const CLI_CLIENT_NAME = 'AnyAPI CLI';
// The reusable public CLI client signs in with the device flow; registration
// still names loopback redirect URIs because the endpoint requires some.
const LOOPBACK_REDIRECT_URIS = ['http://127.0.0.1/callback', 'http://localhost/callback'];

export interface OAuthEndpoints {
  deviceAuthorizationEndpoint: string;
  tokenEndpoint: string;
  registrationEndpoint: string;
}

export interface ResolveClientIdOptions {
  commandName?: string;
}

// resolveOAuthEndpoints prefers RFC 8414 metadata and falls back to the
// hardcoded endpoints.
export async function resolveOAuthEndpoints(client: AnyApiClient): Promise<OAuthEndpoints> {
  try {
    const meta = await client.oauthMetadata(OAUTH_METADATA_URL);
    if (meta.token_endpoint) {
      return {
        deviceAuthorizationEndpoint: meta.device_authorization_endpoint || OAUTH_DEVICE_AUTHORIZATION_URL,
        tokenEndpoint: meta.token_endpoint,
        registrationEndpoint: meta.registration_endpoint || OAUTH_REGISTER_URL,
      };
    }
  } catch {
    // Discovery is best-effort; fall through to the hardcoded endpoints.
  }
  return fallbackEndpoints();
}

// resolveClientId returns the reusable non-trial CLI client, registering it on
// first use. A trial's own client is never used here: continuing a trial goes
// through the device authorization its 402 carried (see connect.ts).
export async function resolveClientId(
  config: AnyApiConfig,
  client: AnyApiClient,
  registrationEndpoint: string,
  configPath: string,
  options: ResolveClientIdOptions = {},
): Promise<string> {
  const cliClientId = config.cliClientId?.trim();
  if (cliClientId) {
    return cliClientId;
  }

  let registered;
  try {
    registered = await client.registerClient(registrationEndpoint, {
      clientName: CLI_CLIENT_NAME,
      redirectUris: LOOPBACK_REDIRECT_URIS,
    });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new CliError(`Could not register an OAuth client for ${options.commandName ?? 'AnyAPI CLI'}: ${detail}`);
  }

  const clientId = registered.client_id?.trim();
  if (!clientId) {
    throw new CliError('OAuth client registration did not return a client_id.');
  }
  await mergeConfig({ cliClientId: clientId }, configPath);
  return clientId;
}

// connectionConfigFromToken maps an OAuth token response onto the persisted
// config fields. It clears the trial key's fields and any saved trial upgrade,
// which describe a credential this session replaces.
export function connectionConfigFromToken(
  token: TokenResponse,
  now: Date = new Date(),
  oauthClientId?: string,
): AnyApiConfig {
  validateTokenResponse(token);
  const patch: AnyApiConfig = {
    apiKey: token.access_token,
    refreshToken: token.refresh_token,
    ...(oauthClientId ? { oauthClientId } : {}),
    scope: token.scope,
    keyId: undefined,
    capUsd: undefined,
    expiresAt: undefined,
    verificationStatus: undefined,
    clientId: undefined,
    pendingUpgrade: undefined,
  };
  if (typeof token.expires_in === 'number' && Number.isFinite(token.expires_in)) {
    patch.accessTokenExpiresAt = new Date(now.getTime() + token.expires_in * 1000).toISOString();
  }
  return patch;
}

export function validateTokenResponse(token: TokenResponse): void {
  if (
    !token
    || typeof token.access_token !== 'string'
    || token.access_token.trim().length === 0
    || typeof token.token_type !== 'string'
    || token.token_type.toLowerCase() !== 'bearer'
    || !Number.isFinite(token.expires_in)
    || token.expires_in <= 0
    || typeof token.refresh_token !== 'string'
    || token.refresh_token.trim().length === 0
    || typeof token.scope !== 'string'
  ) {
    throw new CliError('OAuth token endpoint returned an invalid response. Sign in again.');
  }
}

// openBrowser launches the default browser best-effort; the printed URL and
// code remain the reliable cross-device path when launching is unavailable.
export function openBrowser(url: string): void {
  const launch: { command: string; args: string[] } =
    process.platform === 'darwin'
      ? { command: 'open', args: [url] }
      : process.platform === 'win32'
        ? { command: 'cmd', args: ['/c', 'start', '', url] }
        : { command: 'xdg-open', args: [url] };
  try {
    execFile(launch.command, launch.args, () => undefined);
  } catch {
    // Best-effort only.
  }
}

function fallbackEndpoints(): OAuthEndpoints {
  return {
    deviceAuthorizationEndpoint: OAUTH_DEVICE_AUTHORIZATION_URL,
    tokenEndpoint: OAUTH_TOKEN_URL,
    registrationEndpoint: OAUTH_REGISTER_URL,
  };
}
