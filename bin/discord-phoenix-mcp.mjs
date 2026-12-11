#!/usr/bin/env node
/**
 * discord-phoenix-mcp — Universal local Discord MCP Server, Shared Hub & Turnkey Installer.
 *
 * Zero external dependencies (Node.js 18+).
 *
 * Usage:
 *   discord-phoenix-mcp              Run stdio MCP server (auto-starts shared local hub on 127.0.0.1:47622)
 *   discord-phoenix-mcp --hub        Run standalone local hub (Sunbird /poll+/reply + Streamable HTTP /mcp)
 *   discord-phoenix-mcp --install    Install Sunbird plugin + register MCP server in all detected AI clients
 *   discord-phoenix-mcp --uninstall  Remove Sunbird plugin + unregister from all detected AI clients
 *   discord-phoenix-mcp --status     Check local hub and Discord plugin bridge status
 *   discord-phoenix-mcp --help       Show help
 *
 * Security:
 *   - Loopback only (127.0.0.1); rejects non-loopback Host and cross-origin browser Origin headers.
 *   - Stores zero Discord tokens; all API calls run inside your local Discord client plugin.
 */

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const SERVER_NAME = "discord";
const PACKAGE_NAME = "discord-phoenix-mcp";
const SERVER_VERSION = "1.0.0";
const HUB_HOST = "127.0.0.1";
const HUB_PORT = Number(process.env.DISCORD_MCP_PORT || 47622);
const POLL_HOLD_MS = 25_000;
const QUERY_TIMEOUT_MS = 40_000;
const CONNECTED_TTL_MS = 35_000;
const MAX_BODY_BYTES = 2 * 1024 * 1024;
const PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];
const PLUGIN_FILENAME = "sunbird-discord-mcp.js";
const LEGACY_PLUGIN_FILENAME = "sunbird-a1pa-bridge.js";
const INSTALL_DIR = path.join(os.homedir(), ".discord-phoenix-mcp");
const NOTES_DIR = path.join(os.homedir(), "Documents", "discord-notes");

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const TOOLS = [
  {
    name: "discord_status",
    description:
      "Check whether the local Discord plugin bridge (Sunbird on Discord Phoenix, or Vencord on Electron Discord) is currently connected and ready.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "discord_me",
    description:
      "Show the currently logged-in Discord account and the server + channel/DM currently open in the Discord client.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "discord_guilds",
    description: "List all Discord servers (guilds) the user belongs to, with guild_id and name.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "discord_dms",
    description:
      "List recent Discord direct messages and group DMs sorted by most recent activity, with channel_id and recipient names/IDs.",
    inputSchema: {
      type: "object",
      properties: {
        limit: {
          type: "integer",
          minimum: 1,
          maximum: 150,
          description: "Maximum number of DMs to return (default 50, max 150).",
        },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "discord_channels",
    description:
      "List text channels and threads in a Discord server, including channel_id, name, and topic.",
    inputSchema: {
      type: "object",
      properties: {
        guild_id: {
          type: "string",
          description: "Discord server ID (from discord_guilds or discord_me).",
        },
      },
      required: ["guild_id"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "discord_members",
    description:
      "Find Discord friends, cached users, or members of a specific server by display name, username, or user ID. Also returns dm_channel_id when a DM exists.",
    inputSchema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "Optional name, username, or user ID substring filter.",
        },
        guild_id: {
          type: "string",
          description: "Optional server ID to search members inside that server instead of friends/cached users.",
        },
        limit: {
          type: "integer",
          minimum: 1,
          maximum: 100,
          description: "Maximum number of users to return (default 50, max 100).",
        },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "discord_read",
    description:
      "Read messages from any Discord channel or DM (up to 100 per call), with optional pagination cursors (before, after, around).",
    inputSchema: {
      type: "object",
      properties: {
        channel_id: {
          type: "string",
          description: "Channel or DM ID to read messages from.",
        },
        limit: {
          type: "integer",
          minimum: 1,
          maximum: 100,
          description: "Number of messages to fetch (1 to 100, default 50).",
        },
        before: {
          type: "string",
          description: "Message ID cursor to paginate older messages.",
        },
        after: {
          type: "string",
          description: "Message ID cursor to paginate newer messages.",
        },
        around: {
          type: "string",
          description: "Message ID to read surrounding context around.",
        },
      },
      required: ["channel_id"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "discord_search_guild",
    description:
      "Run full-text message search across an entire Discord server (or filtered to one channel, author, or attachment type).",
    inputSchema: {
      type: "object",
      properties: {
        guild_id: {
          type: "string",
          description: "Discord server ID to search in.",
        },
        query: {
          type: "string",
          description: "Full-text search query.",
        },
        channel_id: {
          type: "string",
          description: "Optional channel ID filter inside the server.",
        },
        author_id: {
          type: "string",
          description: "Optional author user ID filter.",
        },
        has: {
          type: "string",
          enum: ["link", "embed", "file", "image", "video", "sound"],
          description: "Optional Discord attachment/content filter.",
        },
        offset: {
          type: "integer",
          minimum: 0,
          description: "Pagination offset (multiples of 25).",
        },
      },
      required: ["guild_id"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "discord_search_channel",
    description:
      "Run full-text message search inside a single Discord channel or DM.",
    inputSchema: {
      type: "object",
      properties: {
        channel_id: {
          type: "string",
          description: "Channel or DM ID to search in.",
        },
        query: {
          type: "string",
          description: "Full-text search query.",
        },
        author_id: {
          type: "string",
          description: "Optional author user ID filter.",
        },
        has: {
          type: "string",
          enum: ["link", "embed", "file", "image", "video", "sound"],
          description: "Optional Discord attachment/content filter.",
        },
        offset: {
          type: "integer",
          minimum: 0,
          description: "Pagination offset (multiples of 25).",
        },
      },
      required: ["channel_id"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "discord_send",
    description:
      "Send a Markdown message to any Discord channel or DM as the user (automatically splits long messages and supports replying to a specific message ID).",
    inputSchema: {
      type: "object",
      properties: {
        channel_id: {
          type: "string",
          description: "Destination channel or DM ID.",
        },
        content: {
          type: "string",
          description: "Markdown text to send.",
        },
        reply_to: {
          type: "string",
          description: "Optional message ID to reply to.",
        },
      },
      required: ["channel_id", "content"],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
  },
  {
    name: "discord_notes",
    description:
      "List or read saved local Discord summary notes from ~/Documents/discord-notes/notes/.",
    inputSchema: {
      type: "object",
      properties: {
        note_name: {
          type: "string",
          description: "Optional filename (with or without .md) to read. Omit to list all saved notes.",
        },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
];

// ---------------------------------------------------------------------------
// Local notes helper
// ---------------------------------------------------------------------------
function handleLocalNotes(noteName) {
  const dir = path.join(NOTES_DIR, "notes");
  if (!fs.existsSync(dir)) {
    return { ok: true, text: "No local Discord notes folder found yet (" + dir + ")." };
  }
  const clean = String(noteName || "").trim();
  if (!clean) {
    const files = fs
      .readdirSync(dir)
      .filter((f) => f.endsWith(".md"))
      .map((f) => {
        const st = fs.statSync(path.join(dir, f));
        return { name: f, mtime: st.mtimeMs, size: st.size };
      })
      .sort((a, b) => b.mtime - a.mtime);
    if (files.length === 0) return { ok: true, text: "No saved Discord notes found." };
    const lines = files.map(
      (f) =>
        `- ${f.name} (${Math.max(1, Math.round(f.size / 1024))} KB, updated ${new Date(f.mtime).toISOString().slice(0, 16).replace("T", " ")})`
    );
    return { ok: true, text: `Saved Discord notes (${files.length}):\n` + lines.join("\n") };
  }
  const base = path.basename(clean).endsWith(".md") ? path.basename(clean) : path.basename(clean) + ".md";
  const target = path.join(dir, base);
  if (!fs.existsSync(target)) {
    return { ok: false, error: `Note not found: ${base}` };
  }
  return { ok: true, text: `# ${base}\n\n${fs.readFileSync(target, "utf8")}` };
}

// ---------------------------------------------------------------------------
// Tool -> Bridge payload mapping
// ---------------------------------------------------------------------------
function toolToPayload(toolName, args = {}) {
  const a = args && typeof args === "object" ? args : {};
  switch (toolName) {
    case "discord_me":
      return { action: "me" };
    case "discord_guilds":
      return { action: "guilds" };
    case "discord_dms":
      return { action: "dms", limit: a.limit };
    case "discord_channels":
      return { action: "channels", guildId: a.guild_id };
    case "discord_members":
      return { action: "members", query: a.query, guildId: a.guild_id, limit: a.limit };
    case "discord_read":
      return {
        action: "read",
        channelId: a.channel_id,
        limit: a.limit,
        before: a.before,
        after: a.after,
        around: a.around,
      };
    case "discord_search_guild":
      return {
        action: "search_guild",
        guildId: a.guild_id,
        query: a.query,
        channelId: a.channel_id,
        authorId: a.author_id,
        has: a.has,
        offset: a.offset,
      };
    case "discord_search_channel":
      return {
        action: "search_channel",
        channelId: a.channel_id,
        query: a.query,
        authorId: a.author_id,
        has: a.has,
        offset: a.offset,
      };
    case "discord_send":
      return {
        action: "send",
        channelId: a.channel_id,
        content: a.content,
        replyTo: a.reply_to,
      };
    default:
      return null;
  }
}

// ---------------------------------------------------------------------------
// Vencord fallback (~/Documents/discord-notes/bridge.json)
// ---------------------------------------------------------------------------
async function queryVencordFallback(payload) {
  const infoPath = path.join(NOTES_DIR, "bridge.json");
  if (!fs.existsSync(infoPath)) return null;
  let info;
  try {
    info = JSON.parse(fs.readFileSync(infoPath, "utf8"));
  } catch {
    return null;
  }
  if (!info || typeof info.url !== "string" || !info.url.startsWith("http://127.0.0.1:")) {
    return null;
  }
  try {
    const res = await fetch(info.url.replace(/\/$/, "") + "/query", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(info.secret ? { "X-Bridge-Secret": String(info.secret) } : {}),
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(QUERY_TIMEOUT_MS),
    });
    if (!res.ok) return null;
    const data = await res.json();
    return { ok: Boolean(data.ok), text: data.text || "", error: data.error || "" };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Shared Local Hub (127.0.0.1:47622)
// ---------------------------------------------------------------------------
function startHub() {
  let lastSunbirdPollAt = 0;
  const waiters = [];
  const queued = [];
  const inflight = new Map();

  function isSunbirdConnected() {
    return waiters.length > 0 || (lastSunbirdPollAt > 0 && Date.now() - lastSunbirdPollAt < CONNECTED_TTL_MS);
  }

  function flushQueue() {
    while (waiters.length > 0 && queued.length > 0) {
      const w = waiters.shift();
      clearTimeout(w.timer);
      const job = queued.shift();
      inflight.set(job.id, { resolve: job.resolve, timer: job.timer });
      try {
        const body = JSON.stringify({ id: job.id, payload: job.payload });
        w.res.writeHead(200, {
          "Content-Type": "application/json; charset=utf-8",
          "Content-Length": Buffer.byteLength(body),
          "Cache-Control": "no-store",
        });
        w.res.end(body);
      } catch {
        inflight.delete(job.id);
        queued.unshift(job);
      }
    }
  }

  function dispatchToSunbird(payload) {
    return new Promise((resolve) => {
      if (!isSunbirdConnected()) {
        resolve(null);
        return;
      }
      const id = crypto.randomUUID();
      const timer = setTimeout(() => {
        const idx = queued.findIndex((q) => q.id === id);
        if (idx >= 0) queued.splice(idx, 1);
        inflight.delete(id);
        resolve({ ok: false, error: "Discord plugin bridge timed out after 40s." });
      }, QUERY_TIMEOUT_MS);
      queued.push({ id, payload, resolve, timer });
      flushQueue();
    });
  }

  async function executeTool(name, args) {
    if (name === "discord_status") {
      const sunbird = isSunbirdConnected();
      const age = lastSunbirdPollAt ? Math.round((Date.now() - lastSunbirdPollAt) / 1000) : null;
      let vencord = false;
      if (!sunbird) {
        const probe = await queryVencordFallback({ action: "me" });
        vencord = Boolean(probe && probe.ok);
      }
      const lines = [
        `Discord MCP Hub: running on http://${HUB_HOST}:${HUB_PORT}`,
        `Sunbird (Discord Phoenix): ${sunbird ? `connected (waiters=${waiters.length}, last seen ${age}s ago)` : "not connected"}`,
        `Vencord (Electron Discord): ${vencord ? "connected" : "not detected"}`,
        `Ready: ${sunbird || vencord ? "yes" : "no — open Discord Phoenix via Sunbird with " + PLUGIN_FILENAME + " installed"}`,
      ];
      return { ok: true, text: lines.join("\n") };
    }

    if (name === "discord_notes") {
      return handleLocalNotes(args && args.note_name);
    }

    const payload = toolToPayload(name, args);
    if (!payload) return { ok: false, error: `Unknown Discord tool: ${name}` };

    const sunbirdRes = await dispatchToSunbird(payload);
    if (sunbirdRes !== null) return sunbirdRes;

    const vencordRes = await queryVencordFallback(payload);
    if (vencordRes !== null) return vencordRes;

    return {
      ok: false,
      error:
        `No active Discord plugin bridge is connected to the local MCP hub (127.0.0.1:${HUB_PORT}). ` +
        `Make sure Discord Phoenix is running via Sunbird with ${PLUGIN_FILENAME} enabled (or run: npx -y github:AlpaGit/discord-phoenix-mcp --install).`,
    };
  }

  async function handleJsonRpcMessage(msg) {
    if (!msg || typeof msg !== "object" || msg.jsonrpc !== "2.0") {
      return {
        jsonrpc: "2.0",
        id: msg && msg.id !== undefined ? msg.id : null,
        error: { code: -32600, message: "Invalid JSON-RPC request." },
      };
    }
    const { id, method, params } = msg;
    const isNotification = id === undefined;

    if (method === "notifications/initialized" || method === "notifications/cancelled") {
      return null;
    }
    if (method === "ping") {
      return isNotification ? null : { jsonrpc: "2.0", id, result: {} };
    }
    if (method === "initialize") {
      const requested =
        params && typeof params.protocolVersion === "string" ? params.protocolVersion : PROTOCOL_VERSIONS[0];
      const version = PROTOCOL_VERSIONS.includes(requested) ? requested : PROTOCOL_VERSIONS[0];
      return {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: version,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: PACKAGE_NAME, version: SERVER_VERSION },
          instructions:
            "Local Discord MCP server connected to the user's running Discord client via Sunbird (Phoenix) or Vencord. Start with discord_me, discord_guilds, discord_dms, or discord_members to discover IDs, then use discord_read, discord_search_guild, discord_search_channel, or discord_send.",
        },
      };
    }
    if (method === "tools/list") {
      return { jsonrpc: "2.0", id, result: { tools: TOOLS } };
    }
    if (method === "tools/call") {
      const toolName = params && typeof params.name === "string" ? params.name : "";
      const toolArgs = (params && params.arguments) || {};
      const out = await executeTool(toolName, toolArgs);
      return {
        jsonrpc: "2.0",
        id,
        result: {
          content: [{ type: "text", text: out.ok ? out.text || "" : out.error || "Unknown error." }],
          isError: !out.ok,
        },
      };
    }
    if (isNotification) return null;
    return { jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${method}` } };
  }

  function isAllowedHostAndOrigin(req) {
    const host = String(req.headers.host || "").toLowerCase();
    const okHost =
      !host ||
      host === `127.0.0.1:${HUB_PORT}` ||
      host === `localhost:${HUB_PORT}` ||
      host === `[::1]:${HUB_PORT}`;
    if (!okHost) return false;
    const origin = req.headers.origin;
    if (origin) {
      const o = String(origin).toLowerCase();
      if (!o.startsWith("http://127.0.0.1") && !o.startsWith("http://localhost")) return false;
    }
    return true;
  }

  function readBody(req) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      let total = 0;
      req.on("data", (chunk) => {
        total += chunk.length;
        if (total > MAX_BODY_BYTES) {
          reject(new Error("Body too large"));
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });
      req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
      req.on("error", reject);
    });
  }

  function sendJson(res, status, obj) {
    const body = JSON.stringify(obj);
    res.writeHead(status, {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Length": Buffer.byteLength(body),
      "Cache-Control": "no-store",
    });
    res.end(body);
  }

  const server = http.createServer(async (req, res) => {
    try {
      if (!isAllowedHostAndOrigin(req)) {
        sendJson(res, 403, { error: "Forbidden host or origin." });
        return;
      }

      const urlPath = (req.url || "/").split("?")[0];

      if (req.method === "GET" && urlPath === "/health") {
        sendJson(res, 200, {
          ok: true,
          server: PACKAGE_NAME,
          version: SERVER_VERSION,
          sunbirdConnected: isSunbirdConnected(),
          waiters: waiters.length,
          lastPollAgeSec: lastSunbirdPollAt ? Math.round((Date.now() - lastSunbirdPollAt) / 1000) : null,
        });
        return;
      }

      if (req.method === "GET" && urlPath === "/.well-known/mcp.json") {
        sendJson(res, 200, {
          name: PACKAGE_NAME,
          version: SERVER_VERSION,
          endpoint: `http://${HUB_HOST}:${HUB_PORT}/mcp`,
          transport: "streamable-http",
          tools: TOOLS.map((t) => ({ name: t.name, description: t.description })),
        });
        return;
      }

      if (req.method === "GET" && urlPath === "/poll") {
        lastSunbirdPollAt = Date.now();
        const timer = setTimeout(() => {
          const idx = waiters.findIndex((w) => w.res === res);
          if (idx >= 0) waiters.splice(idx, 1);
          try {
            res.writeHead(204, { "Cache-Control": "no-store" });
            res.end();
          } catch {
            // ignore closed socket
          }
        }, POLL_HOLD_MS);

        const waiter = { res, timer };
        waiters.push(waiter);
        req.on("close", () => {
          const idx = waiters.indexOf(waiter);
          if (idx >= 0) {
            clearTimeout(waiter.timer);
            waiters.splice(idx, 1);
          }
        });
        flushQueue();
        return;
      }

      if (req.method === "POST" && urlPath === "/reply") {
        lastSunbirdPollAt = Date.now();
        const raw = await readBody(req);
        const body = JSON.parse(raw || "{}");
        const entry = body && body.id ? inflight.get(String(body.id)) : null;
        if (entry) {
          clearTimeout(entry.timer);
          inflight.delete(String(body.id));
          entry.resolve({
            ok: Boolean(body.ok),
            text: typeof body.text === "string" ? body.text : "",
            error: typeof body.error === "string" ? body.error : "",
          });
        }
        sendJson(res, 200, { ok: true });
        return;
      }

      if (req.method === "POST" && urlPath === "/tool") {
        const raw = await readBody(req);
        const body = JSON.parse(raw || "{}");
        const out = await executeTool(String(body.name || ""), body.arguments || {});
        sendJson(res, 200, out);
        return;
      }

      if (req.method === "POST" && urlPath === "/mcp") {
        const raw = await readBody(req);
        let parsed;
        try {
          parsed = JSON.parse(raw);
        } catch {
          sendJson(res, 400, {
            jsonrpc: "2.0",
            id: null,
            error: { code: -32700, message: "Parse error" },
          });
          return;
        }
        if (Array.isArray(parsed)) {
          const replies = (await Promise.all(parsed.map(handleJsonRpcMessage))).filter(Boolean);
          if (replies.length === 0) {
            res.writeHead(202);
            res.end();
          } else {
            sendJson(res, 200, replies);
          }
          return;
        }
        const reply = await handleJsonRpcMessage(parsed);
        if (!reply) {
          res.writeHead(202);
          res.end();
        } else {
          sendJson(res, 200, reply);
        }
        return;
      }

      sendJson(res, 404, { error: "Not found" });
    } catch (err) {
      sendJson(res, 500, { error: (err && err.message) || String(err) });
    }
  });

  server.on("error", (err) => {
    if (err && err.code === "EADDRINUSE") process.exit(0);
    process.stderr.write(`[${PACKAGE_NAME}-hub] error: ${err.message}\n`);
    process.exit(1);
  });

  server.listen(HUB_PORT, HUB_HOST);
}

// ---------------------------------------------------------------------------
// Stdio MCP Proxy (auto-starts shared local hub on 127.0.0.1:47622)
// ---------------------------------------------------------------------------
async function fetchHubHealth() {
  try {
    const res = await fetch(`http://${HUB_HOST}:${HUB_PORT}/health`, {
      signal: AbortSignal.timeout(700),
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

async function ensureHubRunning() {
  if (await fetchHubHealth()) return true;
  const child = spawn(process.execPath, [__filename, "--hub"], {
    detached: true,
    stdio: "ignore",
    windowsHide: true,
    env: { ...process.env, DISCORD_MCP_PORT: String(HUB_PORT) },
  });
  child.unref();

  for (let i = 0; i < 20; i++) {
    await new Promise((r) => setTimeout(r, 150));
    if (await fetchHubHealth()) return true;
  }
  return false;
}

async function callHubTool(name, args) {
  const ready = await ensureHubRunning();
  if (!ready) {
    return {
      ok: false,
      error: `Could not reach or start local Discord MCP hub on 127.0.0.1:${HUB_PORT}.`,
    };
  }
  try {
    const res = await fetch(`http://${HUB_HOST}:${HUB_PORT}/tool`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, arguments: args || {} }),
      signal: AbortSignal.timeout(QUERY_TIMEOUT_MS + 5_000),
    });
    return await res.json();
  } catch (err) {
    return { ok: false, error: `Discord MCP hub error: ${(err && err.message) || String(err)}` };
  }
}

function startStdio() {
  ensureHubRunning().catch(() => {});

  let buffer = "";
  process.stdin.setEncoding("utf8");

  function writeReply(obj) {
    if (!obj) return;
    process.stdout.write(JSON.stringify(obj) + "\n");
  }

  async function processMessage(msg) {
    if (!msg || typeof msg !== "object" || msg.jsonrpc !== "2.0") {
      writeReply({
        jsonrpc: "2.0",
        id: msg && msg.id !== undefined ? msg.id : null,
        error: { code: -32600, message: "Invalid JSON-RPC request." },
      });
      return;
    }

    const { id, method, params } = msg;
    const isNotification = id === undefined;

    if (method === "notifications/initialized" || method === "notifications/cancelled") return;
    if (method === "ping") {
      if (!isNotification) writeReply({ jsonrpc: "2.0", id, result: {} });
      return;
    }
    if (method === "initialize") {
      const requested =
        params && typeof params.protocolVersion === "string" ? params.protocolVersion : PROTOCOL_VERSIONS[0];
      const version = PROTOCOL_VERSIONS.includes(requested) ? requested : PROTOCOL_VERSIONS[0];
      writeReply({
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: version,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: PACKAGE_NAME, version: SERVER_VERSION },
          instructions:
            "Local Discord MCP server connected to the user's running Discord client via Sunbird (Phoenix) or Vencord. Start with discord_me, discord_guilds, discord_dms, or discord_members to discover IDs, then use discord_read, discord_search_guild, discord_search_channel, or discord_send.",
        },
      });
      return;
    }
    if (method === "tools/list") {
      writeReply({ jsonrpc: "2.0", id, result: { tools: TOOLS } });
      return;
    }
    if (method === "tools/call") {
      const toolName = params && typeof params.name === "string" ? params.name : "";
      const toolArgs = (params && params.arguments) || {};
      const out = await callHubTool(toolName, toolArgs);
      writeReply({
        jsonrpc: "2.0",
        id,
        result: {
          content: [{ type: "text", text: out.ok ? out.text || "" : out.error || "Unknown error." }],
          isError: !out.ok,
        },
      });
      return;
    }

    if (!isNotification) {
      writeReply({
        jsonrpc: "2.0",
        id,
        error: { code: -32601, message: `Method not found: ${method}` },
      });
    }
  }

  process.stdin.on("data", (chunk) => {
    buffer += chunk;
    let newlineIdx;
    while ((newlineIdx = buffer.indexOf("\n")) !== -1) {
      const line = buffer.slice(0, newlineIdx).trim();
      buffer = buffer.slice(newlineIdx + 1);
      if (!line) continue;
      try {
        const parsed = JSON.parse(line);
        if (Array.isArray(parsed)) {
          for (const item of parsed) processMessage(item);
        } else {
          processMessage(parsed);
        }
      } catch {
        writeReply({
          jsonrpc: "2.0",
          id: null,
          error: { code: -32700, message: "Parse error" },
        });
      }
    }
  });

  process.stdin.on("end", () => process.exit(0));
}

// ---------------------------------------------------------------------------
// Turnkey Installer / Uninstaller / Status CLI
// ---------------------------------------------------------------------------
function toForwardSlashes(p) {
  return p.replace(/\\/g, "/");
}

function resolveBundledPluginPath() {
  const candidates = [
    path.join(__dirname, "..", "plugin", PLUGIN_FILENAME),
    path.join(__dirname, PLUGIN_FILENAME),
    path.join(INSTALL_DIR, PLUGIN_FILENAME),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

function getSunbirdPluginDirs() {
  const home = os.homedir();
  const dirs = [];
  if (process.platform === "win32") {
    const local = process.env.LOCALAPPDATA || path.join(home, "AppData", "Local");
    dirs.push(
      path.join(local, "Discord", "phoenix", "sunbird", "plugins"),
      path.join(local, "DiscordCanary", "phoenix", "sunbird", "plugins"),
      path.join(local, "DiscordPTB", "phoenix", "sunbird", "plugins"),
      path.join(local, "DiscordDevelopment", "phoenix", "sunbird", "plugins"),
      path.join(local, "DiscordPhoenix", "sunbird", "plugins")
    );
  } else if (process.platform === "darwin") {
    const appSupport = path.join(home, "Library", "Application Support");
    dirs.push(
      path.join(appSupport, "Discord", "phoenix", "sunbird", "plugins"),
      path.join(appSupport, "DiscordCanary", "phoenix", "sunbird", "plugins"),
      path.join(appSupport, "DiscordPTB", "phoenix", "sunbird", "plugins"),
      path.join(appSupport, "DiscordPhoenix", "sunbird", "plugins")
    );
  } else {
    const cfg = process.env.XDG_CONFIG_HOME || path.join(home, ".config");
    dirs.push(
      path.join(cfg, "discord", "phoenix", "sunbird", "plugins"),
      path.join(cfg, "discordcanary", "phoenix", "sunbird", "plugins"),
      path.join(cfg, "discordptb", "phoenix", "sunbird", "plugins"),
      path.join(cfg, "DiscordPhoenix", "sunbird", "plugins")
    );
  }
  return dirs;
}

function getMcpClientTargets() {
  const home = os.homedir();
  const appData =
    process.platform === "win32"
      ? process.env.APPDATA || path.join(home, "AppData", "Roaming")
      : process.platform === "darwin"
        ? path.join(home, "Library", "Application Support")
        : process.env.XDG_CONFIG_HOME || path.join(home, ".config");

  return [
    {
      name: "Antigravity (AGY)",
      kind: "json",
      key: "mcpServers",
      file: path.join(home, ".gemini", "config", "mcp_config.json"),
      extra: { disabled: false },
    },
    {
      name: "Gemini CLI",
      kind: "json",
      key: "mcpServers",
      file: path.join(home, ".gemini", "settings.json"),
    },
    {
      name: "Claude Code",
      kind: "json",
      key: "mcpServers",
      file: path.join(home, ".claude.json"),
      extra: { type: "stdio" },
    },
    {
      name: "Claude Desktop",
      kind: "json",
      key: "mcpServers",
      file: path.join(appData, "Claude", "claude_desktop_config.json"),
    },
    {
      name: "Cursor",
      kind: "json",
      key: "mcpServers",
      file: path.join(home, ".cursor", "mcp.json"),
    },
    {
      name: "VS Code",
      kind: "json",
      key: "servers",
      file: path.join(appData, "Code", "User", "mcp.json"),
      extra: { type: "stdio" },
    },
    {
      name: "Codex",
      kind: "toml",
      file: path.join(home, ".codex", "config.toml"),
    },
  ];
}

function writeFileAtomic(filePath, content) {
  const tmp = filePath + "." + process.pid + ".tmp";
  fs.writeFileSync(tmp, content, "utf8");
  fs.renameSync(tmp, filePath);
}

function updateJsonClient(target, serverScript, remove) {
  if (!fs.existsSync(target.file)) return "skipped (not installed)";
  let raw = fs.readFileSync(target.file, "utf8");
  // Strip UTF-8 BOM if present
  if (raw.charCodeAt(0) === 0xfeff) raw = raw.slice(1);
  let data;
  try {
    data = raw.trim() ? JSON.parse(raw) : {};
  } catch (err) {
    return `skipped (invalid JSON: ${err.message})`;
  }
  if (!data || typeof data !== "object") return "skipped (unexpected JSON root)";

  if (remove) {
    if (data[target.key] && data[target.key][SERVER_NAME]) {
      delete data[target.key][SERVER_NAME];
      writeFileAtomic(target.file, JSON.stringify(data, null, 2) + "\n");
      return "removed";
    }
    return "not present";
  }

  if (!data[target.key] || typeof data[target.key] !== "object") {
    data[target.key] = {};
  }
  data[target.key][SERVER_NAME] = {
    ...(target.extra || {}),
    command: "node",
    args: [toForwardSlashes(serverScript)],
  };
  writeFileAtomic(target.file, JSON.stringify(data, null, 2) + "\n");
  return "configured";
}

function updateCodexToml(filePath, serverScript, remove) {
  if (!fs.existsSync(filePath)) return "skipped (not installed)";
  const raw = fs.readFileSync(filePath, "utf8");
  const lines = raw.split(/\r?\n/);
  const out = [];
  let skipping = false;
  let found = false;

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (trimmed.startsWith("[")) {
      if (trimmed === `[mcp_servers.${SERVER_NAME}]` || trimmed.startsWith(`[mcp_servers.${SERVER_NAME}.`)) {
        skipping = true;
        found = true;
        continue;
      } else {
        skipping = false;
      }
    }
    if (!skipping) out.push(lines[i]);
  }

  while (out.length > 0 && out[out.length - 1].trim() === "") out.pop();

  if (remove) {
    if (!found) return "not present";
    writeFileAtomic(filePath, out.join("\n") + "\n");
    return "removed";
  }

  const escapedPath = toForwardSlashes(serverScript).replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  out.push("");
  out.push(`[mcp_servers.${SERVER_NAME}]`);
  out.push(`command = "node"`);
  out.push(`args = ["${escapedPath}"]`);
  writeFileAtomic(filePath, out.join("\n") + "\n");
  return found ? "updated" : "configured";
}

async function runInstall() {
  console.log(`\nInstalling ${PACKAGE_NAME} v${SERVER_VERSION}...\n`);

  // 1. Copy runtime script + plugin into permanent local directory (~/.discord-phoenix-mcp)
  fs.mkdirSync(INSTALL_DIR, { recursive: true });
  const installedScript = path.join(INSTALL_DIR, "discord-phoenix-mcp.mjs");
  if (path.resolve(__filename) !== path.resolve(installedScript)) {
    fs.copyFileSync(__filename, installedScript);
  }
  const bundledPlugin = resolveBundledPluginPath();
  const installedPluginCopy = path.join(INSTALL_DIR, PLUGIN_FILENAME);
  if (bundledPlugin && path.resolve(bundledPlugin) !== path.resolve(installedPluginCopy)) {
    fs.copyFileSync(bundledPlugin, installedPluginCopy);
  }
  console.log(`[runtime] ${installedScript}`);

  // 2. Install Sunbird plugin into every detected Sunbird home
  console.log("\n[Sunbird plugin]");
  let installedPluginCount = 0;
  if (!bundledPlugin) {
    console.log(`  ! Could not locate ${PLUGIN_FILENAME} next to this script.`);
  } else {
    for (const pluginDir of getSunbirdPluginDirs()) {
      const sunbirdHome = path.dirname(pluginDir);
      if (!fs.existsSync(sunbirdHome)) continue;
      fs.mkdirSync(pluginDir, { recursive: true });
      const dest = path.join(pluginDir, PLUGIN_FILENAME);
      fs.copyFileSync(bundledPlugin, dest);
      // Remove legacy bridge file if present to avoid duplicate port polling
      const legacy = path.join(pluginDir, LEGACY_PLUGIN_FILENAME);
      if (fs.existsSync(legacy)) {
        fs.unlinkSync(legacy);
      }
      console.log(`  + Installed -> ${dest}`);
      installedPluginCount++;
    }
    if (installedPluginCount === 0) {
      console.log("  ! No Sunbird folder detected yet.");
      console.log(`    Once Sunbird is installed, copy ${installedPluginCopy} into your Sunbird plugins/ folder,`);
      console.log("    or re-run this --install command.");
    }
  }

  // 3. Register MCP server across all detected AI clients
  console.log("\n[MCP clients]");
  for (const target of getMcpClientTargets()) {
    const status =
      target.kind === "toml"
        ? updateCodexToml(target.file, installedScript, false)
        : updateJsonClient(target, installedScript, false);
    const icon = status === "configured" || status === "updated" ? "+" : "-";
    console.log(`  ${icon} ${target.name.padEnd(18)} : ${status}`);
  }

  // 4. Start shared local hub so Sunbird can connect immediately
  const hubOk = await ensureHubRunning();
  console.log(`\n[Hub] http://${HUB_HOST}:${HUB_PORT}/mcp -> ${hubOk ? "running" : "could not start"}`);
  console.log("\nDone! Restart Discord (via Sunbird) if it was already open, and reload your AI clients.");
}

async function runUninstall() {
  console.log(`\nUninstalling ${PACKAGE_NAME}...\n`);

  console.log("[Sunbird plugin]");
  for (const pluginDir of getSunbirdPluginDirs()) {
    const dest = path.join(pluginDir, PLUGIN_FILENAME);
    if (fs.existsSync(dest)) {
      fs.unlinkSync(dest);
      console.log(`  - Removed ${dest}`);
    }
  }

  console.log("\n[MCP clients]");
  for (const target of getMcpClientTargets()) {
    const status =
      target.kind === "toml"
        ? updateCodexToml(target.file, "", true)
        : updateJsonClient(target, "", true);
    console.log(`  - ${target.name.padEnd(18)} : ${status}`);
  }

  if (fs.existsSync(INSTALL_DIR)) {
    fs.rmSync(INSTALL_DIR, { recursive: true, force: true });
    console.log(`\n[runtime] Removed ${INSTALL_DIR}`);
  }
  console.log("\nUninstall complete.");
}

async function runStatus() {
  const health = await fetchHubHealth();
  if (!health) {
    console.log(`Hub: NOT running on http://${HUB_HOST}:${HUB_PORT}`);
    console.log("Tip: run `discord-phoenix-mcp --hub` or invoke any MCP client to auto-start it.");
    process.exit(1);
  }
  console.log(`Hub: running (${health.server} v${health.version}) on http://${HUB_HOST}:${HUB_PORT}`);
  console.log(`Streamable HTTP MCP: http://${HUB_HOST}:${HUB_PORT}/mcp`);
  console.log(`Discovery manifest:  http://${HUB_HOST}:${HUB_PORT}/.well-known/mcp.json`);
  console.log(
    `Sunbird connected:   ${health.sunbirdConnected ? `YES (waiters=${health.waiters}, last seen ${health.lastPollAgeSec}s ago)` : "NO — open Discord via Sunbird"}`
  );
}

function showHelp() {
  console.log(`${PACKAGE_NAME} v${SERVER_VERSION}

Local zero-dependency MCP server giving any AI agent live access to your Discord
client (Discord Phoenix via Sunbird, or Electron Discord via Vencord).

Usage:
  npx -y github:AlpaGit/discord-phoenix-mcp --install     Install Sunbird plugin & configure all AI clients
  npx -y github:AlpaGit/discord-phoenix-mcp               Start stdio MCP server (auto-starts shared hub)
  npx -y github:AlpaGit/discord-phoenix-mcp --hub         Start standalone shared hub (127.0.0.1:${HUB_PORT})
  npx -y github:AlpaGit/discord-phoenix-mcp --status      Check hub & Discord bridge connection
  npx -y github:AlpaGit/discord-phoenix-mcp --uninstall   Remove plugin & unregister from all AI clients

Environment:
  DISCORD_MCP_PORT   Override hub loopback port (default: 47622)
`);
}

// ---------------------------------------------------------------------------
// Entrypoint
// ---------------------------------------------------------------------------
const args = process.argv.slice(2);
if (args.includes("--help") || args.includes("-h")) {
  showHelp();
} else if (args.includes("--install")) {
  await runInstall();
} else if (args.includes("--uninstall")) {
  await runUninstall();
} else if (args.includes("--status")) {
  await runStatus();
} else if (args.includes("--hub")) {
  startHub();
} else {
  startStdio();
}
