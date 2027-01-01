/**
 * start-desk logs startup steps and prints READY with the bot count.
 * Run: npm run test:start-desk
 */
import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const desk = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const startDesk = path.join(desk, 'scripts/start-desk.sh');
// Launch list is catalog-derived: runtime in bot frontmatter, room
// from room membership. No launch.json.
const catalogBots = readdirSync(path.join(desk, 'catalog/bots'))
  .filter((file) => file.endsWith('.md'))
  .map((file) => {
    const raw = readFileSync(path.join(desk, 'catalog/bots', file), 'utf8');
    const front = raw.match(/^---\n([\s\S]*?)\n---/)?.[1] ?? '';
    const field = (name: string) => front.match(new RegExp(`^${name}:\\s*(.+)$`, 'm'))?.[1]?.trim();
    return {
      file,
      key: field('key'),
      id: field('id'),
      name: field('name')?.replace(/^"|"$/g, ''),
      runtime: field('runtime'),
      model: field('model'),
      duty: raw.replace(/^---\n[\s\S]*?\n---\n/, '').replace(/\n+$/, ''),
    };
  });
const catalogRooms = readdirSync(path.join(desk, 'catalog/rooms'))
  .filter((file) => file.endsWith('.json'))
  .map((file) => JSON.parse(readFileSync(path.join(desk, 'catalog/rooms', file), 'utf8')) as {
    key: string; members: string[];
  });
