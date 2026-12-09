# Provider usage

An OpenCode Desktop plugin that shows how much of your OpenAI and Claude subscription limits you've used and when they reset.

Open **Settings → Provider usage** for the full breakdown. The session header ring follows the selected model and shows the highest usage among its applicable limits. Hover to see all reported limits, with the one driving the ring marked **Shown in ring**. Click the ring to open the settings page.

![Provider usage tooltip showing OpenAI and Claude limits beneath the session header ring](docs/provider-usage-tooltip.png)

## Install

With the [OpenCode V2 CLI](https://opencode.ai/docs/#cli), run:

```sh
opencode plugin add github:koskokos2/opencode-provider-usage#main
```

OpenCode installs the plugin from GitHub and adds it to your global config. The desktop bundle is included, so there's no build step. Open **Settings → Provider usage** in OpenCode Desktop.

If you're switching from a local checkout, remove its path from `plugins` in `~/.config/opencode/opencode.json(c)` before running the command.

Because the command follows `main`, OpenCode checks for a new version on startup and every 24 hours, then installs and reloads it. If an update fails to load, the previous version keeps running. Installed without `#main`? Then it stays on that version until you run `opencode plugin update`. To get automatic updates, run `opencode plugin remove github:koskokos2/opencode-provider-usage` and add it again with the command above.

## How it works

OpenCode's built-in usage endpoint covers its own Go and Console plans. This plugin reads third-party subscription limits from the providers instead.

| Provider | Setup and data source |
| --- | --- |
| **OpenAI** | Install the [Codex CLI](https://github.com/openai/codex) on the OpenCode server's `PATH` and run `codex login` with the ChatGPT account you want to track. OpenCode's ChatGPT sign-in can call models but can't read plan usage. The plugin asks `codex app-server` for `account/rateLimits/read`; Codex handles its own login. |
| **Claude Agent** | On macOS, sign in to Claude Code and enable **Read Claude Code's login from the Keychain** in Provider usage. OpenCode doesn't hold this credential. The plugin reads the access token from the Keychain and uses it to check Anthropic's usage endpoint. The lookup is off by default and may prompt for permission. |
| **Anthropic OAuth** | If OpenCode already holds an Anthropic OAuth credential, the plugin uses it to check the same usage endpoint. |

The plugin does not write to the Keychain or save, log, or refresh the Claude token. If the token expires, use Claude Code to renew its login.

Auto-refresh defaults to **every 5 minutes** while the settings page or session indicator is active. Under **Options**, you can change the interval, turn auto-refresh off, or hide the ring. Use **Refresh** to fetch immediately. Settings persist across restarts.

## Limitations

- The plugin shows subscription limits only. It doesn't track API-key billing or token counts, and refreshing doesn't run a model.
- Providers report different limit windows depending on the plan. If none applies to the selected model, the ring is hidden.
- The Codex app-server protocol is experimental, and Claude's usage endpoint and Keychain format are undocumented. Either integration can break if the provider changes it.
- An HTTP `429` from the Claude usage endpoint means the lookup was throttled. It doesn't tell you whether you've used up your plan.

## Development

For a local checkout, add its absolute path to `plugins` in your global `opencode.json(c)` and use [Bun](https://bun.sh/) to install dependencies and build:

```sh
bun install
bun run typecheck
bun run build
```

Rebuild `dist/gui-experimental.cjs` after GUI changes, and commit it.
