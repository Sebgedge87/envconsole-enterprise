/**
 * Guarded SharePoint changes: removing sharing links and removing guest access, through the change
 * route and approval runner. Every write goes through the connector's ticketed writer with an audit
 * entry per item.
 */
import { trimChar } from "../../platform/kernel/text.js";
import { GRAPH, graphReader } from "../../connectors/graph/index.js";
import { SHAREPOINT, siteReader } from "../../connectors/sharepoint/index.js";
import type { ChangeKind, Writer } from "../../platform/changes/changes.js";
import type { ChangeRunner } from "../../platform/changes/runners.js";
import type { ConnectorHub } from "../../platform/connect/hub.js";
import type { Environment } from "../../platform/directory/directory.js";
import { HttpError } from "../../platform/http/server.js";

const SAFE_ID = /^[A-Za-z0-9_!.-]{1,200}$/;
const GRAPH_BASE = "https://graph.microsoft.com/v1.0/";

/** One sharing link to remove from a SharePoint library item. */
export interface SpLinkRemoveItem {
  siteId: string;
  driveId: string;
  path: string;
  scope: string;
  roles: string;
  permissionId?: string;
}

/** One guest user to remove from a SharePoint site, its M365 group or a specific item. */
export interface SpGuestRemoveItem {
  siteId: string;
  name: string;
  email?: string;
  login?: string;
  where: string;
  driveId?: string;
  path?: string;
}

/** Change kind for removing SharePoint sharing links (always requires reason and approval). */
export const SP_REMOVE_LINK_CHANGE: ChangeKind<SpLinkRemoveItem> = {
  id: "sharepoint.link.remove",
  name: "Remove SharePoint sharing link",
  risk: "medium",
  permission: "sharepoint.change",
  alwaysReason: true,
  alwaysApproval: true,
  describe: (item) => `${item.scope} link (${item.roles}) on ${item.path}`
};

/** Change kind for removing SharePoint guest access (always requires reason and approval). */
export const SP_REMOVE_GUEST_CHANGE: ChangeKind<SpGuestRemoveItem> = {
  id: "sharepoint.guest.remove",
  name: "Remove SharePoint guest access",
  risk: "medium",
  permission: "sharepoint.change",
  alwaysReason: true,
  alwaysApproval: true,
  describe: (item) => `${item.name}${item.email ? (" (" + item.email + ")") : ""} from ${item.where}`
};

function safePath(raw: unknown): string {
  if (typeof raw !== "string") throw new HttpError(400, "Each item needs a valid path.");
  const clean = raw.trim().replace(/^\/+/, "");
  if (!clean || clean.includes("..") || clean.includes("\\") || clean.length > 500)
    throw new HttpError(400, "Each item needs a valid path.");
  return clean;
}

function encodeItemPath(path: string): string {
  return path.split("/").map(encodeURIComponent).join("/");
}

/** Validates one or more sharing link removal targets. */
export function parseSpLinkRemovals(input: unknown, siteId: string): SpLinkRemoveItem[] {
  if (!Array.isArray(input) || !input.length) throw new HttpError(400, "Choose at least one sharing link to remove.");
  return input.map((raw) => {
    const o = (raw ?? {}) as Record<string, unknown>;
    const driveId = typeof o.driveId === "string" ? o.driveId.trim() : "";
    if (!SAFE_ID.test(driveId) || driveId === "." || driveId === "..") throw new HttpError(400, "Each link needs a valid library id.");
    const path = safePath(o.path);
    const scope = typeof o.scope === "string" && o.scope.trim() ? o.scope.trim().slice(0, 60) : "Link";
    const roles = typeof o.roles === "string" && o.roles.trim() ? o.roles.trim().slice(0, 60) : "read";
    const permissionId = typeof o.permissionId === "string" && o.permissionId.trim() ? o.permissionId.trim() : undefined;
    if (permissionId && (!SAFE_ID.test(permissionId) || permissionId === "." || permissionId === ".."))
      throw new HttpError(400, "Invalid sharing permission id.");
    return { siteId, driveId, path, scope, roles, ...(permissionId ? { permissionId } : {}) };
  });
}