const botKeys = catalogBots.map((bot) => bot.key);
// start-desk.sh is a tiny executable shim; the logic lives in the impl.
const startSrc = readFileSync(path.join(desk, 'scripts/start-desk-impl.sh'), 'utf8');
const provisionSrc = readFileSync(path.join(desk, 'scripts/provision.mjs'), 'utf8');
assert.match(provisionSrc, /source of truth/);
assert.match(provisionSrc, /\/api\/bots\/\$\{botId\}\/tokens/);
assert.match(provisionSrc, /Seed only: catalog model sets the DB value at creation/);
assert.match(provisionSrc, /existing bots keep their DB model/);
assert.match(provisionSrc, /\.\.\.\(spec\.model \? \{ model: spec\.model \} : \{\}\)/);
assert.match(provisionSrc, /body: \{ name: spec\.name, description: next \}/);
assert.doesNotMatch(provisionSrc, /exportao-\*|leftover/);
assert.equal(existsSync(path.join(desk, 'scripts/launch.json')), false, 'no launch.json');
for (const bot of catalogBots) {
  assert.ok(bot.key && bot.id && bot.name, `${bot.file} has key, id, and name`);
  assert.ok(
    ['openai', 'agentao', 'claude', 'curatao', 'watcher', 'exportao', 'photao'].includes(bot.runtime ?? ''),
    `${bot.file} runtime is a known launch group`,
  );
  assert.doesNotMatch(bot.duty, /questioner/i, `${bot.file} has no questioner`);
  // Generic room protocol lives in the runtime system prompts, not duties.
  assert.doesNotMatch(bot.duty, /Protocol wakes you|A peer @ copies|Never post blank-only/, bot.file);
  if (bot.runtime === 'openai' || bot.runtime === 'claude' || bot.runtime === 'curatao') {
    assert.equal(bot.model, 'qwen3', `${bot.file} catalog model seeds qwen3`);
  } else if (bot.runtime === 'agentao') {
    assert.equal(bot.model, 'projects', `${bot.file} catalog model seeds projects`);
  } else if (bot.runtime === 'photao') {
    assert.equal(bot.model, 'photo', `${bot.file} catalog model seeds photo`);
  } else {
    assert.equal(bot.model, undefined, `${bot.file} has no catalog model`);
  }
}
assert.deepEqual(
  catalogBots.filter((bot) => bot.runtime === 'exportao').map((bot) => bot.key),
  ['exportao'],
  'one Exportao, launched from its catalog runtime',
);
for (const room of catalogRooms) {
  assert.equal('autoExport' in room, false, `${room.key} has no autoExport field`);
  for (const member of room.members) {
    assert.ok(catalogBots.some((bot) => bot.id === member), `${room.key} member ${member} is a catalog bot`);
  }
}
for (const bot of catalogBots) {
  const rooms = catalogRooms.filter((room) => room.members.includes(bot.id ?? ''));
  if (bot.runtime === 'exportao') {
    assert.ok(rooms.length > 1, 'Exportao sits in several rooms, not one launch room');
  } else {
    assert.equal(rooms.length, 1, `${bot.key} derives exactly one room from membership`);
  }
}
for (const runtimeSrc of ['claude-bot/src/claude.ts', 'openai-bot/src/openai.ts']) {
  const src = readFileSync(path.join(desk, runtimeSrc), 'utf8');
  assert.match(src, /Room protocol: the protocol wakes you/, runtimeSrc);
  assert.match(src, /@Name \(id=… kind=bot\)/, runtimeSrc);
  assert.match(src, /Never post blank-only replies/, runtimeSrc);
  assert.match(src, /When your post for this turn is done, stop/, runtimeSrc);
  assert.match(src, /strip the @ token from the quote/, runtimeSrc);
}
assert.match(startSrc, /health check/);
assert.match(startSrc, /reconcile desk-state\.json against server/);
assert.doesNotMatch(startSrc, /started bot/);
assert.match(startSrc, /READY -/);
assert.match(startSrc, /set_config CHATAO_URL "http:\/\/127\.0\.0\.1:8787"/);
assert.doesNotMatch(startSrc, /set_config OPENAI_MODEL/);
assert.doesNotMatch(startSrc, /set_config BAOTAO_OPENAI_MODEL/);
assert.doesNotMatch(startSrc, /set_config PHOTAO_OPENAI_MODEL/);
assert.match(startSrc, /set_config OPENAI_BASE_URL "http:\/\/127\.0\.0\.1:11434\/v1"/);
assert.match(startSrc, /set_config OPENAI_API_KEY "ollama"/);
assert.match(startSrc, /set_config BAOTAO_OPENAI_BASE_URL "http:\/\/127\.0\.0\.1:8325\/v1"/);
assert.match(startSrc, /set_config BAOTAO_OPENAI_API_KEY "ollama"/);
assert.match(startSrc, /set_config PHOTAO_OPENAI_BASE_URL "http:\/\/127\.0\.0\.1:8325\/v1"/);
assert.match(startSrc, /set_config PHOTAO_OPENAI_API_KEY "ollama"/);
assert.match(startSrc, /set_config ANTHROPIC_BASE_URL "http:\/\/127\.0\.0\.1:11434"/);
assert.match(startSrc, /set_config ANTHROPIC_AUTH_TOKEN "ollama"/);
assert.match(startSrc, /ANTHROPIC_AUTH_TOKEN:-\}" && -z "\$\{ANTHROPIC_API_KEY/);
assert.doesNotMatch(startSrc, /set_config ANTHROPIC_MODEL/);
assert.doesNotMatch(
  readFileSync(path.join(desk, 'claude-bot/src/cli.ts'), 'utf8'),
  /127\.0\.0\.1:11434|DEFAULT_CLAUDE_OLLAMA/,
  'claude-bot code does not hardcode the Ollama URL or token',
);
assert.doesNotMatch(startSrc, /:-(http|qwen|photo|projects|ollama)/, 'no hidden URL/model fallbacks in launch script');
assert.match(startSrc, /DESK_REPROVISION/);
assert.match(startSrc, /TAOBOTS_ROOT/);
assert.match(startSrc, /TAOBOTS_ENV_FILE="\$TAOBOTS_ROOT\/\.env"/);
assert.match(startSrc, /loaded \$TAOBOTS_ENV_FILE/);
assert.match(startSrc, /no env file at \$TAOBOTS_ENV_FILE/);
assert.doesNotMatch(startSrc, /CHATAO_ENV_FILE/);
assert.doesNotMatch(startSrc, /CHATAO_WS_URL/);
assert.doesNotMatch(startSrc, /CHATAO_WORKDIR/);
assert.doesNotMatch(startSrc, /CHATAO_BOT_TOKEN=/);
assert.doesNotMatch(startSrc, /CHATAO_BOT_NAME=/);
assert.doesNotMatch(startSrc, /CHATAO_ROOM_ID=/);
assert.doesNotMatch(startSrc, /CHATAO_USERNAME/);
assert.doesNotMatch(startSrc, /CHATAO_PASSWORD/);
assert.doesNotMatch(startSrc, /(?<!DESK_)CHATAO_ROOT/);
assert.match(startSrc, /-u CHATAO_BOT_TOKEN/);
assert.match(startSrc, /CLAUDE_WORKDIR=/);
assert.match(startSrc, /BOT_NAME=/);
assert.match(startSrc, /BOT_TOKEN=/);
assert.doesNotMatch(startSrc, /CHATAO_BOT_MODEL/);
assert.match(startSrc, /print_bot_startup_logs/);
assert.doesNotMatch(startSrc, /LOG_DIR/);
assert.match(startSrc, /\$workdir\/logs\/bot\.log/);
assert.match(startSrc, /claude-bot\|openai-bot\|curatao-bot\|watcher-bot\|exportao-bot\|photao-bot/);
assert.doesNotMatch(startSrc, /\$DESK_CHATAO_ROOT\/\.env/);
assert.match(startSrc, /\$DESK\/\.\.\/chatao/);
assert.match(startSrc, /\$DESK\/curatao-bot\/src\/index\.ts/);
assert.match(startSrc, /\$DESK\/watcher-bot\/src\/index\.ts/);
assert.match(startSrc, /\$DESK\/exportao-bot\/src\/index\.ts/);
assert.match(startSrc, /\$DESK\/photao-bot\/src\/index\.ts/);
assert.doesNotMatch(startSrc, /OPENAI_MODEL="/);
assert.match(startSrc, /env -u OPENAI_MODEL/);
assert.match(startSrc, /PHOTAO_ROOT/);
assert.match(startSrc, /\$DESK\/claude-bot\/src\/index\.ts/);
assert.match(startSrc, /\$DESK\/claude-bot\/scripts\/write-mcp-config\.ts/);
assert.match(startSrc, /@taobots\/openai-bot/);
assert.doesNotMatch(startSrc, /\$DESK_CHATAO_ROOT\/taobots/);
assert.doesNotMatch(startSrc, /@chatao\/openai-stream-bot-example/);
assert.doesNotMatch(startSrc, /claude-code-bot/);
assert.doesNotMatch(startSrc, /printf .*\$DESK_PASSWORD/);
assert.doesNotMatch(startSrc, /printf .*\$token/);
assert.doesNotMatch(startSrc, /log .*_env_value/);
assert.doesNotMatch(startSrc, /printf '[^']*_env_value/);

