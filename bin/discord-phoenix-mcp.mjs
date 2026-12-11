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
const SERVER_VERSION = "1.2.0";
const HUB_HOST = "127.0.0.1";
const HUB_PORT = Number(process.env.DISCORD_MCP_PORT || 47622);
const POLL_HOLD_MS = 25_000;
const QUERY_TIMEOUT_MS = 45_000;
const CONNECTED_TTL_MS = 35_000;
const MAX_BODY_BYTES = 20 * 1024 * 1024;
const MAX_IMAGE_DATA_URI_BYTES = 12 * 1024 * 1024;
const MAX_ATTACHMENT_BYTES = 100 * 1024 * 1024;
const PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];
const PLUGIN_FILENAME = "sunbird-discord-mcp.js";
const LEGACY_PLUGIN_FILENAME = "sunbird-a1pa-bridge.js";
const INSTALL_DIR = path.join(os.homedir(), ".discord-phoenix-mcp");
const NOTES_DIR = path.join(os.homedir(), "Documents", "discord-notes");

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const RO = { readOnlyHint: true, idempotentHint: true, openWorldHint: false };
const RW = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true };
const DEL = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true };

const TOOLS = [
  // --- Discovery & Status ---
  {
    name: "discord_status",
    description:
      "Check whether the local Discord plugin bridge (Sunbird on Discord Phoenix, or Vencord on Electron Discord) is currently connected and ready.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: RO,
  },
  {
    name: "discord_me",
    description:
      "Show the currently logged-in Discord account, avatar URL, and the server + channel/DM currently open in the Discord client.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: RO,
  },
  {
    name: "discord_guilds",
    description: "List all Discord servers (guilds) the user belongs to, with guild_id and name.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: RO,
  },
  {
    name: "discord_dms",
    description:
      "List recent Discord direct messages and group DMs sorted by most recent activity, with channel_id and recipient names/IDs.",
    inputSchema: {
      type: "object",
      properties: {
        limit: { type: "integer", minimum: 1, maximum: 150, description: "Max DMs to return (default 50)." },
      },
      additionalProperties: false,
    },
    annotations: RO,
  },
  {
    name: "discord_channels",
    description: "List channels and threads in a Discord server, including channel_id, name, and topic.",
    inputSchema: {
      type: "object",
      properties: {
        guild_id: { type: "string", description: "Discord server ID." },
        include_voice: { type: "boolean", description: "Also include voice, stage, and category channels (default false)." },
      },
      required: ["guild_id"],
      additionalProperties: false,
    },
    annotations: RO,
  },
  {
    name: "discord_members",
    description:
      "Find Discord friends, cached users, or members of a specific server by display name, username, or user ID. Also returns dm_channel_id when a DM exists.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Optional name, username, or user ID substring filter." },
        guild_id: { type: "string", description: "Optional server ID to search members inside that server." },
        limit: { type: "integer", minimum: 1, maximum: 100, description: "Max users to return (default 50)." },
      },
      additionalProperties: false,
    },
    annotations: RO,
  },

  // --- Reading, Searching & Details ---
  {
    name: "discord_read",
    description:
      "Read messages from any Discord channel or DM (up to 100 per call), with optional pagination cursors (before, after, around).",
    inputSchema: {
      type: "object",
      properties: {
        channel_id: { type: "string", description: "Channel or DM ID to read messages from." },
        limit: { type: "integer", minimum: 1, maximum: 100, description: "Number of messages to fetch (default 50)." },
        before: { type: "string", description: "Message ID cursor for older messages." },
        after: { type: "string", description: "Message ID cursor for newer messages." },
        around: { type: "string", description: "Message ID to read surrounding context." },
      },
      required: ["channel_id"],
      additionalProperties: false,
    },
    annotations: RO,
  },
  {
    name: "discord_search_guild",
    description:
      "Run full-text message search across an entire Discord server (optionally filtered by channel, author, or attachment type).",
    inputSchema: {
      type: "object",
      properties: {
        guild_id: { type: "string", description: "Discord server ID to search in." },
        query: { type: "string", description: "Full-text search query." },
        channel_id: { type: "string", description: "Optional channel ID filter." },
        author_id: { type: "string", description: "Optional author user ID filter." },
        has: { type: "string", enum: ["link", "embed", "file", "image", "video", "sound"], description: "Optional content filter." },
        offset: { type: "integer", minimum: 0, description: "Pagination offset (multiples of 25)." },
      },
      required: ["guild_id"],
      additionalProperties: false,
    },
    annotations: RO,
  },
  {
    name: "discord_search_channel",
    description: "Run full-text message search inside a single Discord channel or DM.",
    inputSchema: {
      type: "object",
      properties: {
        channel_id: { type: "string", description: "Channel or DM ID to search in." },
        query: { type: "string", description: "Full-text search query." },
        author_id: { type: "string", description: "Optional author user ID filter." },
        has: { type: "string", enum: ["link", "embed", "file", "image", "video", "sound"], description: "Optional content filter." },
        offset: { type: "integer", minimum: 0, description: "Pagination offset (multiples of 25)." },
      },
      required: ["channel_id"],
      additionalProperties: false,
    },
    annotations: RO,
  },
  {
    name: "discord_pins",
    description: "List all pinned messages in a Discord channel or DM.",
    inputSchema: {
      type: "object",
      properties: {
        channel_id: { type: "string", description: "Channel or DM ID." },
      },
      required: ["channel_id"],
      additionalProperties: false,
    },
    annotations: RO,
  },
  {
    name: "discord_user_profile",
    description:
      "Fetch the detailed profile of any Discord user (bio, pronouns, avatar URL, mutual servers, connected accounts, and optional server nick/roles).",
    inputSchema: {
      type: "object",
      properties: {
        user_id: { type: "string", description: "Target Discord user ID." },
        guild_id: { type: "string", description: "Optional server ID to also fetch their server nickname and roles." },
      },
      required: ["user_id"],
      additionalProperties: false,
    },
    annotations: RO,
  },
  {
    name: "discord_guild_info",
    description:
      "Fetch detailed info about a Discord server: description, approximate member/online counts, boost tier, icon URL, and full list of roles (with role_id and color).",
    inputSchema: {
      type: "object",
      properties: {
        guild_id: { type: "string", description: "Discord server ID." },
      },
      required: ["guild_id"],
      additionalProperties: false,
    },
    annotations: RO,
  },

  // --- Messaging, Media, Reactions, Pins, Polls, Threads ---
  {
    name: "discord_send",
    description:
      "Send a Markdown message (and/or stickers) to any Discord channel or DM. Automatically splits long messages (>1900 chars) and supports replying to a message ID.",
    inputSchema: {
      type: "object",
      properties: {
        channel_id: { type: "string", description: "Destination channel or DM ID." },
        content: { type: "string", description: "Markdown text to send (can include custom emojis like <:name:id>)." },
        reply_to: { type: "string", description: "Optional message ID to reply to." },
        sticker_ids: {
          type: "array",
          items: { type: "string" },
          maxItems: 3,
          description: "Optional sticker IDs to attach (from discord_stickers).",
        },
        suppress_embeds: { type: "boolean", description: "If true, suppresses link embeds on the sent message." },
      },
      required: ["channel_id"],
      additionalProperties: false,
    },
    annotations: RW,
  },
  {
    name: "discord_send_file",
    description:
      "Send one or more local files or remote image/media URLs (images, GIFs, videos, audio, PDFs, archives) to any Discord channel or DM, with an optional caption, spoiler flag, alt-text description, and reply_to.",
    inputSchema: {
      type: "object",
      properties: {
        channel_id: { type: "string", description: "Destination channel or DM ID." },
        file_path: {
          type: "string",
          description: "Path to a local file (or http(s):// URL) to upload. For multiple files, use the `files` array instead.",
        },
        filename: { type: "string", description: "Optional override filename for single file_path." },
        description: { type: "string", description: "Optional alt-text description for single file_path." },
        spoiler: { type: "boolean", description: "Mark single file_path as a spoiler (prefixes SPOILER_)." },
        files: {
          type: "array",
          maxItems: 10,
          description: "Upload multiple files in a single message (alternative to file_path).",
          items: {
            type: "object",
            properties: {
              path: { type: "string", description: "Local file path or http(s):// URL." },
              filename: { type: "string", description: "Optional filename override." },
              description: { type: "string", description: "Optional alt-text description." },
              spoiler: { type: "boolean", description: "Mark this attachment as a spoiler." },
            },
            required: ["path"],
            additionalProperties: false,
          },
        },
        content: { type: "string", description: "Optional Markdown caption sent along with the file(s)." },
        reply_to: { type: "string", description: "Optional message ID to reply to." },
      },
      required: ["channel_id"],
      additionalProperties: false,
    },
    annotations: RW,
  },
  {
    name: "discord_edit_message",
    description: "Edit the content of one of your existing Discord messages.",
    inputSchema: {
      type: "object",
      properties: {
        channel_id: { type: "string", description: "Channel or DM ID." },
        message_id: { type: "string", description: "ID of the message to edit." },
        content: { type: "string", description: "New Markdown content." },
      },
      required: ["channel_id", "message_id", "content"],
      additionalProperties: false,
    },
    annotations: RW,
  },
  {
    name: "discord_delete_message",
    description: "Delete a message in a Discord channel or DM (your own message, or any message if you have Manage Messages permission).",
    inputSchema: {
      type: "object",
      properties: {
        channel_id: { type: "string", description: "Channel or DM ID." },
        message_id: { type: "string", description: "ID of the message to delete." },
      },
      required: ["channel_id", "message_id"],
      additionalProperties: false,
    },
    annotations: DEL,
  },
  {
    name: "discord_react",
    description:
      "Add, remove, or list reactions on a Discord message. Accepts Unicode emojis (e.g. '🔥', '👍') or custom emojis ('name:id' or '<:name:id>' from discord_emojis). Supports super-reactions (burst).",
    inputSchema: {
      type: "object",
      properties: {
        channel_id: { type: "string", description: "Channel or DM ID." },
        message_id: { type: "string", description: "Target message ID." },
        emoji: { type: "string", description: "Unicode emoji (e.g. '🔥') or custom emoji ('name:id' or '<:name:id>')." },
        mode: {
          type: "string",
          enum: ["add", "remove", "list"],
          description: "Action: 'add' (default), 'remove' your reaction, or 'list' users who reacted.",
        },
        burst: { type: "boolean", description: "Use a Nitro super-reaction (default false)." },
      },
      required: ["channel_id", "message_id", "emoji"],
      additionalProperties: false,
    },
    annotations: RW,
  },
  {
    name: "discord_pin_message",
    description: "Pin or unpin a message in a Discord channel or DM.",
    inputSchema: {
      type: "object",
      properties: {
        channel_id: { type: "string", description: "Channel or DM ID." },
        message_id: { type: "string", description: "Message ID to pin or unpin." },
        unpin: { type: "boolean", description: "Set true to unpin instead of pin (default false)." },
      },
      required: ["channel_id", "message_id"],
      additionalProperties: false,
    },
    annotations: RW,
  },
  {
    name: "discord_send_poll",
    description: "Create a native interactive Discord poll in any channel or DM.",
    inputSchema: {
      type: "object",
      properties: {
        channel_id: { type: "string", description: "Destination channel or DM ID." },
        question: { type: "string", description: "Poll question text." },
        answers: {
          type: "array",
          minItems: 2,
          maxItems: 10,
          description: "List of 2 to 10 answer choices (strings or objects { text, emoji? }).",
          items: {
            oneOf: [
              { type: "string" },
              {
                type: "object",
                properties: {
                  text: { type: "string" },
                  emoji: { type: "string", description: "Optional Unicode emoji or 'name:id'." },
                },
                required: ["text"],
                additionalProperties: false,
              },
            ],
          },
        },
        duration_hours: { type: "integer", minimum: 1, maximum: 768, description: "Poll duration in hours (default 24, max 768)." },
        allow_multiselect: { type: "boolean", description: "Allow voters to pick multiple answers (default false)." },
        content: { type: "string", description: "Optional message text above the poll." },
      },
      required: ["channel_id", "question", "answers"],
      additionalProperties: false,
    },
    annotations: RW,
  },
  {
    name: "discord_create_thread",
    description: "Create a new thread in a channel (either attached to an existing message_id, or standalone / forum post).",
    inputSchema: {
      type: "object",
      properties: {
        channel_id: { type: "string", description: "Parent channel or forum ID." },
        name: { type: "string", description: "Thread title (max 100 chars)." },
        message_id: { type: "string", description: "Optional existing message ID to start the thread from." },
        initial_message: { type: "string", description: "Optional initial message text (for forum posts)." },
        is_private: { type: "boolean", description: "Create a private thread (default false, ignored if message_id is set)." },
        auto_archive_duration: {
          type: "integer",
          enum: [60, 1440, 4320, 10080],
          description: "Auto-archive minutes: 60 (1h), 1440 (24h, default), 4320 (3d), 10080 (7d).",
        },
      },
      required: ["channel_id", "name"],
      additionalProperties: false,
    },
    annotations: RW,
  },
  {
    name: "discord_open_dm",
    description: "Open or retrieve the DM channel_id with any Discord user by user_id (useful when the DM is not yet in recent DMs).",
    inputSchema: {
      type: "object",
      properties: {
        user_id: { type: "string", description: "Target user ID." },
      },
      required: ["user_id"],
      additionalProperties: false,
    },
    annotations: RW,
  },
  {
    name: "discord_typing",
    description: "Trigger the 'is typing...' indicator in a Discord channel or DM (~10 seconds).",
    inputSchema: {
      type: "object",
      properties: {
        channel_id: { type: "string", description: "Channel or DM ID." },
      },
      required: ["channel_id"],
      additionalProperties: false,
    },
    annotations: RW,
  },

  // --- Emojis & Stickers ---
  {
    name: "discord_emojis",
    description:
      "List available custom emojis across ALL your Discord servers (or one specific guild_id), with optional name search. Returns ready-to-use <:name:id> / <a:name:id> syntax and reaction codes.",
    inputSchema: {
      type: "object",
      properties: {
        guild_id: { type: "string", description: "Optional server ID to list emojis from one server." },
        query: { type: "string", description: "Optional substring filter on emoji name or server name." },
        limit: { type: "integer", minimum: 1, maximum: 300, description: "Max emojis to return (default 100)." },
        refresh: { type: "boolean", description: "When guild_id is set, fetch live from Discord API instead of local cache." },
      },
      additionalProperties: false,
    },
    annotations: RO,
  },
  {
    name: "discord_create_emoji",
    description:
      "Upload a new custom emoji (PNG, JPG, WEBP, or animated GIF; max 256 KB recommended by Discord) to a Discord server from a local file path or http(s):// image URL.",
    inputSchema: {
      type: "object",
      properties: {
        guild_id: { type: "string", description: "Target server ID (requires Create Expressions / Manage Emojis permission)." },
        name: { type: "string", description: "Emoji name (2-32 alphanumeric/underscore characters)." },
        image: { type: "string", description: "Local file path, http(s):// image URL, or data:image/... URI." },
        roles: { type: "array", items: { type: "string" }, description: "Optional role IDs allowed to use this emoji." },
      },
      required: ["guild_id", "name", "image"],
      additionalProperties: false,
    },
    annotations: RW,
  },
  {
    name: "discord_delete_emoji",
    description: "Delete a custom emoji from a Discord server.",
    inputSchema: {
      type: "object",
      properties: {
        guild_id: { type: "string", description: "Server ID." },
        emoji_id: { type: "string", description: "Emoji ID to delete." },
      },
      required: ["guild_id", "emoji_id"],
      additionalProperties: false,
    },
    annotations: DEL,
  },
  {
    name: "discord_stickers",
    description: "List available custom stickers across your Discord servers (or one guild_id), returning sticker_id values usable with discord_send.",
    inputSchema: {
      type: "object",
      properties: {
        guild_id: { type: "string", description: "Optional server ID filter." },
        query: { type: "string", description: "Optional substring filter on sticker name, tags, or server." },
        limit: { type: "integer", minimum: 1, maximum: 200, description: "Max stickers to return (default 80)." },
      },
      additionalProperties: false,
    },
    annotations: RO,
  },

  // --- Profile, Avatar, Banner, Nickname & Status ---
  {
    name: "discord_update_profile",
    description:
      "Update your Discord profile picture (avatar), banner, display name (global_name), bio, pronouns, accent color, or per-server nickname/avatar/banner/bio (when guild_id is provided). Accepts a local image path, an http(s):// image URL, or null to clear.",
    inputSchema: {
      type: "object",
      properties: {
        guild_id: { type: "string", description: "Optional server ID to edit your per-server profile instead of global profile." },
        avatar: {
          type: ["string", "null"],
          description: "Local image path (PNG/JPG/WEBP/GIF), http(s):// URL, data URI, or null to remove avatar.",
        },
        banner: {
          type: ["string", "null"],
          description: "Local image path (PNG/JPG/WEBP/GIF), http(s):// URL, data URI, or null to remove banner (Nitro).",
        },
        global_name: { type: ["string", "null"], description: "Global display name (ignored if guild_id is set)." },
        nickname: { type: ["string", "null"], description: "Server nickname (used when guild_id is set; null resets nickname)." },
        bio: { type: "string", description: "Profile bio text (max 190 chars)." },
        pronouns: { type: "string", description: "Global profile pronouns (max 40 chars)." },
        accent_color: { type: ["integer", "null"], description: "Global banner accent color as 24-bit integer (e.g. 0x5865F2 = 5793266)." },
      },
      additionalProperties: false,
    },
    annotations: RW,
  },
  {
    name: "discord_set_status",
    description: "Update your Discord online status (online, idle, dnd, invisible) and/or custom status text & emoji.",
    inputSchema: {
      type: "object",
      properties: {
        status: { type: "string", enum: ["online", "idle", "dnd", "invisible"], description: "Presence status." },
        text: { type: "string", description: "Custom status text." },
        emoji_name: { type: "string", description: "Optional Unicode emoji (e.g. '🚀') or custom emoji name." },
        emoji_id: { type: "string", description: "Optional custom emoji ID (when using a server emoji)." },
        expires_at: { type: "string", description: "Optional ISO-8601 expiration timestamp for the custom status." },
        clear_custom_status: { type: "boolean", description: "Set true to clear your custom status." },
      },
      additionalProperties: false,
    },
    annotations: RW,
  },

  // --- Server Admin & Notes ---
  {
    name: "discord_manage_role",
    description: "Add or remove a role from a member in a Discord server (requires Manage Roles permission).",
    inputSchema: {
      type: "object",
      properties: {
        guild_id: { type: "string", description: "Server ID." },
        user_id: { type: "string", description: "Target member user ID." },
        role_id: { type: "string", description: "Role ID (from discord_guild_info)." },
        remove: { type: "boolean", description: "Set true to remove the role instead of adding it (default false)." },
      },
      required: ["guild_id", "user_id", "role_id"],
      additionalProperties: false,
    },
    annotations: RW,
  },
  {
    name: "discord_create_invite",
    description: "Create a Discord invite link for a channel.",
    inputSchema: {
      type: "object",
      properties: {
        channel_id: { type: "string", description: "Channel ID to create the invite for." },
        max_age: { type: "integer", minimum: 0, maximum: 604800, description: "Expiry in seconds (0 = never, default 86400 = 24h)." },
        max_uses: { type: "integer", minimum: 0, maximum: 100, description: "Max uses (0 = unlimited, default 0)." },
        temporary: { type: "boolean", description: "Grant temporary membership (default false)." },
      },
      required: ["channel_id"],
      additionalProperties: false,
    },
    annotations: RW,
  },
  {
    name: "discord_create_channel",
    description: "Create a new channel (text, voice, forum, news, stage, or category) in a Discord server.",
    inputSchema: {
      type: "object",
      properties: {
        guild_id: { type: "string", description: "Server ID." },
        name: { type: "string", description: "New channel name." },
        kind: { type: "string", enum: ["text", "voice", "category", "news", "stage", "forum"], description: "Channel type (default text)." },
        topic: { type: "string", description: "Optional channel topic." },
        parent_id: { type: "string", description: "Optional category ID to place the channel under." },
        nsfw: { type: "boolean", description: "Mark channel as NSFW (default false)." },
      },
      required: ["guild_id", "name"],
      additionalProperties: false,
    },
    annotations: RW,
  },
  {
    name: "discord_notes",
    description: "List or read saved local Discord summary notes from ~/Documents/discord-notes/notes/.",
    inputSchema: {
      type: "object",
      properties: {
        note_name: { type: "string", description: "Optional filename (with or without .md) to read. Omit to list all notes." },
      },
      additionalProperties: false,
    },
    annotations: RO,
  },
];

