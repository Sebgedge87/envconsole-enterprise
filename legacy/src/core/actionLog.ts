import { existsSync } from "node:fs";
import { join } from "node:path";
import { appendSecureLine, dataHome, readSecureLines } from "./secure.js";

/**
 * The activity log: every change made through the console (what, where, who, why, whether it worked).
 * On your machine it's a file of JSON lines; the hosted site keeps it in the Store (store.ts). The
 * Activity page reads it.
 */

export interface ActionEntry {
  at: string;
  env: string;
  action: string;
  kind: string;
  id: string;
  name: string;
  reason?: string;
  actor?: string;
  source: "cli" | "dashboard";
  ok: boolean;
  error?: string;
  /** The change was to a solution component in a managed environment, so it adds an unmanaged layer. */
  layer?: boolean;
}

/** Where the activity log (every change made through the console) is kept on this machine: PCX_ACTION_LOG, or actions.log in the client's folder. */
export function actionLogPath(): string {
  return process.env.PCX_ACTION_LOG ?? join(dataHome(), "actions.log");
}

/** Local record of every change made through pcx (Dataverse auditing records it server-side too). */
export function appendAction(entry: ActionEntry, path?: string): void {
  if (sink && path === undefined) return sink(entry);
  appendActionToFile(entry, path);
}
/** Adds one change to the activity log file, as a line of JSON. The file is only ever added to. The hosted site uses the Store instead (store.ts). */
export function appendActionToFile(entry: ActionEntry, path = actionLogPath()): void {
  appendSecureLine(path, JSON.stringify(entry));
}

let sink: ((e: ActionEntry) => void) | undefined;
/** Sends changes somewhere other than the file (the hosted site's Table Storage). Undefined goes back to the file. */
export function setActionSink(fn: ((e: ActionEntry) => void) | undefined): void {
  sink = fn;
}

/** The latest changes from the activity log file, oldest first, up to `limit`. Damaged lines are skipped. Used by the Activity page and `pcx activity`. */
export function readActions(limit = 100, path = actionLogPath()): ActionEntry[] {
  if (!existsSync(path)) return [];
  const lines = readSecureLines(path);
  const out: ActionEntry[] = [];
  for (const l of lines.slice(-limit)) {
    try {
      out.push(JSON.parse(l) as ActionEntry);
    } catch {
      /* skip damaged line */
    }
  }
  return out.reverse();
}