function json(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

async function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return chunks.length ? (JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>) : {};
}

async function startMockApi() {
  let nextId = 1;
  // Stateful store so provision reconcile can be exercised: normal
  // restart (ids live), DB rebuilt (store reset, cache stale), and
  // cache deleted (store live, no desk-state.json).
  const store = {
    bots: [] as Array<Record<string, unknown> & { id: string; rooms: Array<{ id: string; name: string }> }>,
    rooms: [] as Array<Record<string, unknown> & { id: string }>,
    flows: [] as Array<Record<string, unknown> & { id: string }>,
    createdBots: 0,
    mintedTokens: 0,
  };
  const server = createServer(async (req, res) => {
    const url = req.url ?? '';
    if (req.method === 'GET' && url === '/api/health') return json(res, 200, { ok: true });
    const body = req.method === 'GET' ? {} : await readBody(req);
    if (req.method === 'POST' && url === '/api/auth/login') {
      const ok =
        (body.username === 'admin' && body.password === '1234') ||
        (body.username === 'deskadmin' && body.password === 'desk-secret-pass');
      return ok
        ? json(res, 200, { sessionToken: 'session-secret-token' })
        : json(res, 401, { error: 'bad credentials' });
    }
    if (req.method === 'GET' && url === '/api/bots') return json(res, 200, { bots: store.bots });
    if (req.method === 'GET' && url === '/api/rooms') return json(res, 200, { rooms: store.rooms });
    if (req.method === 'GET' && url === '/api/flows') return json(res, 200, { flows: store.flows });
    if (req.method === 'POST' && url === '/api/bots') {
      const id = `bot_${nextId++}`;
      store.createdBots += 1;
      store.bots.push({
        id,
        name: body.name,
        description: body.description,
        capabilities: body.capabilities,
        ...(typeof body.model === 'string' ? { model: body.model } : {}),
        rooms: [],
      });
      return json(res, 201, { bot: { id }, token: `bot-secret-token-${id}` });
    }
    const mint = url.match(/^\/api\/bots\/([^/]+)\/tokens$/);
    if (req.method === 'POST' && mint) {
      if (!store.bots.some((b) => b.id === mint[1])) return json(res, 404, { error: 'not_found' });
      store.mintedTokens += 1;
      return json(res, 201, { token: `bot-secret-token-minted-${mint[1]}-${store.mintedTokens}` });
    }
    if (req.method === 'PATCH' && url.startsWith('/api/bots/')) {
      const bot = store.bots.find((b) => b.id === url.slice('/api/bots/'.length));
      if (bot && typeof body.description === 'string') bot.description = body.description;
      return json(res, 200, { ok: true });
    }
    if (req.method === 'POST' && url === '/api/flows') {
      const flow = { id: `flow_${nextId++}`, name: body.name, graph: body.graph };
      store.flows.push(flow);
      return json(res, 201, { flow });
    }
    if (req.method === 'PATCH' && url.startsWith('/api/flows/')) {
      const flow = store.flows.find((f) => f.id === url.slice('/api/flows/'.length));
      if (flow && body.graph) flow.graph = body.graph;
      return json(res, 200, { flow });
    }
    if (req.method === 'POST' && url === '/api/rooms') {
      const room = {
        id: `room_${nextId++}`,
        name: body.name,
        visibility: body.visibility ?? 'public',
        autoActPolicy: body.autoActPolicy ?? 'mention',
        flowId: null as string | null,
      };
      store.rooms.push(room);
      return json(res, 201, { room });
    }
    const invite = url.match(/^\/api\/rooms\/([^/]+)\/bots$/);
    if (req.method === 'POST' && invite) {
      const room = store.rooms.find((r) => r.id === invite[1]);
      const bot = store.bots.find((b) => b.id === body.botId);
      if (!room || !bot) return json(res, 404, { error: 'not_found' });
      if (!bot.rooms.some((r) => r.id === room.id)) {
        bot.rooms.push({ id: room.id, name: String(room.name) });
      }
      return json(res, 200, { ok: true });
    }
    if (req.method === 'PATCH' && url.startsWith('/api/rooms/')) {
      const room = store.rooms.find((r) => r.id === url.slice('/api/rooms/'.length));
      if (room) Object.assign(room, body);
      return json(res, 200, { room });
    }
    json(res, 404, { error: url });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('mock api has no port');
  return {
    url: `http://127.0.0.1:${addr.port}`,
    store,
    resetDb() {
      store.bots = [];
      store.rooms = [];
      store.flows = [];
    },
    close: () => new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve()))),
  };
}

