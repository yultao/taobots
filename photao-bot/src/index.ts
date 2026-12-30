import { startBot } from '@chatao/sdk';
import { duty, photaoConfig, reply, runtime } from './photao.js';

const botName = process.env.CHATAO_BOT_NAME?.trim() || 'Photao';
const config = photaoConfig();
console.log(
  `[photao-bot] name=${botName} baseUrl=${config.baseUrl} model=${config.model} ` +
    `apiKey=${config.apiKey ? 'set' : 'unset'} root=${config.root}`,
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
