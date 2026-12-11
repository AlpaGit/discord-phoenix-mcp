# discord-phoenix-mcp

A **zero-dependency, local MCP server** that gives any AI agent (**Claude Code, Claude Desktop, Codex, Antigravity, Gemini CLI, Cursor, VS Code**, or any Streamable HTTP MCP client) live access to your Discord account through your running **Discord Phoenix + [Sunbird](https://github.com/sunbird-tools/sunbird)** client — **with zero Discord tokens stored anywhere**.

## Highlights

- **1-command turnkey install**: installs the Sunbird plugin and auto-registers the `discord` MCP server in every detected AI client on your machine.
- **Multi-client concurrent**: uses a shared local loopback hub (`127.0.0.1:47622`), so Claude Code, Codex, Antigravity, Cursor, VS Code, etc. can all talk to Discord **at the same time** with zero port conflicts.
- **Zero credentials stored**: no bot token, no user token, no OAuth app. All Discord requests run directly inside your local Discord client plugin (with a toggle in Sunbird plugin settings to disable sending messages).
- **Zero external dependencies**: pure Node.js 18+ (`node:http`, `node:fs`, etc.).
- **Dual transport**: works via standard **stdio MCP** AND **Streamable HTTP MCP** (`http://127.0.0.1:47622/mcp` + discovery at `http://127.0.0.1:47622/.well-known/mcp.json`).

---

## Quick Start (1 command)

### Prerequisites
- [Node.js 18+](https://nodejs.org/)
- **Discord Phoenix** launched with **[Sunbird](https://github.com/sunbird-tools/sunbird)**
  *(Note: if you are on a recent Nitro Discord Phoenix build like `2.0.101321` where upstream Sunbird reports `transport vtables built in an Arc matched 2 times`, you can use the patched fork at [AlpaGit/sunbird](https://github.com/AlpaGit/sunbird/tree/alpa).)*

### Install everything automatically

```bash
npx -y github:AlpaGit/discord-phoenix-mcp --install
```

This will:
1. Install the runtime to `~/.discord-phoenix-mcp/` (fast offline startup for every client).
2. Install [`plugin/sunbird-discord-mcp.js`](./plugin/sunbird-discord-mcp.js) into every detected Sunbird `plugins/` folder (Windows, macOS, Linux).
3. Register the `discord` MCP server in every detected AI client:
   - **Claude Code** (`~/.claude.json`)
   - **Claude Desktop** (`claude_desktop_config.json`)
   - **Codex** (`~/.codex/config.toml`)
   - **Antigravity (AGY)** (`~/.gemini/config/mcp_config.json`)
   - **Gemini CLI** (`~/.gemini/settings.json`)
   - **Cursor** (`~/.cursor/mcp.json`)
   - **VS Code** (`User/mcp.json`)
4. Start the local shared hub on `127.0.0.1:47622`.

Then **restart Discord (via Sunbird)** once so it loads `sunbird-discord-mcp.js`, and reload your AI client.

### Verify connection

```bash
npx -y github:AlpaGit/discord-phoenix-mcp --status
```

Or type `/mcp` in Discord Phoenix.

---

## Manual MCP Configuration

If you prefer not to run `--install`, drop [`plugin/sunbird-discord-mcp.js`](./plugin/sunbird-discord-mcp.js) into your Sunbird `plugins/` directory and add this to any MCP client:

### Stdio (JSON — Claude Code, Claude Desktop, Antigravity, Cursor, Gemini CLI)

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

### Stdio (TOML — Codex `~/.codex/config.toml`)

```toml
[mcp_servers.discord]
command = "npx"
args = ["-y", "github:AlpaGit/discord-phoenix-mcp"]
```

### Streamable HTTP (any HTTP MCP client)

Start the hub once (`npx -y github:AlpaGit/discord-phoenix-mcp --hub`) and connect to:
- Endpoint: `http://127.0.0.1:47622/mcp`
- Discovery: `http://127.0.0.1:47622/.well-known/mcp.json`
- Health: `http://127.0.0.1:47622/health`

---

## Exposed MCP Tools

| Tool | Read-only | Description |
| --- | :---: | --- |
| `discord_status` | Yes | Check hub and Sunbird / Vencord bridge connection status |
| `discord_me` | Yes | Current Discord user + currently open server & channel/DM |
| `discord_guilds` | Yes | List all Discord servers (`guild_id` + name) |
| `discord_dms` | Yes | List recent DMs & group DMs (`channel_id` + recipients) |
| `discord_channels` | Yes | List text channels & threads in a server (with topics) |
| `discord_members` | Yes | Search friends, cached users, or server members (with `dm_channel_id`) |
| `discord_read` | Yes | Read messages from any channel or DM (`limit`, `before`, `after`, `around`) |
| `discord_search_guild` | Yes | Full-text search across an entire server (`query`, `channel_id`, `author_id`, `has`, `offset`) |
| `discord_search_channel` | Yes | Full-text search inside a single channel or DM |
| `discord_send` | No | Send a Markdown message to any channel or DM (supports `reply_to`, auto-splits >1900 chars) |
| `discord_notes` | Yes | List or read saved local notes in `~/Documents/discord-notes/notes/` |

---

## Security & Privacy

- **Loopback only**: the hub binds strictly to `127.0.0.1` and rejects non-loopback `Host` headers and cross-origin browser `Origin` headers.
- **No tokens stored**: nothing reads or exports your Discord token. Requests execute through Sunbird's native `phoenix.stores.sql` and `phoenix.discord.get/post` APIs.
- **Read-only mode**: you can disable sending messages at any time from Sunbird's plugin settings (`Allow sending Discord messages from AI agents`).

## Uninstall

```bash
npx -y github:AlpaGit/discord-phoenix-mcp --uninstall
```

## License

MIT
