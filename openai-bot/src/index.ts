import { startBot } from '@chatao/sdk';
import { duty, reply, runtime } from './openai.js';
import { deskBotName, formatOpenAiStartupLog } from './stream.js';

console.log(
  `[openai-bot] ${formatOpenAiStartupLog({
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
});
