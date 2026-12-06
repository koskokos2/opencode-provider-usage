import { createSignal, For, Match, onMount, Show, Switch, type JSX } from "solid-js"
import { Plugin, SettingsPage, Style } from "@opencode/plugin/gui"
import css from "./gui.css?inline"
import { ProviderUsage, type ProviderResult, type UsageOutput, type UsageWindow } from "./rpc"

const WEEK_MS = 7 * 24 * 60 * 60 * 1000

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
      resets: "Resets {{time}}",
      used: "{{percent}}% used",
      updated: "Updated {{time}}",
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

    function WindowRow(props: { window: UsageWindow }): JSX.Element {
      const percent = () => Math.round(props.window.usedPercent)
      return (
        <ui.SettingsRow
          title={props.window.label}
          description={
            props.window.resetsAt ? ctx.t("resets", { time: resetLabel(props.window.resetsAt) }) : ctx.t("noReset")
          }
        >
          <div class="pu-usage">
            <div
              class="pu-bar"
              role="progressbar"
              aria-label={props.window.label}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={percent()}
            >
              <div
                class="pu-fill"
                data-level={level(props.window.usedPercent)}
                style={{ width: `${props.window.usedPercent}%` }}
              />
            </div>
            <span class="pu-percent">{ctx.t("used", { percent: percent() })}</span>
          </div>
        </ui.SettingsRow>
      )
    }

    function Page(): JSX.Element {
      const [data, setData] = createSignal<UsageOutput>()
      const [loading, setLoading] = createSignal(false)
      const [failed, setFailed] = createSignal<string>()

      const load = async (force: boolean) => {
        setLoading(true)
        try {
          const result = (await ctx.client.rpc(ProviderUsage).get(force ? { force: true } : {})) as UsageOutput
          setData(result)
          setFailed(undefined)
        } catch (error) {
          setFailed(error instanceof Error && error.message ? error.message : String(error))
        } finally {
          setLoading(false)
        }
      }

      onMount(() => void load(false))

      const keychain = () => data()?.settings.claudeKeychain ?? null
      const setKeychain = async (checked: boolean) => {
        try {
          await ctx.client.rpc(ProviderUsage).configure({ claudeKeychain: checked })
        } catch (error) {
          setFailed(error instanceof Error && error.message ? error.message : String(error))
          return
        }
        await load(true)
      }

      const providers = () => data()?.providers ?? []
      const updated = () => {
        const times = providers().map((provider) => Date.parse(provider.fetchedAt))
        const latest = times.length ? Math.max(...times) : NaN
        return Number.isNaN(latest) ? undefined : timeFormat().format(new Date(latest))
      }
      const footer = (index: number) => {
        const time = updated()
        return index === providers().length - 1 && time ? (
          <div class="pu-footer">{ctx.t("updated", { time })}</div>
        ) : undefined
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
        </ui.SettingsLayout>
      )
    }

    ctx.add(SettingsPage, {
      id: "provider-usage",
      icon: "status",
      get title() {
        return ctx.t("title")
      },
      get entries() {
        return [
          { id: "provider-usage", title: ctx.t("title"), keywords: ctx.t("keywords") },
          { id: "claude-keychain", title: ctx.t("keychain"), keywords: "claude keychain login usage limits" },
        ]
      },
      render: () => <Page />,
    })
  },
})
