/**
 * The organisation directory: clients, their environments, roles and assignments, the plan and
 * each client's entitlements, and branding. Every change here is audited and publishes the core
 * event for it. Records live in the organisation's own partition (pack 1, part 4 data model).
 */
import { onBrand, textOnLight } from "../branding/colour.js";
import { writeAudit } from "../audit/audit.js";
import type { ClientEntitlement, OrgPlan } from "../entitlements/entitlements.js";
import { BUILT_IN_ROLES, type AccessModel, type Assignment, type Role } from "../identity/permissions.js";
import type { EventBus } from "../kernel/events.js";
import type { OrgStore } from "../storage/store.js";
import { assertId, type TenantContext } from "../tenancy/context.js";

/** A client of the partner. */
export interface Client {
  id: string;
  name: string;
  /** The client's Microsoft Entra tenant, once connected. */
  tenantId?: string;
  isTest?: boolean;
  /** A small logo as a data: URL (PNG, JPEG or SVG), shown on the Clients page and in client reports. */
  logo?: string;
  /** Who to talk to at the client, for reports and handovers. */
  contact?: string;
  createdAt: string;
}

/** One environment of a client (Dataverse, Business Central, SharePoint site, Azure subscription). */
export interface Environment {
  id: string;
  clientId: string;
  name: string;
  kind: "dataverse" | "business-central" | "sharepoint" | "azure";
  /** The environment's address (Dataverse URL, BC environment name, site URL, subscription id). */
  address: string;
  production: boolean;
  /** Environment group (what the current console calls a project). */
  group?: string;
  reasonRequired?: boolean;
}

/** How the shell looks for the organisation. */
export interface Branding {
  productName: string;
  colour: string;
  level: "tinted" | "header" | "neutral";
  supportUrl?: string;
  /** A small logo as a data: URL (PNG or SVG). */
  logo?: string;
  /** Worked out, never saved: the colour darkened as far as needed to read at 4.5:1 on white, for text, buttons and reports. */
  textColour?: string;
  /** Worked out, never saved: the text colour to put on the brand colour itself (white or near-black). */
  onBrand?: string;
}

/** The six palettes from the design direction. */
export const PALETTES: Record<string, string> = { Navy: "#1b3a5c", Ocean: "#0f548c", Berry: "#8a1538", Forest: "#0b5a2e", Plum: "#5c2d91", Charcoal: "#242424" };

/** The branding a new organisation starts with. */
export const DEFAULT_BRANDING: Branding = { productName: "Admin Console", colour: PALETTES.Navy as string, level: "tinted" };

/** A request the directory refuses (the API answers 400). */
export class DirectoryError extends Error {}

/** The contrast ratio of white text on a #rrggbb colour (WCAG 2). */
export function contrastWithWhite(hex: string): number {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m) throw new DirectoryError("A colour must look like #1b3a5c.");
  const n = Number.parseInt(m[1] as string, 16);
  const lin = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  const L = 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
  return 1.05 / (L + 0.05);
}

/** The organisation's directory, for one context. */
export class Directory {
  constructor(private readonly store: OrgStore, private readonly ctx: TenantContext, private readonly events?: EventBus) {}

  private audit(what: string, detail: Record<string, unknown>, clientId?: string) {
    return writeAudit(this.store, this.ctx, { what, ...(clientId ? { clientId } : {}), result: "ok", detail });
  }

  /** Every client, by name. */
  async clients(): Promise<Client[]> {
    return (await this.store.listRecords<Client>("client")).map((r) => r.data).sort((a, b) => a.name.localeCompare(b.name));
  }

  /** One client, or undefined. */
  client(id: string): Promise<Client | undefined> {
    return this.store.getRecord<Client>("client", id);
  }

