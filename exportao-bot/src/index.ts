/** Process entry: read env, connect the bot, and start. Reply logic lives in exportao.ts. */
import { start } from './exportao.js';

const botName = process.env.CHATAO_BOT_NAME?.trim();
if (!botName) {
  throw new Error(
    'config missing required env: CHATAO_BOT_NAME (set in the launch script or .env; no defaults)',
  );
}
console.log(`[exportao-bot] name=${botName}`);

await start();
