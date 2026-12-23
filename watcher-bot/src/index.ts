import { startBot } from '@chatao/sdk';
import { duty, reply, start } from './watcher.js';

const botName = process.env.CHATAO_BOT_NAME?.trim() || 'Watcher';
console.log(`[watcher] name=${botName} type=Watcher`);

const httpUrl = (process.env.CHATAO_URL?.trim() || 'http://127.0.0.1:8787').replace(
  /\/$/,
  '',
);
const url = `${httpUrl.replace(/^http/i, 'ws')}/ws`;

if (!process.env.CHATAO_BOT_TOKEN?.trim()) {
  await start();
} else {
  try {
    await startBot({ duty, reply, start, url, httpUrl });
  } catch (err) {
    console.warn(
      `[watcher] chat connect failed (${err instanceof Error ? err.message : String(err)}) — batches stay pending`,
    );
    await start();
  }
}