  /** Adds a client. Its id must be unused. */
  async createClient(c: { id: string; name: string; tenantId?: string; isTest?: boolean }): Promise<Client> {
    assertId(c.id, "client");
    const name = c.name?.trim();
    if (!name) throw new DirectoryError("A client needs a name.");
    const client: Client = { id: c.id, name: name.slice(0, 120), ...(c.tenantId ? { tenantId: c.tenantId } : {}), ...(c.isTest ? { isTest: true } : {}), createdAt: new Date().toISOString() };
    if (!(await this.store.createRecord("client", c.id, client))) throw new DirectoryError(`There's already a client "${c.id}".`);
    await this.store.putRecord("entitlement", c.id, { clientId: c.id, addOns: [], ...(c.isTest ? { isTest: true } : {}) } satisfies ClientEntitlement);
    await this.audit("client.created", { name: client.name }, c.id);
    await this.events?.publish(this.ctx.orgId, "client.created", { clientId: c.id });
    return client;
  }

  /** Changes a client's name, logo, contact or test flag. The console's own record only. Audited. */
  async updateClient(id: string, change: { name?: string; logo?: string | null; contact?: string; isTest?: boolean }): Promise<Client> {
    assertId(id, "client");
    const c = await this.store.getRecord<Client>("client", id);
    if (!c) throw new DirectoryError("There's no such client.");
    const name = change.name === undefined ? c.name : change.name.trim().slice(0, 120);
    if (!name) throw new DirectoryError("A client needs a name.");
    if (change.logo && !/^data:image\/(png|jpeg|svg\+xml);base64,[A-Za-z0-9+/=]+$/.test(change.logo)) throw new DirectoryError("The logo must be a PNG, JPEG or SVG.");
    if (change.logo && change.logo.length > 200_000) throw new DirectoryError("The logo is too large (150 KB at most).");
    const next: Client = { ...c, name };
    if (change.logo === null) delete next.logo; else if (change.logo) next.logo = change.logo;
    if (change.contact !== undefined) { const v = change.contact.trim().slice(0, 200); if (v) next.contact = v; else delete next.contact; }
    if (change.isTest !== undefined) { if (change.isTest) next.isTest = true; else delete next.isTest; }
    await this.store.putRecord("client", id, next);
    await this.audit("client.changed", { from: { name: c.name, contact: c.contact, isTest: !!c.isTest, logo: !!c.logo }, to: { name: next.name, contact: next.contact, isTest: !!next.isTest, logo: !!next.logo } }, id);
    await this.events?.publish(this.ctx.orgId, "client.changed", { clientId: id });
    return next;
  }

  /**
   * Deletes a client from the console: its environments, connection, access for it, entitlement and
   * everything kept for it. Nothing in the client's own systems changes. The audit trail is kept. Audited.
   */
  async removeClient(id: string): Promise<{ environments: number; kept: number }> {
    assertId(id, "client");
    const c = await this.store.getRecord<Client>("client", id);
    if (!c) throw new DirectoryError("There's no such client.");
    const environments = (await this.environments(id)).length;
    let kept = await this.store.deleteUnder(`env/${id}`);
    kept += await this.store.deleteUnder(`client/${id}`);
    for (const r of await this.store.listRecords<Assignment>("assign")) if (r.data.clientId === id) await this.store.deleteRecord("assign", r.id);
    await this.store.deleteRecord("connection", id);
    await this.store.deleteRecord("entitlement", id);
    await this.store.deleteRecord("client", id);
    await this.audit("client.removed", { name: c.name, environments }, id);
    await this.events?.publish(this.ctx.orgId, "client.removed", { clientId: id });
    return { environments, kept: Math.max(0, kept - environments) };
  }

  /** A client's environments. */
  async environments(clientId: string): Promise<Environment[]> {
    assertId(clientId, "client");
    return (await this.store.listRecords<Environment>(`env/${clientId}`)).map((r) => r.data);
  }

  /** Every environment of every client. */
  async allEnvironments(): Promise<Environment[]> {
    const out: Environment[] = [];
    for (const c of await this.clients()) out.push(...(await this.environments(c.id)));
    return out;
  }

