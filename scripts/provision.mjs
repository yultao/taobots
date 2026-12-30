#!/usr/bin/env node
/**
 * Reconcile the personal desk on a running Chatao server through the
 * HTTP API. The server does not seed these rooms, bots, or flows.
 *
 *   CHATAO_USERNAME=… CHATAO_PASSWORD=… node scripts/provision.mjs
 *
 * Required env, set by start-desk: CHATAO_URL, CHATAO_USERNAME (or
 * CHATAO_ADMIN_USERNAME), CHATAO_PASSWORD (or CHATAO_ADMIN_PASSWORD),
 * CHATAO_DISPLAY_NAME, CHATAO_DESK_STATE. No defaults; missing config
 * exits naming the variable. Register happens when the username is new.
 *
 * The server DB is the source of truth. desk-state.json is only a
 * cache of live ids + bot tokens (tokens cannot be read back from
 * the server). Every run logs in, lists bots/rooms/flows, and
 * validates the cache against the server:
 *
 * - Bot/room/flow id in the cache and still on the server: kept.
 *   A kept bot's token comes from the cache; if the cache has no
 *   token for it, a fresh token is minted (POST /api/bots/:id/tokens).
 * - Cache entry stale (e.g. the DB was rebuilt) or catalog entry
 *   missing from the cache: adopt the one unclaimed server bot with
 *   the same name and duty (ids inside the duty are ignored when
 *   comparing, so duplicate names like Reader still match the right
 *   bot), minting a fresh token for it. Rooms/flows adopt by unique
 *   name. Anything not adoptable is created from the catalog.
 * - Room membership and flow assignment are brought back in line
 *   with the catalog; duties that still name
 *   catalog ids or replaced bot ids are patched to the live ids.
 *
 * So a rebuilt DB, a deleted desk-state.json, and a normal restart
 * all converge on the same desk with no duplicates. The run prints
 * what it fixed. CHATAO_DESK_REPROVISION=1 ignores the cache and
 * creates a whole new desk (fresh-database use; on a populated
 * server it duplicates). CHATAO_DESK_SYNC is accepted and means the
 * same reconcile. Catalog ids such as bot_seed_grammar are rewrite
 * keys only, never live ids.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const deskRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const catalogDir = path.join(deskRoot, 'catalog');
function requiredEnv(name, value) {
  if (!value) {
    console.error(
      `provision: config missing required env: ${name} (set in the launch script or .env; no defaults)`,
    );
    process.exit(1);
  }
  return value;
}
const statePath = requiredEnv('CHATAO_DESK_STATE', process.env.CHATAO_DESK_STATE?.trim());
const base = requiredEnv('CHATAO_URL', process.env.CHATAO_URL?.trim()).replace(/\/$/, '');
const username = requiredEnv(
  'CHATAO_USERNAME',
  process.env.CHATAO_USERNAME?.trim() || process.env.CHATAO_ADMIN_USERNAME?.trim(),
);
const password = requiredEnv(
  'CHATAO_PASSWORD',
  process.env.CHATAO_PASSWORD || process.env.CHATAO_ADMIN_PASSWORD,
);
const displayName = requiredEnv(
  'CHATAO_DISPLAY_NAME',
  process.env.CHATAO_DISPLAY_NAME?.trim(),
);
const reprovision = process.env.CHATAO_DESK_REPROVISION === '1';

if (username.length < 2 || password.length < 4) {
  console.error('Desk login needs username min 2 chars and password min 4 chars.');
  process.exit(1);
}

const RUNTIMES = ['openai', 'agentao', 'claude', 'curatao', 'watcher', 'exportao', 'photao'];

function parseBotFile(file) {
  const raw = readFileSync(file, 'utf8');
  const match = raw.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  if (!match) throw new Error(`${file}: missing frontmatter`);
  const fields = {};
  let listKey = null;
  for (const line of match[1].split('\n')) {
    const item = line.match(/^\s+-\s+(.*)$/);
    if (item && listKey) {
      fields[listKey].push(unquote(item[1].trim()));
      continue;
    }
    const kv = line.match(/^([A-Za-z]+):\s*(.*)$/);
    if (!kv) throw new Error(`${file}: bad frontmatter line ${line}`);
    const key = kv[1];
    const value = kv[2];
    if (value.trim() === '') {
      fields[key] = [];
      listKey = key;
    } else {
      listKey = null;
      fields[key] = /^\d+$/.test(value.trim()) ? Number(value.trim()) : unquote(value.trim());
    }
  }
  // Runtime is catalog-owned: start-desk derives each bot's process,
  // room (from room membership), and slug (from the catalog id) from
  // the catalog, so a missing or unknown runtime fails here, before
  // anything is provisioned or launched.
  if (!RUNTIMES.includes(fields.runtime)) {
    throw new Error(
      `${file}: runtime must be one of ${RUNTIMES.join('|')}, got ${fields.runtime ?? '(missing)'}`,
    );
  }
  return {
    key: fields.key,
    order: fields.order,
    catalogId: fields.id,
    name: fields.name,
    autoAct: fields.autoAct,
    runtime: fields.runtime,
    ...(typeof fields.model === 'string' && fields.model.trim()
      ? { model: fields.model.trim() }
      : {}),
    capabilities: fields.capabilities,
    description: match[2].replace(/\n+$/, ''),
  };
}

function unquote(value) {
  if (value.startsWith('"')) return JSON.parse(value);
  return value;
}

function loadCatalog() {
  const bots = readdirSync(path.join(catalogDir, 'bots'))
    .filter((f) => f.endsWith('.md'))
    .map((f) => parseBotFile(path.join(catalogDir, 'bots', f)))
    .sort((a, b) => a.order - b.order);
  const rooms = readdirSync(path.join(catalogDir, 'rooms'))
    .filter((f) => f.endsWith('.json'))
    .map((f) => JSON.parse(readFileSync(path.join(catalogDir, 'rooms', f), 'utf8')))
    .sort((a, b) => a.order - b.order);
  const flows = readdirSync(path.join(catalogDir, 'flows'))
    .filter((f) => f.endsWith('.json'))
    .map((f) => JSON.parse(readFileSync(path.join(catalogDir, 'flows', f), 'utf8')));
  return { bots, rooms, flows };
}

/** Cached ids/tokens. A missing or unreadable cache is not an error:
 *  the server is checked anyway and the cache is rewritten. */
