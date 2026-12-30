import { startBot } from '@chatao/sdk';
import { deskBotName, formatClaudeStartupLog } from '@taobots/claude-bot/src/cli.js';
import { duty, reply, runtime, start } from './curatao.js';

console.log(
  `[curatao-bot] ${formatClaudeStartupLog({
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

if (!process.env.CHATAO_BOT_TOKEN?.trim()) {
  throw new Error(
    'config missing required env: CHATAO_BOT_TOKEN (set in the launch script or .env; no defaults)',
  );
}
await startBot({ duty, reply, start, runtime: runtime(), url, httpUrl });
