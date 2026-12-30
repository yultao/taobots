import { startBot } from '@chatao/sdk';
import { duty, reply, runtime } from './claude.js';
import {
  deskBotName,
  formatClaudeStartupLog,
  resolveClaudeWorkdir,
} from './cli.js';

console.log(
  `[claude-bot] ${formatClaudeStartupLog({
    name: deskBotName(),
  })}`,
);

const chataoUrl = process.env.CHATAO_URL?.trim();
if (!chataoUrl) {
  throw new Error(
    'config missing required env: CHATAO_URL (set in the launch script or .env; no defaults)',
  );
}
const httpUrl = chataoUrl.replace(/\/$/, '');
const url = `${httpUrl.replace(/^http/i, 'ws')}/ws`;

await startBot({
  duty,
  reply,
  runtime: runtime(),
  url,
  httpUrl,
  workdir: resolveClaudeWorkdir(),
});
