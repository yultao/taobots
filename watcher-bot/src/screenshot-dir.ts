/**
 * Watcher paths: the bot relies on its workdir only. Screenshots are
 * always <bot workdir>/screenshots (subfolder, not the workdir itself,
 * so bot files - ledger, lock, MCP config, skills - never mix with
 * screenshots). No env or config-file override.
 */
import os from 'node:os';
import path from 'node:path';

function expandPath(raw: string, homeDir: string): string {
  if (raw === '~') return homeDir;
  if (raw.startsWith('~/')) return path.join(homeDir, raw.slice(2));
  return path.resolve(raw);
}

function envValue(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const v = env[name]?.trim();
  return v ? v : undefined;
}

/** Bot workdir: CLAUDE_WORKDIR, else ~/Taobots/taobot_watcher. */
export function resolveWorkdir(opts?: {
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
}): string {
  const env = opts?.env ?? process.env;
  const homeDir = opts?.homeDir ?? os.homedir();
  const fromEnv = envValue(env, 'CLAUDE_WORKDIR');
  if (fromEnv) return expandPath(fromEnv, homeDir);
  return path.join(homeDir, 'Taobots', 'taobot_watcher');
}

export function resolveScreenshotDir(workdir: string): string {
  return path.join(workdir, 'screenshots');
}
