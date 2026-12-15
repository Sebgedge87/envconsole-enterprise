import type { EnvConfig, PcxConfig } from "./config.js";
import { findEnv } from "./config.js";
import type { DataverseClient } from "./dataverse.js";
import type { TokenSource } from "./auth.js";
import { recordRuns, runSteps } from "./recordruns.js";
import { recordPluginLogs } from "./runs.js";

/**
 * Tools the console's assistant can use that read a client system live, with the signed-in person's own
 * access: what ran on one record. They only read, so they run straight away (no Run click). They aren't
 * in /mcp or `pcx mcp`, which answer from kept data.
 */

/** A tool that reads live. `call` gets checked arguments and returns the answer to show the model. */
export interface LiveTool {
  name: string;
  /** In plain words, for the panel's "Read N things" line. */
  title: string;
  description: string;
  inputSchema: { type: "object"; properties: Record<string, { type: string; description: string; minimum?: number; maximum?: number; pattern?: string }>; required?: string[] };
  call(args: Record<string, unknown>): Promise<unknown>;
}

/** What the record tools need: the config, a read-only client per environment and Power Automate tokens. */
export interface LiveToolDeps {
  config: PcxConfig;
  client(env: EnvConfig): DataverseClient;
  flowTokens: TokenSource;
  cacheDir?: string;
  signal?: AbortSignal;
}

const GUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

/**
 * A record ID and table from what someone pasted: a GUID, or a record's link (…main.aspx?etn=contact&id=…).
 * @throws Error when there's no GUID in it.
 */
export function parseRecord(record: string, table?: string): { id: string; table?: string } {
  const text = record.trim();
  let id: string | undefined;
  let etn: string | undefined;
  let u: URL | undefined;
  if (/^https?:\/\//i.test(text)) { try { u = new URL(text); } catch { /* treated as text */ } }
  if (u) {
    // A link: only its id= is the record (other GUIDs in it, such as appid=, aren't).
    const p = new URLSearchParams(u.search + (u.hash.includes("?") ? `&${u.hash.split("?")[1]}` : ""));
    id = p.get("id")?.match(GUID)?.[0];
    etn = p.get("etn") ?? undefined;
    if (!id) throw new Error("That link isn't to a saved record (it has no id=): open the record and copy its address, or paste its ID.");
  } else id = text.match(GUID)?.[0];
  if (!id) throw new Error("That isn't a record ID or link: paste the record's GUID, or its address with ?id=…");
  const t = (table || etn || "").trim().toLowerCase() || undefined;
  return { id: id.toLowerCase(), table: t };
}

const days = (a: Record<string, unknown>, def: number) => new Date(Date.now() - Math.min(Math.max(Number(a.days ?? def) || def, 1), 30) * 86_400_000);

const ENV = { type: "string", description: "Environment name or label" };
const RECORD = { type: "string", description: "The record's ID (GUID) or its link from the browser's address bar" };
const TABLE = { type: "string", description: "The table's logical name, such as contact or account (optional; read from the link when it has etn=)" };
const DAYS = { type: "number", description: "How many days back to look (1-30, default 7)", minimum: 1, maximum: 30 };

/** The longest a live read may take before the assistant is told to ask for less. */
export const LIVE_TOOL_MS = 90_000;

/** Runs a live read with a time limit, stopping its requests when the limit passes. */
async function limited<T>(d: LiveToolDeps, run: (signal: AbortSignal) => Promise<T>, ms = LIVE_TOOL_MS): Promise<T> {
  const signal = d.signal ? AbortSignal.any([d.signal, AbortSignal.timeout(ms)]) : AbortSignal.timeout(ms);
  try { return await run(signal); }
  catch (e) {
    if (signal.aborted && !d.signal?.aborted) throw new Error(`It took more than ${Math.round(ms / 1000)} seconds. Ask for fewer days, or name the table.`);
    throw e;
  }
}

/** The live record tools for the console's assistant. */
export function recordTools(d: LiveToolDeps): LiveTool[] {
  const envOf = (a: Record<string, unknown>) => findEnv(d.config, String(a.env));
  return [
    {
      name: "record_flow_runs",
      title: "Flow runs for a record",
      description: "Every cloud flow run that one Dataverse record started, read live from Power Automate: each run's flow, status, start, duration, error and link. Use for \"what flows ran on this record?\" or \"why didn't the flow run?\".",
      inputSchema: { type: "object", properties: { env: ENV, record: RECORD, table: TABLE, days: DAYS }, required: ["env", "record"] },
      async call(a) {
        const env = envOf(a);
        const r = parseRecord(String(a.record), a.table as string | undefined);
        const rep = await limited(d, (signal) => recordRuns(d.client(env), r.id, { table: r.table, since: days(a, 7), tokens: d.flowTokens, signal, cacheDir: d.cacheDir, maxRunsPerFlow: 300 }));
        return { ...rep, page: `#/recordruns?env=${encodeURIComponent(env.name)}&record=${r.id}` };
      }
    },
    {
      name: "flow_run_steps",
      title: "Steps of a flow run",
      description: "The steps of one cloud flow run, in order, with each step's status and error: to see where a failed run stopped. Takes the flowId and runId from record_flow_runs.",
      inputSchema: { type: "object", properties: { env: ENV, flow: { type: "string", description: "The flow's ID (flowId from record_flow_runs)" }, run: { type: "string", description: "The run's ID (runId from record_flow_runs)" } }, required: ["env", "flow", "run"] },
      async call(a) {
        const steps = await limited(d, (signal) => runSteps(d.client(envOf(a)), String(a.flow), String(a.run), { tokens: d.flowTokens, signal }));
        return { steps, failedAt: steps.find((s) => /fail/i.test(s.status))?.name };
      }
    },
    {
      name: "record_plugin_logs",
      title: "Plug-in logs for a record",
      description: "Plug-in trace logs and system jobs (async plug-ins, classic workflows, background jobs) for one Dataverse record, read live: each with its plug-in or job, message, status, duration and error. Use for \"what plug-ins ran on this record?\" or \"why did saving it fail?\".",
      inputSchema: { type: "object", properties: { env: ENV, record: RECORD, table: TABLE, days: DAYS }, required: ["env", "record"] },
      async call(a) {
        const env = envOf(a);
        const r = parseRecord(String(a.record), a.table as string | undefined);
        const rep = await limited(d, () => recordPluginLogs(d.client(env), r.id, days(a, 7), { table: r.table, max: 100 }));
        // Traces can be long: keep the start of each, which is where the record's details usually are.
        return { ...rep, logs: rep.logs.map((l) => ({ ...l, trace: l.trace?.slice(0, 1500), exception: l.exception?.slice(0, 2000) })), page: `#/runs?env=${encodeURIComponent(env.name)}` };
      }
    }
  ];
}
