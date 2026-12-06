import { Rpc } from "@opencode/plugin/rpc"

export type UsageWindow = {
  id: string
  label: string
  usedPercent: number
  /** ISO timestamp. */
  resetsAt?: string
  /** Omitted for shared limits; null for a separate limit with no known model mapping. */
  modelScope?: { match: "exact" | "family"; id: string } | null
}

export type ProviderResult = {
  integrationID: string
  name: string
  status: "ok" | "unavailable" | "error"
  message?: string
  plan?: string
  windows: UsageWindow[]
  fetchedAt: string
}

export type UsageSettings = {
  /** Null where the Keychain lookup isn't supported. */
  claudeKeychain: boolean | null
  /** 0 turns auto-refresh off. */
  refreshMinutes: number
  showHeader: boolean
}

export type UsageOutput = { providers: ProviderResult[]; settings: UsageSettings }

export const ProviderUsage = Rpc.define({
  id: "provider-usage",
  methods: {
    get: {
      input: {
        type: "object",
        properties: { force: { type: "boolean" } },
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          providers: {
            type: "array",
            items: {
              type: "object",
              properties: {
                integrationID: { type: "string" },
                name: { type: "string" },
                status: { type: "string", enum: ["ok", "unavailable", "error"] },
                message: { type: "string" },
                plan: { type: "string" },
                windows: {
                  type: "array",
                  items: {
                    type: "object",
                    properties: {
                      id: { type: "string" },
                      label: { type: "string" },
                      usedPercent: { type: "number" },
                      resetsAt: { type: "string" },
                      modelScope: {
                        anyOf: [
                          {
                            type: "object",
                            properties: {
                              match: { type: "string", enum: ["exact", "family"] },
                              id: { type: "string" },
                            },
                            required: ["match", "id"],
                            additionalProperties: false,
                          },
                          { type: "null" },
                        ],
                      },
                    },
                    required: ["id", "label", "usedPercent"],
                    additionalProperties: false,
                  },
                },
                fetchedAt: { type: "string" },
              },
              required: ["integrationID", "name", "status", "windows", "fetchedAt"],
              additionalProperties: false,
            },
          },
          settings: {
            type: "object",
            properties: {
              claudeKeychain: { type: ["boolean", "null"] },
              refreshMinutes: { type: "number" },
              showHeader: { type: "boolean" },
            },
            required: ["claudeKeychain", "refreshMinutes", "showHeader"],
            additionalProperties: false,
          },
        },
        required: ["providers", "settings"],
        additionalProperties: false,
      },
    },
    configure: {
      input: {
        type: "object",
        properties: {
          claudeKeychain: { type: "boolean" },
          refreshMinutes: { type: "number", enum: [0, 1, 5, 15, 30, 60] },
          showHeader: { type: "boolean" },
        },
        additionalProperties: false,
      },
      output: { type: "object", additionalProperties: false },
    },
  },
  events: {},
})