  /** Adds an environment to a client. */
  async addEnvironment(e: Environment): Promise<Environment> {
    assertId(e.id, "environment");
    if (!(await this.client(e.clientId))) throw new DirectoryError("There's no such client.");
    if (!e.name?.trim() || !e.address?.trim()) throw new DirectoryError("An environment needs a name and an address.");
    if (!["dataverse", "business-central", "sharepoint", "azure"].includes(e.kind)) throw new DirectoryError("Unknown environment kind.");
    const env: Environment = { ...e, name: e.name.trim().slice(0, 80), address: e.address.trim(), production: !!e.production };
    if (!(await this.store.createRecord(`env/${e.clientId}`, e.id, env))) throw new DirectoryError(`There's already an environment "${e.id}".`);
    await this.audit("environment.added", { name: env.name, kind: env.kind, production: env.production }, e.clientId);
    await this.events?.publish(this.ctx.orgId, "environment.added", { clientId: e.clientId, environmentId: e.id });
    return env;
  }

  /** Renames an environment or changes whether it's production (the console's own record; nothing in the client's systems changes). */
  async updateEnvironment(clientId: string, id: string, change: { name?: string; production?: boolean }): Promise<Environment> {
    assertId(clientId, "client");
    assertId(id, "environment");
    const env = await this.store.getRecord<Environment>(`env/${clientId}`, id);
    if (!env) throw new DirectoryError("There's no such environment.");
    const name = change.name === undefined ? env.name : change.name.trim().slice(0, 80);
    if (!name) throw new DirectoryError("An environment needs a name.");
    const next: Environment = { ...env, name, production: change.production === undefined ? env.production : !!change.production };
    await this.store.putRecord(`env/${clientId}`, id, next);
    await this.audit("environment.changed", { id, from: { name: env.name, production: env.production }, to: { name: next.name, production: next.production } }, clientId);
    await this.events?.publish(this.ctx.orgId, "environment.changed", { clientId, environmentId: id });
    return next;
  }

  /**
   * Removes an environment from a client's list (the console's own record; nothing in the client's systems changes).
   * Results already kept for it stay until the client is deleted. Audited.
   */
  async removeEnvironment(clientId: string, id: string): Promise<{ removed: string }> {
    assertId(clientId, "client");
    assertId(id, "environment");
    const env = await this.store.getRecord<Environment>(`env/${clientId}`, id);
    if (!env) throw new DirectoryError("There's no such environment.");
    await this.store.deleteRecord(`env/${clientId}`, id);
    await this.audit("environment.removed", { id, name: env.name, kind: env.kind, address: env.address }, clientId);
    await this.events?.publish(this.ctx.orgId, "environment.removed", { clientId, environmentId: id });
    return { removed: id };
  }

  /** The roles: built-in and the organisation's own. */
  async roles(): Promise<Role[]> {
    return [...BUILT_IN_ROLES, ...(await this.store.listRecords<Role>("role")).map((r) => r.data)];
  }

  /** Saves one of the organisation's own roles. Built-in roles can't be changed. */
  async saveRole(role: Role): Promise<void> {
    assertId(role.id, "role");
    if (BUILT_IN_ROLES.some((r) => r.id === role.id)) throw new DirectoryError("Built-in roles can't be changed; make a new one.");
    if (!role.name?.trim() || !Array.isArray(role.permissions)) throw new DirectoryError("A role needs a name and permissions.");
    await this.store.putRecord("role", role.id, { id: role.id, name: role.name.trim(), permissions: role.permissions.map(String), ...(role.clientOnly ? { clientOnly: true } : {}) });
    await this.audit("role.saved", { role: role.id, permissions: role.permissions });
  }

  /** The roles and assignments, for permission checks. */
  async accessModel(): Promise<AccessModel> {
    return { roles: await this.roles(), assignments: (await this.store.listRecords<Assignment>("assign", 100_000)).map((r) => r.data) };
  }

  /** Gives a person a role, for the organisation or one client. */
  async assign(a: Assignment): Promise<void> {
    assertId(a.principal, "person");
    const role = (await this.roles()).find((r) => r.id === a.roleId);
    if (!role) throw new DirectoryError("There's no such role.");
    if (role.clientOnly && !a.clientId) throw new DirectoryError(`${role.name} can only be given for one client.`);
    if (a.clientId && !(await this.client(a.clientId))) throw new DirectoryError("There's no such client.");
    await this.store.putRecord("assign", assignmentId(a), a);
    await this.audit("role.assigned", { ...a }, a.clientId);
    await this.events?.publish(this.ctx.orgId, "role.assigned", { principal: a.principal, roleId: a.roleId });
  }

