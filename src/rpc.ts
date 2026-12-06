import { Rpc } from "@opencode/plugin/rpc"

export type UsageWindow = {
  id: string
  label: string
  usedPercent: number
  /** ISO timestamp. */
  resetsAt?: string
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

/** `claudeKeychain` is null where the Keychain lookup isn't supported. */
export type UsageOutput = { providers: ProviderResult[]; settings: { claudeKeychain: boolean | null } }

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
            properties: { claudeKeychain: { type: ["boolean", "null"] } },
            required: ["claudeKeychain"],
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
        properties: { claudeKeychain: { type: "boolean" } },
        additionalProperties: false,
      },
      output: { type: "object", additionalProperties: false },
    },
  },
  events: {},
})
