import type { TokenSource } from "./auth.js";

/**
 * An Entra group's members, from Microsoft Graph: everyone the group gives a team's roles to,
 * including people in groups nested inside it, whether or not they've opened the environment yet.
 * Needs GroupMember.Read.All (or the reader app with it). Reads only.
 */

type Fetch = (url: string, init: { method: string; headers: Record<string, string>; signal?: AbortSignal }) => Promise<{ status: number; ok: boolean; text(): Promise<string> }>;

/** Reading an Entra group failed (not a group ID, no permission), with a message saying what's needed. */
export class GroupError extends Error {}

export interface GroupMember {
  name: string;
  login: string;
  enabled: boolean;
  /** A guest from another organisation. */
  guest: boolean;
}

export interface GroupInfo {
  id: string;
  name: string;
  members: GroupMember[];
  /** More members than were read (over 5,000). */
  more: boolean;
}

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function get(tokens: TokenSource, url: string, f: Fetch): Promise<Record<string, unknown>> {
  let token: string;
  try {
    token = await tokens.token("https://graph.microsoft.com/");
  } catch (e) {
    throw new GroupError(`Couldn't get permission to read Entra groups: ${(e as Error).message.split("\n")[0]}`);
  }
  const r = await f(url, { method: "GET", headers: { Authorization: `Bearer ${token}`, Accept: "application/json", ConsistencyLevel: "eventual" }, signal: AbortSignal.timeout(30_000) });
  const text = await r.text();
  if (!r.ok) {
    let msg = text;
    try {
      msg = (JSON.parse(text) as { error?: { message?: string } }).error?.message ?? text;
    } catch {
      /* plain text */
    }
    if (r.status === 401 || r.status === 403)
      throw new GroupError(`Microsoft Graph refused to list the group's members (${r.status}). It needs the GroupMember.Read.All permission, granted by an admin (or the reader app with it, Settings › Reader app). Until then, see them in Entra ID › Groups. ${msg.split("\n")[0]!.slice(0, 160)}`);
    if (r.status === 404) throw new GroupError("There's no Entra group with that ID in this tenant (it may have been deleted, which leaves the team without members).");
    throw new GroupError(`Microsoft Graph: ${msg.split("\n")[0]!.slice(0, 200)}`);
  }
  return JSON.parse(text) as Record<string, unknown>;
}

/** An Entra group's name and members, nested groups included (up to `max`), from Microsoft Graph. Needs GroupMember.Read.All. Used for Entra group teams on the Security page. */
export async function groupMembers(tokens: TokenSource, groupId: string, fetchImpl: Fetch = globalThis.fetch as unknown as Fetch, max = 5000): Promise<GroupInfo> {
  if (!GUID.test(groupId)) throw new GroupError("Not a group ID");
  const id = groupId.toLowerCase();
  const group = await get(tokens, `https://graph.microsoft.com/v1.0/groups/${id}?$select=id,displayName`, fetchImpl);
  const members: GroupMember[] = [];
  let url: string | undefined = `https://graph.microsoft.com/v1.0/groups/${id}/transitiveMembers/microsoft.graph.user?$select=displayName,userPrincipalName,accountEnabled,userType&$top=999&$count=true`;
  let more = false;
  while (url) {
    const page = await get(tokens, url, fetchImpl);
    for (const u of (page.value as { displayName?: string; userPrincipalName?: string; accountEnabled?: boolean; userType?: string }[]) ?? []) {
      if (members.length >= max) {
        more = true;
        break;
      }
      members.push({ name: u.displayName ?? "", login: (u.userPrincipalName ?? "").toLowerCase(), enabled: u.accountEnabled !== false, guest: u.userType === "Guest" });
    }
    const next = page["@odata.nextLink"] as string | undefined;
    url = !more && next?.startsWith("https://graph.microsoft.com/") ? next : undefined;
  }
  return { id, name: String(group.displayName ?? ""), members: members.sort((a, b) => a.name.localeCompare(b.name)), more };
}
