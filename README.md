# discord-phoenix-mcp

A **zero-dependency, local MCP server** (32 tools) that gives any AI agent (**Claude Code, Claude Desktop, Codex, Antigravity, Gemini CLI, Cursor, VS Code**, or any Streamable HTTP MCP client) full live control over your Discord account through **Discord Phoenix + [Sunbird](https://github.com/sunbird-tools/sunbird)** — **with zero Discord tokens stored anywhere**.

## Highlights

- **1-command turnkey install**: installs the Sunbird plugin and auto-registers the `discord` MCP server across all detected AI clients on Windows, macOS, and Linux.
- **Full Discord capabilities (32 tools)**: read & search any server/DM, send messages & **upload images/videos/files**, edit/delete/pin messages, **add/remove/list reactions**, create **native polls & threads**, list/search/upload/delete **custom emojis & stickers**, **change your avatar (profile picture), banner, bio, nickname, and online/custom status**, inspect profiles/roles, manage roles, and create channels/invites.
- **Multi-client concurrent**: shared local loopback hub (`127.0.0.1:47622`), so Claude Code, Codex, Antigravity, Cursor, VS Code, etc. all talk to Discord simultaneously without port conflicts.
- **Zero credentials stored & read-only toggle**: runs directly inside your local Discord client plugin with a single `Allow write actions` switch in Sunbird settings.
- **Dual transport**: standard **stdio MCP** + **Streamable HTTP MCP** (`http://127.0.0.1:47622/mcp` and `http://127.0.0.1:47622/.well-known/mcp.json`).

---

## Quick Start (1 command)

### Prerequisites
- [Node.js 18+](https://nodejs.org/)
- **Discord Phoenix** launched with **[Sunbird](https://github.com/sunbird-tools/sunbird)**
  - **Windows 1-click all-in-one (Sunbird + MCP, no Rust needed)**:
    ```powershell
    irm https://github.com/AlpaGit/sunbird/releases/latest/download/install-sunbird-mcp.ps1 | iex
    ```
    *(Or download `sunbird-alpa-windows-x86_64.zip` from [AlpaGit/sunbird Releases](https://github.com/AlpaGit/sunbird/releases/latest) and run `install.bat`.)*

### Install everything automatically

```bash
npx -y github:AlpaGit/discord-phoenix-mcp --install
```

Then **restart Discord (via Sunbird)** once to load `sunbird-discord-mcp.js`, and reload your AI clients.

### Verify connection

```bash
npx -y github:AlpaGit/discord-phoenix-mcp --status
```

Or type `/mcp` in Discord Phoenix.

---

## Exposed MCP Tools (32)

### Discovery & Context
| Tool | Read-only | Description |
| --- | :---: | --- |
| `discord_status` | Yes | Check hub & Sunbird / Vencord bridge status |
| `discord_me` | Yes | Current user, avatar URL, and open server + channel/DM |
| `discord_guilds` | Yes | List all Discord servers (`guild_id` + name) |
| `discord_dms` | Yes | List recent DMs & group DMs (`channel_id` + recipients) |
| `discord_channels` | Yes | List channels & threads in a server (optional voice/categories) |
| `discord_members` | Yes | Search friends, cached users, or server members (with `dm_channel_id`) |
| `discord_user_profile` | Yes | Detailed user profile (bio, pronouns, avatar, mutual servers, connections, roles) |
| `discord_guild_info` | Yes | Detailed server info (counts, boosts, description, icon, full roles list) |
| `discord_open_dm` | No | Open or retrieve the DM `channel_id` for any `user_id` |

### Reading, Searching & Pins
| Tool | Read-only | Description |
| --- | :---: | --- |
| `discord_read` | Yes | Read messages from any channel or DM (`limit`, `before`, `after`, `around`) |
| `discord_search_guild` | Yes | Full-text search across a server (`query`, `channel_id`, `author_id`, `has`, `offset`) |
| `discord_search_channel` | Yes | Full-text search inside a single channel or DM |
| `discord_pins` | Yes | List pinned messages in a channel or DM |
| `discord_notes` | Yes | List or read saved local notes in `~/Documents/discord-notes/notes/` |

### Messaging, Files, Reactions, Polls & Threads
| Tool | Read-only | Description |
| --- | :---: | --- |
| `discord_send` | No | Send Markdown message (and/or stickers, `reply_to`, `suppress_embeds`, auto-split) |
| `discord_send_file` | No | Upload 1–10 local files or URLs (images, GIFs, videos, PDFs…) with caption/spoiler/alt-text |
| `discord_edit_message` | No | Edit one of your messages |
| `discord_delete_message` | No | Delete a message |
| `discord_react` | No | Add, remove, or list reactions (Unicode, custom `name:id`, or Nitro super-reaction) |
| `discord_pin_message` | No | Pin or unpin a message |
| `discord_send_poll` | No | Create a native interactive Discord poll (2–10 answers, emojis, multiselect, duration) |
| `discord_create_thread` | No | Create a thread from a message or standalone / forum post |
| `discord_typing` | No | Trigger the "is typing…" indicator in a channel |

### Emojis & Stickers
| Tool | Read-only | Description |
| --- | :---: | --- |
| `discord_emojis` | Yes | Search/list available custom emojis across ALL servers (returns `<:name:id>` + reaction syntax) |
| `discord_create_emoji` | No | Upload a custom emoji (PNG/JPG/WEBP/GIF from local file or URL) to a server |
| `discord_delete_emoji` | No | Delete a custom emoji from a server |
| `discord_stickers` | Yes | Search/list available custom stickers across servers (`sticker_id` ready for `discord_send`) |

### Profile, Avatar, Banner, Status & Server Admin
| Tool | Read-only | Description |
| --- | :---: | --- |
| `discord_update_profile` | No | Change avatar (profile picture), banner, display name, bio, pronouns, accent color — globally or per-server (`guild_id` + `nickname`) |
| `discord_set_status` | No | Change status (`online`/`idle`/`dnd`/`invisible`) and custom status text/emoji |
| `discord_manage_role` | No | Add or remove a role from a server member |
| `discord_create_invite` | No | Create an invite link for a channel |
| `discord_create_channel` | No | Create a text, voice, forum, news, stage, or category channel |

---

## Manual MCP Configuration

Drop [`plugin/sunbird-discord-mcp.js`](./plugin/sunbird-discord-mcp.js) into your Sunbird `plugins/` directory and add:

```json
{
  "mcpServers": {
    "discord": {
      "command": "npx",
      "args": ["-y", "github:AlpaGit/discord-phoenix-mcp"]
    }
  }
}
```

Or connect any Streamable HTTP MCP client directly to `http://127.0.0.1:47622/mcp`.

## Uninstall

```bash
npx -y github:AlpaGit/discord-phoenix-mcp --uninstall
```

## License

MIT
