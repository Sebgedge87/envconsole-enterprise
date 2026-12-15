import { test } from "node:test";
import assert from "node:assert/strict";
import { DataverseClient } from "../src/core/dataverse.js";
import { changeState } from "../src/core/components.js";
import { setTraceSetting } from "../src/core/runs.js";
import { accessFrom, AccessError, getAccess, ROLE_TEMPLATES, setExtraRoles } from "../src/core/access.js";
import { PolicyError } from "../src/core/errors.js";
import { DEV, PROD, fakeFetch, fakeTokens } from "./helpers.js";

const ID = "11111111-1111-1111-1111-111111111111";
const role = (name: string, template?: string) => ({ name, _roletemplateid_value: template ?? null });
const userWith = (...roles: ReturnType<typeof role>[]) => fakeFetch((c) => {
  if (c.url.includes("_roletemplateid_value")) return { body: { domainname: "dev@example.com", systemuserroles_association: roles } };
  if (c.method !== "GET") return { status: 204 };
  return undefined;
});

test("roles are recognised by template, so renamed or translated roles still count", () => {
  const a = accessFrom("u", { systemuserroles_association: [role("Systemadministrator", ROLE_TEMPLATES.systemAdministrator)] });
  assert.equal(a.isAdmin, true);
  assert.deepEqual(a.can, { admin: true, customize: true });
  const c = accessFrom("u", { teammembership_association: [{ teamroles_association: [role("System Customizer", ROLE_TEMPLATES.systemCustomizer)] }] });
  assert.deepEqual(c.can, { admin: false, customize: true }, "roles through a team count too");
  const b = accessFrom("u", { systemuserroles_association: [role("Basic User", "d2c0b2f1-0000-0000-0000-000000000000")] });
  assert.deepEqual(b.can, { admin: false, customize: false });
});

test("a Basic User can't turn flows off, and nothing is sent", async () => {
  const f = userWith(role("Basic User"));
  const client = new DataverseClient(DEV, fakeTokens, { fetchImpl: f.fn });
  await assert.rejects(changeState(client, { kind: "flow", items: [{ id: ID, name: "A" }], on: false, source: "cli" }, () => {}), (e: Error) => {
    assert.ok(e instanceof AccessError && e instanceof PolicyError);
    assert.match(e.message, /System Administrator or System Customizer role in DEV.*Your roles there: Basic User/);
    return true;
  });
  assert.equal(f.calls.filter((c) => c.method !== "GET").length, 0);
});

test("a System Customizer can change components but not organisation settings", async () => {
  const f = userWith(role("System Customizer", ROLE_TEMPLATES.systemCustomizer));
  const client = new DataverseClient(PROD, fakeTokens, { fetchImpl: f.fn });
  const res = await changeState(client, { kind: "flow", items: [{ id: ID, name: "A" }], on: false, reason: "outage", source: "cli" }, () => {});
  assert.equal(res[0]!.ok, true);
  await assert.rejects(setTraceSetting(client, "all", "debugging", undefined, "cli", () => {}), /System Administrator role in PROD/);
});

test("extra role names from the config also allow changes", async () => {
  const f = userWith(role("Release Manager"));
  const client = new DataverseClient(DEV, fakeTokens, { fetchImpl: f.fn });
  setExtraRoles(client, { customize: ["release manager"] });
  const res = await changeState(client, { kind: "flow", items: [{ id: ID, name: "A" }], on: true, source: "cli" }, () => {});
  assert.equal(res[0]!.ok, true);
});

test("roles are looked up once and reused", async () => {
  const f = userWith(role("System Administrator", ROLE_TEMPLATES.systemAdministrator));
  const client = new DataverseClient(DEV, fakeTokens, { fetchImpl: f.fn });
  await getAccess(client);
  await getAccess(client);
  assert.equal(f.calls.filter((c) => c.url.includes("_roletemplateid_value")).length, 1);
});

test("if roles can't be read, the change is refused", async () => {
  const f = fakeFetch((c) => (c.url.endsWith("WhoAmI") ? { status: 500, body: { error: { message: "down" } } } : { status: 204 }));
  const client = new DataverseClient(DEV, fakeTokens, { fetchImpl: f.fn, maxRetries: 0 });
  await assert.rejects(changeState(client, { kind: "flow", items: [{ id: ID, name: "A" }], on: true, source: "cli" }, () => {}), /Could not check your security roles/);
});

/** A stand-in for Dataverse that answers only what each case sets up (the shared helper treats every role lookup as an administrator). */
function plain(handler: (u: string) => { status?: number; body: unknown } | undefined) {
  return async (url: string) => {
    const u = decodeURIComponent(url);
    const r = (u.endsWith("/WhoAmI") ? { body: { UserId: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa" } } : handler(u)) ?? { status: 404, body: { error: { message: `not set up: ${u}` } } };
    const status = r.status ?? 200;
    const text = JSON.stringify(r.body);
    return { status, ok: status < 300, headers: { get: () => null }, text: async () => text };
  };
}

test("team roles: read another way where the combined query isn't supported; real failures aren't hidden", async () => {
  const admin = role("System Administrator", ROLE_TEMPLATES.systemAdministrator);
  const direct = (u: string) => /systemusers\([^)]+\)\?\$select=fullname,domainname&\$expand=systemuserroles_association\([^)]*\)$/.test(u);
  // The environment refuses the nested query (400): team roles are read team by team instead.
  const noNested = plain((u) => {
    if (u.includes("teammembership_association($select")) return { status: 400, body: { error: { message: "nested expand not supported" } } };
    if (direct(u)) return { body: { domainname: "dev@example.com", systemuserroles_association: [] } };
    if (u.includes("/teammembership_association?")) return { body: { value: [{ teamid: "t1" }] } };
    if (u.includes("teams(t1)/teamroles_association")) return { body: { value: [admin] } };
    return undefined;
  });
  const a = await getAccess(new DataverseClient(DEV, fakeTokens, { fetchImpl: noNested as never, maxRetries: 0 }));
  assert.equal(a.isAdmin, true, "the role given through a team counts");
  assert.equal(a.teamRolesUnknown, undefined);
  // Teams can't be read at all: direct roles only, and it says so.
  const noTeams = plain((u) => {
    if (u.includes("teammembership_association")) return { status: 400, body: { error: { message: "not supported" } } };
    if (direct(u)) return { body: { domainname: "dev@example.com", systemuserroles_association: [] } };
    return undefined;
  });
  const b = await getAccess(new DataverseClient(PROD, fakeTokens, { fetchImpl: noTeams as never, maxRetries: 0 }));
  assert.equal(b.isAdmin, false);
  assert.equal(b.teamRolesUnknown, true);
  // Anything other than an unsupported query (here, no permission) is a real failure, not a partial answer.
  const denied = plain((u) => (u.includes("systemusers(") ? { status: 403, body: { error: { message: "no privilege to read users" } } } : undefined));
  await assert.rejects(getAccess(new DataverseClient({ ...DEV, name: "DEV2", url: "https://org-dev2.crm11.dynamics.com" }, fakeTokens, { fetchImpl: denied as never, maxRetries: 0 })), /no privilege/);
});
