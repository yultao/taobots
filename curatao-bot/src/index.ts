import { startBot } from '@chatao/sdk';
import { duty, reply, runtime, start } from './curatao.js';

if (!process.env.CHATAO_BOT_TOKEN?.trim()) {
  console.warn(
    '[curatao] CHATAO_BOT_TOKEN unset — filing watcher only, no roster presence',
  );
  await start();
} else {
  try {
    await startBot({ duty, reply, start, runtime: runtime() });
  } catch (err) {
    console.warn(
      `[curatao] chat connect failed (${err instanceof Error ? err.message : String(err)}) — watcher keeps filing`,
    );
    await start();
  }
}
