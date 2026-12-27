import { startBot } from '@chatao/sdk';
import { duty, reply, runtime } from './claude.js';
import {
  deskBotName,
  formatClaudeStartupLog,
  resolveClaudeWorkdir,
} from './cli.js';

console.log(
  `[claude-bot] ${formatClaudeStartupLog({
    name: deskBotName('claude-bot'),
  })}`,
);

const httpUrl = (process.env.CHATAO_URL?.trim() || 'http://127.0.0.1:8787').replace(
  /\/$/,
  '',
);
const url = `${httpUrl.replace(/^http/i, 'ws')}/ws`;

await startBot({
  duty,
  reply,
  runtime: runtime(),
  url,
  httpUrl,
  workdir: resolveClaudeWorkdir(),
});
