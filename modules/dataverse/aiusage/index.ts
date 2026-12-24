/**
 * Copilot Studio and AI: the agents in an environment with their owners, how they sign people in,
 * when they were published and how many conversations they had; and AI Builder models with the
 * credits they used. Reads only.
 *
 * How many credits the tenant has included isn't available through an API the console can read, so
 * the page shows use and links to the licensing pages in the admin centre for the allowance.
 */
import { DATAVERSE, dataverseReader } from "../../../connectors/dataverse/index.js";
import type { Reader } from "../../../platform/connect/contract.js";
import { tablesWorkbook } from "../../../platform/documents/tableexport.js";
import { HttpError, type RouteHandler } from "../../../platform/http/server.js";
import type { ModuleManifest } from "../../../platform/kernel/manifest.js";

const F = "aiusage";
/** Days of conversations and AI Builder use counted. */
export const AI_DAYS = 30;

/** The module's manifest. */
export const AIUSAGE_MANIFEST: ModuleManifest = {
  id: "aiusage",
  version: "1.0.0",
  name: "Copilot Studio & AI",
  dependsOn: [],
  permissions: [{ id: "aiusage.read", name: "See Copilot Studio agents and AI use", description: "See agents, their owners, sign-in and use, and AI Builder models with the credits they used. Reads only." }],
  features: [{ id: F, name: "Copilot Studio & AI", plan: "essentials", useCases: ["aiusage"] }],
  routes: [{ method: "GET", path: "/api/aiusage/report", permission: "aiusage.read", feature: F }],
  pages: [{ route: "#/aiusage", title: "Copilot Studio & AI", group: "Apps & automation", permission: "aiusage.read", feature: F }],
  jobs: [],
  reports: [{ id: "aiusage.report", name: "Copilot Studio & AI", audience: "internal", formats: ["xlsx"], feature: F, description: "Agents with owners, sign-in and conversations, and AI Builder models with credits used.", page: "#/aiusage", route: "/api/aiusage/report", ask: { environment: "environment" } }],
  mcpTools: [],
  useCases: ["aiusage"]
};

const fv = (r: Record<string, unknown>, k: string) => {
  const v = r[`${k}@OData.Community.Display.V1.FormattedValue`];
  return typeof v === "string" ? v : "";
};
const str = (v: unknown) => (typeof v === "string" ? v : "");

/** One Copilot Studio agent. */
export interface Agent { id: string; name: string; owner: string; state: string; signIn: string; open: boolean; published?: string; modified?: string; conversations: number | null; lastConversation?: string; problems: string[] }
/** One AI Builder model. */
export interface AiModel { id: string; name: string; type: string; state: string; owner: string; modified?: string; credits: number; runs: number }

/** Whether an agent's sign-in setting lets anyone with the link talk to it. Pure. */
export function isOpen(signIn: string, code: unknown): boolean {
  return /^no auth|^none$/i.test(signIn) || code === 1;
}

/** What needs attention on one agent. Pure. */
export function agentProblems(a: Pick<Agent, "open" | "published" | "conversations" | "state">): string[] {
  const out: string[] = [];
  if (a.open) out.push("No sign-in: anyone with the link can use it");
  if (!a.published) out.push("Never published");
  if (a.published && a.conversations === 0 && !/inactive|deprovision/i.test(a.state)) out.push(`No conversations in ${AI_DAYS} days`);
  return out;
}

const fetchXml = (x: string) => encodeURIComponent(x.replace(/\s+/g, " "));