// ---------------------------------------------------------------------------
// Media helpers (local files + URLs -> Buffer / Data URI)
// ---------------------------------------------------------------------------
function detectMime(buf, filename = "", fallback = "application/octet-stream") {
  if (buf && buf.length >= 12) {
    if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return "image/png";
    if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
    if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38) return "image/gif";
    if (
      buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46 &&
      buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50
    ) {
      return "image/webp";
    }
    if (buf[0] === 0x25 && buf[1] === 0x50 && buf[2] === 0x44 && buf[3] === 0x46) return "application/pdf";
  }
  const ext = path.extname(filename).toLowerCase();
  const map = {
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".gif": "image/gif",
    ".webp": "image/webp",
    ".svg": "image/svg+xml",
    ".mp4": "video/mp4",
    ".webm": "video/webm",
    ".mov": "video/quicktime",
    ".mp3": "audio/mpeg",
    ".ogg": "audio/ogg",
    ".wav": "audio/wav",
    ".pdf": "application/pdf",
    ".txt": "text/plain; charset=utf-8",
    ".md": "text/markdown; charset=utf-8",
    ".json": "application/json",
    ".zip": "application/zip",
  };
  return map[ext] || fallback;
}

async function loadMediaBuffer(source, maxBytes = MAX_ATTACHMENT_BYTES) {
  const s = String(source || "").trim();
  if (!s) throw new Error("Empty file path or URL.");

  if (/^https?:\/\//i.test(s)) {
    const res = await fetch(s, { signal: AbortSignal.timeout(30_000) });
    if (!res.ok) throw new Error(`Failed to download ${s} (HTTP ${res.status}).`);
    const ab = await res.arrayBuffer();
    const buf = Buffer.from(ab);
    if (buf.length > maxBytes) throw new Error(`Downloaded file exceeds limit (${buf.length} > ${maxBytes} bytes).`);
    const urlPath = new URL(s).pathname;
    const rawName = path.basename(urlPath) || "file";
    const headerMime = (res.headers.get("content-type") || "").split(";")[0].trim();
    const mime = detectMime(buf, rawName, headerMime || "application/octet-stream");
    const ext = mime.startsWith("image/") && !path.extname(rawName) ? "." + mime.split("/")[1].replace("jpeg", "jpg") : "";
    return { buffer: buf, filename: rawName + ext, mime };
  }

  const resolved = path.resolve(s.replace(/^~(?=[\\/]|$)/, os.homedir()));
  if (!fs.existsSync(resolved)) throw new Error(`Local file not found: ${resolved}`);
  const st = fs.statSync(resolved);
  if (!st.isFile()) throw new Error(`Not a regular file: ${resolved}`);
  if (st.size > maxBytes) throw new Error(`File exceeds limit (${st.size} > ${maxBytes} bytes): ${resolved}`);
  const buffer = fs.readFileSync(resolved);
  const filename = path.basename(resolved);
  const mime = detectMime(buffer, filename);
  return { buffer, filename, mime };
}

