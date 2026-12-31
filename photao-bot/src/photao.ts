/**
 * Photao core: the photo-finder bot for the private Robotao room.
 * Like Baotao it is a thin client to agentao's OpenAI-compatible
 * API. The model is the database Model on the turn when set;
 * otherwise OPENAI_MODEL. The reply is shaped for the room:
 * candidates are root-checked, the mirrored thumbnail preview is
 * attached, and the original is only named — never uploaded.
 *
 * Config stays in the bot process environment, set at launch:
 * OPENAI_BASE_URL / OPENAI_MODEL / OPENAI_API_KEY point at
 * agentao, PHOTAO_ROOT is the originals tree on this machine, and
 * PHOTAO_THUMBNAILS_ROOT is the mirrored thumbnails tree. All
 * required; missing config fails fast naming the variable.
 */
import fs from 'node:fs';
import type { BotRuntimeIdentity } from '@chatao/protocol';
import type { BotTurn } from '@chatao/sdk';
import { buildPhotoReply, parsePhotoReply } from './photo-reply.js';

/** Standing duty comes from the catalog row on the server. */
export const duty = '';


export interface PhotaoConfig {
  baseUrl: string;
  model: string;
  apiKey: string;
  root: string;
  thumbnailsRoot: string;
}

export function photaoConfig(env: NodeJS.ProcessEnv = process.env): PhotaoConfig {
  const baseUrl = env.OPENAI_BASE_URL?.trim() || '';
  const model = env.OPENAI_MODEL?.trim() || '';
  const root = env.PHOTAO_ROOT?.trim() || '';
  const thumbnailsRoot = env.PHOTAO_THUMBNAILS_ROOT?.trim() || '';
  const missing: string[] = [];
  if (!baseUrl) missing.push('OPENAI_BASE_URL');
  if (!model) missing.push('OPENAI_MODEL');
  if (!root) missing.push('PHOTAO_ROOT');
  if (!thumbnailsRoot) missing.push('PHOTAO_THUMBNAILS_ROOT');
  if (missing.length) {
    throw new Error(
      `photao-bot config missing required env: ${missing.join(', ')} ` +
        '(set in the launch script or .env; no defaults)',
    );
  }
  return {
    baseUrl: baseUrl.replace(/\/$/, ''),
    model,
    apiKey: env.OPENAI_API_KEY?.trim() || '',
    root,
    thumbnailsRoot,
  };
}

/** Database Model on the turn wins. Empty database Model uses OPENAI_MODEL. */
export function photaoCallModel(envModel: string, turnModel?: string): string {
  const fromTurn = turnModel?.trim();
  return fromTurn || envModel;
}

/** Runtime identity announced on register. Secrets and paths stay out. */
export function runtime(): BotRuntimeIdentity {
  const cfg = photaoConfig();
  return {
    implementation: 'photao-bot',
    baseUrl: cfg.baseUrl,
    model: cfg.model,
  };
}

/** The question with the structured @mention token removed. */
export function questionFromTurn(text: string): string {
  return text
    .replace(/@\S+\s*\(id=[^)]*kind=bot\)/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

interface ChatCompletion {
  choices?: Array<{
    message?: { content?: string | Array<{ text?: string }> };
  }>;
}

function completionText(body: ChatCompletion): string {
  const content = body.choices?.[0]?.message?.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map((part) => part.text ?? '').join('');
  }
  return '';
}

/**
 * When chatao asks Photao to act, ask agentao and return the
 * shaped reply. Thumbnail path lines in the reply are
 * uploaded/attached by the SDK. Agentao being down is stated
 * plainly — no fake recall, same rule as Baotao.
 */
export async function reply(turn: BotTurn): Promise<string> {
  const config = photaoConfig();
  const model = photaoCallModel(config.model, turn.model);
  const question = questionFromTurn(turn.text) || turn.text.trim();
  turn.progress({
    kind: 'thinking',
    text: `Asking the photo model (${model})…`,
    data: { model },
  });

  let answer: string;
  try {
    const response = await fetch(`${config.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(config.apiKey
          ? { authorization: `Bearer ${config.apiKey}` }
          : {}),
      },
      body: JSON.stringify({
        model,
        messages: [{ role: 'user', content: question }],
        stream: false,
      }),
      signal: AbortSignal.timeout(120_000),
    });
    if (!response.ok) {
      const detail = (await response.text()).slice(0, 300);
      return `The photo model answered HTTP ${response.status}, so I cannot search photos right now. ${detail}`.trim();
    }
    answer = completionText((await response.json()) as ChatCompletion);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return `I cannot reach agentao at ${config.baseUrl} (${message}), so I cannot search photos right now. Is agentao running on this machine?`;
  }

  if (!answer.trim()) {
    return 'The photo model returned an empty answer, so no photos are attached.';
  }
  return buildPhotoReply({
    parsed: parsePhotoReply(answer),
    root: config.root,
    thumbnailsRoot: config.thumbnailsRoot,
    exists: (filePath) => {
      try {
        return fs.statSync(filePath).isFile();
      } catch {
        return false;
      }
    },
  });
}
