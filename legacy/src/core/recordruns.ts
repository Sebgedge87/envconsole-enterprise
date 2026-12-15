import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { TokenSource } from "./auth.js";
import { CancelledError, requestSignal, type DataverseClient } from "./dataverse.js";
import { environmentId, runStatus, type RunStatus } from "./runs.js";
import { readSecure, writeSecure } from "./secure.js";

/**
 * Every cloud flow run one record started: for each flow with a Dataverse trigger (on the record's
 * table, when given), its runs are read from Power Automate and each run's trigger outputs are checked
 * for the record's ID. Dataverse's own run history doesn't say which record a run was for, so this is
 * the only way to tell. Reads only.
 *
 * On your own machine, the record IDs found in each finished run are kept (one small file per flow),
 * so a second search, for this record or another, only reads the runs that are new.
 */

const FLOW_API = "https://api.flow.microsoft.com";
const FLOW_RESOURCE = "https://service.flow.microsoft.com/";
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const GUIDS = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

/** The Power Automate API refused or failed, with its HTTP status. */
export class FlowApiError extends Error {
  constructor(message: string, readonly status = 0) {
    super(message);
  }
}

export interface RecordRun {
  flowId: string;
  flowName: string;
  runId: string;
  status: RunStatus;
  /** Power Automate's own word for it (Succeeded, Failed, Running, Cancelled…). */
  rawStatus: string;
  start: string;
  end?: string;
  durationMs?: number;
  trigger?: string;
  errorCode?: string;
  errorMessage?: string;
  link?: string;
}

export interface FlowChecked {
  flowId: string;
  name: string;
  /** What starts it, in words. */
  trigger: string;
  on: boolean;
  runsChecked: number;
  matched: number;
  /** Runs whose trigger outputs came from the saved copy. */
  fromSaved: number;
  /** More runs in the period than were checked. */
  more: boolean;
  error?: string;
}

export interface RecordRunsReport {
  env: string;
  recordId: string;
  table?: string;
  since: string;
  runs: RecordRun[];
  flows: FlowChecked[];
  totals: { succeeded: number; failed: number; running: number; cancelled: number; other: number };
  notes: string[];
}

export interface RecordRunsOptions {
  table?: string;
  since: Date;
  /** The end of a chosen date range (not included); runs started then or later are left out. */
  until?: Date;
  tokens: TokenSource;
  signal?: AbortSignal;
  /** Most runs read per flow (newest first). */
  maxRunsPerFlow?: number;
  cacheDir?: string;
  fetchImpl?: Fetch;
  progress?: (p: { flowsTotal: number; flowsDone: number; runsChecked: number; matched: number }) => void;
}

type Fetch = (url: string, init: { method: string; headers: Record<string, string>; signal?: AbortSignal }) => Promise<{ status: number; ok: boolean; text(): Promise<string> }>;

interface FlowDef {
  workflowid: string;
  name: string;
  resourceid?: string | null;
  workflowidunique?: string;
  statecode?: number;
  clientdata?: string | null;
}

interface ApiRun {
  name: string;
  properties?: {
    startTime?: string;
    endTime?: string;
    status?: string;
    code?: string;
    error?: { code?: string; message?: string };
    trigger?: { name?: string; status?: string; outputsLink?: { uri?: string }; code?: string; error?: { code?: string; message?: string } };
  };
}

