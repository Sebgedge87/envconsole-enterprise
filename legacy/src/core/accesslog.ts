import { existsSync } from "node:fs";
import { join } from "node:path";
import { appendSecureLine, dataHome, readSecureLines } from "./secure.js";

/** Who signed in, signed out, was turned away or tried something their role doesn't allow. */
export interface AccessEntry {
  at: string;
  user: string;
  name?: string;
  /** "assistant": a question asked through the MCP connector (Claude.ai, Copilot Studio). */
  event: "sign-in" | "sign-out" | "sign-in refused" | "refused" | "assistant" | "report-run";
  /** The console role they had (or would have had). */
  role?: string;
  detail?: string;
  ip?: string;
}

/** Where the access log (sign-ins, sign-outs, refusals) is kept on this machine: PCX_ACCESS_LOG, or access.log in the client's folder. */
export function accessLogPath(): string {
  return process.env.PCX_ACCESS_LOG ?? join(dataHome(), "access.log");
}

/** Adds one entry; the log is only ever added to. */
export function appendAccess(entry: AccessEntry, path = accessLogPath()): void {
  try {
    appendSecureLine(path, JSON.stringify(entry));
  } catch {
    /* never stop a sign-in because the log couldn't be written */
  }
}

/** The latest entries, newest first. */
export function readAccess(limit = 1000, path = accessLogPath()): AccessEntry[] {
  if (!existsSync(path)) return [];
  const out: AccessEntry[] = [];
  for (const l of readSecureLines(path).slice(-limit)) {
    try {
      out.push(JSON.parse(l) as AccessEntry);
    } catch {
      /* skip a damaged line */
    }
  }
  return out.reverse();
}
