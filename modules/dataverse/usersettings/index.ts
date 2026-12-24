/**
 * User settings: regional formats, time zone, language, records per page and "send email on my behalf"
 * for many people at once, in one or more Dataverse environments.
 *
 * People's current settings are read with GET only and shown first. Applying goes through the change
 * route, one environment per request: a reason every time, approval in production, an audit entry per
 * person, and a record of what each person had before, so the change can be undone.
 */
import { randomBytes } from "node:crypto";
import {
  changesFor, getOrgDefaults, LANGUAGES, listUserSettings, planApply, REGIONS, SETTING_KEYS, TIME_ZONES, validateSettings,
  type FormatSettings, type UserRow, type UserScope
} from "../../../legacy/src/core/usersettings.js";
import { DATAVERSE, dataverseBase } from "../../../connectors/dataverse/index.js";
import { assertGuid } from "../../../platform/connect/contract.js";
import type { ConnectorHub } from "../../../platform/connect/hub.js";
import type { ChangeKind, ItemResult } from "../../../platform/changes/changes.js";
import type { ChangeRunner } from "../../../platform/changes/runners.js";
import type { ChangeTicket } from "../../../platform/changes/writer.js";
import type { Environment } from "../../../platform/directory/directory.js";
import { buildXlsx, type XCell } from "../../../platform/documents/xlsx.js";
import { can } from "../../../platform/identity/permissions.js";
import { legacyClient } from "../../../platform/legacy/bridge.js";
import type { RouteCall, RouteHandler } from "../../../platform/http/server.js";
import { HttpError } from "../../../platform/http/server.js";
import type { ModuleManifest } from "../../../platform/kernel/manifest.js";
import type { OrgStore } from "../../../platform/storage/store.js";
import { everyDataverse } from "../shared/every.js";

const F = "user-settings";
const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

/** The user settings module's manifest. */
export const USERSETTINGS_MANIFEST: ModuleManifest = {
  id: "usersettings",
  version: "1.0.0",
  name: "User settings",
  dependsOn: [],
  permissions: [
    { id: "usersettings.read", name: "See user settings", description: "See people's formats, time zone, language and page size in each environment." },
    { id: "usersettings.change", name: "Change user settings", description: "Apply formats, time zone, language and page size to many people, through the change route." }
  ],
  features: [{ id: F, name: "User settings", plan: "essentials", useCases: ["usersettings"] }],
  routes: [
    { method: "GET", path: "/api/usersettings/options", permission: "usersettings.read", feature: F },
    { method: "GET", path: "/api/usersettings/users", permission: "usersettings.read", feature: F },
    { method: "POST", path: "/api/usersettings/plan", permission: "usersettings.read", feature: F, changesClientSystem: false },
    { method: "POST", path: "/api/usersettings/apply", permission: "usersettings.change", feature: F, changesClientSystem: true },
    { method: "GET", path: "/api/usersettings/list", permission: "usersettings.read", feature: F },
    { method: "GET", path: "/api/usersettings/record", permission: "usersettings.read", feature: F },
    { method: "POST", path: "/api/usersettings/undo", permission: "usersettings.change", feature: F, changesClientSystem: true }
  ],
  pages: [{ route: "#/usersettings", title: "User settings", group: "Access & security", permission: "usersettings.read", feature: F }],
  jobs: [],
  reports: [{ id: "usersettings.record", name: "User settings record", audience: "internal", formats: ["xlsx"], feature: F, description: "The settings applied to users, kept as a record. Made on the page after a change.", page: "#/usersettings" }],
  mcpTools: [],
  useCases: ["usersettings"]
};

/** One person's settings (or the organisation's defaults for new people) to set. */
export interface SettingsItem {
  change: string;
  target: "user" | "org";
  id: string;
  name: string;
  login: string;
  /** What is set. */
  set: FormatSettings;
  /** What the same settings were before, for undo. */
  before: FormatSettings;
}

/** Applying user settings: medium risk (approval in production), always with a reason. */
export const SETTINGS_APPLY: ChangeKind<SettingsItem> = {
  id: "usersettings.apply",
  name: "Change user settings",
  risk: "medium",
  permission: "usersettings.change",
  alwaysReason: true,
  maxItems: 2000,
  describe: (i) => (i.target === "org" ? `Defaults for new users: ${describeSettings(i.set)}` : `${i.name} (${i.login}): ${describeSettings(i.set)}`)
};

