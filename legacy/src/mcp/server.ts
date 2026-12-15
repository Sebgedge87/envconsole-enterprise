import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import { findEnv, type EnvConfig, type PcxConfig } from "../core/config.js";
import type { Store } from "../core/store.js";
import type { Workspace } from "../core/environments.js";
import { healthTrend } from "../core/healthtrend.js";
import { listDiscoveries } from "../core/cmdb.js";
import { loadReleasePlans, releaseImpact, snapshotProducts } from "../core/releaseplans.js";
import { DEPARTMENTS, departmentDigest, loadMessageCenter, mcOrder, wantedBy } from "../core/messagecenter.js";
import { clientDigestMessage, DIGEST_ROLES, digestMessage, listDigests } from "../core/digest.js";
import { loadExpiring } from "../core/expiring.js";
import { monthDays, monthlyAudits } from "../core/changes.js";
import { compareEnvironments, SECTIONS } from "../core/envcompare.js";
import { improvementsReport } from "../core/improvements.js";
import { keptSourceLoads, perfSites, type PerfKind, type PerfSource } from "../core/usage.js";

/**
 * A read-only MCP (Model Context Protocol) server, so an AI assistant (Claude Desktop, Claude Code, VS Code)
 * can answer questions from what the console keeps: health, release waves, Message Center, the weekly
 * digest, expiring items, changes, monthly audits and improvements, and compare two environments (GET only).
 * It speaks JSON-RPC 2.0 over stdin and stdout, one message a line, with no dependencies. Nothing it offers
 * can change anything: every tool only reads.
 *
 * Started by: `pcx mcp` (cli/index.ts).
 */

/** What the tools read from. */
export interface McpDeps {
  config: PcxConfig;
  store: Store;
  /** A read-only Workspace, for compare_environments (the only tool that reads the environments themselves). */
  ws?: Workspace;
  now?: () => Date;
}

/** A tool's input: JSON Schema for an object of strings, numbers, booleans and lists of strings. */
interface Schema {
  type: "object";
  properties: Record<string, { type: "string" | "number" | "boolean" | "array"; description: string; enum?: string[]; items?: { type: "string"; enum?: string[] }; minimum?: number; maximum?: number; pattern?: string }>;
  required?: string[];
  additionalProperties: false;
}

/** One tool the server offers. */
export interface McpTool {
  name: string;
  title: string;
  description: string;
  inputSchema: Schema;
  run: (args: Record<string, unknown>, deps: McpDeps) => Promise<unknown>;
}

/** The protocol version this server speaks. */
export const MCP_PROTOCOL = "2025-06-18";
/** The most text a tool returns; longer results are cut with a note. */
export const MAX_RESULT = 50_000;

const ENV = { type: "string" as const, description: "The environment's name or label, as list_environments shows it" };
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const today = (d: McpDeps) => (d.now?.() ?? new Date()).toISOString().slice(0, 10);
const envOf = (d: McpDeps, name: unknown): EnvConfig => findEnv(d.config, String(name));
const months = (from: string, to: string) => {
  const out: string[] = [];
  for (let m = from; m <= to && out.length < 25; ) {
    out.push(m);
    const [y, mo] = m.split("-").map(Number) as [number, number];
    m = mo === 12 ? `${y + 1}-01` : `${y}-${String(mo + 1).padStart(2, "0")}`;
  }
  return out;
};

