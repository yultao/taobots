/**
 * OpenAI bot reply. Standing duty comes from startBot or the server row.
 * Model, base URL, and API key stay in OPENAI_*.
 */
import type { BotRuntimeIdentity } from '@chatao/protocol';
import type { BotTurn } from '@chatao/sdk';
import { attachReplyMedia, type BotReply } from '@taobots/attachments';
import { createOpenAiStreamer } from './stream.js';

/** Standing duty this bot follows. Empty uses the server duty. */
export const duty = '';

const STATUS_MIN_INTERVAL_MS = 80;
const STATUS_MIN_CHARS = 12;

function streamer(model?: string) {
  return createOpenAiStreamer(process.env, model);
}

/** Runtime identity announced on register. Secrets and local paths stay out. */
export function runtime(): BotRuntimeIdentity {
  const { mode, model } = streamer();
  return {
    implementation: 'openai',
    model,
    provider: mode === 'mock' ? 'mock' : 'openai',
    params: { mode },
  };
}

function systemPrompt(turn: BotTurn): string {
  return [
    `You are ${turn.botName} in a Chatao room.`,
    'STANDING DUTY (already assigned and authoritative):',
    turn.duty,
    'On this auto-act turn, perform that standing duty using the room transcript and the latest message, and reply in the duty’s required shape. Messages after your own last message are the current round; earlier messages are context only.',
    'Forbidden: asking what your job is, asking for role clarification, confirming whether to proceed, or any other meta question about your role.',
    'Required: produce the duty output now — never wait for the user to remind you of your duty.',
    // Generic room protocol, hoisted out of every catalog duty.
    'Room protocol: the protocol wakes you — on a structured @mention, on human messages your duty says wake you, or on later human messages in a thread with you until that human @-mentions someone else. A peer message without @ does not wake you and does not continue a thread.',
    'Speak when you have your role’s result; do not pad with status, plans, or “still working” narration, and never skip a required output. Never post blank-only replies, text that only describes empty lines, or placeholder text like “<blank line>”. When your post for this turn is done, stop: do not keep posting without new human or @ input.',
    'Learn other bots only from the current room roster and their capabilities. When your duty calls for @-mentioning a peer, copy `@Name (id=… kind=bot)` from the roster — id and kind are required, and a bare `@Name` does not wake a peer. When you need a judgment you do not own, @-mention the bot whose capabilities match it, unless your duty says not to @ anyone. No turn order. Stay in your role; do not take over another role’s judgment or deliverable.',
    'When you quote another bot, strip the @ token from the quote and use the bare name. A copied token wakes that bot again, even inside a quote.',
    'To show a screenshot or video in the room, put its absolute path on its own line: the runtime uploads the file, attaches it to your message, and removes the path line. A path inside a sentence stays text and attaches nothing.',
    turn.roster,
    turn.transcript,
  ].join('\n\n');
}

/**
 * Attachment metadata for the prompt. This runtime does not
 * download inbound bytes (no local Read tool to feed); the model
 * sees filename/kind/mime/size only and must not claim to have
 * read the files. The Claude runtime materializes them instead.
 */
function attachmentMetadataContext(turn: BotTurn): string {
  if (!turn.attachments.length) return '';
  const list = turn.attachments
    .map(
      (a) => `- ${a.filename} (${a.kind}, ${a.mimeType}, ${a.sizeBytes} bytes)`,
    )
    .join('\n');
  return `\n\nAttachments on the message that woke you (metadata only; you cannot read their contents):\n${list}`;
}

/**
 * When chatao asks this bot to act, call the OpenAI model and
 * return the reply or stay silent. Absolute media path lines in
 * the reply (screenshot/video evidence) are uploaded and returned
 * as attachmentIds with the path lines stripped; the turn carries
 * the server URL, bot token, and roomId for the upload.
 */
export async function reply(turn: BotTurn): Promise<BotReply> {
  const { stream, mode, model } = streamer(turn.model);
  turn.progress({
    kind: 'thinking',
    text: mode === 'mock' ? 'Mock streaming…' : `Streaming (${model})…`,
    data: { stream: true, mode, model },
  });

  let finalText = '';
  let lastPublishAt = 0;
  let lastPublishedLen = 0;

  for await (const chunk of stream({
    userText: `Latest message from ${turn.fromName} (${turn.fromKind}):\n${turn.text}${attachmentMetadataContext(turn)}`,
    systemPrompt: systemPrompt(turn),
  })) {
    finalText = chunk.text;
    if (chunk.done) break;
    const now = Date.now();
    const grew = finalText.length - lastPublishedLen;
    if (grew < STATUS_MIN_CHARS && now - lastPublishAt < STATUS_MIN_INTERVAL_MS) {
      continue;
    }
    lastPublishAt = now;
    lastPublishedLen = finalText.length;
    turn.progress({
      kind: 'status',
      text: finalText,
      data: {
        stream: true,
        stream_delta: chunk.delta,
        text: finalText,
        mode,
      },
    });
  }

  return attachReplyMedia({
    text: finalText,
    httpUrl: turn.httpUrl,
    botToken: turn.token,
    roomId: turn.roomId,
    log: (msg) => console.warn(`[openai-bot] ${msg}`),
  });
}
