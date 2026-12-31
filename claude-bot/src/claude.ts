/**
 * Claude bot reply. Standing duty comes from startBot or the server row.
 * CLI path, workdir, timeout, and tools stay in CLAUDE_*.
 * The Claude CLI reads ANTHROPIC_BASE_URL, ANTHROPIC_API_KEY, and
 * ANTHROPIC_AUTH_TOKEN. Required unless Claude Code already has a
 * stored login; no defaults. The model is the database value on
 * the turn, passed as `--model`. An empty database Model fails clearly.
 */
import type { BotRuntimeIdentity } from '@chatao/protocol';
import type { BotTurn } from '@chatao/sdk';
import { getBotSession, upsertBotSession } from '@chatao/sdk';
import {
  createClaudeRunner,
  resolveDangerouslySkipPermissions,
} from './cli.js';

/** Standing duty this bot follows. Empty uses the server duty. */
export const duty = '';

const STATUS_MIN_INTERVAL_MS = 80;
const STATUS_MIN_CHARS = 12;
const runtimeSessions = new Map<string, string>();
let cachedRunner: ReturnType<typeof createClaudeRunner> | undefined;
let loggedRuntime = false;

function runner() {
  if (!cachedRunner) cachedRunner = createClaudeRunner();
  if (!loggedRuntime) {
    loggedRuntime = true;
    if (resolveDangerouslySkipPermissions()) {
      console.warn(
        '[claude-bot] CLAUDE_DANGEROUSLY_SKIP_PERMISSIONS is set — tool permission prompts are bypassed. Use only in an isolated sandbox.',
      );
    }
  }
  return cachedRunner;
}

/** Runtime identity announced on register. Secrets and local paths stay out. */
export function runtime(): BotRuntimeIdentity {
  const active = runner();
  const baseUrl = process.env.ANTHROPIC_BASE_URL?.trim();
  return {
    implementation: 'claude-bot',
    ...(baseUrl ? { baseUrl } : {}),
    ...(active.model ? { model: active.model } : {}),
    params: { mode: active.mode, stream: active.stream },
  };
}

async function loadRuntimeSession(
  httpUrl: string,
  token: string,
  room: string,
): Promise<string | undefined> {
  const cached = runtimeSessions.get(room);
  if (cached) return cached;
  try {
    const session = await getBotSession(httpUrl, token, room);
    const sid = session?.runtimeSessionId?.trim();
    if (sid) {
      runtimeSessions.set(room, sid);
      return sid;
    }
  } catch (err) {
    console.warn('[claude-bot] getBotSession failed', err);
  }
  return undefined;
}

async function persistTurn(opts: {
  httpUrl: string;
  token: string;
  roomId: string;
  messageId: string;
  runtimeSessionId?: string;
}): Promise<void> {
  if (opts.runtimeSessionId) {
    runtimeSessions.set(opts.roomId, opts.runtimeSessionId);
  }
  try {
    await upsertBotSession(opts.httpUrl, opts.token, opts.roomId, {
      lastSeenMessageId: opts.messageId,
      ...(opts.runtimeSessionId !== undefined
        ? { runtimeSessionId: opts.runtimeSessionId }
        : {}),
    });
  } catch (err) {
    console.warn('[claude-bot] upsertBotSession failed', err);
  }
}

/**
 * Start line shown while Claude is thinking. The model token is the
 * database value on the turn (`bots.model`). Empty model omits the
 * name; this line never invents a model and never says `default`.
 */
export function thinkingStartSummary(opts: {
  resumed: boolean;
  mode: string;
  stream: boolean;
  model?: string | undefined;
}): string {
  const model = opts.model?.trim();
  const modePart = opts.resumed ? `resuming ${opts.mode}` : opts.mode;
  const streamPart = opts.stream ? ', stream' : '';
  const modelPart = model ? `, ${model}` : '';
  return `Thinking… (${modePart}${streamPart}${modelPart})`;
}

