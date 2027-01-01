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

const botToken = process.env.BOT_TOKEN?.trim();
if (!botToken) {
  throw new Error(
    'config missing required env: BOT_TOKEN (set in the launch script or .env; no defaults)',
  );
}
const roomId = process.env.ROOM_ID?.trim();
delete process.env.CHATAO_BOT_TOKEN;
delete process.env.CHATAO_ROOM_ID;

await startBot({
  duty,
  reply,
  runtime: runtime(),
  url,
  httpUrl,
  token: botToken,
  ...(roomId ? { roomId } : {}),
  workdir: resolveClaudeWorkdir(),
});
