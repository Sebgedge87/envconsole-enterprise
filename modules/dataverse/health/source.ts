import type { Reader } from "../../../platform/connect/contract.js";
import type { ConnectorHub } from "../../../platform/connect/hub.js";
import type { Environment } from "../../../platform/directory/directory.js";
import type { OrgStore } from "../../../platform/storage/store.js";
import { catalogue } from "./catalogue.js";
import type { Finding } from "./deprecated.js";

class IncompleteList extends Error {}

type Outcome = Pick<Finding, "rating" | "detail" | "support">;
export interface RunContext { stopped(): boolean; tables?: string[]; hub?: ConnectorHub; env?: Environment; store?: OrgStore; clientId?: string }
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
    return checks.map(({ id, name }, i) => {
      const outcome = result[i] ?? unavailable("Check read access to " + permission + " and try again.");
      const notes = outcome.support ?? [{ observation: outcome.detail }];
      return { id, title: name, ...outcome, support: notes.map(note => ({ ...note, source: permission })) };
    });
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
export function result(detail: string, advice: string, amber: boolean, red = false, rule?: string): Outcome {
  const ratingValue = () => {
    if (red) return "red";
    if (amber) return "amber";
    return "green";
  };
  return { support: [{ observation: detail, ...(rule ? { rule } : {}), ...(amber || red ? { advice } : {}) }], rating: ratingValue(), detail: amber || red ? detail + " " + advice : detail };
}