/** Validates one or more guest removal targets. */
export function parseSpGuestRemovals(input: unknown, siteId: string): SpGuestRemoveItem[] {
  if (!Array.isArray(input) || !input.length) throw new HttpError(400, "Choose at least one guest to remove.");
  return input.map((raw) => {
    const o = (raw ?? {}) as Record<string, unknown>;
    const name = typeof o.name === "string" && o.name.trim() ? o.name.trim().slice(0, 200) : "";
    const email = typeof o.email === "string" && o.email.trim() ? o.email.trim().slice(0, 200) : undefined;
    const login = typeof o.login === "string" && o.login.trim() ? o.login.trim().slice(0, 250) : undefined;
    if (!name && !email && !login) throw new HttpError(400, "Each guest needs a name, email or login.");
    const where = typeof o.where === "string" && o.where.trim() ? o.where.trim().slice(0, 200) : "site";
    const driveId = typeof o.driveId === "string" && o.driveId.trim() ? o.driveId.trim() : undefined;
    const path = o.path !== undefined ? safePath(o.path) : undefined;
    if (driveId && (!SAFE_ID.test(driveId) || driveId === "." || driveId === ".."))
      throw new HttpError(400, "Invalid library id.");
    return { siteId, name: name || email || login || "Guest", ...(email ? { email } : {}), ...(login ? { login } : {}), where, ...(driveId ? { driveId } : {}), ...(path ? { path } : {}) };
  });
}

function siteApiBase(siteUrl: string): string {
  const u = new URL(siteUrl);
  const path = trimChar(u.pathname, "/", "end");
  if (!/^(\/(sites|teams)\/[A-Za-z0-9._-]+)?$/.test(path)) throw new HttpError(400, "That isn't a SharePoint site address.");
  return `${u.origin}${path}/_api/`;
}

const SCOPE_NAME: Record<string, string> = { anonymous: "Anyone", organization: "Organisation" };

/** Refuses a library that isn't a document library of the environment's own site. */
async function checkDrive(g: ReturnType<typeof graphReader>, env: Environment, driveId: string): Promise<void> {
  const u = new URL(env.address);
  const path = trimChar(u.pathname, "/", "end");
  const site = await g.get<{ id?: string }>(path ? `sites/${u.host}:${path}` : `sites/${u.host}`);
  const drives = site.id ? await g.all<{ id?: string; driveType?: string }>(`sites/${site.id}/drives?$select=id,driveType`) : [];
  if (!drives.some((d) => d.id === driveId && d.driveType === "documentLibrary")) throw new HttpError(404, "That library isn't on this site.");
}

