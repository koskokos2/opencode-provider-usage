import { spawn } from "node:child_process"
import { Plugin } from "@opencode/plugin"
import { ProviderUsage, type ProviderResult, type UsageOutput, type UsageWindow } from "./rpc"

const CACHE_MS = 60_000
const TIMEOUT_MS = 15_000

const EXPIRED = "Login token expired; it refreshes the next time you use this provider."
const EXTERNAL = "This connection uses an external login, so OpenCode has no token to check usage with."
const KEYCHAIN_OFF =
  "This connection uses Claude Code's login, which OpenCode doesn't store. Turn on reading it from the Keychain to see limits."
const KEYCHAIN_MISSING = "No Claude Code login found in the Keychain. Run `claude auth login` first."
const KEYCHAIN_FAILED = "Couldn't read Claude Code's login from the Keychain."
const KEYCHAIN_EXPIRED = "Claude Code's login token has expired; it refreshes the next time you use Claude."
const CODEX_MISSING = "Install the Codex CLI and run `codex login` to see ChatGPT plan limits."
const CODEX_LOGIN = "Run `codex login` with your ChatGPT account to see plan limits."

type Credential =
  | {
      type: "oauth"
      methodID?: string
      access: string
      refresh: string
      expires: number
      metadata?: Record<string, unknown>
    }
  | { type: "key"; key: string }
  | { type: "external"; methodID: string; metadata?: Record<string, unknown> }

type Adapter = {
  name: string
  fetch(
    credential: Credential,
    signal: AbortSignal,
  ): Promise<Omit<ProviderResult, "integrationID" | "name" | "fetchedAt">>
}

class HttpError extends Error {}

const record = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined

const num = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : undefined)
const str = (value: unknown) => (typeof value === "string" && value ? value : undefined)

const clampPercent = (value: number) => Math.min(100, Math.max(0, value))

async function getJson(url: string, headers: Record<string, string>, signal: AbortSignal): Promise<unknown> {
  const response = await fetch(url, {
    headers,
    signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]),
  })
  // Bodies are dropped unread on failure: an error page could echo request headers, including the token.
  if (!response.ok) throw new HttpError(`HTTP ${response.status}`)
  return response.json()
}

function expired(credential: Credential & { type: "oauth" }) {
  if (!credential.expires) return false
  // Some providers store expiry in seconds rather than milliseconds.
  const ms = credential.expires < 1e12 ? credential.expires * 1000 : credential.expires
  return ms < Date.now()
}

function windowLabel(seconds: number | undefined) {
  if (seconds === undefined) return "Usage limit"
  const hours = seconds / 3600
  if (Math.abs(hours - 5) < 0.25) return "5-hour limit"
  if (Math.abs(seconds - 604800) < 3600) return "Weekly limit"
  if (hours < 48) return `${Math.round(hours)}-hour limit`
  return `${Math.round(hours / 24)}-day limit`
}

class CodexError extends Error {}

// Asks the Codex CLI's app server for the signed-in ChatGPT account's limits, so Codex keeps its own login.
function codexRateLimits(signal: AbortSignal): Promise<Record<string, unknown>> {
  return new Promise((done, fail) => {
    const child = spawn("codex", ["app-server"], { stdio: ["pipe", "pipe", "ignore"] })
    let buffer = ""
    let settled = false
    const finish = (error: Error | undefined, value?: Record<string, unknown>) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal.removeEventListener("abort", abort)
      child.kill("SIGTERM")
      if (error) fail(error)
      else done(value ?? {})
    }
    const abort = () => finish(new CodexError("Cancelled"))
    const timer = setTimeout(() => finish(new CodexError("Timed out")), TIMEOUT_MS)
    signal.addEventListener("abort", abort, { once: true })
    const send = (message: unknown) => child.stdin.write(JSON.stringify(message) + "\n")

    child.on("error", (error: NodeJS.ErrnoException) =>
      finish(error.code === "ENOENT" ? new CodexError(CODEX_MISSING) : new CodexError("Couldn't start the Codex CLI")),
    )
    child.on("close", () => finish(new CodexError("The Codex CLI exited before answering")))
    child.stdin.on("error", () => undefined)
    child.stdout.on("data", (chunk: Buffer) => {
      buffer += chunk.toString()
      let newline: number
      while ((newline = buffer.indexOf("\n")) !== -1) {
        const line = buffer.slice(0, newline)
        buffer = buffer.slice(newline + 1)
        let message: Record<string, unknown> | undefined
        try {
          message = record(JSON.parse(line))
        } catch {
          continue
        }
        if (message?.id === 1) {
          send({ method: "initialized" })
          send({ id: 2, method: "account/rateLimits/read" })
        } else if (message?.id === 2) {
          const error = record(message.error)
          if (error) finish(new CodexError(str(error.message) ?? "The Codex CLI returned an error"))
          else finish(undefined, record(message.result))
        }
      }
    })
    send({ id: 1, method: "initialize", params: { clientInfo: { name: "provider_usage", version: "0.1.0" } } })
  })
}

