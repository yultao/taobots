import { startBot } from '@chatao/sdk';
import { duty, reply, start } from './watcher.js';

const botName = process.env.CHATAO_BOT_NAME?.trim();
if (!botName) {
  throw new Error(
    'config missing required env: CHATAO_BOT_NAME (set in the launch script or .env; no defaults)',
  );
}
console.log(`[watcher-bot] name=${botName}`);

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
await startBot({ duty, reply, start, url, httpUrl });
