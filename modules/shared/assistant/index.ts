import { catalogue, runner } from "./tools.js";
import { askAssistant, AssistantError, checkAssistantSettings, PROVIDER_PRESETS, type AssistantSettings } from "../../../legacy/src/core/assistant.js";
import { MCP_PROTOCOL, MCP_TOOLS, resultText, type McpDeps } from "../../../legacy/src/mcp/server.js";
import { writeAudit } from "../../../platform/audit/audit.js";
import { can } from "../../../platform/identity/permissions.js";
import type { ModuleManifest } from "../../../platform/kernel/manifest.js";
import { HttpError, type RouteCall, type RouteHandler } from "../../../platform/http/server.js";

const access = { permission: "assistant.read", feature: "assistant" };
const tool = { name: "client_overview", description: "Read saved overview figures for the selected client.",
  inputSchema: { type: "object", properties: {}, additionalProperties: false }, annotations: { readOnlyHint: true } };
export const ASSISTANT_MANIFEST: ModuleManifest = {
  id: "assistant", version: "1.0.0", name: "Assistant & MCP", dependsOn: [],
  permissions: [{ id: access.permission, name: "Use Assistant and MCP", description: "Ask about saved readings you can already see." }],
  features: [{ id: access.feature, name: "Assistant & MCP", plan: "essentials", addOn: "assistant-mcp", useCases: ["assistant","mcp"] }],
  pages: [
    { route: "#/assistant", title: "Assistant", group: "Assistant & MCP", ...access },
    { route: "#/mcp", title: "MCP connector", group: "Assistant & MCP", ...access }
  ],
  routes: [
    { method: "GET", path: "/api/assistant/tools", ...access },
    { method: "POST", path: "/api/assistant/query", changesClientSystem: false, ...access },
    { method: "GET", path: "/api/assistant/readings", ...access },
    { method: "GET", path: "/api/assistant/config", ...access },
    { method: "PUT", path: "/api/assistant/config", permission: "org.manage", feature: access.feature, changesClientSystem: false },
    { method: "POST", path: "/api/assistant/chat", changesClientSystem: false, ...access },
    { method: "POST", path: "/api/assistant/mcp", changesClientSystem: false, ...access }
  ],
  jobs: [], reports: [], mcpTools: [{ name: tool.name, ...access }], useCases: ["assistant","mcp"]
};

const ALL_LEGACY_TOOLS = MCP_TOOLS.map((t) => t.name);

async function readings(c: RouteCall) {
  if (!c.overview) throw new Error("Overview is unavailable.");
  return (await c.overview()).map(({ name, route, value, sub, tone, error }) =>
    ({ name, route, value, sub: error ? "Reading unavailable" : sub, tone }));
}

// Stateless JSON-RPC. The authenticated request supplies the client, never the tool arguments.
async function mcp(c: RouteCall, run: ReturnType<typeof runner>) {
  const msg = c.body as { jsonrpc?: string; method?: string; id?: string | number; params?: { name?: string; arguments?: unknown } };
  const base = { jsonrpc: "2.0", id: msg?.id ?? null };
  const fail = (code: number, message: string) => ({ ...base, error: { code, message } });
  if (msg?.jsonrpc !== "2.0" || typeof msg.method !== "string") return fail(-32600, "Invalid request");
  if (msg.id === undefined) return { file: "", type: "text/plain", status: 202 };
  if (typeof msg.id !== "string" && typeof msg.id !== "number") return fail(-32600, "Invalid id");
  switch (msg.method) {
    case "initialize": return { ...base, result: { protocolVersion: MCP_PROTOCOL, capabilities: { tools: {} },
      serverInfo: { name: "env-console-enterprise", version: "0.1.0" } } };
    case "ping": return { ...base, result: {} };
    case "tools/list": return { ...base, result: { tools: [tool,...catalogue(c)] } };
    case "tools/call": {
      const args = msg.params?.arguments ?? {};
      if (msg.params?.name !== tool.name) {
        try {
          const value=await run(c,msg.params?.name,args);
          return { ...base,result:{content:[{type:"text",text:resultText(value)}]} };
        } catch {
          return fail(-32602,"Check tool availability, environment and arguments.");
        }
      }
      if (typeof args !== "object" || Array.isArray(args) || Object.keys(args).length)
        return fail(-32602, "Use client_overview without arguments.");
      return { ...base, result: { content: [{ type: "text", text: resultText(await readings(c)) }] } };
    }
    default: return fail(-32601, "Method not found");
  }
}

