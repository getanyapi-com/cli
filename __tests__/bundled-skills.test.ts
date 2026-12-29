import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const skillsDir = join(process.cwd(), 'skills');

function readSkill(name: string): string {
  return readFileSync(join(skillsDir, name, 'SKILL.md'), 'utf8');
}

describe('bundled agent skills', () => {
  it('document the current discovery, execution, and onboarding commands', () => {
    const discover = readSkill('anyapi-discover');
    expect(discover).toContain('Search, list and describe are public');
    expect(discover).not.toContain('Describe is authenticated');
    expect(discover).toContain('anyapi search <query>');
    expect(discover).toContain('anyapi search --category <cat> --platform <platform>');
    expect(discover).toContain('anyapi list --category <cat>');
    expect(discover).toContain('anyapi describe <sku>');
    expect(discover).toContain('dedicated ranked discovery search');
    expect(discover).toContain('nested under `pricing`');
    expect(discover).toContain('`pricing.from`');
    expect(discover).toContain('`pricing.failoverMaxUsd`');
    expect(discover).toContain('`failover`');
    expect(discover).toContain('Do not derive');

    const onboarding = readSkill('anyapi-onboarding');
    expect(onboarding).toContain('npx -y anyapi-cli@latest init');
    expect(onboarding).toContain('anyapi signup --label agent');
    expect(onboarding).toContain('anyapi connect');
    expect(onboarding).toContain('anyapi login');
    expect(onboarding).toContain('OAuth device flow');
    expect(onboarding).toContain('does not bind a localhost callback');
    expect(onboarding).toContain('anyapi login --api-key aa_live_...');
    expect(onboarding).toContain('does not put `anyapi` on your PATH.');

    const run = readSkill('anyapi-run');
    // reddit.search takes no `limit`; the Quick Start example must run as written.
    expect(run).toContain(`anyapi run reddit.search --input '{"query":"anyapi"}'`);
    expect(run).not.toMatch(/reddit\.search --input '[^']*"limit"/);
    expect(run).toContain('--max-pages');
    expect(run).toContain('--idempotency-key auto');
    expect(run).toContain('anyapi view --last');
    expect(run).toContain('costUsd');
    expect(run).toContain('saves no file for `anyapi view`');
    expect(run).not.toMatch(/always fetches and saves/i);
    for (const skill of [discover, onboarding, run]) {
      // Runs start without a prompt, so this is what stops a dear one. The same words are in
      // the skill at getanyapi.com/SKILL.md.
      expect(skill.replace(/\s+/g, ' ')).toContain(
        'Just run it, and say what it cost afterwards. Only when a call or a batch could cost more than $0.50, tell your human the most it can cost and wait for a yes.',
      );
      expect(skill).toContain('command -v anyapi');
      expect(skill).toContain('npx -y anyapi-cli@latest');
      // The commands the skill tells an agent to type are the ones it pre-approves,
      // or each of them stops for a permission prompt.
      expect(skill).toContain('allowed-tools: [Bash(anyapi *), Bash(npx -y anyapi-cli@latest *), Bash(command -v anyapi)]');
    }
  });

  it('contains no legacy discovery commands, flat price aliases, or credit fields', () => {
    const forbidden = [
      /fromCredits/i,
      /perItemCredits/i,
      /priceUsd/i,
      /catalog\?query/i,
      /apis\?query/i,
      /list_apis[^\n]*\bquery\b/i,
      /["'`]\w*credit\w*["'`]\s*:/i,
    ];

    for (const entry of readdirSync(skillsDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const skill = readSkill(entry.name);
      for (const pattern of forbidden) {
        expect(skill, `${entry.name} contains ${pattern}`).not.toMatch(pattern);
      }
    }
  });
});