async function toImageDataUri(input) {
  if (input === null) return null;
  if (input === undefined) return undefined;
  const s = String(input).trim();
  if (!s) return null;
  if (s.startsWith("data:image/")) return s;
  const { buffer, mime } = await loadMediaBuffer(s, MAX_IMAGE_DATA_URI_BYTES);
  const imgMime = mime.startsWith("image/") ? mime : "image/png";
  return `data:${imgMime};base64,${buffer.toString("base64")}`;
}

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
  if (!fs.existsSync(target)) return { ok: false, error: `Note not found: ${base}` };
  return { ok: true, text: `# ${base}\n\n${fs.readFileSync(target, "utf8")}` };
}

// ---------------------------------------------------------------------------
// Tool -> Bridge payload mapping (async for media/file encoding)
// ---------------------------------------------------------------------------
async function toolToPayload(toolName, args = {}) {
  const a = args && typeof args === "object" ? args : {};
  switch (toolName) {
    case "discord_me":
      return { action: "me" };
    case "discord_guilds":
      return { action: "guilds" };
    case "discord_dms":
      return { action: "dms", limit: a.limit };
    case "discord_channels":
      return { action: "channels", guildId: a.guild_id, includeVoice: Boolean(a.include_voice) };
    case "discord_members":
      return { action: "members", query: a.query, guildId: a.guild_id, limit: a.limit };
    case "discord_read":
      return { action: "read", channelId: a.channel_id, limit: a.limit, before: a.before, after: a.after, around: a.around };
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
    case "discord_pins":
      return { action: "pins", channelId: a.channel_id };
    case "discord_user_profile":
      return { action: "user_profile", userId: a.user_id, guildId: a.guild_id };
    case "discord_guild_info":
      return { action: "guild_info", guildId: a.guild_id };
    case "discord_send":
      return {
        action: "send",
        channelId: a.channel_id,
        content: a.content,
        replyTo: a.reply_to,
        stickerIds: a.sticker_ids,
        suppressEmbeds: Boolean(a.suppress_embeds),
      };
    case "discord_edit_message":
      return { action: "edit_message", channelId: a.channel_id, messageId: a.message_id, content: a.content };
    case "discord_delete_message":
      return { action: "delete_message", channelId: a.channel_id, messageId: a.message_id };
    case "discord_react":
      return {
        action: "react",
        channelId: a.channel_id,
        messageId: a.message_id,
        emoji: a.emoji,
        mode: a.mode || "add",
        burst: Boolean(a.burst),
      };
    case "discord_pin_message":
      return { action: "pin_message", channelId: a.channel_id, messageId: a.message_id, unpin: Boolean(a.unpin) };
    case "discord_send_poll":
      return {
        action: "send_poll",
        channelId: a.channel_id,
        question: a.question,
        answers: a.answers,
        durationHours: a.duration_hours,
        allowMultiselect: Boolean(a.allow_multiselect),
        content: a.content,
      };
    case "discord_create_thread":
      return {
        action: "create_thread",
        channelId: a.channel_id,
        name: a.name,
        messageId: a.message_id,
        initialMessage: a.initial_message,
        isPrivate: Boolean(a.is_private),
        autoArchiveDuration: a.auto_archive_duration,
      };
    case "discord_open_dm":
      return { action: "open_dm", userId: a.user_id };
    case "discord_typing":
      return { action: "typing", channelId: a.channel_id };
    case "discord_emojis":
      return { action: "emojis", guildId: a.guild_id, query: a.query, limit: a.limit, refresh: Boolean(a.refresh) };
    case "discord_create_emoji": {
      const imageDataUri = await toImageDataUri(a.image);
      return { action: "create_emoji", guildId: a.guild_id, name: a.name, imageDataUri, roles: a.roles };
    }
    case "discord_delete_emoji":
      return { action: "delete_emoji", guildId: a.guild_id, emojiId: a.emoji_id };
    case "discord_stickers":
      return { action: "stickers", guildId: a.guild_id, query: a.query, limit: a.limit };
    case "discord_update_profile": {
      const p = { action: "update_profile", guildId: a.guild_id };
      if (a.avatar !== undefined) p.avatarDataUri = await toImageDataUri(a.avatar);
      if (a.banner !== undefined) p.bannerDataUri = await toImageDataUri(a.banner);
      if (a.global_name !== undefined) p.globalName = a.global_name;
      if (a.nickname !== undefined) p.nickname = a.nickname;
      if (a.bio !== undefined) p.bio = a.bio;
      if (a.pronouns !== undefined) p.pronouns = a.pronouns;
      if (a.accent_color !== undefined) p.accentColor = a.accent_color;
      return p;
    }
    case "discord_set_status":
      return {
        action: "set_status",
        status: a.status,
        text: a.text,
        emojiName: a.emoji_name,
        emojiId: a.emoji_id,
        expiresAt: a.expires_at,
        clearCustomStatus: Boolean(a.clear_custom_status),
      };
    case "discord_manage_role":
      return { action: "manage_role", guildId: a.guild_id, userId: a.user_id, roleId: a.role_id, remove: Boolean(a.remove) };
    case "discord_create_invite":
      return {
        action: "create_invite",
        channelId: a.channel_id,
        maxAge: a.max_age,
        maxUses: a.max_uses,
        temporary: Boolean(a.temporary),
      };
    case "discord_create_channel":
      return {
        action: "create_channel",
        guildId: a.guild_id,
        name: a.name,
        kind: a.kind,
        topic: a.topic,
        parentId: a.parent_id,
        nsfw: a.nsfw,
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
        resolve({ ok: false, error: "Discord plugin bridge timed out after 45s." });
      }, QUERY_TIMEOUT_MS);
      queued.push({ id, payload, resolve, timer });
      flushQueue();
    });
  }

  async function dispatchBridge(payload) {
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

  // Native 3-step Discord attachment upload (raw bytes uploaded directly from Node.js to Discord's signed URL)
  async function handleSendFiles(args) {
    const a = args && typeof args === "object" ? args : {};
    const channelId = String(a.channel_id || "").trim();
    if (!channelId) return { ok: false, error: "Missing channel_id." };

    const specs = [];
    if (Array.isArray(a.files) && a.files.length > 0) {
      for (const f of a.files.slice(0, 10)) {
        specs.push({ path: f.path, filename: f.filename, description: f.description, spoiler: Boolean(f.spoiler) });
      }
    } else if (a.file_path) {
      specs.push({ path: a.file_path, filename: a.filename, description: a.description, spoiler: Boolean(a.spoiler) });
    }
    if (specs.length === 0) return { ok: false, error: "Provide file_path or a non-empty files array." };

    // 1. Load file buffers in Node.js
    const loaded = [];
    for (let i = 0; i < specs.length; i++) {
      const item = await loadMediaBuffer(specs[i].path, MAX_ATTACHMENT_BYTES);
      let finalName = String(specs[i].filename || item.filename || `file_${i}`).replace(/[\\/]/g, "_");
      if (specs[i].spoiler && !finalName.startsWith("SPOILER_")) finalName = "SPOILER_" + finalName;
      loaded.push({
        id: String(i),
        filename: finalName,
        description: specs[i].description ? String(specs[i].description) : undefined,
        mime: item.mime,
        buffer: item.buffer,
      });
    }

    // 2. Ask Sunbird to request signed GCS upload URLs from Discord
    const reqUrls = await dispatchBridge({
      action: "request_upload_urls",
      channelId,
      files: loaded.map((f) => ({ id: f.id, filename: f.filename, file_size: f.buffer.length })),
    });
    if (!reqUrls.ok) return reqUrls;

    let parsed;
    try {
      parsed = JSON.parse(reqUrls.text || "{}");
    } catch {
      return { ok: false, error: "Unexpected response from Discord /attachments endpoint." };
    }
    const slots = Array.isArray(parsed.attachments) ? parsed.attachments : [];
    if (slots.length !== loaded.length) {
      return { ok: false, error: `Discord returned ${slots.length} upload slots for ${loaded.length} files.` };
    }

    // 3. Upload raw bytes directly to Discord's pre-signed upload URLs
    const attachments = [];
    for (let i = 0; i < loaded.length; i++) {
      const file = loaded[i];
      const slot = slots.find((s) => String(s.id) === file.id) || slots[i];
      if (!slot || !slot.upload_url || !slot.upload_filename) {
        return { ok: false, error: `Missing upload_url for ${file.filename}.` };
      }
      const putRes = await fetch(slot.upload_url, {
        method: "PUT",
        headers: {
          "Content-Type": file.mime,
          "Content-Length": String(file.buffer.length),
        },
        body: file.buffer,
        signal: AbortSignal.timeout(60_000),
      });
      if (!putRes.ok) {
        const errText = await putRes.text().catch(() => "");
        return { ok: false, error: `Upload failed for ${file.filename} (HTTP ${putRes.status}): ${errText.slice(0, 200)}` };
      }
      const att = {
        id: file.id,
        filename: file.filename,
        uploaded_filename: slot.upload_filename,
      };
      if (file.description) att.description = file.description;
      attachments.push(att);
    }

    // 4. Send the message referencing uploaded_filename(s)
    return await dispatchBridge({
      action: "send",
      channelId,
      content: a.content || "",
      replyTo: a.reply_to || "",
      attachments,
    });
  }

  async function executeTool(name, args) {
    try {
      if (name === "discord_status") {
        const sunbird = isSunbirdConnected();
        const age = lastSunbirdPollAt ? Math.round((Date.now() - lastSunbirdPollAt) / 1000) : null;
        let vencord = false;
        if (!sunbird) {
          const probe = await queryVencordFallback({ action: "me" });
          vencord = Boolean(probe && probe.ok);
        }
        const lines = [
          `Discord MCP Hub: running (${PACKAGE_NAME} v${SERVER_VERSION}) on http://${HUB_HOST}:${HUB_PORT}`,
          `Sunbird (Discord Phoenix): ${sunbird ? `connected (waiters=${waiters.length}, last seen ${age}s ago)` : "not connected"}`,
          `Vencord (Electron Discord): ${vencord ? "connected" : "not detected"}`,
          `Tools available: ${TOOLS.length}`,
          `Ready: ${sunbird || vencord ? "yes" : "no — open Discord Phoenix via Sunbird with " + PLUGIN_FILENAME + " installed"}`,
        ];
        return { ok: true, text: lines.join("\n") };
      }

      if (name === "discord_notes") {
        return handleLocalNotes(args && args.note_name);
      }

      if (name === "discord_send_file") {
        return await handleSendFiles(args);
      }

      const payload = await toolToPayload(name, args);
      if (!payload) return { ok: false, error: `Unknown Discord tool: ${name}` };

      return await dispatchBridge(payload);
    } catch (err) {
      return { ok: false, error: (err && err.message) || String(err) };
    }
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

    if (method === "notifications/initialized" || method === "notifications/cancelled") return null;
    if (method === "ping") return isNotification ? null : { jsonrpc: "2.0", id, result: {} };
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
            "Full-featured local Discord MCP server connected to the user's running Discord client via Sunbird (Phoenix) or Vencord. Supports reading/searching messages, sending messages/files/polls/threads, managing reactions/pins/emojis/stickers/roles/invites, and updating profile picture, banner, bio, nickname, and status.",
        },
      };
    }
    if (method === "tools/list") return { jsonrpc: "2.0", id, result: { tools: TOOLS } };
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
          tools: TOOLS.length,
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

      if (req.method === "POST" && urlPath === "/shutdown") {
        sendJson(res, 200, { ok: true });
        setTimeout(() => process.exit(0), 50);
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
// Stdio MCP Proxy (auto-starts/upgrades shared local hub on 127.0.0.1:47622)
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
  const health = await fetchHubHealth();
  if (health) {
    // Auto-upgrade an older running hub version cleanly
    if (health.version === SERVER_VERSION) return true;
    await fetch(`http://${HUB_HOST}:${HUB_PORT}/shutdown`, { method: "POST" }).catch(() => {});
    await new Promise((r) => setTimeout(r, 250));
  }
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
      signal: AbortSignal.timeout(QUERY_TIMEOUT_MS + 30_000),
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
            "Full-featured local Discord MCP server connected to the user's running Discord client via Sunbird (Phoenix) or Vencord. Supports reading/searching messages, sending messages/files/polls/threads, managing reactions/pins/emojis/stickers/roles/invites, and updating profile picture, banner, bio, nickname, and status.",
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
    { name: "Gemini CLI", kind: "json", key: "mcpServers", file: path.join(home, ".gemini", "settings.json") },
    { name: "Claude Code", kind: "json", key: "mcpServers", file: path.join(home, ".claude.json"), extra: { type: "stdio" } },
    { name: "Claude Desktop", kind: "json", key: "mcpServers", file: path.join(appData, "Claude", "claude_desktop_config.json") },
    { name: "Cursor", kind: "json", key: "mcpServers", file: path.join(home, ".cursor", "mcp.json") },
    { name: "VS Code", kind: "json", key: "servers", file: path.join(appData, "Code", "User", "mcp.json"), extra: { type: "stdio" } },
    { name: "Codex", kind: "toml", file: path.join(home, ".codex", "config.toml") },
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

  if (!data[target.key] || typeof data[target.key] !== "object") data[target.key] = {};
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
  console.log(`\nInstalling ${PACKAGE_NAME} v${SERVER_VERSION} (${TOOLS.length} tools)...\n`);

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
      const legacy = path.join(pluginDir, LEGACY_PLUGIN_FILENAME);
      if (fs.existsSync(legacy)) fs.unlinkSync(legacy);
      console.log(`  + Installed -> ${dest}`);
      installedPluginCount++;
    }
    if (installedPluginCount === 0) {
      console.log("  ! No Sunbird folder detected yet.");
      console.log(`    Once Sunbird is installed, copy ${installedPluginCopy} into your Sunbird plugins/ folder,`);
      console.log("    or re-run this --install command.");
    }
  }

  console.log("\n[MCP clients]");
  for (const target of getMcpClientTargets()) {
    const status =
      target.kind === "toml"
        ? updateCodexToml(target.file, installedScript, false)
        : updateJsonClient(target, installedScript, false);
    const icon = status === "configured" || status === "updated" ? "+" : "-";
    console.log(`  ${icon} ${target.name.padEnd(18)} : ${status}`);
  }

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

  await fetch(`http://${HUB_HOST}:${HUB_PORT}/shutdown`, { method: "POST" }).catch(() => {});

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
  console.log(`Hub: running (${health.server} v${health.version}, ${health.tools || TOOLS.length} tools) on http://${HUB_HOST}:${HUB_PORT}`);
  console.log(`Streamable HTTP MCP: http://${HUB_HOST}:${HUB_PORT}/mcp`);
  console.log(`Discovery manifest:  http://${HUB_HOST}:${HUB_PORT}/.well-known/mcp.json`);
  console.log(
    `Sunbird connected:   ${health.sunbirdConnected ? `YES (waiters=${health.waiters}, last seen ${health.lastPollAgeSec}s ago)` : "NO — open Discord via Sunbird"}`
  );
}

function showHelp() {
  console.log(`${PACKAGE_NAME} v${SERVER_VERSION} (${TOOLS.length} tools)

Local zero-dependency MCP server giving any AI agent full live access to your Discord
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
