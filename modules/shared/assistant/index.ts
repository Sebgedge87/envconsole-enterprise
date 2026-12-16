import { catalogue, runner } from "./tools.js";
import { MCP_PROTOCOL, resultText } from "../../../legacy/src/mcp/server.js";
import type { ModuleManifest } from "../../../platform/kernel/manifest.js";
import type { RouteCall, RouteHandler } from "../../../platform/http/server.js";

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
  routes: [{ method: "GET", path: "/api/assistant/tools", ...access },
    { method: "POST", path: "/api/assistant/query", changesClientSystem: false, ...access },
    { method: "GET", path: "/api/assistant/readings", ...access },
    { method: "POST", path: "/api/assistant/mcp", changesClientSystem: false, ...access }],
  jobs: [], reports: [], mcpTools: [{ name: tool.name, ...access }], useCases: ["assistant","mcp"]
};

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

export function ASSISTANT_HANDLERS<R extends { incomplete:boolean; subset:boolean; coverage:{ran:number} }>(
  point:Parameters<typeof runner<R>>[0]): Record<string, RouteHandler> {
 const run=runner(point);
 return {
  "GET /api/assistant/tools": async c=>catalogue(c),
  "POST /api/assistant/query": async c=>{
    const request=c.body as {name?:unknown;arguments?:unknown};
    return {text:resultText(await run(c,request?.name,request?.arguments))};
  },
  "GET /api/assistant/readings": readings,
  "POST /api/assistant/mcp": c=>mcp(c,run)
};
}