  /** Takes a role away. */
  async unassign(a: Assignment): Promise<void> {
    await this.store.deleteRecord("assign", assignmentId(a));
    await this.audit("role.removed", { ...a }, a.clientId);
    await this.events?.publish(this.ctx.orgId, "role.removed", { principal: a.principal, roleId: a.roleId });
  }

  /** The organisation's plan (Essentials until set). */
  async plan(): Promise<OrgPlan> {
    const raw = await this.store.getState("plan");
    return raw ? (JSON.parse(raw) as OrgPlan) : { plan: "essentials" };
  }

  /** Sets the plan. */
  async setPlan(p: OrgPlan): Promise<void> {
    if (p.plan !== "essentials" && p.plan !== "professional") throw new DirectoryError("The plan is Essentials or Professional.");
    await this.store.putState("plan", JSON.stringify(p));
    await this.audit("plan.changed", { ...p });
    await this.events?.publish(this.ctx.orgId, "entitlement.changed", {});
  }

  /** A client's add-ons and switched-off modules. */
  async entitlement(clientId: string): Promise<ClientEntitlement> {
    return (await this.store.getRecord<ClientEntitlement>("entitlement", clientId)) ?? { clientId, addOns: [] };
  }

  /** Sets a client's add-ons and switched-off modules. */
  async setEntitlement(e: ClientEntitlement): Promise<void> {
    if (!(await this.client(e.clientId))) throw new DirectoryError("There's no such client.");
    const allowed = ["business-central", "sharepoint", "assistant-mcp"];
    if (!e.addOns.every((a) => allowed.includes(a))) throw new DirectoryError("Unknown add-on.");
    const current = await this.entitlement(e.clientId);
    await this.store.putRecord("entitlement", e.clientId, { ...e, ...(current.isTest ? { isTest: true } : {}) });
    await this.audit("entitlement.changed", { addOns: e.addOns, modulesOff: e.modulesOff ?? [] }, e.clientId);
    await this.events?.publish(this.ctx.orgId, "entitlement.changed", { clientId: e.clientId });
  }

  /** The organisation's branding. */
  async branding(): Promise<Branding> {
    const raw = await this.store.getState("branding");
    const b = raw ? (JSON.parse(raw) as Branding) : DEFAULT_BRANDING;
    // The product was called Env Console; a saved name that was only the old default follows the rename.
    const productName = b.productName === "Env Console" ? DEFAULT_BRANDING.productName : b.productName;
    return { ...b, productName, textColour: textOnLight(b.colour), onBrand: onBrand(b.colour) };
  }

  /**
   * Sets branding. Any #rrggbb colour is accepted: text on it is white or near-black, whichever reads better,
   * and text and buttons on white use the colour darkened as far as needed (textOnLight).
   */
  async setBranding(input: Branding): Promise<void> {
    const b = { ...input };
    delete b.textColour;
    delete b.onBrand;
    contrastWithWhite(b.colour); // checks the format
    if (!["tinted", "header", "neutral"].includes(b.level)) throw new DirectoryError("The colour level is tinted, header or neutral.");
    if (b.logo && !/^data:image\/(png|svg\+xml);base64,[A-Za-z0-9+/=]+$/.test(b.logo)) throw new DirectoryError("The logo must be a PNG or SVG.");
    if (b.logo && b.logo.length > 200_000) throw new DirectoryError("The logo is too large (150 KB at most).");
    if (b.supportUrl && !/^https:\/\//.test(b.supportUrl)) throw new DirectoryError("The support link must start with https://.");
    const productName = (b.productName ?? "").trim().slice(0, 60) || DEFAULT_BRANDING.productName;
    await this.store.putState("branding", JSON.stringify({ ...b, productName }));
    await this.audit("branding.changed", { colour: b.colour, level: b.level, productName });
    await this.events?.publish(this.ctx.orgId, "branding.changed", {});
  }
}

function assignmentId(a: Assignment): string {
  return [a.principal, a.roleId, a.clientId ?? "org"].join("--").replace(/[^A-Za-z0-9._-]/g, "_");
}