/** Pulls the Dataverse triggers out of a flow's definition: which table and which change. */
export function dataverseTriggers(clientdata: string | null | undefined): { table?: string; what: string }[] {
  let def: { properties?: { definition?: { triggers?: Record<string, { type?: string; inputs?: { host?: { apiId?: string; connectionName?: string; operationId?: string }; parameters?: Record<string, unknown> } }> } } };
  try {
    def = JSON.parse(clientdata || "{}");
  } catch {
    return [];
  }
  const out: { table?: string; what: string }[] = [];
  for (const tr of Object.values(def.properties?.definition?.triggers ?? {})) {
    const host = tr.inputs?.host ?? {};
    const api = `${host.apiId ?? ""} ${host.connectionName ?? ""}`.toLowerCase();
    if (!api.includes("commondataservice")) continue;
    const p = tr.inputs?.parameters ?? {};
    const table = String(p["subscriptionRequest/entityname"] ?? p.entityName ?? p.table ?? "").toLowerCase() || undefined;
    const msg = Number(p["subscriptionRequest/message"]);
    const what =
      host.operationId === "SubscribeWebhookTrigger"
        ? ({ 1: "Added", 2: "Deleted", 3: "Modified", 4: "Added or modified", 5: "Added or deleted", 6: "Modified or deleted", 7: "Added, modified or deleted" } as Record<number, string>)[msg] ?? "Changed"
        : /selected|getonnewitem|businessevent|action/i.test(host.operationId ?? "")
          ? host.operationId === "GetOnNewItems" ? "Added" : "Run for a selected row or action"
          : host.operationId ?? "Dataverse";
    out.push({ table, what });
  }
  return out;
}

/** What a sign-in chain is for, and the permission an organisation's own app registration needs for it. */
export interface SignInApi {
  name: string;
  permission: string;
}

/**
 * Every way in was tried for an API and none worked. `tries` says, in plain words, why each failed, so the
 * page can show it without Microsoft's codes. The message still starts "none of the ways in can get a … token".
 */
export class SignInChainError extends Error {
  constructor(readonly api: SignInApi, readonly tries: { label: string; reason: string }[]) {
    super(`none of the ways in can get a ${api.name} token. Tried: ${tries.map((t) => `${t.label}: ${t.reason}`).join(" | ")}`);
  }
}

/** A sign-in error as a short plain phrase: refused by Microsoft, not signed in, not installed, or its first sentence without codes. Pure. */
export function plainReason(label: string, e: unknown, api = "this"): string {
  const m = String((e as Error)?.message ?? e);
  if (/AADSTS65002|preauthori/i.test(m)) return `Microsoft doesn't allow it for ${api}`;
  if (/AADSTS65001|consent/i.test(m)) return "an administrator hasn't consented to it yet";
  if (/not recognized|ENOENT|command not found|cannot find|is not installed|No such file|was not found/i.test(m)) return "not installed";
  if (/Connect-AzAccount/i.test(m)) return "not signed in (run Connect-AzAccount)";
  if (/az login|not logged in|No subscription|Please run/i.test(m) || (/sign in/i.test(m) && /Azure CLI/i.test(label))) return "not signed in (run az login)";
  if (/sign(ed)? in|login|expired|AADSTS700082|AADSTS50173/i.test(m)) return "not signed in";
  const first = m.split("\n")[0]!.replace(/AADSTS\d+:?\s*/g, "").replace(/Trace ID.*$/i, "").replace(/Correlation ID.*$/i, "").trim();
  return first.replace(/\.+$/, "").slice(0, 120) || "it didn't work";
}

/**
 * Tokens for an API that Microsoft only lets some of its own apps ask for (Power Automate, Business
 * Central, SharePoint): the Power Platform CLI app the console signs in with isn't one (AADSTS65002), but
 * an organisation's own app, the Azure CLI or Azure PowerShell may be. So each way in is tried in turn,
 * and the first that works is used from then on. Only that API's tokens come this way; everything else
 * still uses your sign-in. When none works it throws a SignInChainError saying why each failed.
 * @param api What the tokens are for, and the permission an organisation's own app registration needs.
 */
export function flowTokenSource(ways: { label: string; tokens: TokenSource }[], api: SignInApi = { name: "Power Automate", permission: "the Power Automate permission Flows.Read.All" }): TokenSource {
  let winner: TokenSource | undefined;
  const never = new Map<string, string>(); // refused for good (not allowed), so not asked again
  return {
    async token(resource: string) {
      if (winner) return winner.token(resource);
      const tries: { label: string; reason: string }[] = [];
      for (const w of ways) {
        const refused = never.get(w.label);
        if (refused) {
          tries.push({ label: w.label, reason: refused });
          continue;
        }
        try {
          const t = await w.tokens.token(resource);
          winner = w.tokens;
          return t;
        } catch (e) {
          const reason = plainReason(w.label, e, api.name);
          if (/AADSTS65002|preauthori/i.test((e as Error).message)) never.set(w.label, reason);
          tries.push({ label: w.label, reason });
        }
      }
      throw new SignInChainError(api, tries);
    }
  };
}

