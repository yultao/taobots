import { startBot } from '@chatao/sdk';
import { duty, photaoConfig, reply, runtime } from './photao.js';

const botName = process.env.BOT_NAME?.trim();
if (!botName) {
  throw new Error(
    'config missing required env: BOT_NAME (set in the launch script or .env; no defaults)',
  );
}
const config = photaoConfig();
console.log(
  `[photao-bot] name=${botName} baseUrl=${config.baseUrl} model=(database) ` +
    `apiKey=${config.apiKey ? 'set' : 'unset'} root=${config.root}`,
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
});