function codexWindows(snapshot: Record<string, unknown>, prefix?: string): UsageWindow[] {
  const id = str(snapshot.limitId) ?? "codex"
  const modelID = str(snapshot.normalModelSlug)
  const modelScope = modelID ? { match: "exact" as const, id: modelID } : prefix ? null : undefined
  const windows: UsageWindow[] = []
  for (const key of ["primary", "secondary"] as const) {
    const window = record(snapshot[key])
    const used = num(window?.usedPercent)
    if (!window || used === undefined) continue
    const minutes = num(window.windowDurationMins)
    const resetAt = num(window.resetsAt)
    const label = windowLabel(minutes === undefined ? undefined : minutes * 60)
    windows.push({
      id: `${id}.${key}`,
      label: prefix ? `${label} (${prefix})` : label,
      usedPercent: clampPercent(used),
      resetsAt: resetAt === undefined ? undefined : new Date(resetAt * 1000).toISOString(),
      ...(modelScope !== undefined && { modelScope }),
    })
  }
  return windows
}

async function openaiFromCodex(
  signal: AbortSignal,
): Promise<Omit<ProviderResult, "integrationID" | "name" | "fetchedAt">> {
  const result = await codexRateLimits(signal)
  const main = record(result.rateLimits)
  if (!main) return { status: "unavailable", message: CODEX_LOGIN, windows: [] }
  const windows = codexWindows(main)
  const mainID = str(main.limitId)
  for (const [limitID, value] of Object.entries(record(result.rateLimitsByLimitId) ?? {})) {
    const snapshot = record(value)
    if (!snapshot || limitID === mainID) continue
    windows.push(...codexWindows(snapshot, str(snapshot.limitName) ?? limitID))
  }
  return { status: "ok", plan: str(main.planType), windows }
}

class KeychainError extends Error {}

const KEYCHAIN_SUPPORTED = process.platform === "darwin"
const SETTINGS_KEY = "settings"
const LEGACY_KEYCHAIN_KEY = "claudeKeychain"
const REFRESH_MINUTES = [0, 1, 5, 15, 30, 60]

type Settings = { claudeKeychain: boolean; refreshMinutes: number; showHeader: boolean }
const DEFAULT_SETTINGS: Settings = { claudeKeychain: false, refreshMinutes: 5, showHeader: true }
const now = () => new Date().toISOString()

