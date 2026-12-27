import { startBot } from '@chatao/sdk';
import { duty, reply, runtime } from './openai.js';
import { deskBotName, formatOpenAiStartupLog } from './stream.js';

console.log(
  `[openai-bot] ${formatOpenAiStartupLog({
    name: deskBotName('openai-bot'),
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
});
