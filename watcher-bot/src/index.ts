import { startBot } from '@chatao/sdk';
import { duty, reply, start } from './watcher.js';

if (!process.env.CHATAO_BOT_TOKEN?.trim()) {
  await start();
} else {
  try {
    await startBot({ duty, reply, start });
  } catch (err) {
    console.warn(
      `[watcher] chat connect failed (${err instanceof Error ? err.message : String(err)}) — batches stay pending`,
    );
    await start();
  }
}