// Read-only: the token is never refreshed here, because Claude's refresh tokens are single-use and refreshing
// would sign Claude Code out.
function claudeKeychainCredential(signal: AbortSignal): Promise<Credential & { type: "oauth" }> {
  return new Promise((done, fail) => {
    const child = spawn("security", ["find-generic-password", "-s", "Claude Code-credentials", "-w"], {
      stdio: ["ignore", "pipe", "ignore"],
    })
    let output = ""
    const kill = () => child.kill("SIGTERM")
    const timer = setTimeout(kill, TIMEOUT_MS)
    signal.addEventListener("abort", kill, { once: true })
    child.stdout.on("data", (chunk: Buffer) => {
      output += chunk.toString()
    })
    child.on("error", () => fail(new KeychainError(KEYCHAIN_FAILED)))
    child.on("close", (code) => {
      clearTimeout(timer)
      signal.removeEventListener("abort", kill)
      // 44 is errSecItemNotFound.
      if (code === 44) return fail(new KeychainError(KEYCHAIN_MISSING))
      if (code !== 0) return fail(new KeychainError(KEYCHAIN_FAILED))
      let oauth: Record<string, unknown> | undefined
      try {
        oauth = record(record(JSON.parse(output))?.claudeAiOauth)
      } catch {
        oauth = undefined
      }
      output = ""
      const access = str(oauth?.accessToken)
      if (!access) return fail(new KeychainError(KEYCHAIN_MISSING))
      done({ type: "oauth", access, refresh: "", expires: num(oauth?.expiresAt) ?? 0 })
    })
  })
}

const ANTHROPIC_WINDOWS = [
  ["five_hour", "Current session"],
  ["seven_day", "This week"],
  ["seven_day_opus", "This week (Opus)", "opus"],
  ["seven_day_sonnet", "This week (Sonnet)", "sonnet"],
] as const

const anthropicFetch: Adapter["fetch"] = async (credential, signal) => {
  if (credential.type !== "oauth") return { status: "unavailable", message: EXTERNAL, windows: [] }
  if (expired(credential)) return { status: "unavailable", message: EXPIRED, windows: [] }
  const body =
    record(
      await getJson(
        "https://api.anthropic.com/api/oauth/usage",
        {
          Authorization: `Bearer ${credential.access}`,
          "anthropic-beta": "oauth-2025-04-20",
          Accept: "application/json",
        },
        signal,
      ),
    ) ?? {}
  const windows: UsageWindow[] = []
  for (const [key, label, family] of ANTHROPIC_WINDOWS) {
    const window = record(body[key])
    const used = num(window?.utilization_precise) ?? num(window?.utilization)
    if (!window || used === undefined) continue
    const reset = str(window.resets_at)
    const resetMs = reset ? Date.parse(reset) : NaN
    windows.push({
      id: key,
      label,
      usedPercent: clampPercent(used),
      resetsAt: Number.isNaN(resetMs) ? undefined : new Date(resetMs).toISOString(),
      ...(family && { modelScope: { match: "family", id: family } }),
    })
  }
  return { status: "ok", windows }
}

const ADAPTERS: Record<string, Adapter> = {
  "claude-agent": { name: "Claude", fetch: anthropicFetch },
  anthropic: { name: "Anthropic", fetch: anthropicFetch },
}

function failure(error: unknown, signal: AbortSignal): string {
  if (error instanceof HttpError || error instanceof CodexError || error instanceof KeychainError) return error.message
  if (signal.aborted) return "Cancelled"
  if (error instanceof DOMException && error.name === "TimeoutError") return "Timed out"
  if (error instanceof SyntaxError) return "Unexpected response"
  return "Network error"
}