/** Undoing user settings: the same rules. */
export const SETTINGS_UNDO: ChangeKind<SettingsItem> = { ...SETTINGS_APPLY, id: "usersettings.undo", name: "Undo a user settings change" };

/** One applied change in one environment, kept for undo and the record. */
export interface SettingsRecord {
  id: string;
  environmentId: string;
  environmentName: string;
  at: string;
  actor: string;
  reason: string;
  scope: string;
  target: FormatSettings;
  changes: (SettingsItem & { ok: boolean; error?: string })[];
  undoneAt?: string;
}

/** Where an environment's user settings changes are kept in the console's own storage. */
export const settingsCollection = (env: Pick<Environment, "clientId" | "id">) => `client/${env.clientId}/usersettings/${env.id}`;

const LABELS: Record<keyof FormatSettings, string> = {
  localeid: "Region", uilanguageid: "Language", helplanguageid: "Help language", timezonecode: "Time zone", dateformatstring: "Date",
  dateseparator: "Date separator", timeformatstring: "Time", timeseparator: "Time separator", decimalsymbol: "Decimal", numberseparator: "Thousands",
  negativeformatcode: "Negative numbers", currencyformatcode: "Currency", paginglimit: "Records per page", issendasallowed: "Send on behalf"
};

/** Settings that come with a region; when the region is named they are left out of short descriptions. */
const REGION_PARTS = new Set<keyof FormatSettings>(["dateseparator", "timeseparator", "decimalsymbol", "numberseparator", "negativeformatcode", "currencyformatcode"]);

/** A short, readable list of settings, for audit entries, plans and the record. Pure. */
export function describeSettings(s: FormatSettings, short = false): string {
  const v = (k: keyof FormatSettings, x: unknown) =>
    {
    if (k === "localeid") return Object.values(REGIONS).find((r) => r.localeid === x)?.label ?? String(x);
    if (k === "timezonecode") return TIME_ZONES[Number(x)] ?? String(x);
    if (k === "uilanguageid" || k === "helplanguageid") return LANGUAGES[Number(x)] ?? String(x);
    if (k === "issendasallowed") {
      if (x) return "on";
      return "off";
    }
    return String(x);
  };
  return SETTING_KEYS.filter((k) => s[k] !== undefined && k !== "helplanguageid" && !(short && s.localeid !== undefined && REGION_PARTS.has(k))).map((k) => `${LABELS[k]} ${v(k, s[k])}`).join(", ") || "nothing";
}

/** Only the settings that really change for a person, before and after, in short form. Pure. */
export function differences(current: FormatSettings, set: FormatSettings): { before: string; after: string } {
  const changed: FormatSettings = {};
  for (const k of Object.keys(set) as (keyof FormatSettings)[]) if (String(current[k]) !== String(set[k])) (changed as Record<string, unknown>)[k] = set[k];
  return { before: describeSettings(beforeOf(current, changed), true), after: describeSettings(changed, true) };
}

/** The values a person had for the settings about to change (unset ones are left out). Pure. */
export function beforeOf(current: FormatSettings, set: FormatSettings): FormatSettings {
  const out: FormatSettings = {};
  for (const k of Object.keys(set) as (keyof FormatSettings)[]) if (current[k] !== undefined) (out as Record<string, unknown>)[k] = current[k];
  return out;
}

/** Settings that also exist on the organisation, as the defaults for new people. */
const ORG_KEYS = new Set<keyof FormatSettings>(["localeid", "dateformatstring", "dateseparator", "timeformatstring", "timeseparator", "decimalsymbol", "numberseparator", "negativeformatcode", "currencyformatcode"]);