function envWithout(base: NodeJS.ProcessEnv, keys: string[]): NodeJS.ProcessEnv {
  const next = { ...base };
  for (const key of keys) delete next[key];
  return next;
}

function fakeLaunchers(binDir: string) {
  mkdirSync(binDir, { recursive: true });
  const script = `#!/usr/bin/env bash
for arg in "$@"; do [[ "$arg" == *write-mcp-config.ts ]] && exit 0; done
if [[ -n "\${DESK_ENV_DUMP:-}" ]]; then
  {
    printf 'OPENAI_MODEL=%s\\n' "\${OPENAI_MODEL-}"
    printf 'OPENAI_BASE_URL=%s\\n' "\${OPENAI_BASE_URL-}"
    printf 'ANTHROPIC_BASE_URL=%s\\n' "\${ANTHROPIC_BASE_URL-}"
    printf 'ANTHROPIC_AUTH_TOKEN=%s\\n' "\${ANTHROPIC_AUTH_TOKEN-}"
    printf 'ANTHROPIC_API_KEY=%s\\n' "\${ANTHROPIC_API_KEY-}"
    printf 'ANTHROPIC_MODEL=%s\\n' "\${ANTHROPIC_MODEL-}"
    printf 'BAOTAO_OPENAI_MODEL=%s\\n' "\${BAOTAO_OPENAI_MODEL-}"
    printf 'DESK_ADMIN_USERNAME=%s\\n' "\${DESK_ADMIN_USERNAME-}"
    printf 'BOT_NAME=%s\\n' "\${BOT_NAME-}"
    printf 'BOT_TOKEN=%s\\n' "\${BOT_TOKEN-}"
  } >> "\$DESK_ENV_DUMP"
fi
prefix=openai-bot
for arg in "\$@"; do
  [[ "\$arg" == *claude-bot/src/index.ts ]] && prefix=claude-bot
  [[ "\$arg" == *curatao-bot/src/index.ts ]] && prefix=curatao-bot
  [[ "\$arg" == *watcher-bot/src/index.ts ]] && prefix=watcher-bot
  [[ "\$arg" == *exportao-bot/src/index.ts ]] && prefix=exportao-bot
done
if [[ "\$prefix" == watcher-bot || "\$prefix" == exportao-bot ]]; then
  printf '[%s] name=%s\\n' "\$prefix" "\${BOT_NAME:-unknown}"
elif [[ "\$prefix" == claude-bot || "\$prefix" == curatao-bot ]]; then
  cred=none
  [[ -n "\${ANTHROPIC_AUTH_TOKEN:-}" ]] && cred=ANTHROPIC_AUTH_TOKEN
  [[ -n "\${ANTHROPIC_API_KEY:-}" ]] && cred=ANTHROPIC_API_KEY
  printf '[%s] name=%s baseURL=%s model=%s credential=%s\\n' \\
    "\$prefix" "\${BOT_NAME:-unknown}" "\${ANTHROPIC_BASE_URL:-(unset)}" "(database)" "\$cred"
else
  cred=none
  [[ -n "\${OPENAI_API_KEY:-}" ]] && cred=OPENAI_API_KEY
  printf '[openai-bot] name=%s baseURL=%s model=%s credential=%s\\n' \\
    "\${BOT_NAME:-unknown}" "\${OPENAI_BASE_URL:-(unset)}" "(database)" "\$cred"
fi
exec sleep 60
`;
  for (const name of ['npm', 'npx']) {
    writeFileSync(path.join(binDir, name), script);
    chmodSync(path.join(binDir, name), 0o755);
  }
}

function waitReady(child: ChildProcess): Promise<string> {
  return new Promise((resolve, reject) => {
    let output = '';
    const timer = setTimeout(() => reject(new Error(`timeout\n${output}`)), 30000);
    const onData = (chunk: Buffer | string) => {
      output += chunk.toString();
      if (/READY - \d+ desk bots started/.test(output)) {
        clearTimeout(timer);
        resolve(output);
      }
    };
    child.stdout?.on('data', onData);
    child.stderr?.on('data', onData);
    child.on('exit', (code) => {
      if (!/READY - \d+ desk bots started/.test(output)) {
        clearTimeout(timer);
        reject(new Error(`exit ${code}\n${output}`));
      }
    });
  });
}

