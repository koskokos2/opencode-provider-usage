# Provider usage

An OpenCode Desktop plugin that adds a **Settings → Provider usage** page showing your subscription plan limits: how much of each usage window you've used, and when it resets.

It shows limits only. Token counts aren't useful on a subscription, and OpenCode already reports them through `/api/experimental/session/stats`.

| Provider | Windows shown | Source |
| --- | --- | --- |
| OpenAI (ChatGPT plan) | Weekly limit, 5-hour limit, and any per-model limits the plan has | Codex CLI app server |
| Claude (Claude Agent) | Current session (5 hours), this week, and per-model weekly limits when present | Claude Code's login, read from the macOS Keychain (opt-in) |
| Anthropic (OAuth connection) | Same as Claude | OpenCode's stored credential |

Each provider gets its own section, and each window gets a row with a bar, "N% used" and the reset time.

A small ring appears in the session header when usage is available for the selected model. It follows the model picker and shows the highest usage among the provider's shared limits and any limits that apply to that model. It turns amber at 80% and red at 95%. Hover it to see a progress bar, percentage and reset time for each window. The limit driving the ring is marked **Shown in ring**. Click the ring to open the Settings page, or turn it off under **Options → Show in session header**.

Usage is fetched when the page or an on-screen header ring first needs it, then again on the **Auto-refresh** interval while either is visible. Each window has one timer, shared by the page and the header ring. The interval is set under **Options** and defaults to every 5 minutes; you can also choose 1, 15, 30 or 60 minutes, or Off. The page footer and the hover card show when the numbers were last updated and the current interval, for example "Updated 14:43 · refreshes every 5 minutes". **Refresh** on the page fetches fresh numbers at any time.

All settings (auto-refresh interval, header ring, Claude Keychain lookup) are saved in the plugin's server storage. They persist across window reloads, plugin rebuilds and app restarts, and every window shares them.

## How it gets the numbers

### OpenAI: Codex CLI

OpenCode's **Sign in with ChatGPT** connection uses a token-sharing token. That token is scoped to calling models on `api.openai.com/v1` (`chatgpt.tokens.use.direct`). It can't read plan usage, and we checked every place usage could appear:

- ChatGPT's usage endpoint returns 401 for this token.
- Model responses don't include rate-limit headers.
- The streamed events don't include usage. The only extra event, `response.metadata`, holds moderation data.
- `/v1/models` returns just the model list.

The Codex CLI's app server has an official request for exactly this, `account/rateLimits/read`. The plugin starts `codex app-server`, sends that one request over stdio, and stops the process. Codex uses its own ChatGPT login, so the plugin never handles an OpenAI token.

Requirements: the [Codex CLI](https://github.com/openai/codex) on the server's `PATH`, logged in with `codex login` to the same ChatGPT account. If Codex is missing or not logged in, the section says what to do. It's hidden when OpenAI isn't connected in OpenCode either.

### Claude: Keychain lookup (opt-in)

The **Claude Agent** provider runs through your Claude Code login, and OpenCode stores no token for it (the connection is `external`). Claude Code has no usage command or app server, so there's no way inside OpenCode to read its limits.

With **Read Claude Code's login from the Keychain** switched on in the Claude section, the plugin:

1. Runs `security find-generic-password -s "Claude Code-credentials" -w` to read the login Claude Code saved, and keeps only the access token, in memory.
2. Calls `GET https://api.anthropic.com/api/oauth/usage` with that token. This is the same data Claude's own usage screen shows.

Safeguards:

- **Read-only.** It never writes to the Keychain, and it never stores, logs or returns the token.
- **No refresh.** Claude refresh tokens are single-use, so refreshing would sign Claude Code out. If the token has expired, the section says so. Using Claude again refreshes it.
- **Off by default.** The switch only appears on macOS, and the choice is kept in the plugin's own storage.

macOS can show a Keychain permission prompt the first time, depending on the entry's access list.

### Anthropic OAuth connections

If Anthropic is connected with an OAuth credential that OpenCode stores, the plugin reads it through the plugin API (`ctx.integration.connection.active` and `ctx.integration.connection.resolve`) and calls the same usage endpoint. API-key connections have no plan limits.

## Caveats

- The Claude usage endpoint and the Keychain entry's format are not public APIs, so they can change without notice. The Codex app server protocol is official, but it's marked experimental.
- On HTTP errors the plugin reports only `HTTP <code>` and doesn't read the response body, in case it echoes request headers.
- `/api/experimental/usage/limits` in OpenCode covers only OpenCode's own Go and Console plans, not third-party subscriptions.

## Install

```sh
git clone git@github.com:koskokos2/opencode-provider-usage.git
cd opencode-provider-usage
bun install
```

Add the folder to `plugins` in your global `~/.config/opencode/opencode.jsonc`:

```jsonc
{
  "plugins": ["/path/to/opencode-provider-usage"],
}
```

OpenCode picks up config changes without a restart. The page appears under **Settings → Provider usage**.

## Development

```sh
bun run dev        # rebuild the GUI on change
bun run typecheck
bun run build      # writes dist/gui-experimental.cjs
```

`dist/gui-experimental.cjs` is committed so the plugin works without a build step. Rebuild and commit it whenever you change the GUI.

Layout:

- `src/index.ts`: the server part. It fetches limits for each provider and registers the `provider-usage` RPC.
- `src/rpc.ts`: the RPC contract, with `get({ force? })` and `configure({ claudeKeychain })`.
- `src/gui.tsx` and `src/gui.css`: the Settings page.

The RPC can also be called directly:

```sh
opencode api post /api/rpc/provider-usage/get --data '{"input":{"force":true}}'
```