async function flowGet<T>(tokens: TokenSource, url: string, fetchImpl: Fetch, signal?: AbortSignal): Promise<T> {
  let token: string;
  try {
    token = await tokens.token(FLOW_RESOURCE);
  } catch (e) {
    throw new FlowApiError(`Couldn't get permission to read Power Automate: ${(e as Error).message.split("\n")[0]}`);
  }
  const r = await call(url, { Authorization: `Bearer ${token}`, Accept: "application/json" }, fetchImpl, signal);
  return JSON.parse(r) as T;
}

async function call(url: string, headers: Record<string, string>, fetchImpl: Fetch, signal?: AbortSignal): Promise<string> {
  if (signal?.aborted) throw new CancelledError();
  let r;
  let text: string;
  const linked = requestSignal(signal, 60_000);
  try {
    r = await fetchImpl(url, { method: "GET", headers, signal: linked.signal });
    text = await r.text();
  } catch (e) {
    if (signal?.aborted) throw new CancelledError();
    throw e;
  } finally {
    linked.done();
  }
  if (!r.ok) {
    let msg = text;
    try {
      msg = (JSON.parse(text) as { error?: { message?: string } }).error?.message ?? text;
    } catch {
      /* plain text */
    }
    const first = msg.split("\n")[0]!.slice(0, 200);
    if (r.status === 401 || r.status === 403) throw new FlowApiError(`Power Automate refused (${r.status}): you need to own or co-own this flow, or be a System Administrator of the environment. ${first}`, r.status);
    if (r.status === 404) throw new FlowApiError(`Power Automate doesn't know this flow (404). ${first}`, 404);
    throw new FlowApiError(`Power Automate (${r.status}): ${first}`, r.status);
  }
  return text;
}

/** Runs from newest to oldest, until `since` or `max`. */
async function listRuns(tokens: TokenSource, envId: string, flowId: string, since: Date, max: number, fetchImpl: Fetch, signal?: AbortSignal): Promise<{ runs: ApiRun[]; more: boolean }> {
  const runs: ApiRun[] = [];
  let url: string | undefined = `${FLOW_API}/providers/Microsoft.ProcessSimple/environments/${encodeURIComponent(envId)}/flows/${encodeURIComponent(flowId)}/runs?api-version=2016-11-01&$top=50`;
  const from = since.getTime();
  while (url) {
    const page: { value?: ApiRun[]; nextLink?: string } = await flowGet(tokens, url, fetchImpl, signal);
    for (const r of page.value ?? []) {
      if (Date.parse(r.properties?.startTime ?? "") < from) return { runs, more: false };
      if (runs.length >= max) return { runs, more: true };
      runs.push(r);
    }
    url = page.nextLink && page.nextLink.startsWith(FLOW_API) ? page.nextLink : undefined;
  }
  return { runs, more: false };
}

/** Runs `fn` over `items`, a few at a time. */
async function pool<T>(items: T[], size: number, fn: (x: T) => Promise<void>): Promise<void> {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
    while (i < items.length) await fn(items[i++]!);
  }));
}

const FINISHED = /^(succeeded|failed|cancelled|canceled|skipped|timedout|aborted|faulted)$/i;
type SavedFlow = { flowId: string; runs: Record<string, string[]> };

function savedFile(dir: string, envId: string, flowId: string): string {
  return join(dir, envId.replace(/[^a-z0-9-]/gi, "_"), `${flowId.replace(/[^a-z0-9-]/gi, "_")}.json`);
}
function readSaved(dir: string | undefined, envId: string, flowId: string): SavedFlow {
  if (!dir) return { flowId, runs: {} };
  try {
    const f = savedFile(dir, envId, flowId);
    if (existsSync(f)) return JSON.parse(readSecure(f)) as SavedFlow;
  } catch {
    /* start again */
  }
  return { flowId, runs: {} };
}
function writeSaved(dir: string | undefined, envId: string, s: SavedFlow): void {
  if (!dir) return;
  const f = savedFile(dir, envId, s.flowId);
  mkdirSync(join(f, ".."), { recursive: true, mode: 0o700 });
  writeSecure(f, JSON.stringify(s));
}