/** The tools: each reads only. */
export const MCP_TOOLS: McpTool[] = [
  {
    name: "list_environments", title: "List environments",
    description: "The Dataverse environments the console looks after: name, label, address and whether it's a managed (production-like) environment. Use the name or label with the other tools.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    run: async (_a, d) => ({ environments: d.config.environments.map((e) => ({ name: e.name, label: e.label ?? e.name, url: e.url, managed: e.managed })) })
  },
  {
    name: "health_summary", title: "Health summary",
    description: "An environment's latest health check: score, overall rating, red/amber/green counts, each area's score, the worst findings, and the change since the run before.",
    inputSchema: { type: "object", properties: { env: ENV }, required: ["env"], additionalProperties: false },
    run: async (a, d) => {
      const env = envOf(d, a.env);
      const points = await healthTrend(d.store, env.url);
      const last = points.at(-1);
      if (!last) return { env: env.label ?? env.name, message: "No health check has been run for this environment yet." };
      const before = points.at(-2);
      const rank = { red: 0, amber: 1, info: 2, green: 3 } as Record<string, number>;
      return {
        env: env.label ?? env.name, ranAt: last.ranAt, score: last.score ?? null, overall: last.overall, partial: last.partial,
        counts: { red: last.red, amber: last.amber, green: last.green },
        previous: before ? { ranAt: before.ranAt, score: before.score ?? null } : null,
        areas: last.areas.map((x) => ({ area: x.name, rating: x.rag, score: x.score ?? null, red: x.red, amber: x.amber, notRun: !!x.notRun })),
        worst: last.findings.filter((f) => !f.error && (f.rag === "red" || f.rag === "amber")).sort((x, y) => (rank[x.rag] ?? 9) - (rank[y.rag] ?? 9)).slice(0, 15).map((f) => ({ check: f.title, area: f.area, rating: f.rag })),
        turnedOff: last.turnedOff ?? []
      };
    }
  },
  {
    name: "health_findings", title: "Health findings",
    description: "Every check in an environment's latest health check with its rating, optionally only one area or one rating.",
    inputSchema: { type: "object", properties: { env: ENV, area: { type: "string", description: "Only this area (its id, for example security, processes, data)" }, rating: { type: "string", enum: ["red", "amber", "green", "info"], description: "Only this rating" } }, required: ["env"], additionalProperties: false },
    run: async (a, d) => {
      const env = envOf(d, a.env);
      const last = (await healthTrend(d.store, env.url)).at(-1);
      if (!last) return { env: env.label ?? env.name, message: "No health check has been run for this environment yet." };
      const list = last.findings.filter((f) => (!a.area || f.area === a.area) && (!a.rating || f.rag === a.rating));
      return { env: env.label ?? env.name, ranAt: last.ranAt, count: list.length, findings: list.slice(0, 300).map((f) => ({ check: f.title, area: f.area, rating: f.rag, notRun: !!f.error })) };
    }
  },
  {
    name: "release_wave", title: "Release wave impact",
    description: "What's coming in Microsoft's release plans that affects an environment: features in its Microsoft apps, which turn on by themselves, which of its own components they touch, and which Microsoft has confirmed in Message Center.",
    inputSchema: { type: "object", properties: { env: ENV, days: { type: "number", minimum: 7, maximum: 730, description: "How far ahead to look, in days (default 180)" } }, required: ["env"], additionalProperties: false },
    run: async (a, d) => {
      const env = envOf(d, a.env);
      const { meta, items } = await loadReleasePlans(d.store);
      if (!meta) return { message: "Microsoft's release plans haven't been imported yet (Release wave impact page)." };
      const [snap] = await listDiscoveries(d.store, env.url, 1);
      if (!snap) return { message: `There's no configuration discovery snapshot for ${env.label ?? env.name} yet.` };
      const impacts = releaseImpact(items, snap, today(d), { horizonDays: Number(a.days ?? 180) });
      const mc = (await loadMessageCenter(d.store))?.messages ?? [];
      return {
        env: env.label ?? env.name, plansImported: meta.importedAt, snapshotAt: snap.capturedAt, products: snapshotProducts(snap),
        counts: { coming: impacts.length, automatic: impacts.filter((i) => i.automatic).length, touchYourComponents: impacts.filter((i) => i.components.length).length },
        features: impacts.map((i) => ({
          product: i.item.product, feature: i.item.feature, turnsOn: i.automatic ? "by itself" : "when someone turns it on", next: i.next ?? null, wave: i.item.wave,
          yourComponents: i.components.map((c) => `${c.type}: ${c.name}${c.table ? ` (${c.table})` : ""}`).concat(i.more ? [`and ${i.more} more`] : []),
          messageCenter: mc.filter((m) => m.plans?.includes(i.item.id)).map((m) => ({ id: m.id, actBy: m.actBy ?? null }))
        }))
      };
    }
  },
  {
    name: "message_center", title: "Message Center posts",
    description: "Microsoft 365 Message Center posts about Dynamics 365, Power Platform, Business Central and Power BI: tags, act-by dates, services and a summary. Optionally for one department, or only those with a date to act by.",
    inputSchema: { type: "object", properties: {
      department: { type: "string", enum: DEPARTMENTS, description: "Only posts for this department" },
      days: { type: "number", minimum: 1, maximum: 90, description: "Posts changed in the last N days (default 30); posts with a future act-by date are always included" },
      actByOnly: { type: "boolean", description: "Only posts with a date to act by" }
    }, additionalProperties: false },
    run: async (a, d) => {
      const r = await loadMessageCenter(d.store);
      if (!r) return { message: "Message Center hasn't been read yet (the daily run reads it; it needs ServiceMessage.Read.All)." };
      const since = new Date((d.now?.() ?? new Date()).getTime() - Number(a.days ?? 30) * 86_400_000).toISOString().slice(0, 10);
      const list = r.messages.filter((m) => (m.updated >= since || (m.actBy && m.actBy >= today(d))) && (!a.actByOnly || m.actBy) && (!a.department || wantedBy(String(a.department), m))).sort(mcOrder);
      return { checkedAt: r.checkedAt, lastError: r.error ?? null, count: list.length, posts: list.map((m) => ({ id: m.id, title: m.title, tags: m.tags, area: m.area, actBy: m.actBy ?? null, majorChange: m.isMajorChange, updated: m.updated, summary: m.summary, link: m.link })) };
    }
  },
  {
    name: "weekly_digest", title: "Weekly digest",
    description: "The latest weekly digest of Microsoft and community news and Message Center posts: for the whole team, one department, one role, or one client environment.",
    inputSchema: { type: "object", properties: {
      department: { type: "string", enum: DEPARTMENTS, description: "One department's version" },
      role: { type: "string", enum: DIGEST_ROLES.map((r) => r.name), description: "One role's version" },
      env: { type: "string", description: "A client version for this environment" }
    }, additionalProperties: false },
    run: async (a, d) => {
      const [w] = await listDigests(d.store, 1);
      if (!w) return { message: "No weekly digest has been made yet." };
      const mc = (await loadMessageCenter(d.store))?.messages ?? [];
      const { items: plans } = await loadReleasePlans(d.store);
      if (a.department) return departmentDigest(String(a.department), mc, { from: w.from, to: w.to, digest: w });
      if (a.env) {
        const env = envOf(d, a.env);
        const [snap] = await listDiscoveries(d.store, env.url, 1);
        if (!snap) return { message: `There's no configuration discovery snapshot for ${env.label ?? env.name} yet.` };
        return clientDigestMessage(w, plans, snap, env.label ?? env.name);
      }
      return digestMessage(w, plans, { role: a.role ? String(a.role) : undefined, mc });
    }
  },
  {
    name: "expiring", title: "Expiring and broken",
    description: "App registration secrets and certificates, Key Vault items, trial environments, broken connections and firing Azure alerts, from the last daily check, each with where to fix it.",
    inputSchema: { type: "object", properties: { withinDays: { type: "number", minimum: 1, maximum: 365, description: "Only items expiring within N days (default 90); expired, broken and firing are always included" } }, additionalProperties: false },
    run: async (a, d) => {
      const r = await loadExpiring(d.store);
      if (!r) return { message: "Expiring items haven't been checked yet." };
      const within = Number(a.withinDays ?? 90);
      const items = r.items.filter((i) => i.status === "expired" || i.status === "broken" || i.status === "firing" || (i.days !== undefined && i.days <= within));
      return { checkedAt: r.checkedAt, notRead: r.errors, count: items.length, items };
    }
  },
  {
    name: "changes", title: "What changed",
    description: "What changed in an environment's configuration between two days (from the daily snapshots): solutions, components, processes switched on or off and environment settings.",
    inputSchema: { type: "object", properties: { env: ENV, from: { type: "string", pattern: DAY.source, description: "First day, YYYY-MM-DD" }, to: { type: "string", pattern: DAY.source, description: "Last day, YYYY-MM-DD (default today)" } }, required: ["env", "from"], additionalProperties: false },
    run: async (a, d) => {
      const env = envOf(d, a.env);
      const from = String(a.from);
      const to = a.to ? String(a.to) : today(d);
      if (to < from) throw new Error("to is before from");
      const days = (await Promise.all(months(from.slice(0, 7), to.slice(0, 7)).map((m) => monthDays(d.store, env.url, m)))).flat().filter((x) => x.id >= from && x.id <= to);
      return { env: env.label ?? env.name, from, to, daysRecorded: days.length, total: days.reduce((n, x) => n + x.counts.total, 0), days: days.map((x) => ({ day: x.id, counts: x.counts, changes: x.changes.slice(0, 100) })) };
    }
  },
  {
    name: "compare_environments", title: "Compare two environments",
    description: "Everything that differs between two environments: settings, Microsoft apps, model-driven apps, solutions, processes on or off, data model, roles and privileges, variables, connection references and Power Pages. Reads both environments (GET only), so it can take a minute.",
    inputSchema: { type: "object", properties: { a: ENV, b: ENV, sections: { type: "array", items: { type: "string", enum: SECTIONS.map((s) => s.id) }, description: "Only these sections (default all)" } }, required: ["a", "b"], additionalProperties: false },
    run: async (a, d) => {
      if (!d.ws) throw new Error("Comparing needs the environments, which this server can't reach.");
      if (!d.ws.readOnly) throw new Error("The MCP server only reads: give it a read-only Workspace.");
      const r = await compareEnvironments(d.ws.client(envOf(d, a.a)), d.ws.client(envOf(d, a.b)), { only: (a.sections as string[] | undefined)?.length ? (a.sections as string[]) : undefined });
      return { ...r, sections: r.sections.map((s) => ({ ...s, differences: s.differences.slice(0, 150), more: Math.max(0, s.differences.length - 150) })) };
    }
  },
  {
    name: "improvements", title: "Improvements",
    description: "What got better over a span of months: health score and checks fixed, licences freed, process completion and estimated time saved, for each environment.",
    inputSchema: { type: "object", properties: { from: { type: "string", pattern: MONTH.source, description: "First month, YYYY-MM" }, to: { type: "string", pattern: MONTH.source, description: "Last month, YYYY-MM (default this month)" } }, required: ["from"], additionalProperties: false },
    run: async (a, d) => improvementsReport(d.store, d.config.environments, String(a.from), a.to ? String(a.to) : today(d).slice(0, 7))
  },
  {
    name: "monthly_audit", title: "Monthly audit",
    description: "An environment's monthly audit: health score, what changed, sign-ins, storage and release plans coming, for a month (default the latest audited).",
    inputSchema: { type: "object", properties: { env: ENV, month: { type: "string", pattern: MONTH.source, description: "YYYY-MM" } }, required: ["env"], additionalProperties: false },
    run: async (a, d) => {
      const env = envOf(d, a.env);
      const audits = await monthlyAudits(d.store, env.url);
      const audit = a.id ? audits.find((x) => x.id === a.id) : audits.sort((x, y) => y.id.localeCompare(x.id))[0];
      return audit ?? { message: a.id ? `${env.label ?? env.name} wasn't audited for ${String(a.id)}.` : `${env.label ?? env.name} hasn't been audited yet.`, audited: audits.map((x) => x.id) };
    }
  },
  {
    name: "page_performance", title: "Page performance",
    description: "How fast pages load and how much they're used, by month, from what the console kept from Application Insights: a Dataverse environment's model-driven apps (with its apps and tables, such as Contact forms and views), a Business Central environment's pages and sign-ins, or a Power Pages site's pages and failed requests. The latest month has the slowest and busiest pages.",
    inputSchema: { type: "object", properties: { source: { type: "string", enum: ["dataverse", "bc", "site"], description: "dataverse (default), bc (Business Central) or site (Power Pages)" }, name: { type: "string", description: "The environment's name or label, the Business Central environment's name, or the site's name" }, months: { type: "number", minimum: 1, maximum: 24, description: "How many months back (default 6)" } }, required: ["name"], additionalProperties: false },
    run: async (a, d) => {
      const kind = (a.source ?? "dataverse") as PerfKind;
      const name = String(a.name);
      let src: PerfSource;
      if (kind === "dataverse") src = { kind, id: envOf(d, name).url };
      else if (kind === "bc") {
        const bc = (d.config.bcEnvironments ?? []).find((n) => n.toLowerCase() === name.toLowerCase());
        if (!bc) throw new Error(`${name} isn't one of the Business Central environments chosen (${(d.config.bcEnvironments ?? []).join(", ") || "none"}).`);
        src = { kind, id: bc };
      } else {
        const site = (await perfSites(d.store)).find((n) => n.toLowerCase() === name.toLowerCase());
        if (!site) throw new Error(`No Power Pages site called ${name} is connected (${(await perfSites(d.store)).join(", ") || "none"}).`);
        src = { kind, id: site };
      }
      const kept = (await keptSourceLoads(d.store, src)).slice(-Number(a.months ?? 6));
      if (!kept.length) return { source: kind, name, message: "No page loads kept yet. Connect Application Insights on the Usage & performance page; finished months are kept from then on." };
      return { source: kind, name, months: kept };
    }
  }
];