/** The items a plan makes: one per person who changes, then the organisation defaults if asked. Pure. */
export function itemsFor(users: UserRow[], target: FormatSettings, overwrite: boolean, change: string, org?: { id: string; defaults: FormatSettings }): SettingsItem[] {
  const plan = planApply(users, target, overwrite);
  const out: SettingsItem[] = plan.toChange.map((u) => {
    const set = changesFor(u, plan);
    return { change, target: "user", id: u.id, name: u.name, login: u.login, set, before: beforeOf(u.settings, set) };
  });
  if (org) {
    const set: FormatSettings = {};
    for (const k of Object.keys(target) as (keyof FormatSettings)[]) if (ORG_KEYS.has(k)) (set as Record<string, unknown>)[k] = target[k];
    if (Object.keys(set).length) out.push({ change, target: "org", id: org.id, name: "Defaults for new users", login: "", set, before: beforeOf(org.defaults, set) });
  }
  return out;
}

/** The items that undo a change: each person that worked gets back what they had. Pure. */
export function undoItems(r: SettingsRecord): SettingsItem[] {
  return r.changes.filter((x) => x.ok && Object.keys(x.before).length).map(({ ok: _ok, error: _e, ...x }) => ({ ...x, set: x.before, before: x.set }));
}

/** The writer: PATCH each person's settings (or the organisation's defaults) through the change route's writer. */
function settingsWriter(hub: ConnectorHub, env: Environment) {
  return async (item: SettingsItem, ticket: ChangeTicket) => {
    const w = hub.writer(ticket, DATAVERSE, dataverseBase(env.address));
    await w.send("PATCH", `${item.target === "org" ? "organizations" : "usersettingscollection"}(${assertGuid(item.id)})`, validateSettings(item.set) as Record<string, unknown>);
    return { before: describeSettings(item.before), after: describeSettings(item.set) };
  };
}

/** Saves the record of an applied change, with each item's result. */
async function keepRecord(store: OrgStore, env: Environment, head: Omit<SettingsRecord, "id" | "environmentId" | "environmentName" | "at" | "changes">, items: SettingsItem[], results: ItemResult[]): Promise<void> {
  const first = items[0];
  if (!first) return;
  const changes = items.map((item, i) => ({ ...item, ok: results[i]?.ok ?? false, ...(results[i]?.error ? { error: results[i]!.error!.split("\n")[0] } : {}) }));
  await store.putRecord(settingsCollection(env), first.change, { id: first.change, environmentId: env.id, environmentName: env.name, at: new Date().toISOString(), ...head, changes } satisfies SettingsRecord);
}

/** Marks a change undone once every person was put back. */
async function markUndone(store: OrgStore, env: Pick<Environment, "clientId" | "id">, id: string, results: ItemResult[]): Promise<void> {
  if (!results.length || !results.every((x) => x.ok)) return;
  const r = await store.getRecord<SettingsRecord>(settingsCollection(env), id);
  if (r) await store.putRecord(settingsCollection(env), id, { ...r, undoneAt: new Date().toISOString() });
}

/** Carries out an approved user settings change or undo (see platform/changes/runners.ts). */
export const USERSETTINGS_RUNNER: ChangeRunner = async (call, kindId, items) => {
  const write = settingsWriter(await call.systems(), call.environment);
  const list = items as SettingsItem[];
  if (kindId === SETTINGS_APPLY.id) {
    const head = { actor: call.ctx.principal.name ?? call.ctx.principal.id, reason: call.reason ?? "", scope: "Approved change", target: list[0]?.set ?? {} };
    return { kind: SETTINGS_APPLY as ChangeKind<unknown>, items, writer: (item, _s, ticket) => write(item as SettingsItem, ticket), after: (results) => keepRecord(call.store, call.environment, head, list, results) };
  }
  if (kindId === SETTINGS_UNDO.id) {
    // Two undo requests can both be approved: only the first one runs.
    const done = (await call.store.getRecord<SettingsRecord>(settingsCollection(call.environment), list[0]?.change ?? ""))?.undoneAt;
    if (done) throw new HttpError(409, `That change was already undone on ${done.slice(0, 16).replace("T", " ")}.`);
    return { kind: SETTINGS_UNDO as ChangeKind<unknown>, items, writer: (item, _s, ticket) => write(item as SettingsItem, ticket), after: (results) => markUndone(call.store, call.environment, list[0]?.change ?? "", results) };
  }
  throw new HttpError(400, `Unknown change: ${kindId}.`);
};

