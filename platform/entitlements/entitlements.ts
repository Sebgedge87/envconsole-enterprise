/**
 * Entitlements: which features each client has. An organisation has a plan (Essentials or
 * Professional, with a 30-day Professional trial for new organisations); each client may add the
 * Business Central, SharePoint and Assistant & MCP add-ons, which follow the plan's level.
 * A feature that's off is hidden and refused everywhere; this file is the one place that decides it.
 */
import type { FeaturePlan } from "../kernel/manifest.js";

/** The organisation's plan. */
export interface OrgPlan {
  plan: "essentials" | "professional";
  /** ISO date the Professional trial ends, for new organisations. */
  trialEndsAt?: string;
}

/** What one client has. */
export interface ClientEntitlement {
  clientId: string;
  /** The free Test client (demo data or a sandbox tenant): never uses a place. */
  isTest?: boolean;
  addOns: NonNullable<FeaturePlan["addOn"]>[];
  /** Modules an org admin has switched off for this client, by module id. */
  modulesOff?: string[];
}

/** An environment as far as client places are concerned. */
export interface PlaceEnvironment {
  clientId: string;
  production: boolean;
}

/** The trial length for a new organisation. */
export const TRIAL_DAYS = 30;

/** The plan in force at `now`: Professional while the trial runs, then the organisation's plan. */
export function effectivePlan(org: OrgPlan, now = new Date()): "essentials" | "professional" {
  if (org.trialEndsAt && now.getTime() < Date.parse(org.trialEndsAt)) return "professional";
  return org.plan;
}

/** The plan for a new organisation that starts today: its chosen plan, with Professional for TRIAL_DAYS. */
export function newOrgPlan(plan: OrgPlan["plan"], now = new Date()): OrgPlan {
  return { plan, trialEndsAt: new Date(now.getTime() + TRIAL_DAYS * 86_400_000).toISOString() };
}

/** Whether a feature of a module is on for a client. */
export function isOn(feature: FeaturePlan, moduleId: string, org: OrgPlan, client: ClientEntitlement, now = new Date()): boolean {
  if (client.modulesOff?.includes(moduleId)) return false;
  if (feature.addOn && !client.addOns.includes(feature.addOn)) return false;
  return feature.plan === "essentials" || effectivePlan(org, now) === "professional";
}

/**
 * Client places in use: a client uses a place when it isn't the Test client and has at least one
 * production environment. Non-production environments never use one, so testing is never blocked.
 */
export function placesUsed(clients: ClientEntitlement[], environments: PlaceEnvironment[]): string[] {
  const prod = new Set(environments.filter((e) => e.production).map((e) => e.clientId));
  return clients.filter((c) => !c.isTest && prod.has(c.clientId)).map((c) => c.clientId);
}