/** Checks a tool's arguments against its schema; the message says what's wrong. Pure. */
export function checkArgs(schema: Schema, args: unknown): Record<string, unknown> {
  if (args === undefined || args === null) args = {};
  if (typeof args !== "object" || Array.isArray(args)) throw new Error("arguments must be an object");
  const a = args as Record<string, unknown>;
  for (const k of schema.required ?? []) if (a[k] === undefined || a[k] === "") throw new Error(`${k} is required`);
  for (const [k, v] of Object.entries(a)) {
    const p = schema.properties[k];
    if (!p) throw new Error(`unknown argument: ${k}`);
    if (v === undefined) continue;
    if (p.type === "array") {
      if (!Array.isArray(v) || v.some((x) => typeof x !== "string")) throw new Error(`${k} must be a list of strings`);
      const bad = v.find((x) => p.items?.enum && !p.items.enum.includes(x));
      if (bad !== undefined) throw new Error(`${k}: ${bad} isn't one of ${p.items!.enum!.join(", ")}`);
      continue;
    }
    if (typeof v !== p.type) throw new Error(`${k} must be a ${p.type}`);
    if (p.enum && !p.enum.includes(v as string)) throw new Error(`${k} must be one of: ${p.enum.join(", ")}`);
    if (p.pattern && !new RegExp(p.pattern).test(v as string)) throw new Error(`${k} isn't in the right form (${p.description})`);
    if (typeof v === "number" && ((p.minimum !== undefined && v < p.minimum) || (p.maximum !== undefined && v > p.maximum))) throw new Error(`${k} must be ${p.minimum}-${p.maximum}`);
  }
  return a;
}

