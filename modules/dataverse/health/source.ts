import type { Reader } from "../../../platform/connect/contract.js";
import { catalogue } from "./catalogue.js";
import type { Finding } from "./deprecated.js";

class IncompleteList extends Error {}

type Outcome = Pick<Finding, "rating" | "detail" | "recommendation">;
export interface RootRole { roleid: string; _roletemplateid_value?: string | null }
export interface Evidence { item: string; detail: string }
export interface RunContext {
  evidence?: Map<string, Evidence[]>;
  stopped(): boolean;
  production?: boolean;
  rootRoles?: RootRole[];
  counts?: Map<string, number>;
  tables?: string[];
}
export interface Source {
  ids: string[];
  read(reader: Reader, selected: Set<string>, context: RunContext): Promise<Finding[]>;
}

/** Associate each result with its catalogue entry. A failed read never clears an earlier finding. */
export function source(ids: string[], permission: string, read: (reader: Reader, selected: Set<string>, context: RunContext) => Promise<Outcome[]>): Source {
  const checks = ids.map((id) => {
    const check = catalogue.find((c) => c.id === id);
    if (!check) throw new Error("Unknown health check " + id);
    return check;
  });
  return { ids, async read(reader, selected, context) {
    const result = await read(reader, selected, context).catch((error) => error instanceof IncompleteList
      ? checks.map(() => unavailable(error.message)) : []);
    return checks.map(({ id, name }, i) => ({
      id, title: name, ...(result[i] ?? unavailable("Check read access to " + permission + " and try again."))
    }));
  } };
}

/** Reject truncated lists rather than scoring incomplete counts. */
export async function list<T>(reader: Reader, path: string, limit = 20000): Promise<T[]> {
  const values = await reader.all<T>(path, limit + 1);
  if (values.length > limit) throw new IncompleteList("More than " + limit.toLocaleString("en-GB") + " records matched. The result would be incomplete.");
  return values;
}

/** Provide a reason without copying connector errors into history. */
export function unavailable(detail: string): Outcome {
  return { rating: "not-run", detail };
}

/** Apply the check thresholds to an aggregate without storing any tenant records. */
export function result(detail: string, advice: string, amber: boolean, red = false): Outcome {
  return { ...(amber || red ? { recommendation: advice } : {}), rating: red ? "red" : amber ? "amber" : "green", detail: amber || red ? detail + " " + advice : detail };
}


/** Keep bounded internal evidence separate from the summary and downloadable reports. */
export function capture(context: RunContext, id: string, rows: Evidence[]) {
  if (!context.evidence || !rows.length) return;
  context.evidence.set(id, rows.slice(0, 100).map(row => ({
    item: row.item.slice(0, 240), detail: row.detail.slice(0, 240)
  })));
}