export default Plugin.define({
  id: "provider-usage",
  async setup(ctx) {
    let cache: { at: number; value: UsageOutput } | undefined

    const names = async () => {
      try {
        const list = await ctx.integration.list()
        return new Map(list.data.map((integration) => [String(integration.id), integration.name]))
      } catch {
        return new Map<string, string>()
      }
    }

    const openai = async (signal: AbortSignal, name: string): Promise<ProviderResult | undefined> => {
      const fetchedAt = new Date().toISOString()
      const base = { integrationID: "openai", name, fetchedAt }
      try {
        return { ...base, ...(await openaiFromCodex(signal)) }
      } catch (error) {
        const message = failure(error, signal)
        const setup = message === CODEX_MISSING || message === CODEX_LOGIN
        if (setup && !(await ctx.integration.connection.active("openai").catch(() => undefined))) return undefined
        return { ...base, status: setup ? "unavailable" : "error", message, windows: [] }
      }
    }

    const readSettings = async (): Promise<Settings> => {
      const stored = record(await ctx.storage.get(SETTINGS_KEY).catch(() => undefined)) ?? {}
      const legacy = await ctx.storage.get(LEGACY_KEYCHAIN_KEY).catch(() => undefined)
      const refresh = num(stored.refreshMinutes)
      return {
        claudeKeychain:
          typeof stored.claudeKeychain === "boolean"
            ? stored.claudeKeychain
            : legacy === true || DEFAULT_SETTINGS.claudeKeychain,
        refreshMinutes:
          refresh !== undefined && REFRESH_MINUTES.includes(refresh) ? refresh : DEFAULT_SETTINGS.refreshMinutes,
        showHeader: typeof stored.showHeader === "boolean" ? stored.showHeader : DEFAULT_SETTINGS.showHeader,
      }
    }

    const load = async (signal: AbortSignal): Promise<UsageOutput> => {
      const [known, settings] = await Promise.all([names(), readSettings()])
      const keychain = settings.claudeKeychain
      const results = await Promise.all([
        openai(signal, known.get("openai") ?? "OpenAI"),
        ...Object.entries(ADAPTERS).map(async ([integrationID, adapter]): Promise<ProviderResult | undefined> => {
          const name = known.get(integrationID) ?? adapter.name
          const base = { integrationID, name }
          let connection
          try {
            connection = await ctx.integration.connection.active(integrationID)
          } catch {
            return undefined
          }
          if (!connection) return undefined
          try {
            let credential = (await ctx.integration.connection.resolve(connection)) as Credential | undefined
            if (integrationID === "claude-agent" && credential?.type !== "oauth" && KEYCHAIN_SUPPORTED) {
              if (!keychain)
                return { ...base, status: "unavailable", message: KEYCHAIN_OFF, windows: [], fetchedAt: now() }
              const saved = await claudeKeychainCredential(signal)
              credential = saved
              if (expired(saved))
                return { ...base, status: "unavailable", message: KEYCHAIN_EXPIRED, windows: [], fetchedAt: now() }
            }
            const result = credential
              ? await adapter.fetch(credential, signal)
              : { status: "unavailable" as const, message: EXTERNAL, windows: [] }
            return { ...base, ...result, fetchedAt: new Date().toISOString() }
          } catch (error) {
            return {
              ...base,
              status: "error",
              message: failure(error, signal),
              windows: [],
              fetchedAt: new Date().toISOString(),
            }
          }
        }),
      ])
      return {
        providers: results.filter((result): result is ProviderResult => result !== undefined),
        settings: { ...settings, claudeKeychain: KEYCHAIN_SUPPORTED ? keychain : null },
      }
    }

    await ctx.rpc.register(ProviderUsage, {
      get: async (input, context) => {
        const force = (input as { force?: boolean } | undefined)?.force === true
        if (!force && cache && Date.now() - cache.at < CACHE_MS) return cache.value
        const value = await load(context.signal)
        if (!context.signal.aborted) cache = { at: Date.now(), value }
        return value
      },
      configure: async (input) => {
        const patch = (input ?? {}) as Partial<Settings>
        const current = await readSettings()
        const next: Settings = {
          claudeKeychain: typeof patch.claudeKeychain === "boolean" ? patch.claudeKeychain : current.claudeKeychain,
          refreshMinutes:
            typeof patch.refreshMinutes === "number" && REFRESH_MINUTES.includes(patch.refreshMinutes)
              ? patch.refreshMinutes
              : current.refreshMinutes,
          showHeader: typeof patch.showHeader === "boolean" ? patch.showHeader : current.showHeader,
        }
        await ctx.storage.set(SETTINGS_KEY, next)
        await ctx.storage.remove(LEGACY_KEYCHAIN_KEY).catch(() => undefined)
        if (next.claudeKeychain !== current.claudeKeychain) cache = undefined
        else if (cache)
          cache = {
            ...cache,
            value: {
              ...cache.value,
              settings: {
                ...cache.value.settings,
                ...next,
                claudeKeychain: KEYCHAIN_SUPPORTED ? next.claudeKeychain : null,
              },
            },
          }
        return {}
      },
    })
  },
})
