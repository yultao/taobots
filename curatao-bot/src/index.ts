import { startBot } from '@chatao/sdk';
import { deskBotName, formatClaudeStartupLog } from '@taobots/claude-bot/src/cli.js';
import { duty, reply, runtime, start } from './curatao.js';

console.log(
  `[curatao-bot] ${formatClaudeStartupLog({
    name: deskBotName('Curatao'),
  })}`,
);

const httpUrl = (process.env.CHATAO_URL?.trim() || 'http://127.0.0.1:8787').replace(
  /\/$/,
  '',
);
const url = `${httpUrl.replace(/^http/i, 'ws')}/ws`;

if (!process.env.CHATAO_BOT_TOKEN?.trim()) {
  console.warn(
    '[curatao] CHATAO_BOT_TOKEN unset — idle until a mention; no roster presence and no filing',
  );
  await start();
} else {
  try {
    await startBot({ duty, reply, start, runtime: runtime(), url, httpUrl });
  } catch (err) {
    console.warn(
      `[curatao] chat connect failed (${err instanceof Error ? err.message : String(err)}) — idle; filing waits for a mention`,
    );
    await start();
  }
}
