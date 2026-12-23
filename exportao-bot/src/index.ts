/** Process entry: read env, connect the bot, and start. Reply logic lives in exportao.ts. */
import { start } from './exportao.js';

const botName = process.env.CHATAO_BOT_NAME?.trim() || 'Exportao';
console.log(`[exportao-bot] name=${botName}`);

await start();