/** Route handlers for Assistant readings, permission-filtered tool queries, model-backed chat and MCP. */
export function ASSISTANT_HANDLERS<R extends { incomplete:boolean; subset:boolean; coverage:{ran:number} }>(
  point:Parameters<typeof runner<R>>[0],
  opts: { fetchImpl?: typeof fetch } = {}
): Record<string, RouteHandler> {
  const run=runner(point);
  return {
    "GET /api/assistant/tools": async c=>catalogue(c),
    "POST /api/assistant/query": async c=>{
      const request=c.body as {name?:unknown;arguments?:unknown};
      return {text:resultText(await run(c,request?.name,request?.arguments))};
    },
    "GET /api/assistant/readings": readings,
    "GET /api/assistant/config": async (c) => {
      const settings = await c.store.getRecord<AssistantSettings>("assistant/settings", "org");
      const key = await c.store.getState("assistant/key");
      return {
        configured: !!settings,
        settings: settings ?? null,
        keySaved: !!key,
        presets: PROVIDER_PRESETS,
        canManage: can(c.ctx, c.access, "org.manage")
      };
    },
    "PUT /api/assistant/config": async (c) => {
      const body = (c.body ?? {}) as { settings?: Partial<AssistantSettings>; key?: unknown; clear?: unknown };
      if (body.clear === true) {
        await c.store.deleteRecord("assistant/settings", "org");
        await c.store.putState("assistant/key", "");
        await writeAudit(c.store, c.ctx, { what: "assistant.config", result: "ok", detail: { cleared: true } });
        return { configured: false, settings: null, keySaved: false };
      }
      let checked: AssistantSettings;
      try {
        checked = checkAssistantSettings(body.settings ?? {});
      } catch (e) {
        if (e instanceof AssistantError) throw new HttpError(400, e.message);
        throw e;
      }
      await c.store.putRecord("assistant/settings", "org", checked);
      if (checked.auth !== "key") {
        await c.store.putState("assistant/key", "");
      } else if (typeof body.key === "string" && body.key.trim()) {
        await c.store.putState("assistant/key", body.key.trim());
      }
      const keySaved = !!(await c.store.getState("assistant/key"));
      await writeAudit(c.store, c.ctx, { what: "assistant.config", result: "ok", detail: { provider: checked.provider, model: checked.model, auth: checked.auth } });
      return { configured: true, settings: checked, keySaved };
    },
    "POST /api/assistant/chat": async (c) => {
      if (!c.ctx.clientId) throw new HttpError(400, "Choose a client first.");
      const settings = await c.store.getRecord<AssistantSettings>("assistant/settings", "org");
      if (!settings) throw new HttpError(400, "Model-backed chat is not configured yet. Ask an organisation admin to configure an AI provider.");
      const body = (c.body ?? {}) as { question?: unknown; history?: unknown };
      const question = typeof body.question === "string" ? body.question.trim() : "";
      if (!question) throw new HttpError(400, "Ask a question.");
      const key = settings.auth === "key" ? (await c.store.getState("assistant/key")) || undefined : undefined;
      if (settings.auth === "key" && !key) throw new HttpError(400, "An API key is required for the configured AI provider.");
      // Expose only Enterprise's client-scoped, permission-filtered read tools (never raw legacy MCP).
      const allowed = catalogue(c);
      const live = [
        {
          name: tool.name,
          title: "Client overview",
          description: tool.description,
          inputSchema: tool.inputSchema,
          call: async () => readings(c)
        },
        ...allowed.map((t) => ({
          name: t.name,
          title: t.name,
          description: t.description ?? "",
          inputSchema: t.inputSchema ?? { type: "object" as const, properties: {} },
          call: async (args: Record<string, unknown>) => run(c, t.name, args)
        }))
      ] as unknown as Parameters<typeof askAssistant>[1]["live"];
      try {
        const answer = await askAssistant(question, {
          settings,
          deps: { config: { environments: [] } } as unknown as McpDeps,
          provider: { ...(key ? { key: async () => key } : {}), ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl as never } : {}) },
          history: body.history,
          exclude: ALL_LEGACY_TOOLS,
          live
        });
        await writeAudit(c.store, c.ctx, { what: "assistant.chat", clientId: c.ctx.clientId, result: "ok", detail: { provider: settings.provider, steps: answer.steps.length } });
        return answer;
      } catch (e) {
        if (e instanceof AssistantError) throw new HttpError(400, e.message);
        throw e;
      }
    },
    "POST /api/assistant/mcp": c=>mcp(c,run)
  };
}