function systemPrompt(turn: BotTurn): string {
  return [
    `You are ${turn.botName} in a Chatao room.`,
    'STANDING DUTY (already assigned and authoritative):',
    turn.duty,
    'On this auto-act turn, follow that standing duty.',
    'Otherwise produce the duty output now — never ask what your job is, ask for role clarification, or wait for a reminder.',
    // Generic room protocol, hoisted out of every catalog duty.
    'Room protocol: the protocol wakes you — on a structured @mention, on human messages your duty says wake you, or on later human messages in a thread with you until that human @-mentions someone else. A peer message without @ does not wake you and does not continue a thread. The message that woke you is your input for this turn; earlier messages are context only, and the current round is what came after your own last message.',
    'Speak when you have your role’s result; do not pad with status, plans, or “still working” narration, and never skip a required output. Never post blank-only replies, text that only describes empty lines, or placeholder text like “<blank line>”. When your post for this turn is done, stop: do not keep posting without new human or @ input.',
    'Learn other bots only from the current room roster and their capabilities. When your duty calls for @-mentioning a peer, copy `@Name (id=… kind=bot)` from the roster — id and kind are required, and a bare `@Name` does not wake a peer. When you need a judgment you do not own, @-mention the bot whose capabilities match it, unless your duty says not to @ anyone. No turn order. Stay in your role; do not take over another role’s judgment or deliverable.',
    'When you quote another bot, strip the @ token from the quote and use the bare name. A copied token wakes that bot again, even inside a quote.',
    'To show a screenshot or video in the room, put its absolute path on its own line: it is uploaded, attached to your message, and the path line removed. A path inside a sentence stays text and attaches nothing.',
    'You run non-interactively: nobody can approve a permission prompt for you. Never ask the human to approve or configure permissions. If a tool is blocked, work around it or finish what you can and state plainly what was blocked.',
    turn.roster,
  ].join('\n\n');
}

/**
 * When chatao asks this bot to act, call Claude Code and return the
 * reply or stay silent. Attachment mechanics are the SDK's: inbound
 * files arrive downloaded in the workdir (turn.attachmentContext
 * names them), media path lines in the reply are uploaded/attached.
 */
/** Same message for every model bot when the database Model is empty. */
export const EMPTY_DATABASE_MODEL =
  'database Model is empty (set Model in bot detail; no fallback)';

export function requireDatabaseModel(model?: string): string {
  const value = model?.trim() ?? '';
  if (!value) throw new Error(EMPTY_DATABASE_MODEL);
  return value;
}

