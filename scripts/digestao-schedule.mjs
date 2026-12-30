// Digestao nightly trigger. No server cron: start-desk launches this
// alongside the bots and it lives/dies with the desk. Each evening at
// DIGESTAO_TIME (local HH:MM, set by start-desk) it logs in as the desk
// user and posts one @Digestao message in Robotao; Digestao (mention
// bot) does the summarizing. DIGESTAO=0 in start-desk disables it.
// No catch-up: if the desk starts after the time, the first digest is
// tomorrow evening; @Digestao manually any time for today so far.
import { pathToFileURL } from "node:url";

export function parseDigestTime(raw) {
  const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(String(raw ?? "").trim());
  if (!m) return null;
  return { hour: Number(m[1]), minute: Number(m[2]) };
}

/** Next local occurrence of HH:MM strictly after `now`. */
export function nextDigestRun(now, time) {
  const next = new Date(now);
  next.setHours(time.hour, time.minute, 0, 0);
  if (next.getTime() <= now.getTime()) next.setDate(next.getDate() + 1);
  return next;
}

function requiredEnv(name) {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(
      `digestao-schedule config missing required env: ${name} (set in the launch script or .env; no defaults)`,
    );
  }
  return value;
}
const base = () => requiredEnv("CHATAO_URL").replace(/\/$/, "");

async function api(pathname, { token, method = "GET", body } = {}) {
  const res = await fetch(`${base()}${pathname}`, {
    method,
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  const json = text ? JSON.parse(text) : {};
  if (!res.ok) throw new Error(`${method} ${pathname} -> ${res.status}`);
  return json;
}

export async function postDigestMention() {
  const username = requiredEnv("CHATAO_USERNAME");
  const password = requiredEnv("CHATAO_PASSWORD");
  const { sessionToken } = await api("/api/auth/login", {
    method: "POST",
    body: { username, password },
  });
  const { rooms } = await api("/api/rooms", { token: sessionToken });
  const room = rooms.find((r) => r.name === "Robotao");
  if (!room) throw new Error("Robotao room not found");
  const { bots } = await api("/api/bots", { token: sessionToken });
  const bot = bots.find((b) => b.name === "Digestao");
  if (!bot) throw new Error("Digestao bot not found");
  await api(`/api/rooms/${encodeURIComponent(room.id)}/messages`, {
    token: sessionToken,
    method: "POST",
    body: {
      text: "@Digestao 今天的日报",
      mentions: [{ id: bot.id, kind: "bot", displayName: "Digestao" }],
    },
  });
}

async function main() {
  requiredEnv("CHATAO_URL");
  requiredEnv("CHATAO_USERNAME");
  requiredEnv("CHATAO_PASSWORD");
  const time = parseDigestTime(requiredEnv("DIGESTAO_TIME"));
  if (!time) {
    console.error("[digestao-schedule] bad DIGESTAO_TIME, want HH:MM");
    process.exit(1);
  }
  for (;;) {
    const next = nextDigestRun(new Date(), time);
    console.log(`[digestao-schedule] next digest ${next.toLocaleString()}`);
    await new Promise((resolve) =>
      setTimeout(resolve, Math.min(next.getTime() - Date.now(), 2 ** 31 - 1)),
    );
    if (Date.now() < next.getTime() - 1000) continue; // timer cap, re-arm
    try {
      await postDigestMention();
      console.log("[digestao-schedule] posted @Digestao in Robotao");
    } catch (err) {
      console.error(`[digestao-schedule] failed: ${err.message}`);
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