/** The settings and who gets them, from a request body. */
function requestOf(b: Record<string, unknown>): { target: FormatSettings; scope: UserScope; overwrite: boolean } {
  let target: FormatSettings;
  try {
    target = validateSettings((b.target ?? {}) as FormatSettings);
  } catch (e) {
    throw new HttpError(400, (e as Error).message);
  }
  if (!Object.keys(target).length) throw new HttpError(400, "Choose at least one setting.");
  const sc = (b.scope ?? { kind: "all" }) as Record<string, unknown>;
  if (!["all", "role", "team", "businessunit"].includes(String(sc.kind))) throw new HttpError(400, "Choose who gets these settings.");
  if (sc.kind !== "all" && (typeof sc.name !== "string" || !sc.name.trim() || sc.name.length > 160)) throw new HttpError(400, "Give the role, team or business unit's name.");
  const scope = (sc.kind === "all" ? { kind: "all" } : { kind: sc.kind, name: String(sc.name).trim() }) as UserScope;
  return { target, scope, overwrite: b.overwrite === true };
}

const scopeText = (s: UserScope) => (s.kind === "all" ? "All enabled users" : `${{ role: "People with the role", team: "Members of the team", businessunit: "People in the business unit" }[s.kind]} ${s.name}`);

const dataverseEnv = async (c: RouteCall, id: unknown) => {
  const env = await c.environment(typeof id === "string" ? id : null);
  if (env.kind !== "dataverse") throw new HttpError(400, "User settings are in Dataverse environments.");
  return env;
};

const reasonOf = (b: Record<string, unknown>, what: string) => {
  const r = typeof b.reason === "string" ? b.reason.trim() : "";
  if (r.length < 3) throw new HttpError(400, `Give a reason for ${what} (at least 3 characters).`);
  return r.slice(0, 500);
};

const ID = /^[a-z0-9]{6,40}$/;

/** A change's record as a workbook: who had what before and what they have now. Pure. */
export function settingsWorkbook(r: SettingsRecord): Buffer {
  const H = (t: string): XCell => ({ v: t, s: "head" });
  return buildXlsx([{
    name: "User settings",
    rows: [
      [{ v: "User settings change", s: "title" }],
      [{ v: `${r.scope} in ${r.environmentName}, ${r.at.slice(0, 16).replace("T", " ")} by ${r.actor}. Reason: ${r.reason}${r.undoneAt ? (". Undone " + r.undoneAt.slice(0, 16).replace("T", " ") + ".") : ""}`, s: "muted" }],
      [{ v: `Settings: ${describeSettings(r.target)}`, s: "muted" }],
      [],
      ["Person", "Sign-in", "Before", "After", "Worked", "Error"].map(H),
      ...r.changes.map((x): XCell[] => [x.name, x.login, describeSettings(x.before), describeSettings(x.set), { v: x.ok ? "Yes" : "No", s: x.ok ? "green" : "red" }, x.error ?? ""])
    ],
    widths: [30, 34, 50, 50, 10, 50],
    freezeRow: 5
  }], { title: "User settings change" });
}

