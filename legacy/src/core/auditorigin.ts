import type { DataverseClient } from "./dataverse.js";
import { MS_CODE } from "./firstparty.js";

/**
 * What probably made a change found in the audit log. Dataverse records which account made a change,
 * not which process, so this looks for what was running, or set up to run, at that moment:
 * background jobs on the record, cloud flows running then that work with the table, and plug-in steps
 * and classic workflows registered for that kind of change. Reads only.
 */

export type Likelihood = "ran then" | "running then" | "registered";

export interface OriginCandidate {
  kind: "background job" | "cloud flow" | "plug-in step" | "classic workflow";
  name: string;
  likelihood: Likelihood;
  /** Why it's listed, in words. */
  why: string;
  when?: string;
  link?: string;
  microsoft?: boolean;
}

export interface OriginReport {
  candidates: OriginCandidate[];
  notes: string[];
}

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const fv = (r: Record<string, unknown>, k: string) => r[`${k}@OData.Community.Display.V1.FormattedValue`] as string | undefined;
const MESSAGE: Record<string, string> = { created: "Create", updated: "Update", deleted: "Delete", assigned: "Assign" };
/** Flow trigger "message": create 1, delete 2, update 4 as bits (see cascade.ts). */
const FLOW_MESSAGES: Record<number, number> = { 1: 1, 2: 2, 3: 4, 4: 5, 5: 3, 6: 6, 7: 7 };
const FLOW_BIT: Record<string, number> = { created: 1, deleted: 2, updated: 4, assigned: 4 };

