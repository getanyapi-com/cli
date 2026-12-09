import { AnyApiClient } from './api.js';
import { getConfigPath, mergeConfig, readConfig } from './config.js';
import { CliError } from './errors.js';
import { writeLine, type CommandContext } from './io.js';
import { deviceLoginCommand, pollForToken, type DeviceLoginDependencies } from './login.js';
import { connectionConfigFromToken } from './oauth.js';
import type { PendingUpgrade, TokenResponse } from './types.js';

// connectCommand continues past the free trial with the OAuth device flow, so it
// works from any machine: the human approves in their own browser and the CLI
// collects the credential by polling, with no localhost callback to reach.
//
// When a run hit trial_cap_reached, the gateway's 402 carried a device
// authorization linked to this trial, and the CLI saved it. Approving that one
// keeps the trial's receipt and retires the trial key, so connect polls it.
// Otherwise there is nothing trial-linked to continue and connect is a plain
// account sign-in, the same as `anyapi login`.
export async function connectCommand(ctx: CommandContext, dependencies: DeviceLoginDependencies = {}): Promise<void> {
  const now = dependencies.now ?? Date.now;
  const configPath = getConfigPath(ctx.homeDir);
  const pending = (await readConfig(configPath)).pendingUpgrade;
  if (!pending) {
    await deviceLoginCommand(ctx, dependencies);
    return;
  }
  // An expired continuation is not the same as none: signing in without it
  // would drop the trial. The next capped run hands back a fresh link.
  const remainingSeconds = Math.floor((Date.parse(pending.expiresAt) - now()) / 1000);
  if (!(remainingSeconds > 0)) {
    throw new CliError(
      'The approval link saved when this trial hit its spend cap has expired. Run your command again: '
        + 'the trial_cap_reached response (no charge) carries a fresh link. Then run anyapi connect.',
    );
  }

  writeLine(ctx.stdout, 'Hand this link to your human to approve continued spend:');
  writeLine(ctx.stdout, pending.verificationUriComplete);
  writeLine(ctx.stdout, `If it does not open, they can go to ${pending.verificationUri} and enter the code ${pending.userCode}.`);
  writeLine(ctx.stdout, 'Waiting for approval...');

  const client = new AnyApiClient({ fetchImpl: ctx.fetchImpl });
  const token = await pollForToken(client, pending.tokenEndpoint, pending.clientId, {
    device_code: pending.deviceCode,
    user_code: pending.userCode,
    verification_uri: pending.verificationUri,
    verification_uri_complete: pending.verificationUriComplete,
    expires_in: remainingSeconds,
    interval: pending.interval,
  }, { now, sleep: dependencies.sleep ?? defaultSleep });
  await mergeConfig(connectionConfigFromToken(token, new Date(now()), pending.clientId), configPath);
  printConnected(ctx, token);
}

// pendingUpgradeFrom reads the device authorization a trial_cap_reached 402
// carries, so a later `anyapi connect` can collect the credential it mints.
export function pendingUpgradeFrom(body: unknown, now: number = Date.now()): PendingUpgrade | undefined {
  const upgrade = isRecord(body) && isRecord(body.upgrade) ? body.upgrade : undefined;
  const device = upgrade && isRecord(upgrade.device) ? upgrade.device : undefined;
  if (!upgrade || !device) return undefined;
  const fields = [upgrade.clientId, device.deviceCode, device.tokenEndpoint, device.verificationUri,
    device.verificationUriComplete, device.userCode];
  if (!fields.every((value) => typeof value === 'string' && value !== '')) return undefined;
  if (typeof device.expiresIn !== 'number' || !(device.expiresIn > 0)) return undefined;
  return {
    clientId: upgrade.clientId as string,
    deviceCode: device.deviceCode as string,
    tokenEndpoint: device.tokenEndpoint as string,
    verificationUri: device.verificationUri as string,
    verificationUriComplete: device.verificationUriComplete as string,
    userCode: device.userCode as string,
    ...(typeof device.interval === 'number' && device.interval > 0 ? { interval: device.interval } : {}),
    expiresAt: new Date(now + device.expiresIn * 1000).toISOString(),
  };
}

function printConnected(ctx: CommandContext, token: TokenResponse): void {
  writeLine(ctx.stdout, 'Connected. Your human approved continued spend.');
  writeLine(ctx.stdout, `Scope: ${token.scope}`);
  writeLine(ctx.stdout, 'Access token saved to ~/.anyapi/config.json. Keep working - there is no key to swap by hand.');
}

function defaultSleep(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
