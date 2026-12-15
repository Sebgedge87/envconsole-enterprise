import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { PerEnv } from "./multi.js";
import { readSecure, writeSecureAsync } from "./secure.js";

/**
 * The last good answer from each environment for pages that show current state (solutions, flows,
 * security, variables…), kept on your own machine. When an environment can't be reached, its part of
 * the page comes from that copy, marked with when it was saved, instead of only an error.
 */
export interface Saved<T> {
  key: string;
  env: string;
  savedAt: string;
  result: T;
}

const fileFor = (dir: string, key: string, env: string) => join(dir, `${createHash("sha256").update(`${key}|${env}`).digest("hex").slice(0, 40)}.json`);

/** Keeps the last good result per environment on disk: an environment that couldn't be read this time shows its last good copy (and when it was saved) instead of nothing. */
export function withLastGood<T>(dir: string, key: string, per: PerEnv<T>, now = new Date()): PerEnv<T> & { saved?: Record<string, string> } {
  const saved: Record<string, string> = {};
  for (const env of per.environments) {
    const f = fileFor(dir, key, env);
    if (env in per.results) {
      // Written in the background: the copy is only read on a later request that fails.
      writeSecureAsync(f, JSON.stringify({ key, env, savedAt: now.toISOString(), result: per.results[env] } satisfies Saved<T>)).catch(() => {
        /* the copy is a convenience */
      });
    } else if (per.errors[env] && existsSync(f)) {
      try {
        const s = JSON.parse(readSecure(f)) as Saved<T>;
        per.results[env] = s.result;
        saved[env] = s.savedAt;
        per.errors[env] = `${per.errors[env]} · showing the copy saved ${new Date(s.savedAt).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" })}`;
      } catch {
        /* unreadable copy: keep the error */
      }
    }
  }
  return Object.keys(saved).length ? { ...per, saved } : per;
}
