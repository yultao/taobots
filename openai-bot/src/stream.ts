/**
 * OpenAI-compatible chat completions stream + offline mock.
 *
 * Env (all required; set by the launch script or .env, no defaults):
 *   OPENAI_BASE_URL  — OpenAI-compatible API base URL
 *   OPENAI_API_KEY   — API key for that base URL (local Ollama: "ollama")
 *   OPENAI_MODEL     — group model name
 *   CHATAO_BOT_MODEL — per-bot model from the catalog; wins over OPENAI_MODEL
 *   OPENAI_MOCK=1    — force mock stream (offline; config not required)
 */
import OpenAI from 'openai';

export type StreamDelta = {
  /** Incremental token/text chunk (may be empty on control frames). */
  delta: string;
  /** Full text accumulated so far. */
  text: string;
  done: boolean;
};

export type CompletionStreamer = (input: {
  userText: string;
  systemPrompt?: string;
}) => AsyncIterable<StreamDelta>;

export function resolveOpenAiConfig(env: NodeJS.ProcessEnv = process.env): {
  apiKey?: string;
  baseURL: string;
  model: string;
  forceMock: boolean;
} {
  const forceMock = env.OPENAI_MOCK === '1' || env.OPENAI_MOCK === 'true';
  const baseURL = env.OPENAI_BASE_URL?.trim() || '';
  const model = env.CHATAO_BOT_MODEL?.trim() || env.OPENAI_MODEL?.trim() || '';
  const apiKey = env.OPENAI_API_KEY?.trim() || undefined;
  if (!forceMock) {
    const missing: string[] = [];
    if (!baseURL) missing.push('OPENAI_BASE_URL');
    if (!model) missing.push('OPENAI_MODEL');
    if (!apiKey) missing.push('OPENAI_API_KEY');
    if (missing.length) {
      throw new Error(
        `openai-bot config missing required env: ${missing.join(', ')} ` +
          '(set in the launch script or .env; no defaults)',
      );
    }
  }
  return {
    ...(apiKey ? { apiKey } : {}),
    baseURL: baseURL || '(mock)',
    model: model || 'mock',
    forceMock,
  };
}

/** Desk bot display name, set by start-desk from the catalog. Required. */
export function deskBotName(env: NodeJS.ProcessEnv = process.env): string {
  const name = env.CHATAO_BOT_NAME?.trim();
  if (!name) {
    throw new Error(
      'config missing required env: CHATAO_BOT_NAME ' +
        '(set in the launch script or .env; no defaults)',
    );
  }
  return name;
}

/**
 * One startup line: name, effective URL and model, and whether a
 * credential is set. Never includes the key. Type and runtime stay off
 * the line because the `[openai-bot]` prefix already names them.
 */
export function formatOpenAiStartupLog(opts: {
  name: string;
  env?: NodeJS.ProcessEnv;
}): string {
  const env = opts.env ?? process.env;
  const cfg = resolveOpenAiConfig(env);
  const key = cfg.apiKey ? 'set' : 'unset';
  const model = cfg.forceMock ? 'mock' : cfg.model;
  return [
    `name=${opts.name}`,
    `baseURL=${cfg.baseURL}`,
    `model=${model}`,
    `credential=${key === 'set' ? 'OPENAI_API_KEY' : 'none'}`,
  ].join(' ');
}

/** Word-ish mock stream for smoke / offline demos. */
export async function* mockCompletionStream(input: {
  userText: string;
}): AsyncIterable<StreamDelta> {
  const reply = `Mock stream reply to: ${input.userText.trim().slice(0, 120) || '(empty)'}`;
  const parts = reply.match(/\S+\s*/g) ?? [reply];
  let text = '';
  for (const part of parts) {
    text += part;
    yield { delta: part, text, done: false };
    await new Promise((r) => setTimeout(r, 25));
  }
  yield { delta: '', text, done: true };
}

export function createOpenAiStreamer(
  env: NodeJS.ProcessEnv = process.env,
  /** DB-configured model for this bot; wins over catalog/group env. */
  modelOverride?: string,
): { stream: CompletionStreamer; mode: 'live' | 'mock'; model: string } {
  const cfg = resolveOpenAiConfig(env);
  if (modelOverride?.trim()) cfg.model = modelOverride.trim();
  if (cfg.forceMock) {
    return {
      mode: 'mock',
      model: 'mock',
      stream: async function* ({ userText }) {
        yield* mockCompletionStream({ userText });
      },
    };
  }

  // resolveOpenAiConfig already required OPENAI_API_KEY (the launch
  // script sets the conventional "ollama" placeholder for local Ollama).
  const apiKey = cfg.apiKey as string;

  const client = new OpenAI({
    apiKey,
    baseURL: cfg.baseURL,
  });
  const model = cfg.model;

  return {
    mode: 'live',
    model,
    stream: async function* ({ userText, systemPrompt }) {
      const stream = await client.chat.completions.create({
        model,
        stream: true,
        messages: [
          {
            role: 'system',
            content:
              systemPrompt ??
              'You are a helpful bot in a multi-agent chatroom (Chatao). Reply briefly in plain text for a public room message.',
          },
          { role: 'user', content: userText },
        ],
      });

      let text = '';
      for await (const chunk of stream) {
        const delta = chunk.choices[0]?.delta?.content ?? '';
        if (delta) {
          text += delta;
          yield { delta, text, done: false };
        }
      }
      yield { delta: '', text, done: true };
    },
  };
}