/** Every cloud flow run that touched one record: finds the flows triggered by its table, then their runs around the record's changes, with each run's status and trigger. The Flow runs for a record page. */
export async function recordRuns(client: DataverseClient, recordId: string, o: RecordRunsOptions): Promise<RecordRunsReport> {
  const id = recordId.trim().replace(/^\{|\}$/g, "").toLowerCase();
  if (!GUID.test(id)) throw new Error("Not a record ID: paste the record's GUID (from its address, ?id=…)");
  const table = o.table?.trim().toLowerCase() || undefined;
  if (table && !/^[a-z0-9_]{1,128}$/.test(table)) throw new Error(`Not a table name: ${table}`);
  const fetchImpl = o.fetchImpl ?? (globalThis.fetch as unknown as Fetch);
  const max = o.maxRunsPerFlow ?? 500;
  const notes: string[] = [];

  const envId = await environmentId(client);
  if (!envId) throw new Error("Couldn't work out this environment's Power Platform ID, which Power Automate needs.");
  const defs = await client.getAll<FlowDef>("workflows?$select=workflowid,name,resourceid,workflowidunique,statecode,clientdata&$filter=category eq 5 and type eq 1", 2000);
  const flows = defs
    .map((d) => ({ d, triggers: dataverseTriggers(d.clientdata).filter((t) => !table || t.table === table) }))
    .filter((x) => x.triggers.length)
    .map(({ d, triggers }) => ({
      flowId: String(d.resourceid || d.workflowidunique || d.workflowid).toLowerCase(),
      name: d.name,
      on: d.statecode === 1,
      trigger: [...new Set(triggers.map((t) => `${t.what}${t.table && !table ? ` (${t.table})` : ""}`))].join(", ")
    }))
    .sort((a, b) => Number(b.on) - Number(a.on) || a.name.localeCompare(b.name));

  const runs: RecordRun[] = [];
  const checked: FlowChecked[] = [];
  let runsChecked = 0;
  let done = 0;
  const tell = () => o.progress?.({ flowsTotal: flows.length, flowsDone: done, runsChecked, matched: runs.length });
  tell();

  await pool(flows, 4, async (f) => {
    const info: FlowChecked = { flowId: f.flowId, name: f.name, trigger: f.trigger, on: f.on, runsChecked: 0, matched: 0, fromSaved: 0, more: false };
    checked.push(info);
    try {
      const listed = await listRuns(o.tokens, envId, f.flowId, o.since, max, fetchImpl, o.signal);
      info.more = listed.more;
      const saved = readSaved(o.cacheDir, envId, f.flowId);
      let changed = false;
      await pool(listed.runs, 8, async (r) => {
        const p = r.properties ?? {};
        let ids = saved.runs[r.name];
        if (ids) info.fromSaved++;
        else {
          const link = p.trigger?.outputsLink?.uri;
          ids = [];
          if (link && /^https:\/\//i.test(link)) {
            // A signed link to the trigger's outputs: no sign-in needed (and none is sent).
            try {
              const text = await call(link, { Accept: "application/json" }, fetchImpl, o.signal);
              ids = [...new Set((text.match(GUIDS) ?? []).map((g) => g.toLowerCase()))].slice(0, 500);
            } catch (e) {
              if (e instanceof CancelledError) throw e;
              ids = [];
            }
          }
          if (FINISHED.test(p.status ?? "") && link) {
            saved.runs[r.name] = ids;
            changed = true;
          }
        }
        info.runsChecked++;
        runsChecked++;
        const start = p.startTime ?? "";
        if (ids.includes(id) && !(o.until && Date.parse(start) >= o.until.getTime())) {
          info.matched++;
          const err = p.error ?? p.trigger?.error;
          const end = p.endTime;
          runs.push({
            flowId: f.flowId,
            flowName: f.name,
            runId: r.name,
            status: runStatus(p.status),
            rawStatus: p.status ?? "",
            start,
            end,
            durationMs: end && start ? Date.parse(end) - Date.parse(start) : undefined,
            trigger: p.trigger?.name,
            errorCode: err?.code ?? (FINISHED.test(p.status ?? "") && /fail/i.test(p.status ?? "") ? p.code : undefined),
            errorMessage: err?.message,
            link: `https://make.powerautomate.com/environments/${envId}/flows/${f.flowId}/runs/${encodeURIComponent(r.name)}`
          });
        }
        if (runsChecked % 10 === 0) tell();
      });
      if (changed) {
        // Forget runs older than Power Automate keeps (28 days), so the file doesn't grow for ever.
        const keep = new Set(listed.runs.map((r) => r.name));
        if (!listed.more && o.since.getTime() <= Date.now() - 27 * 86_400_000) for (const k of Object.keys(saved.runs)) if (!keep.has(k)) delete saved.runs[k];
        writeSaved(o.cacheDir, envId, saved);
      }
    } catch (e) {
      if (e instanceof CancelledError) throw e;
      info.error = (e as Error).message.split("\n")[0];
    }
    done++;
    tell();
  });

  runs.sort((a, b) => b.start.localeCompare(a.start));
  checked.sort((a, b) => b.matched - a.matched || Number(b.on) - Number(a.on) || a.name.localeCompare(b.name));
  const totals = { succeeded: 0, failed: 0, running: 0, cancelled: 0, other: 0 };
  for (const r of runs) totals[r.status]++;
  if (!flows.length) notes.push(table ? `No cloud flow in this environment is started by a change to ${table}.` : "No cloud flow in this environment has a Dataverse trigger.");
  const refused = checked.filter((c) => c.error && /refused/.test(c.error)).length;
  if (refused) notes.push(`${refused} flow${refused === 1 ? "'s" : "s'"} runs couldn't be read with your sign-in. Ask the owner to add you as a co-owner, or use an account that's a System Administrator.`);
  if (checked.some((c) => c.more)) notes.push(`Some flows had more than ${max.toLocaleString()} runs in the period; only the newest were checked. Choose a shorter period to go further back.`);
  notes.push("Power Automate keeps run history for 28 days. Only runs this record started are shown (it's found in the trigger's outputs); a flow that only updates the record, started by something else, isn't listed.");
  return { env: client.env.name, recordId: id, table, since: o.since.toISOString(), runs, flows: checked, totals, notes };
}