function loadState() {
  if (reprovision) return {};
  if (!existsSync(statePath)) return {};
  try {
    const parsed = JSON.parse(readFileSync(statePath, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    console.log(`provision: desk-state.json at ${statePath} is unreadable; treating it as empty`);
    return {};
  }
}

async function api(pathname, { method = 'GET', token, body } = {}) {
  let res;
  try {
    res = await fetch(`${base}${pathname}`, {
      method,
      headers: {
        'content-type': 'application/json',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(`${method} ${pathname} failed: ${message}`);
  }
  const text = await res.text();
  const json = text ? JSON.parse(text) : {};
  return { status: res.status, body: json };
}

async function loginOrRegister() {
  console.log(`provision: login as ${username}`);
  const login = await api('/api/auth/login', {
    method: 'POST',
    body: { username, password },
  });
  if (login.status === 200) {
    console.log(`provision: login ok as ${username}`);
    return login.body.sessionToken;
  }
  console.log(`provision: register as ${username}`);
  const registered = await api('/api/auth/register', {
    method: 'POST',
    body: { username, password, displayName },
  });
  if (registered.status !== 201) {
    throw new Error(`register failed: ${registered.status} ${JSON.stringify(registered.body)}`);
  }
  console.log(`provision: register ok as ${username}`);
  return registered.body.sessionToken;
}

function rewriteIds(text, idMap) {
  let out = text;
  const ids = Object.keys(idMap).sort((a, b) => b.length - a.length);
  for (const from of ids) {
    out = out.split(from).join(idMap[from]);
  }
  return out;
}

function remapGraph(graph, idMap) {
  const mapId = (id) => idMap[id] ?? id;
  return {
    ...graph,
    nodes: graph.nodes.map((node) => ({ ...node, id: mapId(node.id) })),
    edges: graph.edges.map((edge) => ({
      ...edge,
      from: mapId(edge.from),
      to: mapId(edge.to),
    })),
  };
}

/** Graph structure without canvas positions, for catalog comparison. */
function graphStructure(graph) {
  const nodes = (graph?.nodes ?? [])
    .map(({ position, ...node }) => node)
    .sort((a, b) => a.id.localeCompare(b.id));
  const edges = [...(graph?.edges ?? [])].sort((a, b) =>
    `${a.from}->${a.to}:${a.condition ?? ''}`.localeCompare(
      `${b.from}->${b.to}:${b.condition ?? ''}`,
    ),
  );
  return JSON.stringify({ nodes, edges });
}

/** Catalog graph with live canvas positions carried over by node id. */
function catalogGraphWithPositions(specGraph, liveGraph, idMap) {
  const positions = new Map(
    (liveGraph?.nodes ?? [])
      .filter((node) => node.position)
      .map((node) => [node.id, node.position]),
  );
  const graph = remapGraph(specGraph, idMap);
  return {
    ...graph,
    nodes: graph.nodes.map((node) =>
      positions.has(node.id) ? { ...node, position: positions.get(node.id) } : node,
    ),
  };
}

/**
 * Duty text with every bot id blanked out, for adoption matching.
 * A duty on the server names live ids; the catalog duty names
 * catalog ids; after a DB rebuild both are meaningless, but the
 * rest of the text still identifies the bot (Reader x4 included).
 */
function normalizeDuty(text) {
  return String(text ?? '')
    .replace(/\(id=[^\s)]+ kind=bot\)/g, '(id=* kind=bot)')
    .replace(/\b(?:bot|room|flow)_seed_[a-z0-9_]+\b/g, '*')
    .trim();
}

const catalog = loadCatalog();
const state = loadState();
const fixes = [];
let token;
try {
  token = await loginOrRegister();
} catch (err) {
  const message = err instanceof Error ? err.message : String(err);
  console.error(`provision failed: ${message}`);
  process.exit(1);
}

async function listLive(pathname, key) {
  const res = await api(pathname, { token });
  if (res.status !== 200 || !Array.isArray(res.body[key])) {
    throw new Error(`list ${pathname} failed: ${res.status} ${JSON.stringify(res.body)}`);
  }
  return res.body[key];
}

async function mintToken(botId, key) {
  const res = await api(`/api/bots/${botId}/tokens`, {
    method: 'POST',
    token,
    body: { label: 'desk provision' },
  });
  if (res.status !== 201 || !res.body.token) {
    throw new Error(`mint token for ${key} failed: ${res.status} ${JSON.stringify(res.body)}`);
  }
  return res.body.token;
}

async function createBot(spec) {
  const created = await api('/api/bots', {
    method: 'POST',
    token,
    body: {
      name: spec.name,
      description: spec.description,
      capabilities: spec.capabilities,
      autoAct: spec.autoAct,
      // Seed only: catalog model sets the DB value at creation;
      // existing bots keep their DB model (UI-editable).
      ...(spec.model ? { model: spec.model } : {}),
    },
  });
  if (created.status !== 201) {
    throw new Error(`create bot ${spec.key} failed: ${created.status} ${JSON.stringify(created.body)}`);
  }
  return { id: created.body.bot.id, token: created.body.token, description: spec.description };
}

try {
  const liveBots = reprovision ? [] : await listLive('/api/bots', 'bots');
  const liveRooms = reprovision ? [] : await listLive('/api/rooms', 'rooms');
  const liveFlows = reprovision ? [] : await listLive('/api/flows', 'flows');
  const liveBotById = new Map(liveBots.map((b) => [b.id, b]));
  const liveRoomById = new Map(liveRooms.map((r) => [r.id, r]));
  const liveFlowById = new Map(liveFlows.map((f) => [f.id, f]));

  // ---- bots -------------------------------------------------------
  // idMap rewrites catalog ids (and replaced stale ids) to live ids.
  const idMap = {};
  const bots = {};
  const claimedBotIds = new Set();
  // First pass: cache ids that are still live claim their bots, so
  // adoption below never steals a bot another catalog entry owns.
  for (const spec of catalog.bots) {
    const cached = state.bots?.[spec.key];
    if (cached?.id && liveBotById.has(cached.id)) claimedBotIds.add(cached.id);
  }
  for (const spec of catalog.bots) {
    const cached = state.bots?.[spec.key];
    let live = cached?.id ? liveBotById.get(cached.id) : undefined;
    let botToken = cached?.token;
    if (live && botToken) {
      // Kept as-is; token only exists in the cache.
    } else if (live && !botToken) {
      botToken = await mintToken(live.id, spec.key);
      fixes.push(`minted a new token for ${spec.key} (cache had none)`);
    } else {
      if (cached?.id) {
        fixes.push(`${spec.key}: cached bot ${cached.id} is not on the server (stale cache)`);
      }
      // Adopt the one unclaimed server bot with this name and duty.
      const wanted = normalizeDuty(spec.description);
      const matches = liveBots.filter(
        (b) =>
          !claimedBotIds.has(b.id) &&
          b.name === spec.name &&
          normalizeDuty(b.description) === wanted,
      );
      if (matches.length === 1) {
        live = matches[0];
        claimedBotIds.add(live.id);
        botToken = await mintToken(live.id, spec.key);
        fixes.push(`adopted existing bot ${spec.key} (${live.id}) and minted a token`);
      } else {
        if (matches.length > 1) {
          fixes.push(
            `${spec.key}: ${matches.length} server bots match by name+duty; creating a fresh one instead of guessing`,
          );
        }
        const created = await createBot(spec);
        live = { id: created.id, name: spec.name, description: created.description, rooms: [] };
        botToken = created.token;
        claimedBotIds.add(live.id);
        fixes.push(`created bot ${spec.key} (${live.id})`);
      }
      if (cached?.id && cached.id !== live.id) idMap[cached.id] = live.id;
    }
    idMap[spec.catalogId] = live.id;
    bots[spec.key] = {
      catalogId: spec.catalogId,
      id: live.id,
      name: spec.name,
      token: botToken,
      autoAct: spec.autoAct,
      runtime: spec.runtime,
      ...(spec.model ? { model: spec.model } : {}),
    };
    spec.live = live;
  }

  // Duties must name live ids. Patch a bot only when its server duty
  // still names a catalog id or a replaced stale id, so hand-edited
  // duties are otherwise left alone.
  for (const spec of catalog.bots) {
    const current = spec.live.description ?? '';
    const rewritten = rewriteIds(current, idMap);
    const catalogDuty = rewriteIds(spec.description, idMap);
    const next = rewritten !== current ? rewritten : current === '' ? catalogDuty : null;
    if (next === null || next === current) continue;
    const patched = await api(`/api/bots/${bots[spec.key].id}`, {
      method: 'PATCH',
      token,
      body: { name: spec.name, description: next },
    });
    if (patched.status !== 200) {
      throw new Error(`patch duty ${spec.key} failed: ${patched.status} ${JSON.stringify(patched.body)}`);
    }
    fixes.push(`patched duty ids for ${spec.key}`);
  }

  // ---- flows ------------------------------------------------------
  const flows = {};
  const claimedFlowIds = new Set();
  for (const spec of catalog.flows) {
    const cached = state.flows?.[spec.name];
    if (cached?.id && liveFlowById.has(cached.id)) claimedFlowIds.add(cached.id);
  }
  for (const spec of catalog.flows) {
    const cached = state.flows?.[spec.name];
    let live = cached?.id ? liveFlowById.get(cached.id) : undefined;
    if (!live) {
      if (cached?.id) {
        fixes.push(`flow ${spec.name}: cached flow ${cached.id} is not on the server (stale cache)`);
      }
      const matches = liveFlows.filter((f) => !claimedFlowIds.has(f.id) && f.name === spec.name);
      if (matches.length === 1) {
        live = matches[0];
        claimedFlowIds.add(live.id);
        fixes.push(`adopted existing flow ${spec.name} (${live.id})`);
      } else {
        const created = await api('/api/flows', {
          method: 'POST',
          token,
          body: { name: spec.name, graph: remapGraph(spec.graph, idMap) },
        });
        if (created.status !== 201) {
          throw new Error(`create flow ${spec.name} failed: ${created.status} ${JSON.stringify(created.body)}`);
        }
        live = created.body.flow;
        claimedFlowIds.add(live.id);
        fixes.push(`created flow ${spec.name} (${live.id})`);
      }
      if (cached?.id && cached.id !== live.id) idMap[cached.id] = live.id;
    }
    idMap[spec.id] = live.id;
    flows[spec.name] = { catalogId: spec.id, id: live.id };
    // Catalog is the truth for graph structure: node ids must be the
    // live bot ids, and structural catalog changes (e.g. human entry/
    // exit nodes added to Chain) must reach a surviving flow. Canvas
    // positions from the live graph carry over by node id; hand edits
    // to structure on the server do not survive provision.
    let wantedGraph = remapGraph(live.graph ?? spec.graph, idMap);
    const catalogGraph = remapGraph(spec.graph, idMap);
    if (graphStructure(wantedGraph) !== graphStructure(catalogGraph)) {
      wantedGraph = catalogGraphWithPositions(spec.graph, wantedGraph, idMap);
    }
    if (JSON.stringify(live.graph) !== JSON.stringify(wantedGraph)) {
      const patched = await api(`/api/flows/${live.id}`, {
        method: 'PATCH',
        token,
        body: { graph: wantedGraph },
      });
      if (patched.status !== 200) {
        throw new Error(`patch flow ${spec.name} failed: ${patched.status} ${JSON.stringify(patched.body)}`);
      }
      fixes.push(`patched flow graph for ${spec.name}`);
    }
  }

  // ---- rooms ------------------------------------------------------
  const rooms = {};
  const claimedRoomIds = new Set();
  for (const spec of catalog.rooms) {
    const cached = state.rooms?.[spec.key];
    if (cached?.id && liveRoomById.has(cached.id)) claimedRoomIds.add(cached.id);
  }
  // Membership from the bot list: bot.rooms names its rooms.
  const memberRoomIdsByBot = new Map(
    liveBots.map((b) => [b.id, new Set((b.rooms ?? []).map((r) => r.id))]),
  );
  for (const spec of catalog.rooms) {
    const cached = state.rooms?.[spec.key];
    let live = cached?.id ? liveRoomById.get(cached.id) : undefined;
    if (!live) {
      if (cached?.id) {
        fixes.push(`room ${spec.key}: cached room ${cached.id} is not on the server (stale cache)`);
      }
      const matches = liveRooms.filter((r) => !claimedRoomIds.has(r.id) && r.name === spec.name);
      if (matches.length === 1) {
        live = matches[0];
        claimedRoomIds.add(live.id);
        fixes.push(`adopted existing room ${spec.key} (${live.id})`);
      } else {
        const created = await api('/api/rooms', {
          method: 'POST',
          token,
          body: {
            name: spec.name,
            visibility: spec.visibility,
            autoActPolicy: spec.flowId ? 'mention' : spec.autoActPolicy,
          },
        });
        if (created.status !== 201) {
          throw new Error(`create room ${spec.key} failed: ${created.status} ${JSON.stringify(created.body)}`);
        }
        live = created.body.room;
        claimedRoomIds.add(live.id);
        fixes.push(`created room ${spec.key} (${live.id})`);
      }
      if (cached?.id && cached.id !== live.id) idMap[cached.id] = live.id;
    }
    idMap[spec.id] = live.id;
    rooms[spec.key] = { catalogId: spec.id, id: live.id, name: spec.name };

    for (const memberCatalogId of spec.members) {
      const botId = idMap[memberCatalogId];
      if (!botId) throw new Error(`room ${spec.key} member ${memberCatalogId} was not created`);
      if (memberRoomIdsByBot.get(botId)?.has(live.id)) continue;
      const invited = await api(`/api/rooms/${live.id}/bots`, {
        method: 'POST',
        token,
        body: { botId },
      });
      if (invited.status !== 200 && invited.status !== 201) {
        throw new Error(
          `invite ${memberCatalogId} to ${spec.key} failed: ${invited.status} ${JSON.stringify(invited.body)}`,
        );
      }
      fixes.push(`invited ${memberCatalogId} into ${spec.key}`);
    }

    // Flow assignment is reconciled (it breaks when flows/bots are
    // recreated), and visibility follows the catalog; policy on an
    // existing room is the owner's setting and is left alone. Room
    // export is Exportao's job (a room member), not a room setting.
    const wantedFlowId = spec.flowId ? idMap[spec.flowId] : null;
    const patch = {};
    if (spec.visibility && live.visibility !== spec.visibility) {
      patch.visibility = spec.visibility;
    }
    if ((live.flowId ?? null) !== wantedFlowId) {
      patch.flowId = wantedFlowId;
      if (wantedFlowId) patch.autoActPolicy = 'mention';
    }
    if (Object.keys(patch).length) {
      const patched = await api(`/api/rooms/${live.id}`, {
        method: 'PATCH',
        token,
        body: patch,
      });
      if (patched.status !== 200) {
        throw new Error(`patch room ${spec.key} failed: ${patched.status} ${JSON.stringify(patched.body)}`);
      }
      fixes.push(`patched room ${spec.key} (${Object.keys(patch).join(', ')})`);
    }
  }

  mkdirSync(path.dirname(statePath), { recursive: true });
  writeFileSync(
    statePath,
    JSON.stringify(
      {
        url: base,
        username,
        bots,
        rooms,
        flows,
        readerId: bots.meetingReader?.id ?? null,
      },
      null,
      2,
    ) + '\n',
  );
  if (fixes.length) {
    for (const fix of fixes) console.log(`provision: ${fix}`);
  } else {
    console.log('provision: desk already matches the server; nothing to fix');
  }
  console.log(
    `provisioned ${catalog.bots.length} bots, ${catalog.rooms.length} rooms, ${catalog.flows.length} flows`,
  );
  console.log(`wrote ${statePath}`);
} catch (err) {
  const message = err instanceof Error ? err.message : String(err);
  console.error(`provision failed: ${message}`);
  process.exit(1);
}
