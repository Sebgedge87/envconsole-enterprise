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

/** Creates the ticketed writer that removes SharePoint sharing links via Microsoft Graph. */
export function spRemoveLinkWriter(hub: ConnectorHub): Writer<SpLinkRemoveItem> {
  return async (item, _signal, ticket) => {
    const g = graphReader(hub.use(GRAPH));
    const enc = encodeItemPath(item.path);
    let permId = item.permissionId;
    if (!permId) {
      const perms = await g.all<{ id?: string; roles?: string[]; link?: { scope?: string; type?: string } }>(`drives/${item.driveId}/root:/${enc}:/permissions`);
      const match = perms.find((p) => {
        if (!p.link || !p.id) return false;
        const scope = SCOPE_NAME[(p.link.scope ?? "").toLowerCase()] ?? "Specific people";
        const roles = (p.roles ?? []).join(", ") || p.link.type || "";
        return scope.toLowerCase() === item.scope.toLowerCase() && roles.toLowerCase() === item.roles.toLowerCase();
      });
      if (!match?.id) throw new HttpError(404, `Sharing link on ${item.path} was not found.`);
      permId = match.id;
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
    const needles = [item.email, item.login, item.name].filter((v): v is string => !!v).map((v) => v.toLowerCase());
    const matches = (...values: (string | undefined)[]) =>
      values.some((v) => !!v && needles.some((n) => v.toLowerCase() === n || v.toLowerCase().includes(n)));
    const removedFrom: string[] = [];

    if (item.driveId && item.path) {
      const enc = encodeItemPath(item.path);
      const perms = await g.all<{ id?: string; grantedToV2?: { user?: { displayName?: string; email?: string }; siteUser?: { displayName?: string; email?: string; loginName?: string } }; grantedToIdentitiesV2?: { user?: { displayName?: string; email?: string }; siteUser?: { displayName?: string; email?: string; loginName?: string } }[] }>(`drives/${item.driveId}/root:/${enc}:/permissions`);
      for (const p of perms) {
        if (!p.id) continue;
        const people = [p.grantedToV2, ...(p.grantedToIdentitiesV2 ?? [])].filter(Boolean);
        const hit = people.some((gr) => {
          const u = gr?.siteUser ?? gr?.user;
          return matches(u?.email, (gr?.siteUser)?.loginName, u?.displayName);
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
      if (typeof u.Id === "number" && matches(u.Email, u.LoginName, u.Title)) {
        await spw.send("POST", `web/siteusers/removebyid(${u.Id})`);
        removedFrom.push(`siteUser:${u.Id}`);
      }
    }
    try {
      const siteInfo = await sp.get<{ GroupId?: string }>("site?$select=GroupId");
      const gid = siteInfo.GroupId;
      if (gid && gid !== "00000000-0000-0000-0000-000000000000") {
        const members = await g.all<{ id?: string; displayName?: string; mail?: string; userPrincipalName?: string }>(`groups/${gid}/members?$select=id,displayName,mail,userPrincipalName`);
        for (const m of members) {
          if (m.id && matches(m.mail, m.userPrincipalName, m.displayName)) {
            await gw.send("DELETE", `groups/${gid}/members/${encodeURIComponent(m.id)}/$ref`);
            removedFrom.push(`groupMember:${m.id}`);
          }
        }
      }
    } catch {
      /* site may not be group-connected or group read may be unavailable */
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
      writer: spRemoveLinkWriter(hub) as Writer<unknown>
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
