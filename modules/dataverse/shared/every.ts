/**
 * Reads every Dataverse environment of the current client at once, through the bridge to the
 * original console's code. One environment failing gives an error for that one only; the others
 * still show. Used by the side-by-side pages (Solutions, Apps & features).
 */
import type { DataverseClient } from "../../../legacy/src/core/dataverse.js";
import { legacyClient } from "../../../platform/legacy/bridge.js";
import type { RouteCall } from "../../../platform/http/server.js";
import { HttpError } from "../../../platform/http/server.js";
import type { Environment } from "../../../platform/directory/directory.js";
import { DATAVERSE } from "../../../connectors/dataverse/index.js";

/** An environment as the side-by-side pages show it in a column head. */
export interface EnvHead {
  id: string;
  name: string;
  production: boolean;
}

/** What a side-by-side read answers: the environments, each one's result, and each one's error. */
export interface Every<T> {
  environments: EnvHead[];
  results: Record<string, T>;
  errors: Record<string, string>;
}

/** Runs `read` against each Dataverse environment of the client (in parallel), with a read-only original client. */
export async function everyDataverse<T>(c: RouteCall, read: (client: DataverseClient, env: Environment) => Promise<T>): Promise<Every<T>> {
  if (!c.ctx.clientId) throw new HttpError(400, "Choose a client first.");
  const envs = (await c.directory.environments(c.ctx.clientId)).filter((e) => e.kind === "dataverse");
  const hub = await c.systems();
  const results: Record<string, T> = {};
  const errors: Record<string, string> = {};
  await Promise.all(
    envs.map(async (e) => {
      try {
        results[e.id] = await read(legacyClient(e, { hub, connector: DATAVERSE }), e);
      } catch (err) {
        errors[e.id] = String((err as Error).message ?? err).split("\n")[0]!;
      }
    })
  );
  return { environments: envs.map((e) => ({ id: e.id, name: e.name, production: e.production })), results, errors };
}