async function main() {
  const work = mkdtempSync(path.join(tmpdir(), 'chatao-start-desk-'));
  const fakeRoot = path.join(work, 'chatao');
  const fakeTaobots = path.join(work, 'taobots-root');
  mkdirSync(fakeRoot);
  mkdirSync(fakeTaobots);
  writeFileSync(path.join(fakeRoot, 'package.json'), '{"name":"chatao"}\n');
  const healthFail = spawnSync('bash', [startDesk], {
    encoding: 'utf8',
    env: { ...process.env, CHATAO_URL: 'http://127.0.0.1:1', DESK_CHATAO_ROOT: fakeRoot, TAOBOTS_ROOT: fakeTaobots },
  });
  assert.notEqual(healthFail.status, 0);
  assert.match(`${healthFail.stdout}${healthFail.stderr}`, /health check failed/);

  fakeLaunchers(path.join(work, 'bin'));
  const mock = await startMockApi();
  const statePath = path.join(work, 'desk-state.json');
  const envDump = path.join(work, 'bot-env.dump');
  const env = {
    ...process.env,
    PATH: `${path.join(work, 'bin')}:${process.env.PATH}`,
    DESK_CHATAO_ROOT: fakeRoot,
    TAOBOTS_ROOT: fakeTaobots,
    CHATAO_URL: mock.url,
    DESK_STATE: statePath,
    TAOBOT_HOME: path.join(work, 'taobots'),
    DESK_USERNAME: '',
    DESK_PASSWORD: '',
    DESK_ADMIN_USERNAME: '',
    DESK_ADMIN_PASSWORD: '',
    DESK_ENV_DUMP: envDump,
    OPENAI_MODEL: '',
    OPENAI_BASE_URL: '',
    OPENAI_API_KEY: '',
    ANTHROPIC_BASE_URL: '',
    ANTHROPIC_AUTH_TOKEN: '',
    ANTHROPIC_API_KEY: '',
    ANTHROPIC_MODEL: '',
    BAOTAO_OPENAI_MODEL: '',
    BAOTAO_OPENAI_BASE_URL: '',
    BAOTAO_OPENAI_API_KEY: '',
  };
  try {
    const first = spawn('bash', [startDesk], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    const firstOut = await waitReady(first);
    first.kill('SIGTERM');
    assert.match(firstOut, new RegExp(`no env file at ${path.join(fakeTaobots, '.env').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
    assert.match(firstOut, /health check ok/);
    assert.match(firstOut, /login\/provision as admin/);
    assert.match(firstOut, /provision: login ok as admin/);
    assert.doesNotMatch(firstOut, /started bot /);
    assert.match(firstOut, /start-desk: \[openai-bot\] name=Grammar baseURL=/);
    assert.match(firstOut, /start-desk: \[claude-bot\] name=Product baseURL=http:\/\/127\.0\.0\.1:11434 /);
    assert.match(firstOut, /start-desk: \[watcher-bot\] name=Watcher/);
    assert.match(firstOut, /start-desk: \[exportao-bot\] name=Exportao/);
    assert.match(firstOut, /start-desk: \[curatao-bot\] name=Curatao /);
    assert.match(firstOut, /baseURL=/);
    assert.match(firstOut, /model=/);
    assert.match(firstOut, /start-desk: \[claude-bot\] name=Product .*credential=ANTHROPIC_AUTH_TOKEN/);
    assert.match(firstOut, /start-desk: \[curatao-bot\] name=Curatao .*credential=ANTHROPIC_AUTH_TOKEN/);
    const firstDump = readFileSync(envDump, 'utf8');
    assert.match(firstDump, /^ANTHROPIC_BASE_URL=http:\/\/127\.0\.0\.1:11434$/m);
    assert.match(firstDump, /^ANTHROPIC_AUTH_TOKEN=ollama$/m);
    assert.doesNotMatch(firstDump, /^ANTHROPIC_MODEL=.+$/m);
    assert.doesNotMatch(firstDump, /^OPENAI_MODEL=.+$/m);
    assert.match(firstOut, /name=Grammar .*model=\(database\)/);
    assert.match(firstOut, /name=Product .*model=\(database\)/);
    assert.doesNotMatch(firstOut, /type=/);
    assert.doesNotMatch(firstOut, /runtime=/);
    const firstStartupLines = firstOut.split('\n').filter((line) =>
      /start-desk: \[(openai-bot|claude-bot|curatao-bot|watcher-bot|exportao-bot)\] name=/.test(line),
    );
    assert.equal(firstStartupLines.length, botKeys.length);
    assert.match(firstStartupLines.find((line) => line.includes('name=Grammar')) ?? '', /baseURL=.*model=.*credential=/);
    assert.match(firstStartupLines.find((line) => line.includes('name=Product')) ?? '', /baseURL=.*model=.*credential=/);
    assert.equal(
      (firstStartupLines.find((line) => line.includes('name=Watcher')) ?? '').includes('baseURL='),
      false,
    );
    assert.equal(
      (firstStartupLines.find((line) => line.includes('[exportao-bot]')) ?? '').includes('baseURL='),
      false,
    );
    assert.match(firstOut, new RegExp(`READY - ${botKeys.length} desk bots started`));
    // Bot logs live in each bot's own workdir, not a central logs dir.
    assert.equal(existsSync(path.join(work, 'taobots', 'taobot_grammar', 'logs', 'bot.log')), true);
    assert.equal(existsSync(path.join(work, 'taobots', 'taobot_product', 'logs', 'bot.log')), true);
    assert.equal(existsSync(path.join(work, 'taobots', 'logs')), false);
    assert.equal(firstOut.includes('1234'), false);
    assert.equal(firstOut.includes('session-secret-token'), false);
    assert.equal(firstOut.includes('bot-secret-token-'), false);

    const reuse = spawn('bash', [startDesk], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    const reuseOut = await waitReady(reuse);
    reuse.kill('SIGTERM');
    assert.match(reuseOut, /reconcile desk-state\.json against server/);
    assert.match(reuseOut, /provision: desk already matches the server; nothing to fix/);
    assert.doesNotMatch(reuseOut, /started bot /);
    const reuseStartupLines = reuseOut.split('\n').filter((line) =>
      /start-desk: \[(openai-bot|claude-bot|curatao-bot|watcher-bot|exportao-bot)\] name=/.test(line),
    );
    assert.equal(reuseStartupLines.length, botKeys.length);
    assert.match(reuseOut, new RegExp(`READY - ${botKeys.length} desk bots started`));
    assert.equal(reuseOut.includes('bot-secret-token-'), false);

    writeFileSync(
      path.join(fakeRoot, '.env'),
      [
        'OPENAI_MODEL=chatao-file-model',
        'ANTHROPIC_MODEL=from-chatao',
        'CHATAO_ADMIN_USERNAME=chataoadmin',
        'CHATAO_ADMIN_PASSWORD=chatao-secret-pass',
        '',
      ].join('\n'),
    );
    const envFile = path.join(fakeTaobots, '.env');
    writeFileSync(
      envFile,
      [
        'OPENAI_MODEL=desk-file-model',
        'OPENAI_BASE_URL=http://127.0.0.1:9/v1',
        'OPENAI_API_KEY=desk-secret-openai-key',
        'ANTHROPIC_BASE_URL=https://api.anthropic.com',
        'ANTHROPIC_API_KEY=desk-secret-claude-key',
        'ANTHROPIC_MODEL=desk-claude-model',
        'BAOTAO_OPENAI_MODEL=desk-baotao-model',
        'DESK_ADMIN_USERNAME=deskadmin',
        'DESK_ADMIN_PASSWORD=desk-secret-pass',
        '',
      ].join('\n'),
    );
    writeFileSync(envDump, '');
    const fromFile = spawn('bash', [startDesk], {
      env: {
        ...envWithout(env, [
          'DESK_ADMIN_USERNAME',
          'DESK_ADMIN_PASSWORD',
          'OPENAI_MODEL',
          'OPENAI_BASE_URL',
          'OPENAI_API_KEY',
          'ANTHROPIC_BASE_URL',
          'ANTHROPIC_AUTH_TOKEN',
          'ANTHROPIC_API_KEY',
          'ANTHROPIC_MODEL',
          'BAOTAO_OPENAI_MODEL',
        ]),
        DESK_STATE: path.join(work, 'desk-state-env.json'),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const fromFileOut = await waitReady(fromFile);
    fromFile.kill('SIGTERM');
    assert.match(fromFileOut, new RegExp(`loaded ${envFile.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
    assert.match(fromFileOut, /login\/provision as deskadmin/);
    assert.doesNotMatch(fromFileOut, /login\/provision as chataoadmin/);
    assert.equal(fromFileOut.includes('desk-secret-pass'), false);
    assert.equal(fromFileOut.includes('desk-secret-openai-key'), false);
    assert.equal(fromFileOut.includes('chatao-secret-pass'), false);
    assert.match(fromFileOut, /start-desk: \[openai-bot\] name=Grammar .*credential=OPENAI_API_KEY/);
    assert.match(fromFileOut, /start-desk: \[claude-bot\] name=Product .*baseURL=https:\/\/api\.anthropic\.com .*model=\(database\)/);
    assert.match(fromFileOut, /start-desk: \[openai-bot\] name=Grammar .*model=\(database\)/);
    assert.match(fromFileOut, /start-desk: \[claude-bot\] name=Product .*credential=ANTHROPIC_API_KEY/);
    assert.equal(fromFileOut.includes('desk-secret-openai-key'), false);
    assert.equal(fromFileOut.includes('desk-secret-claude-key'), false);
    const dump = readFileSync(envDump, 'utf8');
    assert.doesNotMatch(dump, /^OPENAI_MODEL=.+$/m);
    assert.doesNotMatch(dump, /^BAOTAO_OPENAI_MODEL=.+$/m);
    assert.doesNotMatch(dump, /^ANTHROPIC_MODEL=.+$/m);
    assert.match(dump, /^OPENAI_BASE_URL=http:\/\/127\.0\.0\.1:9\/v1$/m);
    assert.match(dump, /^ANTHROPIC_BASE_URL=https:\/\/api\.anthropic\.com$/m);
    assert.match(dump, /^ANTHROPIC_API_KEY=desk-secret-claude-key$/m);
    assert.doesNotMatch(dump, /^ANTHROPIC_AUTH_TOKEN=ollama$/m);
    assert.match(dump, /^DESK_ADMIN_USERNAME=deskadmin$/m);
    assert.match(dump, /^BOT_NAME=Grammar$/m);
    assert.match(dump, /^BOT_NAME=Product$/m);
    assert.match(dump, /^BOT_NAME=Curatao$/m);
    assert.match(dump, /^BOT_NAME=Watcher$/m);
    assert.match(dump, /^BOT_NAME=Exportao$/m);
    assert.match(dump, /^BOT_NAME=Baotao$/m);
    assert.match(dump, /^BOT_TOKEN=bot-secret-token-/m);
    assert.doesNotMatch(dump, /^CHATAO_BOT_TOKEN=/m);
    assert.doesNotMatch(dump, /^OPENAI_MODEL=chatao-file-model$/m);
    assert.doesNotMatch(dump, /^ANTHROPIC_MODEL=from-chatao$/m);

    writeFileSync(envFile, 'OPENAI_MODEL=from-file\nANTHROPIC_MODEL=from-file\n');
    writeFileSync(envDump, '');
    const override = spawn('bash', [startDesk], {
      env: {
        ...env,
        OPENAI_MODEL: 'from-shell',
        ANTHROPIC_BASE_URL: 'https://company.example',
        ANTHROPIC_AUTH_TOKEN: 'from-shell-token',
        ANTHROPIC_MODEL: 'from-shell',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const overrideOut = await waitReady(override);
    override.kill('SIGTERM');
    assert.match(overrideOut, /loaded /);
    assert.match(overrideOut, /reconcile desk-state\.json against server/);
    assert.match(overrideOut, /provision: desk already matches the server; nothing to fix/);
    const overrideDump = readFileSync(envDump, 'utf8');
    assert.doesNotMatch(overrideDump, /^OPENAI_MODEL=.+$/m);
    assert.doesNotMatch(overrideDump, /^ANTHROPIC_MODEL=.+$/m);
    assert.match(overrideDump, /^ANTHROPIC_BASE_URL=https:\/\/company\.example$/m);
    assert.match(overrideDump, /^ANTHROPIC_AUTH_TOKEN=from-shell-token$/m);
    assert.doesNotMatch(overrideDump, /^OPENAI_MODEL=from-file$/m);
    assert.doesNotMatch(overrideDump, /^ANTHROPIC_BASE_URL=http:\/\/127\.0\.0\.1:11434$/m);
    assert.doesNotMatch(overrideDump, /^ANTHROPIC_AUTH_TOKEN=ollama$/m);
    // Reconcile scenarios, provision only (no bot launch).
    // Async spawn: spawnSync would block this process's event loop
    // and the mock API could never answer provision's requests.
    const provisionOnly = (extraEnv: Record<string, string> = {}) =>
      new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve, reject) => {
        const child = spawn('node', [path.join(desk, 'scripts/provision.mjs')], {
          env: {
            ...process.env,
            CHATAO_URL: mock.url,
            DESK_STATE: statePath,
            DESK_USERNAME: 'admin',
            DESK_DISPLAY_NAME: 'admin',
            DESK_PASSWORD: '1234',
            ...extraEnv,
          },
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        let stdout = '';
        let stderr = '';
        child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString()));
        child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
        child.on('error', reject);
        child.on('exit', (status) => resolve({ status, stdout, stderr }));
      });
    const catalogBotCount = mock.store.bots.length;
    assert.ok(catalogBotCount > 0);

    // DB rebuilt: server empty, desk-state.json stale. Everything is
    // recreated and the cache rewritten with the new ids.
    const staleState = JSON.parse(readFileSync(statePath, 'utf8')) as {
      bots: Record<string, { id: string }>;
    };
    mock.resetDb();
    const rebuilt = await provisionOnly();
    assert.equal(rebuilt.status, 0, rebuilt.stderr);
    assert.match(rebuilt.stdout, /is not on the server \(stale cache\)/);
    assert.match(rebuilt.stdout, /created bot /);
    assert.equal(mock.store.bots.length, catalogBotCount);
    const rebuiltState = JSON.parse(readFileSync(statePath, 'utf8')) as {
      bots: Record<string, { id: string; token: string }>;
    };
    for (const [key, entry] of Object.entries(rebuiltState.bots)) {
      assert.notEqual(entry.id, staleState.bots[key]?.id, `${key} got a fresh id`);
      assert.ok(entry.token, `${key} has a token`);
      assert.ok(mock.store.bots.some((b) => b.id === entry.id), `${key} id is live`);
    }
    assert.equal(rebuilt.stdout.includes('bot-secret-token-'), false);
    for (const spec of catalogBots) {
      const live = mock.store.bots.find((bot) => bot.id === rebuiltState.bots[spec.key ?? '']?.id);
      assert.ok(live, `${spec.key} exists after first create`);
      if (spec.model) {
        assert.equal(live.model, spec.model, `${spec.key} first create writes catalog model`);
      } else {
        assert.equal(live.model, undefined, `${spec.key} first create writes no model`);
      }
    }
    const grammar = mock.store.bots.find((bot) => bot.name === 'Grammar');
    assert.ok(grammar, 'Grammar exists');
    grammar.model = '';
    const keptEmpty = await provisionOnly();
    assert.equal(keptEmpty.status, 0, keptEmpty.stderr);
    assert.equal(grammar.model, '', 'provision does not rewrite an existing empty Model');

    // Cache deleted, server intact: bots/rooms/flows are adopted by
    // name+duty / name, fresh tokens minted, nothing duplicated.
    const createdBefore = mock.store.createdBots;
    const mintedBefore = mock.store.mintedTokens;
    writeFileSync(statePath, '{}\n');
    const adopted = await provisionOnly();
    assert.equal(adopted.status, 0, adopted.stderr);
    assert.match(adopted.stdout, /adopted existing bot /);
    assert.equal(mock.store.createdBots, createdBefore, 'no duplicate bots');
    assert.equal(mock.store.bots.length, catalogBotCount);
    assert.ok(mock.store.mintedTokens > mintedBefore, 'tokens minted for adopted bots');
    const adoptedState = JSON.parse(readFileSync(statePath, 'utf8')) as {
      bots: Record<string, { id: string; token: string }>;
    };
    for (const [key, entry] of Object.entries(adoptedState.bots)) {
      assert.equal(entry.id, rebuiltState.bots[key]?.id, `${key} adopted its live id`);
      assert.ok(entry.token, `${key} has a minted token`);
    }

    // Visibility drift: catalog says Robotao is private; a live room
    // flipped public is patched back on the next provision.
    const robotao = mock.store.rooms.find((r) => r.name === 'Robotao');
    assert.ok(robotao, 'Robotao room exists');
    assert.equal(robotao.visibility, 'private', 'Robotao created private from catalog');
    robotao.visibility = 'public';
    const visFixed = await provisionOnly();
    assert.equal(visFixed.status, 0, visFixed.stderr);
    assert.match(visFixed.stdout, /patched room robotao \(visibility\)/);
    assert.equal(robotao.visibility, 'private', 'visibility reconciled to catalog');

    // Flow structure drift: catalog Chain starts and ends at the human
    // node; a live graph missing it is patched back to catalog shape.
    const chain = mock.store.flows.find((f) => f.name === 'Chain') as
      | { graph: { nodes: Array<{ id: string; kind: string }>; edges: unknown[] } }
      | undefined;
    assert.ok(chain, 'Chain flow exists');
    assert.ok(
      chain.graph.nodes.some((n) => n.kind === 'human'),
      'Chain created with human node',
    );
    chain.graph = {
      nodes: chain.graph.nodes.filter((n) => n.kind !== 'human'),
      edges: chain.graph.edges.filter(
        (e) => (e as { from: string }).from !== 'human' && (e as { to: string }).to !== 'human',
      ),
    };
    const chainFixed = await provisionOnly();
    assert.equal(chainFixed.status, 0, chainFixed.stderr);
    assert.match(chainFixed.stdout, /patched flow graph for Chain/);
    assert.ok(
      chain.graph.nodes.some((n) => n.kind === 'human'),
      'Chain human node reconciled to catalog',
    );

    // Normal restart after that: idempotent, nothing to fix.
    const again = await provisionOnly();
    assert.equal(again.status, 0, again.stderr);
    assert.match(again.stdout, /desk already matches the server; nothing to fix/);
    assert.equal(mock.store.createdBots, createdBefore);
  } finally {
    await mock.close();
  }
  console.log('start-desk logs ok');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