/** Whether a login or user principal name belongs to a guest (external) account. */
export const isExternal = (...ids: (string | undefined)[]) => ids.some((v) => !!v && /#ext#|urn:spo:guest/i.test(v));

/**
 * Whether an account is the guest named in the item: the email, login or UPN must match exactly
 * (a claims login ending in |email counts). A display name alone counts only when that is all the
 * item has, and then exactly. Never a part of a name. Pure.
 */
export function sameGuest(item: Pick<SpGuestRemoveItem, "email" | "login" | "name">, ids: { email?: string | undefined; login?: string | undefined; upn?: string | undefined; name?: string | undefined }): boolean {
  const lower = (v?: string) => (v ?? "").trim().toLowerCase();
  const keys = [item.email, item.login].map(lower).filter(Boolean);
  const theirs = [ids.email, ids.login, ids.upn].map(lower).filter(Boolean);
  if (keys.length) return theirs.some((t) => keys.some((k) => t === k || t.endsWith(`|${k}`)));
  return !!lower(item.name) && lower(ids.name) === lower(item.name);
}

/** Creates the ticketed writer that removes SharePoint sharing links via Microsoft Graph. */
export function spRemoveLinkWriter(hub: ConnectorHub, env: Environment): Writer<SpLinkRemoveItem> {
  return async (item, _signal, ticket) => {
    const g = graphReader(hub.use(GRAPH));
    await checkDrive(g, env, item.driveId);
    const enc = encodeItemPath(item.path);
    let permId = item.permissionId;
    if (!permId) {
      const perms = await g.all<{ id?: string; roles?: string[]; link?: { scope?: string; type?: string } }>(`drives/${item.driveId}/root:/${enc}:/permissions`);
      const found = perms.filter((p) => {
        if (!p.link || !p.id) return false;
        const scope = SCOPE_NAME[(p.link.scope ?? "").toLowerCase()] ?? "Specific people";
        const roles = (p.roles ?? []).join(", ") || p.link.type || "";
        return scope.toLowerCase() === item.scope.toLowerCase() && roles.toLowerCase() === item.roles.toLowerCase();
      });
      if (!found[0]?.id) throw new HttpError(404, `Sharing link on ${item.path} was not found.`);
      // Two links alike: without the link's own id the console can't tell which was chosen.
      if (found.length > 1) throw new HttpError(409, `${item.path} has ${found.length} ${item.scope} links with ${item.roles} access; remove the one you mean in SharePoint.`);
      permId = found[0].id;
    }
    await hub.writer(ticket, GRAPH, GRAPH_BASE).send("DELETE", `drives/${item.driveId}/root:/${enc}:/permissions/${encodeURIComponent(permId)}`);
    return { before: { scope: item.scope, roles: item.roles, path: item.path }, after: { removed: true, permissionId: permId } };
  };
}

/** Creates the ticketed writer that removes a guest from a SharePoint site, M365 group or item. */
export function spRemoveGuestWriter(hub: ConnectorHub, env: Environment): Writer<SpGuestRemoveItem> {
  return async (item, _signal, ticket) => {
    const g = graphReader(hub.use(GRAPH));
    const gw = hub.writer(ticket, GRAPH, GRAPH_BASE);
    const removedFrom: string[] = [];

    if (item.driveId && item.path) {
      await checkDrive(g, env, item.driveId);
      const enc = encodeItemPath(item.path);
      const perms = await g.all<{ id?: string; grantedToV2?: { user?: { displayName?: string; email?: string }; siteUser?: { displayName?: string; email?: string; loginName?: string } }; grantedToIdentitiesV2?: { user?: { displayName?: string; email?: string }; siteUser?: { displayName?: string; email?: string; loginName?: string } }[] }>(`drives/${item.driveId}/root:/${enc}:/permissions`);
      for (const p of perms) {
        if (!p.id) continue;
        const people = [p.grantedToV2, ...(p.grantedToIdentitiesV2 ?? [])].filter(Boolean);
        const hit = people.some((gr) => {
          const u = gr?.siteUser ?? gr?.user;
          const login = gr?.siteUser?.loginName;
          // Only an external account, unless SharePoint gives no login to tell by and the email matches exactly.
          return (login ? isExternal(login) : !!item.email) && sameGuest(item, { email: u?.email, login, name: u?.displayName });
        });
        if (hit) {
          await gw.send("DELETE", `drives/${item.driveId}/root:/${enc}:/permissions/${encodeURIComponent(p.id)}`);
          removedFrom.push(`item:${item.path}`);
        }
      }
      if (!removedFrom.length) throw new HttpError(404, `No matching guest permission found on ${item.path}.`);
      return { before: { guest: item.name, where: item.where }, after: { removedFrom } };
    }

    const sp = siteReader(env.address, hub.use(SHAREPOINT));
    const spw = hub.writer(ticket, SHAREPOINT, siteApiBase(env.address));
    const users = await sp.get<{ value?: { Id?: number; Title?: string; Email?: string; LoginName?: string }[] }>("web/siteusers");
    for (const u of users.value ?? []) {
      if (typeof u.Id === "number" && isExternal(u.LoginName) && sameGuest(item, { email: u.Email, login: u.LoginName, name: u.Title })) {
        await spw.send("POST", `web/siteusers/removebyid(${u.Id})`);
        removedFrom.push(`siteUser:${u.Id}`);
      }
    }
    // Only the reads may fail quietly (a site without a group); a refused removal is a failure.
    const gid = await sp.get<{ GroupId?: string }>("site?$select=GroupId").then((s) => s.GroupId).catch(() => undefined);
    const members = gid && gid !== "00000000-0000-0000-0000-000000000000"
      ? await g.all<{ id?: string; displayName?: string; mail?: string; userPrincipalName?: string }>(`groups/${gid}/members?$select=id,displayName,mail,userPrincipalName`).catch(() => [])
      : [];
    for (const m of members) {
      if (m.id && isExternal(m.userPrincipalName) && sameGuest(item, { email: m.mail, upn: m.userPrincipalName, name: m.displayName })) {
        await gw.send("DELETE", `groups/${gid}/members/${encodeURIComponent(m.id)}/$ref`);
        removedFrom.push(`groupMember:${m.id}`);
      }
    }
    if (!removedFrom.length) throw new HttpError(404, `Guest "${item.name}" was not found on this site.`);
    return { before: { guest: item.name, where: item.where }, after: { removedFrom } };
  };
}

/** Replays approved SharePoint changes once, using the stored items. */
export const SP_RUNNER: ChangeRunner = async (call, kindId, rawItems) => {
  const hub = await call.systems();
  if (kindId === SP_REMOVE_LINK_CHANGE.id) {
    const first = (rawItems[0] ?? {}) as { siteId?: string };
    const items = parseSpLinkRemovals(rawItems, first.siteId ?? call.environment.id);
    return {
      kind: SP_REMOVE_LINK_CHANGE as ChangeKind<unknown>,
      items: items as unknown[],
      writer: spRemoveLinkWriter(hub, call.environment) as Writer<unknown>
    };
  }
  if (kindId === SP_REMOVE_GUEST_CHANGE.id) {
    const first = (rawItems[0] ?? {}) as { siteId?: string };
    const items = parseSpGuestRemovals(rawItems, first.siteId ?? call.environment.id);
    return {
      kind: SP_REMOVE_GUEST_CHANGE as ChangeKind<unknown>,
      items: items as unknown[],
      writer: spRemoveGuestWriter(hub, call.environment) as Writer<unknown>
    };
  }
  throw new HttpError(400, `Unknown SharePoint change kind "${kindId}".`);
};
