/**
 * start-desk logs startup steps and prints READY with the bot count.
 * Run: npm run test:start-desk
 */
import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const desk = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const startDesk = path.join(desk, 'scripts/start-desk.sh');
const launch = JSON.parse(readFileSync(path.join(desk, 'scripts/launch.json'), 'utf8')) as Record<string, unknown> & {
  openai: string[]; baotao: string[]; claude: string[]; curatao: string[]; watcher: string[]; exportao: string[];
  roomForBot: Record<string, string>;
};
const botKeys = [...launch.openai, ...launch.baotao, ...launch.claude, ...launch.curatao, ...launch.watcher, ...launch.exportao];
const startSrc = readFileSync(startDesk, 'utf8');
const provisionSrc = readFileSync(path.join(desk, 'scripts/provision.mjs'), 'utf8');
assert.match(provisionSrc, /CHATAO_DESK_SYNC/);
assert.match(provisionSrc, /removed bot/);
assert.match(provisionSrc, /\/members\//);
assert.deepEqual(launch.exportao, ['exportao']);
assert.equal(launch.roomForBot.exportao, undefined);
assert.match(startSrc, /health check/);
assert.match(startSrc, /reuse desk-state\.json/);
assert.doesNotMatch(startSrc, /started bot/);
assert.match(startSrc, /READY —/);
assert.match(startSrc, /CHATAO_ADMIN_USERNAME:-admin/);
assert.match(startSrc, /CHATAO_DESK_REPROVISION/);
assert.match(startSrc, /TAOBOTS_ROOT/);
assert.match(startSrc, /TAOBOTS_ENV_FILE="\$TAOBOTS_ROOT\/\.env"/);
assert.match(startSrc, /loaded \$TAOBOTS_ENV_FILE/);
assert.match(startSrc, /no env file at \$TAOBOTS_ENV_FILE/);
assert.doesNotMatch(startSrc, /CHATAO_ENV_FILE/);
assert.doesNotMatch(startSrc, /CHATAO_WS_URL/);
assert.doesNotMatch(startSrc, /CHATAO_WORKDIR/);
assert.match(startSrc, /CLAUDE_WORKDIR=/);
assert.match(startSrc, /CHATAO_BOT_NAME=/);
assert.match(startSrc, /print_bot_startup_logs/);
assert.match(startSrc, /claude-bot\|openai-bot\|curatao-bot\|watcher-bot\|exportao-bot/);
assert.doesNotMatch(startSrc, /\$CHATAO_ROOT\/\.env/);
assert.match(startSrc, /\$DESK\/\.\.\/chatao/);
assert.match(startSrc, /\$DESK\/curatao-bot\/src\/index\.ts/);
assert.match(startSrc, /\$DESK\/watcher-bot\/src\/index\.ts/);
assert.match(startSrc, /\$DESK\/exportao-bot\/src\/index\.ts/);
assert.match(startSrc, /\$DESK\/claude-bot\/src\/index\.ts/);
assert.match(startSrc, /\$DESK\/claude-bot\/scripts\/write-mcp-config\.ts/);
assert.match(startSrc, /@taobots\/openai-bot/);
assert.doesNotMatch(startSrc, /\$CHATAO_ROOT\/taobots/);
assert.doesNotMatch(startSrc, /@chatao\/openai-stream-bot-example/);
assert.doesNotMatch(startSrc, /claude-code-bot/);
assert.doesNotMatch(startSrc, /printf .*\$CHATAO_PASSWORD/);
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
    if (req.method === 'POST' && url === '/api/bots') {
      const id = `bot_${nextId++}`;
      return json(res, 201, { bot: { id }, token: `bot-secret-token-${id}` });
    }
    if (req.method === 'PATCH' && url.startsWith('/api/bots/')) return json(res, 200, { ok: true });
    if (req.method === 'POST' && url === '/api/flows') return json(res, 201, { flow: { id: `flow_${nextId++}` } });
    if (req.method === 'POST' && url === '/api/rooms') {
      return json(res, 201, { room: { id: `room_${nextId++}`, autoActPolicy: body.autoActPolicy ?? 'mention' } });
    }
    if (req.method === 'POST' && /\/api\/rooms\/[^/]+\/bots$/.test(url)) return json(res, 200, { ok: true });
    if (req.method === 'DELETE' && /\/api\/rooms\/[^/]+\/members\/[^/]+$/.test(url)) {
      return json(res, 200, { ok: true });
    }
    if (req.method === 'DELETE' && url.startsWith('/api/bots/')) return json(res, 200, { ok: true });
    if (req.method === 'PATCH' && url.startsWith('/api/rooms/')) return json(res, 200, { ok: true });
    json(res, 404, { error: url });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('mock api has no port');
  return {
    url: `http://127.0.0.1:${addr.port}`,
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
if [[ -n "\${CHATAO_DESK_ENV_DUMP:-}" ]]; then
  {
    printf 'OPENAI_MODEL=%s\\n' "\${OPENAI_MODEL-}"
    printf 'OPENAI_BASE_URL=%s\\n' "\${OPENAI_BASE_URL-}"
    printf 'ANTHROPIC_BASE_URL=%s\\n' "\${ANTHROPIC_BASE_URL-}"
    printf 'ANTHROPIC_MODEL=%s\\n' "\${ANTHROPIC_MODEL-}"
    printf 'BAOTAO_OPENAI_MODEL=%s\\n' "\${BAOTAO_OPENAI_MODEL-}"
    printf 'CHATAO_ADMIN_USERNAME=%s\\n' "\${CHATAO_ADMIN_USERNAME-}"
    printf 'CHATAO_BOT_NAME=%s\\n' "\${CHATAO_BOT_NAME-}"
  } >> "\$CHATAO_DESK_ENV_DUMP"
fi
prefix=openai-bot
for arg in "\$@"; do
  [[ "\$arg" == *claude-bot/src/index.ts ]] && prefix=claude-bot
  [[ "\$arg" == *curatao-bot/src/index.ts ]] && prefix=curatao-bot
  [[ "\$arg" == *watcher-bot/src/index.ts ]] && prefix=watcher-bot
  [[ "\$arg" == *exportao-bot/src/index.ts ]] && prefix=exportao-bot
done
if [[ "\$prefix" == watcher-bot || "\$prefix" == exportao-bot ]]; then
  printf '[%s] name=%s\\n' "\$prefix" "\${CHATAO_BOT_NAME:-unknown}"
elif [[ "\$prefix" == claude-bot || "\$prefix" == curatao-bot ]]; then
  cred=none
  [[ -n "\${ANTHROPIC_AUTH_TOKEN:-}" ]] && cred=ANTHROPIC_AUTH_TOKEN
  [[ -n "\${ANTHROPIC_API_KEY:-}" ]] && cred=ANTHROPIC_API_KEY
  printf '[%s] name=%s baseURL=%s model=%s credential=%s\\n' \\
    "\$prefix" "\${CHATAO_BOT_NAME:-unknown}" "\${ANTHROPIC_BASE_URL:-http://127.0.0.1:11434}" "\${ANTHROPIC_MODEL:-qwen3}" "\$cred"
else
  cred=none
  [[ -n "\${OPENAI_API_KEY:-}" ]] && cred=OPENAI_API_KEY
  printf '[openai-bot] name=%s baseURL=%s model=%s credential=%s\\n' \\
    "\${CHATAO_BOT_NAME:-unknown}" "\${OPENAI_BASE_URL:-http://127.0.0.1:11434/v1}" "\${OPENAI_MODEL:-qwen3}" "\$cred"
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
      if (/READY — \d+ desk bots started/.test(output)) {
        clearTimeout(timer);
        resolve(output);
      }
    };
    child.stdout?.on('data', onData);
    child.stderr?.on('data', onData);
    child.on('exit', (code) => {
      if (!/READY — \d+ desk bots started/.test(output)) {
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
    env: { ...process.env, CHATAO_URL: 'http://127.0.0.1:1', CHATAO_ROOT: fakeRoot, TAOBOTS_ROOT: fakeTaobots },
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
    CHATAO_ROOT: fakeRoot,
    TAOBOTS_ROOT: fakeTaobots,
    CHATAO_URL: mock.url,
    CHATAO_DESK_STATE: statePath,
    TAOBOT_HOME: path.join(work, 'taobots'),
    CHATAO_USERNAME: '',
    CHATAO_PASSWORD: '',
    CHATAO_ADMIN_USERNAME: '',
    CHATAO_ADMIN_PASSWORD: '',
    CHATAO_DESK_ENV_DUMP: envDump,
    OPENAI_MODEL: '',
    OPENAI_BASE_URL: '',
    OPENAI_API_KEY: '',
    ANTHROPIC_BASE_URL: '',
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
    assert.match(firstOut, /start-desk: \[claude-bot\] name=Product baseURL=/);
    assert.match(firstOut, /start-desk: \[watcher-bot\] name=Watcher/);
    assert.match(firstOut, /start-desk: \[exportao-bot\] name=Exportao/);
    assert.match(firstOut, /start-desk: \[curatao-bot\] name=Curatao /);
    assert.match(firstOut, /baseURL=/);
    assert.match(firstOut, /model=/);
    assert.match(firstOut, /credential=none/);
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
    assert.match(firstOut, new RegExp(`READY — ${botKeys.length} desk bots started`));
    assert.equal(firstOut.includes('1234'), false);
    assert.equal(firstOut.includes('session-secret-token'), false);
    assert.equal(firstOut.includes('bot-secret-token-'), false);

    const reuse = spawn('bash', [startDesk], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    const reuseOut = await waitReady(reuse);
    reuse.kill('SIGTERM');
    assert.match(reuseOut, /reuse desk-state\.json/);
    assert.match(reuseOut, /provision: synced desk-state\.json/);
    assert.doesNotMatch(reuseOut, /started bot /);
    const leftoverState = JSON.parse(readFileSync(statePath, 'utf8')) as {
      bots: Record<string, { id: string; token: string; name: string }>;
    };
    for (const key of ['exportao-specs', 'exportao-design', 'exportao-pulls', 'exportao-devs', 'exportao-minutes']) {
      leftoverState.bots[key] = {
        id: `bot_${key}_leftover`,
        token: `bot-secret-token-${key}`,
        name: 'Exportao',
      };
    }
    writeFileSync(statePath, JSON.stringify(leftoverState, null, 2) + '\n');
    const dropped = spawn('bash', [startDesk], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    const droppedOut = await waitReady(dropped);
    dropped.kill('SIGTERM');
    for (const key of ['exportao-specs', 'exportao-design', 'exportao-pulls', 'exportao-devs', 'exportao-minutes']) {
      assert.match(droppedOut, new RegExp(`provision: removed bot ${key}`));
      assert.equal(droppedOut.includes(`bot-secret-token-${key}`), false);
    }
    assert.match(droppedOut, new RegExp(`READY — ${botKeys.length} desk bots started`));
    const afterDrop = JSON.parse(readFileSync(statePath, 'utf8')) as { bots: Record<string, unknown> };
    for (const key of ['exportao-specs', 'exportao-design', 'exportao-pulls', 'exportao-devs', 'exportao-minutes']) {
      assert.equal(afterDrop.bots[key], undefined);
    }
    assert.ok(afterDrop.bots.exportao);
    const reuseStartupLines = reuseOut.split('\n').filter((line) =>
      /start-desk: \[(openai-bot|claude-bot|curatao-bot|watcher-bot|exportao-bot)\] name=/.test(line),
    );
    assert.equal(reuseStartupLines.length, botKeys.length);
    assert.match(reuseOut, new RegExp(`READY — ${botKeys.length} desk bots started`));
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
        'ANTHROPIC_MODEL=desk-claude-model',
        'BAOTAO_OPENAI_MODEL=desk-baotao-model',
        'CHATAO_ADMIN_USERNAME=deskadmin',
        'CHATAO_ADMIN_PASSWORD=desk-secret-pass',
        '',
      ].join('\n'),
    );
    writeFileSync(envDump, '');
    const fromFile = spawn('bash', [startDesk], {
      env: {
        ...envWithout(env, [
          'CHATAO_ADMIN_USERNAME',
          'CHATAO_ADMIN_PASSWORD',
          'OPENAI_MODEL',
          'OPENAI_BASE_URL',
          'OPENAI_API_KEY',
          'ANTHROPIC_BASE_URL',
          'ANTHROPIC_MODEL',
          'BAOTAO_OPENAI_MODEL',
        ]),
        CHATAO_DESK_STATE: path.join(work, 'desk-state-env.json'),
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
    assert.match(fromFileOut, /start-desk: \[claude-bot\] name=Product .*baseURL=https:\/\/api\.anthropic\.com .*model=desk-claude-model/);
    assert.equal(fromFileOut.includes('desk-secret-openai-key'), false);
    const dump = readFileSync(envDump, 'utf8');
    assert.match(dump, /^OPENAI_MODEL=desk-file-model$/m);
    assert.match(dump, /^ANTHROPIC_BASE_URL=https:\/\/api\.anthropic\.com$/m);
    assert.match(dump, /^ANTHROPIC_MODEL=desk-claude-model$/m);
    assert.match(dump, /^BAOTAO_OPENAI_MODEL=desk-baotao-model$/m);
    assert.match(dump, /^CHATAO_ADMIN_USERNAME=deskadmin$/m);
    assert.match(dump, /^CHATAO_BOT_NAME=Grammar$/m);
    assert.match(dump, /^CHATAO_BOT_NAME=Product$/m);
    assert.match(dump, /^CHATAO_BOT_NAME=Curatao$/m);
    assert.match(dump, /^CHATAO_BOT_NAME=Watcher$/m);
    assert.match(dump, /^CHATAO_BOT_NAME=Exportao$/m);
    assert.match(dump, /^CHATAO_BOT_NAME=Baotao$/m);
    assert.match(dump, /^OPENAI_MODEL=desk-baotao-model$/m);
    assert.doesNotMatch(dump, /^OPENAI_MODEL=chatao-file-model$/m);
    assert.doesNotMatch(dump, /^ANTHROPIC_MODEL=from-chatao$/m);

    writeFileSync(envFile, 'OPENAI_MODEL=from-file\nANTHROPIC_MODEL=from-file\n');
    writeFileSync(envDump, '');
    const override = spawn('bash', [startDesk], {
      env: {
        ...env,
        OPENAI_MODEL: 'from-shell',
        ANTHROPIC_MODEL: 'from-shell',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const overrideOut = await waitReady(override);
    override.kill('SIGTERM');
    assert.match(overrideOut, /loaded /);
    assert.match(overrideOut, /reuse desk-state\.json/);
    assert.match(overrideOut, /provision: synced desk-state\.json/);
    const overrideDump = readFileSync(envDump, 'utf8');
    assert.match(overrideDump, /^OPENAI_MODEL=from-shell$/m);
    assert.match(overrideDump, /^ANTHROPIC_MODEL=from-shell$/m);
    assert.doesNotMatch(overrideDump, /^OPENAI_MODEL=from-file$/m);
  } finally {
    await mock.close();
  }
  console.log('start-desk logs ok');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
