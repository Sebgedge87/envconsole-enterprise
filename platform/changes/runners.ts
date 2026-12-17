/**
 * Change runners: how a module carries out a change later, once it's approved (answer E: once
 * approved, the change is applied, once, exactly as asked). Each module hands the server one runner
 * per change-kind prefix; the runner rebuilds the change kind and its writer from the items stored
 * on the approval, reading the environment again where it needs current ids.
 */
import type { ConnectorHub } from "../connect/hub.js";
import type { Environment } from "../directory/directory.js";
import type { OrgStore } from "../storage/store.js";
import type { TenantContext } from "../tenancy/context.js";
import type { ChangeKind, ItemResult, Writer } from "./changes.js";

/** What a runner gets: the person who asked, and one environment. */
export interface ReplayCall {
  ctx: TenantContext;
  store: OrgStore;
  environment: Environment;
  /** The reason given when it was asked for. */
  reason?: string;
  /** The client's systems, reached as the person who asked. */
  systems: () => Promise<ConnectorHub>;
}

/** The change rebuilt from stored items, ready for the change route. */
export interface Replayed {
  kind: ChangeKind<unknown>;
  items: unknown[];
  writer: Writer<unknown>;
  /** Runs after the change, with its results (for example, saving what "turn everything off" turned off). */
  after?: (results: ItemResult[]) => Promise<void>;
}

/** Rebuilds a change of the given kind id for one environment. */
export type ChangeRunner = (call: ReplayCall, kindId: string, items: unknown[]) => Promise<Replayed>;

/** The runner for a change kind: the one whose prefix is the longest match, or undefined. */
export function findRunner(runners: Record<string, ChangeRunner>, kindId: string): ChangeRunner | undefined {
  const prefix: string | undefined = Object.keys(runners)
    .filter((p) => kindId.startsWith(p))
    .sort((a, b) => b.length - a.length).at(0);
  return prefix === undefined ? undefined : runners[prefix];
}