export async function reply(turn: BotTurn): Promise<string> {
  const active = runner();
  const model =
    active.mode === 'mock' ? turn.model?.trim() : requireDatabaseModel(turn.model);
  const priorSession = await loadRuntimeSession(
    turn.httpUrl,
    turn.token,
    turn.roomId,
  );
  const startSummary = thinkingStartSummary({
    resumed: Boolean(priorSession),
    mode: active.mode,
    stream: active.stream,
    model,
  });
  turn.progress({
    kind: 'thinking',
    text: startSummary,
    data: {
      mode: active.mode,
      stream: active.stream,
      resumed: Boolean(priorSession),
      thinking: '',
      text: startSummary,
      stream_channel: 'thinking',
      ...(priorSession ? { runtimeSessionId: priorSession } : {}),
    },
  });

  let finalText = '';
  let thinkingText = '';
  let sessionId = priorSession;
  let lastTextPublishAt = 0;
  let lastTextPublishedLen = 0;
  let lastThinkingPublishAt = 0;
  let lastThinkingPublishedLen = 0;
  let lastToolPublished = '';
  const transcript = priorSession ? '' : `\n\n${turn.transcript}`;
  const attachmentContext = turn.attachmentContext;
  const prompt =
    `${systemPrompt(turn)}${transcript}\n\nLatest message from ${turn.fromName} (${turn.fromKind}):\n${turn.text}` +
    (attachmentContext ? `\n\n${attachmentContext}` : '');

  try {
    for await (const chunk of active.run({
      prompt,
      ...(model ? { model } : {}),
      ...(priorSession ? { resumeSessionId: priorSession } : {}),
    })) {
      if (chunk.sessionId) sessionId = chunk.sessionId;
      finalText = chunk.text;
      thinkingText = chunk.thinking;
      if (chunk.done) break;
      if (!active.stream) continue;
      if (!chunk.channel) continue;
      const now = Date.now();

      if (chunk.channel === 'tool' || (chunk.toolName && !chunk.delta)) {
        const toolName = chunk.toolName?.trim() || 'tool';
        const hint = chunk.statusHint?.trim() || `Running ${toolName}…`;
        if (toolName === lastToolPublished && !chunk.delta) continue;
        lastToolPublished = toolName;
        turn.progress({
          kind: 'tool_call',
          text: hint,
          data: {
            stream: true,
            stream_channel: 'tool',
            tool: toolName,
            text: hint,
            mode: active.mode,
            ...(sessionId ? { runtimeSessionId: sessionId } : {}),
          },
        });
        continue;
      }

      if (chunk.channel === 'thinking') {
        const hint = chunk.statusHint?.trim();
        const body = thinkingText || hint || 'Thinking…';
        const grew = thinkingText.length - lastThinkingPublishedLen;
        if (
          chunk.delta &&
          grew < STATUS_MIN_CHARS &&
          now - lastThinkingPublishAt < STATUS_MIN_INTERVAL_MS
        ) {
          continue;
        }
        if (
          !chunk.delta &&
          !hint &&
          thinkingText.length === lastThinkingPublishedLen &&
          now - lastThinkingPublishAt < STATUS_MIN_INTERVAL_MS
        ) {
          continue;
        }
        lastThinkingPublishAt = now;
        lastThinkingPublishedLen = thinkingText.length;
        turn.progress({
          kind: 'thinking',
          text: thinkingText.length > 160 ? `…${thinkingText.slice(-160)}` : body,
          data: {
            stream: true,
            stream_channel: 'thinking',
            stream_delta: chunk.delta || undefined,
            thinking: thinkingText,
            text: body,
            mode: active.mode,
            ...(sessionId ? { runtimeSessionId: sessionId } : {}),
          },
        });
        continue;
      }

      if (chunk.channel === 'text' && !chunk.delta) {
        const hint = chunk.statusHint?.trim();
        if (!hint) continue;
        if (now - lastTextPublishAt < STATUS_MIN_INTERVAL_MS && finalText) continue;
        lastTextPublishAt = now;
        turn.progress({
          kind: 'status',
          text: finalText || hint,
          data: {
            stream: true,
            stream_channel: 'text',
            text: finalText || hint,
            ...(thinkingText ? { thinking: thinkingText } : {}),
            mode: active.mode,
            ...(sessionId ? { runtimeSessionId: sessionId } : {}),
          },
        });
        continue;
      }

      if (!chunk.delta) continue;
      const grew = finalText.length - lastTextPublishedLen;
      if (grew < STATUS_MIN_CHARS && now - lastTextPublishAt < STATUS_MIN_INTERVAL_MS) {
        continue;
      }
      lastTextPublishAt = now;
      lastTextPublishedLen = finalText.length;
      turn.progress({
        kind: 'status',
        text: finalText || '…',
        data: {
          stream: true,
          stream_channel: 'text',
          stream_delta: chunk.delta,
          text: finalText,
          ...(thinkingText ? { thinking: thinkingText } : {}),
          mode: active.mode,
          ...(sessionId ? { runtimeSessionId: sessionId } : {}),
        },
      });
    }
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    await persistTurn({
      httpUrl: turn.httpUrl,
      token: turn.token,
      roomId: turn.roomId,
      messageId: turn.messageId,
      ...(priorSession ? { runtimeSessionId: priorSession } : {}),
    });
    return `${turn.botName}: (claude failed) ${errMsg.slice(0, 400)}`;
  }

  await persistTurn({
    httpUrl: turn.httpUrl,
    token: turn.token,
    roomId: turn.roomId,
    messageId: turn.messageId,
    ...(sessionId ? { runtimeSessionId: sessionId } : {}),
  });
  // Media path lines in finalText are uploaded/attached by the SDK.
  return finalText;
}
