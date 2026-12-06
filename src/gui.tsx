import {
  createEffect,
  createMemo,
  createSignal,
  For,
  Match,
  onCleanup,
  onMount,
  Show,
  Switch,
  untrack,
  type JSX,
} from "solid-js"
import { Plugin, SettingsPage, Slot, Style, type ComposerModel } from "@opencode/plugin/gui"
import css from "./gui.css?inline"
import { ProviderUsage, type ProviderResult, type UsageOutput, type UsageSettings, type UsageWindow } from "./rpc"

const WEEK_MS = 7 * 24 * 60 * 60 * 1000
const TICK_MS = 15_000
const INTERVALS = ["0", "1", "5", "15", "30", "60"] as const
type Interval = (typeof INTERVALS)[number]

function appliesToModel(window: UsageWindow, modelID: string): boolean {
  const scope = window.modelScope
  if (scope === undefined) return true
  if (scope === null) return false
  if (scope.match === "exact") return scope.id === modelID
  return modelID.toLowerCase().split(/[-_.]/).includes(scope.id)
}

export default Plugin.define({
  i18n: {
    en: {
      title: "Provider usage",
      description: "Plan limits reported by each connected provider.",
      keywords: "usage limits quota rate plan subscription session weekly",
      refresh: "Refresh",
      empty: "No connected providers report usage limits.",
      unavailable: "Unavailable",
      error: "Couldn't load",
      requestFailed: "The Provider usage request failed.",
      resets: "Resets {{time}}",
      used: "{{percent}}% used",
      "updated.auto": "Updated {{time}} · refreshes every {{interval}}",
      "updated.manual": "Updated {{time}} · auto-refresh off",
      "autoRefresh.section": "Options",
      autoRefresh: "Auto-refresh",
      "autoRefresh.description":
        "How often usage is fetched while this page or the session header indicator is on screen.",
      "autoRefresh.off": "Off",
      "autoRefresh.1": "Every minute",
      "autoRefresh.5": "Every 5 minutes",
      "autoRefresh.15": "Every 15 minutes",
      "autoRefresh.30": "Every 30 minutes",
      "autoRefresh.60": "Every hour",
      "interval.1": "minute",
      "interval.5": "5 minutes",
      "interval.15": "15 minutes",
      "interval.30": "30 minutes",
      "interval.60": "hour",
      headerShow: "Show in session header",
      "headerShow.description":
        "A small ring beside the session title shows the highest limit usage for the selected model.",
      "header.label": "{{provider}}: {{limit}}, {{percent}}% used",
      "header.open": "Click to open Provider usage",
      "header.currentLimit": "Shown in ring",
      noReset: "No reset time reported",
      noWindows: "No limits reported",
      keychain: "Read Claude Code's login from the Keychain",
      "keychain.description":
        "Uses the login Claude Code saved on this Mac to check its limits. Read-only: the token is never stored or refreshed.",
    },
  },
  setup(ctx) {
    const ui = ctx.ui
    ctx.add(Style, css)

    const [data, setData] = createSignal<UsageOutput>()
    const [loading, setLoading] = createSignal(false)
    const [failed, setFailed] = createSignal<string>()
    let fetchedAt = 0

    const errorMessage = (error: unknown) => {
      if (
        typeof error === "object" &&
        error &&
        "message" in error &&
        typeof error.message === "string" &&
        error.message
      ) {
        return error.message
      }
      return typeof error === "string" && error ? error : ctx.t("requestFailed")
    }

    const load = async (force: boolean) => {
      if (loading()) return
      setLoading(true)
      try {
        const result = (await ctx.client.rpc(ProviderUsage).get(force ? { force: true } : {})) as UsageOutput
        setData(result)
        setFailed(undefined)
        fetchedAt = Date.now()
      } catch (error) {
        setFailed(errorMessage(error))
      } finally {
        setLoading(false)
      }
    }

    const settings = () => data()?.settings
    const interval = (): Interval => {
      const value = String(settings()?.refreshMinutes ?? 5)
      return (INTERVALS as readonly string[]).includes(value) ? (value as Interval) : "5"
    }
    const showHeader = () => settings()?.showHeader ?? true

    // Settings live in the server part's storage, so they persist across window reloads and app restarts.
    const configure = async (patch: Partial<Omit<UsageSettings, "claudeKeychain"> & { claudeKeychain: boolean }>) => {
      setData((current) => current && { ...current, settings: { ...current.settings, ...patch } })
      try {
        await ctx.client.rpc(ProviderUsage).configure(patch)
      } catch (error) {
        setFailed(errorMessage(error))
        return false
      }
      return true
    }

    // One poller per window, running while the settings page or an on-screen header indicator needs data.
    let consumers = 0
    let timer: ReturnType<typeof setInterval> | undefined
    const due = () => {
      const minutes = Number(interval())
      return fetchedAt === 0 || (minutes > 0 && Date.now() - fetchedAt >= minutes * 60_000)
    }
    const tick = () => {
      if (due()) void load(fetchedAt !== 0)
    }
    const acquire = () => {
      consumers += 1
      if (consumers === 1) {
        tick()
        timer = setInterval(tick, TICK_MS)
      }
    }
    const release = () => {
      consumers -= 1
      if (consumers === 0 && timer) {
        clearInterval(timer)
        timer = undefined
      }
    }
    const timeFormat = () => new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" })

    const resetLabel = (iso: string) => {
      const date = new Date(iso)
      const soon = date.getTime() - Date.now() < WEEK_MS
      const format = new Intl.DateTimeFormat(
        undefined,
        soon
          ? { weekday: "short", hour: "2-digit", minute: "2-digit" }
          : { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" },
      )
      return format.format(date)
    }

    const level = (percent: number) => (percent >= 95 ? "danger" : percent >= 80 ? "warning" : "normal")

    const sectionTitle = (provider: ProviderResult) =>
      provider.plan ? `${provider.name} (${provider.plan})` : provider.name

    const providers = () => data()?.providers ?? []
    const updated = () => {
      const times = providers().map((provider) => Date.parse(provider.fetchedAt))
      const latest = times.length ? Math.max(...times) : NaN
      return Number.isNaN(latest) ? undefined : timeFormat().format(new Date(latest))
    }
    const updatedText = () => {
      const time = updated()
      if (!time) return undefined
      return interval() === "0"
        ? ctx.t("updated.manual", { time })
        : ctx.t("updated.auto", { time, interval: ctx.t(`interval.${interval()}`) })
    }

    function UsageBar(props: { window: UsageWindow }): JSX.Element {
      return (
        <div
          class="pu-bar"
          role="progressbar"
          aria-label={props.window.label}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(props.window.usedPercent)}
        >
          <div
            class="pu-fill"
            data-level={level(props.window.usedPercent)}
            style={{ width: `${props.window.usedPercent}%` }}
          />
        </div>
      )
    }

    function WindowRow(props: { window: UsageWindow }): JSX.Element {
      return (
        <ui.SettingsRow
          title={props.window.label}
          description={
            props.window.resetsAt ? ctx.t("resets", { time: resetLabel(props.window.resetsAt) }) : ctx.t("noReset")
          }
        >
          <div class="pu-usage">
            <UsageBar window={props.window} />
            <span class="pu-percent">{ctx.t("used", { percent: Math.round(props.window.usedPercent) })}</span>
          </div>
        </ui.SettingsRow>
      )
    }

    function Page(): JSX.Element {
      onMount(acquire)
      onCleanup(release)

      const keychain = () => settings()?.claudeKeychain ?? null
      const setKeychain = async (checked: boolean) => {
        if (await configure({ claudeKeychain: checked })) await load(true)
      }

      const footer = (index: number) => {
        const text = updatedText()
        return index === providers().length - 1 && text ? <div class="pu-footer">{text}</div> : undefined
      }

      return (
        <ui.SettingsLayout
          title={ctx.t("title")}
          description={ctx.t("description")}
          actions={
            <ui.Button size="small" icon="refresh" busy={loading()} onClick={() => void load(true)}>
              {ctx.t("refresh")}
            </ui.Button>
          }
        >
          <Switch>
            <Match when={failed() && !data()}>
              <ui.SettingsSection>
                <ui.SettingsRow title={ctx.t("error")} description={failed()} />
              </ui.SettingsSection>
            </Match>
            <Match when={!data()}>
              <div class="pu-loading">
                <ui.Loader size="large" />
              </div>
            </Match>
            <Match when={providers().length === 0}>
              <ui.SettingsSection>
                <ui.SettingsRow id="provider-usage" title={ctx.t("empty")} />
              </ui.SettingsSection>
            </Match>
            <Match when={true}>
              <For each={providers()}>
                {(provider, index) => (
                  <ui.SettingsSection title={sectionTitle(provider)} footer={footer(index())}>
                    <Show when={provider.integrationID === "claude-agent" && keychain() !== null}>
                      <ui.SettingsRow
                        id="claude-keychain"
                        title={ctx.t("keychain")}
                        description={ctx.t("keychain.description")}
                      >
                        <ui.Switch
                          label={ctx.t("keychain")}
                          hideLabel
                          checked={keychain() === true}
                          disabled={loading()}
                          onChange={(checked) => void setKeychain(checked)}
                        />
                      </ui.SettingsRow>
                    </Show>
                    <Switch>
                      <Match when={provider.status === "ok"}>
                        <Show
                          when={provider.windows.length > 0}
                          fallback={<ui.SettingsRow title={ctx.t("noWindows")} />}
                        >
                          <For each={provider.windows}>{(window) => <WindowRow window={window} />}</For>
                        </Show>
                      </Match>
                      <Match when={true}>
                        <ui.SettingsRow
                          title={ctx.t(provider.status === "error" ? "error" : "unavailable")}
                          description={provider.message}
                        />
                      </Match>
                    </Switch>
                  </ui.SettingsSection>
                )}
              </For>
            </Match>
          </Switch>
          <ui.SettingsSection title={ctx.t("autoRefresh.section")}>
            <ui.SettingsRow
              id="auto-refresh"
              title={ctx.t("autoRefresh")}
              description={ctx.t("autoRefresh.description")}
            >
              <ui.Select
                label={ctx.t("autoRefresh")}
                options={INTERVALS.map((value) => ({
                  value,
                  label: ctx.t(value === "0" ? "autoRefresh.off" : `autoRefresh.${value}`),
                }))}
                value={interval()}
                disabled={!settings()}
                onChange={(value) => void configure({ refreshMinutes: Number(value) })}
              />
            </ui.SettingsRow>
            <ui.SettingsRow
              id="header-indicator"
              title={ctx.t("headerShow")}
              description={ctx.t("headerShow.description")}
            >
              <ui.Switch
                label={ctx.t("headerShow")}
                hideLabel
                checked={showHeader()}
                disabled={!settings()}
                onChange={(show) => void configure({ showHeader: show })}
              />
            </ui.SettingsRow>
          </ui.SettingsSection>
        </ui.SettingsLayout>
      )
    }

    const RING = 2 * Math.PI * 6

    function HeaderTooltip(props: { ringWindow: UsageWindow }): JSX.Element {
      return (
        <div class="pu-tip">
          <div class="pu-tip-heading">{ctx.t("title")}</div>
          <For each={providers()}>
            {(provider) => (
              <div class="pu-tip-provider">
                <div class="pu-tip-title">{sectionTitle(provider)}</div>
                <Show
                  when={provider.status === "ok" && provider.windows.length > 0}
                  fallback={
                    <div class="pu-tip-muted">
                      {provider.status === "ok"
                        ? ctx.t("noWindows")
                        : ctx.t(provider.status === "error" ? "error" : "unavailable")}
                    </div>
                  }
                >
                  <For each={provider.windows}>
                    {(window) => (
                      <div class="pu-tip-row" classList={{ "pu-tip-current": window === props.ringWindow }}>
                        <div class="pu-tip-line">
                          <span>{window.label}</span>
                          <span class="pu-tip-value" data-level={level(window.usedPercent)}>
                            {ctx.t("used", { percent: Math.round(window.usedPercent) })}
                          </span>
                        </div>
                        <UsageBar window={window} />
                        <div class="pu-tip-line pu-tip-details">
                          <span class="pu-tip-muted">
                            {window.resetsAt
                              ? ctx.t("resets", { time: resetLabel(window.resetsAt) })
                              : ctx.t("noReset")}
                          </span>
                          <Show when={window === props.ringWindow}>
                            <span class="pu-tip-badge">{ctx.t("header.currentLimit")}</span>
                          </Show>
                        </div>
                      </div>
                    )}
                  </For>
                </Show>
              </div>
            )}
          </For>
          <div class="pu-tip-footer">
            <Show when={updatedText()}>{(text) => <span class="pu-tip-muted">{text()}</span>}</Show>
            <span class="pu-tip-muted">{ctx.t("header.open")}</span>
          </div>
        </div>
      )
    }

    function HeaderIndicator(props: { active: boolean; model: ComposerModel | undefined }): JSX.Element {
      createEffect(() => {
        if (!props.active || !showHeader()) return
        untrack(acquire)
        onCleanup(release)
      })

      const ring = createMemo(() => {
        const model = props.model
        if (!model) return
        const provider = providers().find((item) => item.integrationID === model.providerID)
        if (provider?.status !== "ok") return
        let highest: UsageWindow | undefined
        for (const window of provider.windows) {
          if (appliesToModel(window, model.modelID) && (!highest || window.usedPercent > highest.usedPercent)) {
            highest = window
          }
        }
        if (highest) return { provider: provider.name, window: highest }
      })

      return (
        <Show when={showHeader() && ring()}>
          {(current) => (
            <ui.Tooltip value={<HeaderTooltip ringWindow={current().window} />} placement="bottom">
              <button
                type="button"
                class="pu-indicator"
                aria-label={ctx.t("header.label", {
                  provider: current().provider,
                  limit: current().window.label,
                  percent: Math.round(current().window.usedPercent),
                })}
                onClick={() => ctx.layout.settings("provider-usage")}
              >
                <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
                  <circle class="pu-ring-track" cx="8" cy="8" r="6" />
                  <circle
                    class="pu-ring-fill"
                    data-level={level(current().window.usedPercent)}
                    cx="8"
                    cy="8"
                    r="6"
                    stroke-dasharray={`${(RING * current().window.usedPercent) / 100} ${RING}`}
                    transform="rotate(-90 8 8)"
                  />
                </svg>
              </button>
            </ui.Tooltip>
          )}
        </Show>
      )
    }

    ctx.add(Slot, {
      at: "session.header",
      order: 10,
      render: (input) => <HeaderIndicator active={input.active} model={input.screen.composer.model()} />,
    })

    ctx.add(SettingsPage, {
      id: "provider-usage",
      icon: "status",
      get title() {
        return ctx.t("title")
      },
      get entries() {
        return [
          { id: "provider-usage", title: ctx.t("title"), keywords: ctx.t("keywords") },
          {
            id: "auto-refresh",
            title: ctx.t("autoRefresh"),
            keywords: "auto refresh interval minutes update usage",
          },
          {
            id: "header-indicator",
            title: ctx.t("headerShow"),
            keywords: "header ring indicator icon hover usage",
          },
          { id: "claude-keychain", title: ctx.t("keychain"), keywords: "claude keychain login usage limits" },
        ]
      },
      render: () => <Page />,
    })

    return () => {
      if (timer) clearInterval(timer)
    }
  },
})
