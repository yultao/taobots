// Launch list is catalog-derived: runtime from each bot frontmatter,
// room from catalog room membership (Exportao sits in several rooms
// and joins its memberships, so it gets no single room id), slug
// from the catalog id. Env: STATE (desk-state.json), DESK (repo root).
// Output: TSV kind, token, roomId, slug, key, name, model per bot.
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
for (const name of ["STATE", "DESK"]) {
  if (!process.env[name]?.trim()) {
    console.error(
      `launch-list: config missing required env: ${name} (set by start-desk; no defaults)`,
    );
    process.exit(1);
  }
}
const state = JSON.parse(readFileSync(process.env.STATE, "utf8"));
const desk = process.env.DESK;
const field = (front, name) =>
  front.match(new RegExp("^" + name + ":\\s*(.+)$", "m"))?.[1]?.trim().replace(/^"|"$/g, "");
const bots = [];
for (const file of readdirSync(path.join(desk, "catalog/bots"))) {
  if (!file.endsWith(".md")) continue;
  const raw = readFileSync(path.join(desk, "catalog/bots", file), "utf8");
  const front = raw.match(/^---\n([\s\S]*?)\n---/)?.[1];
  if (!front) { console.error("missing frontmatter in " + file); process.exit(1); }
  const bot = {
    key: field(front, "key"),
    id: field(front, "id"),
    order: Number(field(front, "order") || 0),
    runtime: field(front, "runtime"),
    model: field(front, "model") || "",
  };
  if (!bot.key || !bot.id || !bot.runtime) {
    console.error("catalog bot " + file + " needs key, id, and runtime");
    process.exit(1);
  }
  bots.push(bot);
}
const roomKeysByBotId = new Map();
const rooms = readdirSync(path.join(desk, "catalog/rooms"))
  .filter((f) => f.endsWith(".json"))
  .map((f) => JSON.parse(readFileSync(path.join(desk, "catalog/rooms", f), "utf8")))
  .sort((a, b) => a.order - b.order);
for (const room of rooms) {
  for (const memberId of room.members) {
    roomKeysByBotId.set(memberId, [...(roomKeysByBotId.get(memberId) ?? []), room.key]);
  }
}
const kinds = ["openai", "agentao", "claude", "curatao", "watcher", "exportao", "photao"];
const unknown = bots.filter((b) => !kinds.includes(b.runtime));
if (unknown.length) {
  console.error("unknown runtime for " + unknown.map((b) => b.key).join(", "));
  process.exit(1);
}
const slugs = new Set();
for (const kind of kinds) {
  const group = bots.filter((b) => b.runtime === kind).sort((a, b) => a.order - b.order);
  for (const bot of group) {
    const entry = state.bots[bot.key];
    const roomKeys = roomKeysByBotId.get(bot.id) ?? [];
    const roomId = kind === "exportao" ? "-" : state.rooms[roomKeys[0]]?.id;
    if (!entry?.token || !roomId || (kind === "exportao" ? roomKeys.length === 0 : roomKeys.length !== 1)) {
      console.error("missing state or single catalog room for " + bot.key);
      process.exit(1);
    }
    let slug = bot.id.replace(/^bot_seed_/, "");
    if (slug === "minutes_translator") slug = "minutes-translator";
    if (slugs.has(slug)) { console.error("duplicate bot slug " + slug); process.exit(1); }
    slugs.add(slug);
    if (!entry.name) {
      console.error("missing provisioned name for " + bot.key);
      process.exit(1);
    }
    const name = entry.name;
    process.stdout.write([kind, entry.token, roomId, slug, bot.key, name, bot.model].join("\t") + "\n");
  }
}
