import type { EnvConfig } from "./config.js";
import { DataverseError, type DataverseClient } from "./dataverse.js";
import { mapLimit } from "./util.js";

/**
 * Access check at sign-in: when the dashboard asks you to sign in each time it starts, it then checks
 * each saved environment with that sign-in, and leaves out the ones it refuses (no licence, not a user
 * there, disabled, or no security role), so the dashboard only shows environments you can still use.
 *
 * An environment that can't be reached for another reason (the network, a timeout, the service being
 * down) is kept, so a brief outage doesn't hide it. Reads only (WhoAmI).
 * Where it's used: the sign-in routes in src/server/routes/account.ts, after a sign-in in this run.
 */

/**
 * Whether an error means "this sign-in may not use this environment", rather than "couldn't reach it".
 * Pure.
 */
export function isAccessRefusal(e: unknown): boolean {
  if (e instanceof DataverseError) return e.status === 401 || e.status === 403;
  return /not a member of the organization|user is disabled|no roles|does not have any security role|AADSTS50105|AADSTS53003|access denied/i.test((e as Error)?.message ?? "");
}

/**
 * The saved environments this sign-in can't use, by address (lower case), with why. Checks every
 * environment (WhoAmI, four at a time). Reads only. An environment that hasn't answered within
 * `timeoutMs` (20 seconds) is kept, like one that can't be reached, so one slow environment can't hold up
 * the sign-in.
 *
 * Called by: the sign-in routes in server/routes/account.ts.
 * @param clientFor A Dataverse client for an environment, using the sign-in just made.
 * @param onChecked Called after each environment is checked, with how many are done.
 */
export async function environmentsWithoutAccess(clientFor: (env: EnvConfig) => DataverseClient, envs: EnvConfig[], { timeoutMs = 20_000, onChecked }: { timeoutMs?: number; onChecked?: (done: number) => void } = {}): Promise<Map<string, string>> {
  const refused = new Map<string, string>();
  let done = 0;
  await mapLimit(envs, 4, async (env) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("No answer in time")), timeoutMs); });
      await Promise.race([clientFor(env).get("WhoAmI"), late]);
    } catch (e) {
      if (isAccessRefusal(e)) refused.set(env.url.toLowerCase(), (e as Error).message.split("\n")[0]!.slice(0, 200));
    } finally {
      clearTimeout(timer);
      onChecked?.(++done);
    }
  });
  return refused;
}