/** A result as tool text, cut to MAX_RESULT characters with a note. Pure. */
export function resultText(value: unknown): string {
  const t = JSON.stringify(value, null, 1);
  return t.length <= MAX_RESULT ? t : `${t.slice(0, MAX_RESULT)}\n…cut: the full result is ${t.length} characters. Ask for less (one area, a shorter period, fewer sections).`;
}

type Rpc = { jsonrpc?: string; id?: string | number | null; method?: string; params?: Record<string, unknown> };
const reply = (id: Rpc["id"], result: unknown) => ({ jsonrpc: "2.0", id, result });
const fail = (id: Rpc["id"], code: number, message: string) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });

/**
 * Answers one JSON-RPC message: initialize, ping, tools/list and tools/call. Notifications (no id) get no
 * answer. A tool that fails returns its message as an error result, so the assistant can say why.
 * `exclude` leaves tools out (the hosted version has no compare_environments).
 */
export async function handleMcp(msg: Rpc, deps: McpDeps, o: { exclude?: string[] } = {}): Promise<object | undefined> {
  const tools = MCP_TOOLS.filter((t) => !o.exclude?.includes(t.name));
  if (!msg || typeof msg !== "object" || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") return fail(msg?.id, -32600, "Invalid request");
  const notification = msg.id === undefined;
  switch (msg.method) {
    case "initialize":
      return reply(msg.id, {
        protocolVersion: MCP_PROTOCOL,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "env-console", title: "Env Console", version: "0.1.0" },
        instructions: "Read-only access to Env Console: the health of each Dataverse environment, release wave impact, Microsoft 365 Message Center posts by department, the weekly digest, expiring secrets and certificates, daily changes, monthly audits, improvements over time, and comparing two environments. Start with list_environments. Nothing here can change anything."
      });
    case "ping":
      return notification ? undefined : reply(msg.id, {});
    case "tools/list":
      return reply(msg.id, { tools: tools.map((t) => ({ name: t.name, title: t.title, description: t.description, inputSchema: t.inputSchema, annotations: { title: t.title, readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } })) });
    case "tools/call": {
      const tool = tools.find((t) => t.name === msg.params?.name);
      if (!tool) return fail(msg.id, -32602, `Unknown tool: ${String(msg.params?.name)}`);
      let args;
      try { args = checkArgs(tool.inputSchema, msg.params?.arguments); } catch (e) { return fail(msg.id, -32602, `${tool.name}: ${(e as Error).message}`); }
      try {
        return reply(msg.id, { content: [{ type: "text", text: resultText(await tool.run(args, deps)) }], isError: false });
      } catch (e) {
        return reply(msg.id, { content: [{ type: "text", text: (e as Error).message.split("\n")[0] }], isError: true });
      }
    }
    default:
      return notification ? undefined : fail(msg.id, -32601, `Method not found: ${msg.method}`);
  }
}

/** Serves MCP over a pair of streams (stdin and stdout for `pcx mcp`), one JSON message a line, until the input ends. */
export async function serveMcp(input: Readable, output: Writable, deps: McpDeps): Promise<void> {
  const lines = createInterface({ input, crlfDelay: Infinity });
  const pending: Promise<void>[] = [];
  for await (const line of lines) {
    if (!line.trim()) continue;
    let msg: Rpc;
    try { msg = JSON.parse(line) as Rpc; } catch { output.write(JSON.stringify(fail(null, -32700, "Parse error")) + "\n"); continue; }
    pending.push(handleMcp(msg, deps).then((r) => { if (r) output.write(JSON.stringify(r) + "\n"); }, (e: Error) => { output.write(JSON.stringify(fail(msg.id, -32603, e.message)) + "\n"); }));
  }
  await Promise.all(pending);
}