/** Agents and AI Builder use in one environment. Reads only. */
export async function readAiUsage(dv: Reader, now = new Date()): Promise<{ agents: Agent[]; models: AiModel[]; conversationsCounted: boolean; creditsCounted: boolean; totalCredits: number }> {
  const since = new Date(now.getTime() - AI_DAYS * 86_400_000).toISOString().slice(0, 10);
  const [bots, talks, models, events] = await Promise.all([
    dv.all<Record<string, unknown>>("bots?$select=botid,name,statecode,statuscode,publishedon,modifiedon,authenticationmode,_ownerid_value", 1000).catch((e: Error) => {
      if (/bot|Resource not found|0x80060888/i.test(e.message)) return [];
      throw e;
    }),
    dv.get<{ value: { b?: string; n?: number; last?: string }[] }>(`conversationtranscripts?fetchXml=${fetchXml(`<fetch aggregate='true'><entity name='conversationtranscript'>
      <attribute name='conversationtranscriptid' alias='n' aggregate='count'/><attribute name='bot_conversationtranscriptid' alias='b' groupby='true'/>
      <attribute name='createdon' alias='last' aggregate='max'/><filter><condition attribute='createdon' operator='on-or-after' value='${since}'/></filter></entity></fetch>`)}`).then((r) => r.value).catch(() => null),
    dv.all<Record<string, unknown>>("msdyn_aimodels?$select=msdyn_aimodelid,msdyn_name,statecode,modifiedon,_msdyn_templateid_value,_ownerid_value", 1000).catch(() => []),
    dv.get<{ value: { m?: string; c?: number; n?: number }[] }>(`msdyn_aievents?fetchXml=${fetchXml(`<fetch aggregate='true'><entity name='msdyn_aievent'>
      <attribute name='msdyn_creditconsumed' alias='c' aggregate='sum'/><attribute name='msdyn_aieventid' alias='n' aggregate='count'/>
      <attribute name='msdyn_aimodelid' alias='m' groupby='true'/><filter><condition attribute='msdyn_processingdate' operator='on-or-after' value='${since}'/></filter></entity></fetch>`)}`).then((r) => r.value).catch(() => null)
  ]);
  const talkBy = new Map((talks ?? []).map((t) => [str(t.b).toLowerCase(), t]));
  const useBy = new Map((events ?? []).map((e) => [str(e.m).toLowerCase(), e]));
  const agents = bots.map((b) => {
    const id = str(b.botid);
    const signIn = fv(b, "authenticationmode") || String(b.authenticationmode ?? "");
    const t = talkBy.get(id.toLowerCase());
    let conversations: number | null = null;
    if (talks) conversations = Number(t?.n ?? 0);
    const a = {
      id, name: str(b.name), owner: fv(b, "_ownerid_value"), state: fv(b, "statuscode") || fv(b, "statecode"), signIn, open: isOpen(signIn, b.authenticationmode),
      ...(str(b.publishedon) ? { published: str(b.publishedon) } : {}), ...(str(b.modifiedon) ? { modified: str(b.modifiedon) } : {}),
      conversations, ...(t?.last ? { lastConversation: str(t.last) } : {})
    };
    return { ...a, problems: agentProblems(a) };
  }).sort((x, y) => y.problems.length - x.problems.length || x.name.localeCompare(y.name));
  const aiModels = models.map((m) => {
    const id = str(m.msdyn_aimodelid);
    const u = useBy.get(id.toLowerCase());
    return {
      id, name: str(m.msdyn_name), type: fv(m, "_msdyn_templateid_value"), state: fv(m, "statecode"), owner: fv(m, "_ownerid_value"),
      ...(str(m.modifiedon) ? { modified: str(m.modifiedon) } : {}), credits: Math.round(Number(u?.c ?? 0)), runs: Number(u?.n ?? 0)
    };
  }).sort((x, y) => y.credits - x.credits || x.name.localeCompare(y.name));
  return { agents, models: aiModels, conversationsCounted: talks !== null, creditsCounted: events !== null, totalCredits: aiModels.reduce((s, m) => s + m.credits, 0) };
}

const day = (iso?: string) => (iso ? iso.slice(0, 10) : "");

/** The module's route handlers. */
export const AIUSAGE_HANDLERS: Record<string, RouteHandler> = {
  "GET /api/aiusage/report": async (c) => {
    const env = await c.environment(c.query.get("environment"));
    if (env.kind !== "dataverse") throw new HttpError(400, "Copilot Studio agents and AI Builder live in Dataverse environments.");
    const r = await readAiUsage(dataverseReader(env.address, { ...(await c.systems()).use(DATAVERSE), headers: { prefer: 'odata.include-annotations="*",odata.maxpagesize=500' } }));
    if (c.query.get("format") === "xlsx") {
      const file = tablesWorkbook(`Copilot Studio & AI · ${env.name}`, [
        { sheet: "Agents", title: "Copilot Studio agents", columns: ["Agent", "Owner", "Status", "Sign-in", "Published", `Conversations (${AI_DAYS} days)`, "Last conversation", "Needs attention"], rows: r.agents.map((a) => [a.name, a.owner, a.state, a.signIn, day(a.published), a.conversations ?? "", day(a.lastConversation), a.problems.join("; ")]) },
        { sheet: "AI Builder", title: "AI Builder models", columns: ["Model", "Type", "Status", "Owner", "Modified", `Credits (${AI_DAYS} days)`, "Runs"], rows: r.models.map((m) => [m.name, m.type, m.state, m.owner, day(m.modified), m.credits, m.runs]) }
      ]);
      return { file, type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", name: `copilot-ai-${env.id}.xlsx` };
    }
    return { environment: { id: env.id, name: env.name }, days: AI_DAYS, ...r };
  }
};
