/**
 * The processes a data check can be for (cloud flows, classic workflows, plug-in steps and custom
 * APIs), and the queries they run where the console can read them: a flow's "List rows" FetchXML
 * or filter, or its Dataverse trigger's table and filter. Reads only.
 */

/** Reads from the Dataverse Web API (GET only). */
export interface DvReader {
  get<T>(path: string): Promise<T>;
  all<T>(path: string, max?: number): Promise<T[]>;
}

/** A query found in a process. */
export interface FoundQuery {
  /** The step it came from, e.g. "List memberships" or "Trigger". */
  step: string;
  /** Table logical name (or the entity set name, before it's resolved). */
  table: string;
  fetchXml?: string;
  odataFilter?: string;
  /** Columns the step reads or watches. */
  columns?: string[];
  /** The query uses the flow's own expressions (@{...}) that the console can't fill in. */
  dynamic?: boolean;
}

/** A process the console found. */
export interface Process {
  kind: "flow" | "workflow" | "plugin" | "customapi";
  id: string;
  name: string;
  on: boolean;
  /** The table it works on, when known. */
  table?: string;
  /** What starts it, in words. */
  trigger?: string;
  queries: FoundQuery[];
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const LIST_ROWS = new Set(["listrecords", "listrecordswithorganization"]);
const TRIGGER = new Set(["subscribewebhooktrigger", "subscribewebhooktriggerwithorganization"]);
const CHANGE: Record<string, string> = { "1": "created", "2": "deleted", "3": "updated", "4": "created or updated", "5": "created or deleted", "6": "updated or deleted", "7": "created, updated or deleted" };

/**
 * The queries in a cloud flow's definition (`clientdata`): every Dataverse "List rows" step, in any
 * scope, condition or loop, and the Dataverse trigger. Tables are entity set names for List rows. Pure.
 */
export function flowQueries(clientdata: string): { queries: FoundQuery[]; trigger?: string; triggerTable?: string } {
  let def: Obj;
  try { def = ((JSON.parse(clientdata) as Obj).properties as Obj)?.definition as Obj ?? {}; } catch { return { queries: [] }; }
  const queries: FoundQuery[] = [];
  let trigger: string | undefined, triggerTable: string | undefined;
  const params = (step: Obj): Obj => (isObj(step.inputs) && isObj((step.inputs as Obj).parameters) ? ((step.inputs as Obj).parameters as Obj) : {});
  const op = (step: Obj) => String((isObj(step.inputs) && isObj((step.inputs as Obj).host) ? ((step.inputs as Obj).host as Obj).operationId : "") ?? "").toLowerCase();
  const text = (v: unknown) => (typeof v === "string" ? v : undefined);
  for (const [name, t] of Object.entries(isObj(def.triggers) ? def.triggers : {})) {
    if (!isObj(t)) continue;
    if (TRIGGER.has(op(t))) {
      const p = params(t);
      const table = text(p["subscriptionRequest/entityname"]);
      const filter = text(p["subscriptionRequest/filterexpression"]);
      const cols = text(p["subscriptionRequest/filteringattributes"]);
      const scope = text(p["subscriptionRequest/message"]);
      triggerTable = table;
      trigger = `When a ${table ?? "row"} is ${CHANGE[String(scope)] ?? "changed"}`;
      if (table) queries.push({ step: `Trigger (${name.replace(/_/g, " ")})`, table, ...(filter ? { odataFilter: filter } : {}), ...(cols ? { columns: cols.split(",").map((c) => c.trim()).filter(Boolean) } : {}), ...(/@\{|@[a-z]+\(/i.test(filter ?? "") ? { dynamic: true } : {}) });
    } else {
      const type = String(t.type ?? "").toLowerCase();
      if (type === "recurrence") trigger = "On a schedule";
      else if (type === "request") trigger = "When called (HTTP or another flow)";
      else if (type) trigger = `Trigger: ${t.type}`;
      else trigger = undefined;
    }
  }
  const walk = (actions: unknown) => {
    if (!isObj(actions)) return;
    for (const [name, a] of Object.entries(actions)) {
      if (!isObj(a)) continue;
      if (LIST_ROWS.has(op(a))) {
        const p = params(a);
        const table = text(p.entityName) ?? "";
        const fetchXml = text(p.fetchXml), filter = text(p.$filter), select = text(p.$select);
        const all = `${fetchXml ?? ""}${filter ?? ""}`;
        const valueFor2 = () => {
          if (fetchXml) return { fetchXml };
          if (filter) return { odataFilter: filter };
          return {};
        };
        queries.push({ step: name.replace(/_/g, " "), table, ...valueFor2(), ...(select ? { columns: select.split(",").map((c) => c.trim()).filter(Boolean) } : {}), ...(/@\{|@[a-z]+\(/i.test(all) ? { dynamic: true } : {}) });
      }
      walk(a.actions);
      if (isObj(a.else)) walk((a.else as Obj).actions);
      if (isObj(a.cases)) for (const c of Object.values(a.cases)) if (isObj(c)) walk(c.actions);
      if (isObj(a.default)) walk((a.default as Obj).actions);
    }
  };
  walk(def.actions);
  return { queries, ...(trigger ? { trigger } : {}), ...(triggerTable ? { triggerTable } : {}) };
}

/** Every process in an environment that a check can be for, with the queries found. Reads only. */
export async function listProcesses(dv: DvReader): Promise<{ processes: Process[]; errors: string[] }> {
  const errors: string[] = [];
  const safe = async <T>(what: string, f: () => Promise<T[]>): Promise<T[]> => { try { return await f(); } catch (e) { errors.push(`${what}: ${(e as Error).message}`); return []; } };
  const [flows, workflows, steps, apis, sets] = await Promise.all([
    safe("Cloud flows", () => dv.all<Obj>("workflows?$select=workflowid,name,statecode,clientdata,primaryentity&$filter=category eq 5", 1000)),
    safe("Classic workflows", () => dv.all<Obj>("workflows?$select=workflowid,name,statecode,primaryentity,ondemand,triggeroncreate,triggerondelete,triggeronupdateattributelist&$filter=category eq 0 and type eq 1", 1000)),
    safe("Plug-in steps", () => dv.all<Obj>("sdkmessageprocessingsteps?$select=sdkmessageprocessingstepid,name,statecode,filteringattributes,stage,mode&$expand=sdkmessageid($select=name),sdkmessagefilterid($select=primaryobjecttypecode)&$filter=customizationlevel eq 1 and ishidden/Value eq false", 2000)),
    safe("Custom APIs", () => dv.all<Obj>("customapis?$select=customapiid,uniquename,displayname,boundentitylogicalname,bindingtype,statecode", 1000)),
    safe("Tables", () => dv.get<{ value: Obj[] }>("EntityDefinitions?$select=LogicalName,EntitySetName").then((r) => r.value))
  ]);
  const bySet = new Map(sets.map((s) => [String(s.EntitySetName).toLowerCase(), String(s.LogicalName)]));
  const logical = (t: string) => bySet.get(t.toLowerCase()) ?? t.toLowerCase();
  const out: Process[] = [];
  for (const f of flows) {
    const found = flowQueries(String(f.clientdata ?? ""));
    const queries = found.queries.map((q) => ({ ...q, table: q.step.startsWith("Trigger") ? q.table.toLowerCase() : logical(q.table) }));
    const valueFor = () => {
      if (found.triggerTable) return { table: found.triggerTable.toLowerCase() };
      if (queries[0]) return { table: queries[0].table };
      return {};
    };
    out.push({ kind: "flow", id: String(f.workflowid), name: String(f.name), on: f.statecode === 1, ...valueFor(), ...(found.trigger ? { trigger: found.trigger } : {}), queries });
  }
  for (const w of workflows) {
    const when = [w.ondemand && "on demand", w.triggeroncreate && "when created", w.triggeronupdateattributelist && `when ${String(w.triggeronupdateattributelist).split(",").slice(0, 4).join(", ")} change`, w.triggerondelete && "when deleted"].filter(Boolean).join(", ");
    const table = String(w.primaryentity ?? "").toLowerCase();
    out.push({ kind: "workflow", id: String(w.workflowid), name: String(w.name), on: w.statecode === 1, ...(table && table !== "none" ? { table } : {}), ...(when ? { trigger: `Runs ${when}` } : {}), queries: [] });
  }
  for (const s of steps) {
    const message = String((s.sdkmessageid as Obj | undefined)?.name ?? "");
    const table = String((s.sdkmessagefilterid as Obj | undefined)?.primaryobjecttypecode ?? "").toLowerCase();
    const cols = typeof s.filteringattributes === "string" && s.filteringattributes ? s.filteringattributes.split(",").map((c) => c.trim()) : undefined;
    out.push({ kind: "plugin", id: String(s.sdkmessageprocessingstepid), name: String(s.name), on: s.statecode === 0, ...(table && table !== "none" ? { table } : {}), trigger: `${message}${table && table !== "none" ? (" of " + table) : ""}${cols ? (" (" + cols.join(", ") + ")") : ""}`, queries: table && table !== "none" && cols ? [{ step: "Filtering columns", table, columns: cols }] : [] });
  }
  for (const a of apis) {
    const table = String(a.boundentitylogicalname ?? "").toLowerCase();
    out.push({ kind: "customapi", id: String(a.customapiid), name: String(a.displayname || a.uniquename), on: a.statecode === 0, ...(table ? { table } : {}), trigger: `Called as ${a.uniquename}`, queries: [] });
  }
  out.sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name));
  return { processes: out, errors };
}