export interface RunStep {
  name: string;
  status: string;
  start?: string;
  end?: string;
  errorCode?: string;
  errorMessage?: string;
}

/** The steps of one run, in the order they started (to see where a failed run stopped). */
export async function runSteps(client: DataverseClient, flowId: string, runId: string, o: { tokens: TokenSource; signal?: AbortSignal; fetchImpl?: Fetch }): Promise<RunStep[]> {
  if (!GUID.test(flowId)) throw new Error("Not a flow ID");
  if (!/^[0-9a-z]{10,64}$/i.test(runId)) throw new Error("Not a run ID");
  const envId = await environmentId(client);
  if (!envId) throw new Error("Couldn't work out this environment's Power Platform ID.");
  const fetchImpl = o.fetchImpl ?? (globalThis.fetch as unknown as Fetch);
  const steps: RunStep[] = [];
  let url: string | undefined = `${FLOW_API}/providers/Microsoft.ProcessSimple/environments/${encodeURIComponent(envId)}/flows/${flowId}/runs/${runId}/actions?api-version=2016-11-01`;
  while (url && steps.length < 1000) {
    const page: { value?: { name: string; properties?: { status?: string; startTime?: string; endTime?: string; code?: string; error?: { code?: string; message?: string } } }[]; nextLink?: string } = await flowGet(o.tokens, url, fetchImpl, o.signal);
    for (const a of page.value ?? []) {
      const p = a.properties ?? {};
      steps.push({ name: a.name.replace(/_/g, " "), status: p.status ?? "", start: p.startTime, end: p.endTime, errorCode: p.error?.code ?? (/fail/i.test(p.status ?? "") ? p.code : undefined), errorMessage: p.error?.message });
    }
    url = page.nextLink && page.nextLink.startsWith(FLOW_API) ? page.nextLink : undefined;
  }
  return steps.sort((a, b) => (a.start ?? "").localeCompare(b.start ?? ""));
}