/** The user settings module's route handlers. */
export const USERSETTINGS_HANDLERS: Record<string, RouteHandler> = {
  "GET /api/usersettings/options": async (c) => ({ regions: REGIONS, timeZones: TIME_ZONES, languages: LANGUAGES, canChange: can(c.ctx, c.access, "usersettings.change") }),
  // Everyone's current settings, in every environment, so they can be seen before anything changes.
  "GET /api/usersettings/users": async (c) => everyDataverse(c, async (client) => {
    const [users, org] = await Promise.all([listUserSettings(client), getOrgDefaults(client)]);
    return { defaults: org.defaults, users: users.map(({ id: _id, ...u }) => u) };
  }),
  "POST /api/usersettings/plan": async (c) => {
    const b = (c.body ?? {}) as Record<string, unknown>;
    const { target, scope, overwrite } = requestOf(b);
    const ids = Array.isArray(b.environments) ? b.environments.filter((x): x is string => typeof x === "string").slice(0, 30) : [];
    if (!ids.length) throw new HttpError(400, "Choose at least one environment.");
    const hub = await c.systems();
    const plans = await Promise.all(ids.map(async (id) => {
      const env = await dataverseEnv(c, id);
      const environment = { id: env.id, name: env.name, production: env.production };
      try {
        const plan = planApply(await listUserSettings(legacyClient(env, { hub, connector: DATAVERSE }), scope, target), target, overwrite);
        return { environment, inScope: plan.users.length, toChange: plan.toChange.length, kept: plan.skippedPersonalised, alreadyMatching: plan.alreadyMatching, sample: plan.toChange.slice(0, 200).map((u) => ({ name: u.name, login: u.login, ...differences(u.settings, changesFor(u, plan)) })) };
      } catch (e) {
        return { environment, error: (e as Error).message.split("\n")[0] };
      }
    }));
    return { plans, settings: describeSettings(target) };
  },
  /** One environment per request, so each is checked (and approved) on its own. Reads again first. */
  "POST /api/usersettings/apply": async (c) => {
    const b = (c.body ?? {}) as Record<string, unknown>;
    const env = await dataverseEnv(c, b.environment);
    const { target, scope, overwrite } = requestOf(b);
    const reason = reasonOf(b, "changing people's settings");
    const hub = await c.systems();
    const client = legacyClient(env, { hub, connector: DATAVERSE });
    const users = await listUserSettings(client, scope, target);
    const org = b.setOrgDefaults === true ? await getOrgDefaults(client) : undefined;
    const id = `${Date.now().toString(36)}${randomBytes(4).toString("hex")}`;
    const items = itemsFor(users, target, overwrite, id, org && { id: org.orgId, defaults: org.defaults });
    if (!items.length) return { status: "nothing-to-change" };
    const write = settingsWriter(hub, env);
    const out = await c.change(SETTINGS_APPLY, { environmentId: env.id, items, reason }, (item, _s, ticket) => write(item, ticket));
    if (out.status === "applied") await keepRecord(c.store, env, { actor: c.ctx.principal.name ?? c.ctx.principal.id, reason, scope: scopeText(scope), target }, items, out.results);
    return { ...out, change: id };
  },
  "GET /api/usersettings/list": async (c) => {
    const env = await dataverseEnv(c, c.query.get("environment"));
    const list = (await c.store.listRecords<SettingsRecord>(settingsCollection(env), 500)).map((r) => r.data).sort((a, b) => b.at.localeCompare(a.at)).slice(0, 50);
    return {
      changes: list.map((r) => ({ id: r.id, at: r.at, actor: r.actor, reason: r.reason, scope: r.scope, settings: describeSettings(r.target, true), people: r.changes.filter((x) => x.target === "user").length, failed: r.changes.filter((x) => !x.ok).length, defaults: r.changes.some((x) => x.target === "org" && x.ok), undoneAt: r.undoneAt })),
      canChange: can(c.ctx, c.access, "usersettings.change")
    };
  },
  "GET /api/usersettings/record": async (c) => {
    const env = await dataverseEnv(c, c.query.get("environment"));
    const id = c.query.get("id") ?? "";
    const r = ID.test(id) ? await c.store.getRecord<SettingsRecord>(settingsCollection(env), id) : undefined;
    if (!r) throw new HttpError(404, "That change wasn't found.");
    return { file: settingsWorkbook(r), type: XLSX, name: `user-settings-${env.name}-${r.at.slice(0, 10)}.xlsx` };
  },
  "POST /api/usersettings/undo": async (c) => {
    const b = (c.body ?? {}) as Record<string, unknown>;
    const env = await dataverseEnv(c, b.environment);
    const reason = reasonOf(b, "undoing it");
    const id = typeof b.id === "string" ? b.id : "";
    const r = ID.test(id) ? await c.store.getRecord<SettingsRecord>(settingsCollection(env), id) : undefined;
    if (!r) throw new HttpError(404, "That change wasn't found (it may be from another environment).");
    if (r.undoneAt) throw new HttpError(400, `That change was already undone on ${r.undoneAt.slice(0, 16).replace("T", " ")}.`);
    const items = undoItems(r);
    if (!items.length) return { status: "nothing-to-change" };
    const write = settingsWriter(await c.systems(), env);
    const out = await c.change(SETTINGS_UNDO, { environmentId: env.id, items, reason }, (item, _s, ticket) => write(item, ticket));
    if (out.status === "applied") await markUndone(c.store, env, r.id, out.results);
    return out;
  }
};