/** Works out what made an audited change: a person in a form, a flow, a plug-in, a workflow, an import or an integration. Looks at who made it and what ran on that table around that time. */
export async function findOrigin(
  client: DataverseClient,
  o: { table: string; recordId?: string; at: string; category: string; columns: string[] }
): Promise<OriginReport> {
  if (!/^[a-z0-9_]{1,128}$/i.test(o.table)) throw new Error(`Not a table name: ${o.table}`);
  if (o.recordId && !GUID.test(o.recordId)) throw new Error("Not a record ID");
  const at = new Date(o.at);
  if (Number.isNaN(at.getTime())) throw new Error("Not a date");
  const table = o.table.toLowerCase();
  const columns = o.columns.filter((c) => /^[a-z0-9_]{1,128}$/i.test(c)).map((c) => c.toLowerCase());
  const t = at.getTime();
  const iso = (ms: number) => new Date(ms).toISOString();
  const candidates: OriginCandidate[] = [];
  const notes: string[] = [];
  const settle = <T>(p: Promise<T>, what: string, fallback: T) => p.catch((e: Error) => { notes.push(`Couldn't check ${what}: ${e.message.split("\n")[0]}`); return fallback; });

  const [bulk, jobs, flows, steps, workflows, setName] = await Promise.all([
    // Jobs that change many records (bulk delete, import, sub-processes) running at that moment, on any record.
    settle(client.getAll<Record<string, unknown>>(`asyncoperations?$select=name,operationtype,statuscode,startedon,completedon&$filter=(operationtype eq 13 or operationtype eq 5 or operationtype eq 17 or operationtype eq 14) and startedon le ${iso(t + 60_000)} and (completedon ge ${iso(t - 60_000)} or completedon eq null)&$orderby=startedon desc`, 50), "bulk jobs", []),
    // Background jobs on this record that were running at that moment (async plug-ins, workflows, system jobs).
    o.recordId
      ? settle(client.getAll<Record<string, unknown>>(`asyncoperations?$select=name,operationtype,statuscode,startedon,completedon,_owningextensionid_value&$filter=_regardingobjectid_value eq ${o.recordId} and startedon le ${iso(t + 60_000)} and (completedon ge ${iso(t - 60_000)} or completedon eq null)&$orderby=startedon desc`, 50), "background jobs", [])
      : Promise.resolve([] as Record<string, unknown>[]),
    // Cloud flows that are switched on, with their definitions (to see whether they use this table).
    settle(client.getAll<{ workflowid: string; name: string; clientdata?: string; _ownerid_value?: string }>("workflows?$select=workflowid,name,clientdata&$filter=category eq 5 and statecode eq 1", 2000), "cloud flows", []),
    // Plug-in steps registered for this kind of change on this table.
    MESSAGE[o.category]
      ? settle(client.getAll<{ name: string; stage: number; mode: number; filteringattributes?: string | null; sdkmessagefilterid?: { primaryobjecttypecode?: string }; plugintypeid?: { typename?: string } }>(
          `sdkmessageprocessingsteps?$select=name,stage,mode,filteringattributes&$expand=sdkmessagefilterid($select=primaryobjecttypecode),plugintypeid($select=typename)&$filter=statecode eq 0 and sdkmessageid/name eq '${MESSAGE[o.category]}'`,
          5000
        ), "plug-in steps", [])
      : Promise.resolve([]),
    // Classic workflows that run on this kind of change on this table.
    settle(client.getAll<{ name: string; primaryentity: string; triggeroncreate?: boolean; triggerondelete?: boolean; triggeronupdateattributelist?: string | null; mode?: number }>(
      `workflows?$select=name,primaryentity,triggeroncreate,triggerondelete,triggeronupdateattributelist,mode&$filter=category eq 0 and type eq 1 and statecode eq 1 and primaryentity eq '${table}'`,
      500
    ), "classic workflows", []),
    settle(client.get<{ EntitySetName: string }>(`EntityDefinitions(LogicalName='${table}')?$select=EntitySetName`).then((d) => d.EntitySetName), "the table", "")
  ]);

  for (const j of bulk) {
    candidates.push({
      kind: "background job",
      name: String(j.name ?? ""),
      likelihood: "running then",
      why: `A ${fv(j, "operationtype") ?? "bulk"} job (it changes many records) was running when the change was made.`,
      when: `${String(j.startedon ?? "")}${j.completedon ? ` – ${String(j.completedon)}` : ""}`
    });
  }
  for (const j of jobs) {
    candidates.push({
      kind: "background job",
      name: String(j.name ?? ""),
      likelihood: "ran then",
      why: `A ${fv(j, "operationtype") ?? "background job"} on this record, ${fv(j, "statuscode")?.toLowerCase() ?? "run"}, running when the change was made.`,
      when: `${String(j.startedon ?? "")}${j.completedon ? ` – ${String(j.completedon)}` : ""}`
    });
  }

  // Which flows use this table: triggered by it, or mention it in their steps.
  const bit = FLOW_BIT[o.category] ?? 0;
  const flowInfo = new Map<string, { name: string; triggered: boolean; uses: boolean }>();
  for (const f of flows) {
    let triggered = false;
    try {
      const def = JSON.parse(f.clientdata ?? "{}") as { properties?: { definition?: { triggers?: Record<string, { inputs?: { parameters?: Record<string, unknown> } }> } } };
      for (const tr of Object.values(def.properties?.definition?.triggers ?? {})) {
        const p = tr.inputs?.parameters ?? {};
        if (String(p["subscriptionRequest/entityname"] ?? "").toLowerCase() === table && (FLOW_MESSAGES[Number(p["subscriptionRequest/message"])] ?? 0) & bit) triggered = true;
      }
    } catch {
      /* unreadable definition */
    }
    const text = (f.clientdata ?? "").toLowerCase();
    const uses = !!setName && (text.includes(`"entityname":"${setName.toLowerCase()}"`) || text.includes(`"${setName.toLowerCase()}"`) || text.includes(`/${setName.toLowerCase()}`));
    if (triggered || uses) flowInfo.set(f.workflowid.toLowerCase(), { name: f.name, triggered, uses });
  }
  if (flowInfo.size) {
    // Runs of those flows that were going on at that moment.
    const runs = await settle(
      client.getAll<{ starttime?: string; endtime?: string; status?: string; _workflow_value?: string; name?: string }>(
        `flowruns?$select=name,starttime,endtime,status,_workflow_value&$filter=starttime le ${iso(t + 30_000)} and starttime ge ${iso(t - 30 * 60_000)}&$orderby=starttime desc`,
        5000
      ),
      "flow runs",
      []
    );
    const seen = new Set<string>();
    for (const r of runs) {
      const id = String(r._workflow_value ?? "").toLowerCase();
      const info = flowInfo.get(id);
      if (!info || seen.has(id)) continue;
      const end = r.endtime ? Date.parse(r.endtime) : Infinity;
      if (end < t - 60_000) continue;
      seen.add(id);
      candidates.push({
        kind: "cloud flow",
        name: info.name,
        likelihood: "running then",
        why: `Was running when the change was made, and ${info.triggered ? "is triggered by this table" : "works with this table"}.`,
        when: `${r.starttime ?? ""}${r.endtime ? ` – ${r.endtime}` : ""}`
      });
    }
    for (const [id, info] of flowInfo) {
      if (seen.has(id) || !info.triggered) continue;
      candidates.push({ kind: "cloud flow", name: info.name, likelihood: "registered", why: `Is triggered by this kind of change on this table, but no run was found at that moment (flow run history may not go back that far).` });
    }
  }

  for (const s of steps) {
    if (s.sdkmessagefilterid?.primaryobjecttypecode !== table) continue;
    const filter = (s.filteringattributes ?? "").toLowerCase().split(",").map((x) => x.trim()).filter(Boolean);
    if (o.category === "updated" && filter.length && columns.length && !filter.some((c) => columns.includes(c))) continue;
    candidates.push({
      kind: "plug-in step",
      name: s.name,
      likelihood: "registered",
      why: `Runs ${s.mode === 1 ? "in the background" : "straight away"} (${s.stage === 10 ? "before checks" : s.stage === 20 ? "before saving" : "after saving"}) when ${table} is ${o.category}${filter.length ? `, for ${filter.slice(0, 5).join(", ")}${filter.length > 5 ? "…" : ""}` : ""}. A plug-in can change records as the person who started it.`,
      microsoft: MS_CODE.test(s.plugintypeid?.typename ?? "")
    });
  }
  for (const w of workflows) {
    const cols = (w.triggeronupdateattributelist ?? "").toLowerCase().split(",").filter(Boolean);
    const fits = o.category === "created" ? w.triggeroncreate : o.category === "deleted" ? w.triggerondelete : o.category === "updated" ? cols.length === 0 ? false : !columns.length || cols.some((c) => columns.includes(c)) : false;
    if (!fits) continue;
    candidates.push({ kind: "classic workflow", name: w.name, likelihood: "registered", why: `Runs when ${table} is ${o.category}${cols.length ? ` (${cols.slice(0, 5).join(", ")})` : ""}${w.mode === 1 ? ", straight away" : ", in the background"}.` });
  }

  const order: Record<Likelihood, number> = { "ran then": 0, "running then": 1, registered: 2 };
  candidates.sort((a, b) => order[a.likelihood] - order[b.likelihood] || Number(!!a.microsoft) - Number(!!b.microsoft) || a.name.localeCompare(b.name));
  notes.push("Dataverse records which account made a change, not which process. These are what was running, or set up to run, at that moment.");
  return { candidates, notes };
}
