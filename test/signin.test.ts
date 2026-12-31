import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { startLocal } from "../apps/local/main.js";
import { DEFAULT_SIGN_IN_APP } from "../platform/connect/delegated.js";
import { suggestName, tenantFromText } from "../platform/connect/discovery.js";
import { MemoryBackend } from "../platform/storage/store.js";

const HOME = "11111111-2222-3333-4444-555555555555";
const OTHER = "22222222-3333-4444-5555-666666666666";
const MFA = "33333333-4444-5555-6666-777777777777";
const PASTED = "44444444-5555-6666-7777-888888888888";
const idToken = (claims: object) => `x.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.y`;
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

describe("local mode: Sign in with Microsoft finds your clients", () => {
  const backend = new MemoryBackend();
  const posts: { url: string; form: URLSearchParams }[] = [];
  const reads: string[] = [];
  let challenge = "";
  let n = 0;
  // Stand-in for Microsoft: sign-in, Azure Resource Manager, Global Discovery, a Dataverse host and Graph.
  const ms = async (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) => {
    if (url.startsWith("https://login.microsoftonline.com/") && url.endsWith("/oauth2/v2.0/token")) {
      const tenant = url.split("/")[3]!;
      const form = new URLSearchParams(init?.body ?? "");
      posts.push({ url, form });
      if (form.get("grant_type") === "authorization_code") {
        if (form.get("code") === "boom") throw new Error("internal-detail-xyz");
        if (createHash("sha256").update(form.get("code_verifier") ?? "").digest("base64url") !== challenge) return json({ error: "invalid_grant", error_description: "AADSTS501481: bad verifier" }, 400);
        return json({ access_token: "a0", refresh_token: "refresh-one", id_token: idToken({ tid: HOME, preferred_username: "sam@example.com", name: "Sam Example" }), expires_in: 3600 });
      }
      const scope = form.get("scope") ?? "";
      if (tenant === MFA) return json({ error: "invalid_grant", error_description: "AADSTS50076: Due to a configuration change made by your administrator, you must use multi-factor authentication." }, 400);
      n++;
      const token = scope.startsWith("https://management.azure.com") ? "arm" : scope.startsWith("https://globaldisco") ? `disco-${tenant}` : `graph-${tenant}-${n}`;
      return json({ access_token: token, refresh_token: `refresh-${n + 1}`, expires_in: 3600 });
    }
    const method = init?.method ?? "GET";
    const auth = init?.headers?.authorization ?? (init?.headers as unknown as Headers)?.get?.("authorization") ?? "";
    reads.push(`${method} ${url} ${auth}`);
    if (url.startsWith("https://management.azure.com/tenants")) return json({ value: [{ tenantId: HOME, displayName: "Contoso", defaultDomain: "contoso.example.com" }, { tenantId: OTHER, displayName: "Fabrikam", defaultDomain: "fabrikam.example.com" }, { tenantId: MFA, displayName: "Northwind", defaultDomain: "northwind.example.com" }] });
    if (url.startsWith("https://globaldisco.crm.dynamics.com/api/discovery/v2.0/Instances")) {
      if (auth === `Bearer disco-${HOME}`) return json({ value: [{ FriendlyName: "Contoso Production", Url: "https://contoso.crm11.dynamics.com/" }, { FriendlyName: "Contoso Dev", Url: "https://contoso-dev.crm11.dynamics.com" }, { FriendlyName: "Not Dataverse", Url: "https://evil.example.com" }] });
      if (auth === `Bearer disco-${OTHER}`) return json({ value: [{ FriendlyName: "Fabrikam UAT", Url: "https://fabrikam-uat.crm4.dynamics.com" }] });
      return json({ value: [] });
    }
    if (url === "https://pasted.crm11.dynamics.com/api/data/v9.2/") return json({}, 401, { "www-authenticate": `Bearer authorization_uri=https://login.microsoftonline.com/${PASTED}/oauth2/authorize, resource_id=https://pasted.crm11.dynamics.com/` });
    return json({ value: [] });
  };
  let url = "";
  let close = () => {};
  const call = async (path: string, method = "GET", body?: unknown, client = "") => {
    const r = await fetch(url + path, { method, headers: { ...(client ? { "x-client": client } : {}), ...(body ? { "content-type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    const text = await r.text();
    let j: any = text;
    try {
      j = JSON.parse(text);
    } catch {
      // HTML pages
    }
    return { status: r.status, json: j, text };
  };

  before(async () => {
    const s = await startLocal({ backend, port: 0, staticDir: "/nonexistent", signInFetch: ms as never });
    url = s.url;
    close = () => s.server.close();
    await call("/api/admin/plan", "PUT", { plan: "professional" });
  });
  after(() => close());

  it("needs no app registration: starts with Microsoft's Power Platform CLI app, back to http://localhost on this PC", async () => {
    assert.equal((await call("/api/me")).json.principal.name, "Local user", "before sign-in the person is local");
    const st = await call("/api/signin/status");
    assert.deepEqual([st.json.signedIn, st.json.app, st.json.appSource], [false, DEFAULT_SIGN_IN_APP, "default"]);
    assert.deepEqual((await call("/api/signin/discover")).json, { signedIn: false, tenants: [] });
    const start = await call("/api/signin/start", "POST", {});
    const u = new URL(start.json.url);
    assert.equal(u.origin + u.pathname, "https://login.microsoftonline.com/organizations/oauth2/v2.0/authorize");
    assert.equal(u.searchParams.get("client_id"), DEFAULT_SIGN_IN_APP);
    assert.match(u.searchParams.get("redirect_uri") ?? "", /^http:\/\/localhost:\d+$/);
    assert.match(u.searchParams.get("scope") ?? "", /globaldisco\.crm\.dynamics\.com\/user_impersonation offline_access/);
    assert.equal(u.searchParams.get("code_challenge_method"), "S256");
    challenge = u.searchParams.get("code_challenge")!;
    const state = u.searchParams.get("state")!;
    // The root without a sign-in on it is the web shell, not the callback.
    assert.doesNotMatch(await (await fetch(`${url}/`)).text(), /Signed in/);
    const back = await fetch(`${url}/?code=the-code&state=${state}&session_state=x`);
    assert.equal(back.status, 200);
    const success = await back.text();
    const nonce = success.match(/<script nonce="([^"]+)">window\.close\(\)/)?.[1];
    assert.ok(nonce && back.headers.get("content-security-policy")?.includes("script-src 'nonce-" + nonce + "'"));
    assert.match(success, /signed in as sam@example\.com/);
    assert.equal((await fetch(`${url}/?code=again&state=${state}`)).status, 400, "a sign-in can't be used twice");
    const bad = await fetch(`${url}/?code=x&state=made-up`);
    assert.equal(bad.status, 400);
    assert.doesNotMatch(await bad.text(), /window\.close/);
    const all = JSON.stringify([...((backend as unknown as { data: Map<string, unknown> }).data ?? [])]);
    assert.ok(!all.includes("refresh-one"), "the refresh token isn't stored in plain text");
    const now = await call("/api/signin/status");
    assert.deepEqual([now.json.signedIn, now.json.account], [true, "sam@example.com"]);
    const me = (await call("/api/me")).json.principal;
    assert.deepEqual([me.id, me.name, me.account], ["local-user", "Sam Example", "sam@example.com"], "the person button shows the signed-in name");
  });

  it("finds the tenants and their Dataverse environments, and marks a tenant that wants its own sign-in", async () => {
    const d = (await call("/api/signin/discover")).json;
    assert.equal(d.signedIn, true);
    assert.deepEqual(
      d.tenants.map((t: any) => t.tenantId),
      [HOME, OTHER, MFA]
    );
    const home = d.tenants[0];
    assert.deepEqual(
      home.environments.map((e: any) => [e.friendlyName, e.url, e.suggestedName, e.production]),
      [
        ["Contoso Dev", "https://contoso-dev.crm11.dynamics.com", "DEV", false],
        ["Contoso Production", "https://contoso.crm11.dynamics.com", "PROD", true]
      ]
    );
    assert.equal(d.tenants[1].environments[0].suggestedName, "UAT");
    assert.equal(d.tenants[2].needsSignIn, true);
    // Asking for the MFA tenant's own sign-in uses that tenant as the authority, with the account as a hint.
    const u = new URL((await call("/api/signin/start", "POST", { tenant: MFA })).json.url);
    assert.equal(u.pathname, `/${MFA}/oauth2/v2.0/authorize`);
    assert.equal(u.searchParams.get("login_hint"), "sam@example.com");
  });

  it("adds a tenant that isn't listed, from an environment address, with no token sent", async () => {
    assert.equal((await call("/api/signin/tenant", "POST", { text: "https://pasted.crm11.dynamics.com/main.aspx" })).json.tenantId, PASTED);
    assert.ok(reads.some((r) => r === "GET https://pasted.crm11.dynamics.com/api/data/v9.2/ "), "unsigned request");
    assert.equal((await call("/api/signin/tenant", "POST", { text: "not a thing" })).status, 400);
    const d = (await call("/api/signin/discover")).json;
    assert.ok(d.tenants.some((t: any) => t.tenantId === PASTED));
  });

  it("turns the ticked tenants into clients with environments, read with the person's own sign-in", async () => {
    const r = await call("/api/signin/add", "POST", {
      clients: [
        { tenantId: HOME, name: "Contoso", environments: [{ url: "https://contoso.crm11.dynamics.com", name: "PROD", production: true }, { url: "https://contoso-dev.crm11.dynamics.com", name: "DEV", production: false }] },
        { tenantId: OTHER, name: "Fabrikam", environments: [{ url: "https://fabrikam-uat.crm4.dynamics.com", name: "UAT", production: false }] }
      ]
    });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.deepEqual(
      r.json.added.map((a: any) => [a.clientId, a.created, a.environments]),
      [
        ["contoso", true, ["PROD", "DEV"]],
        ["fabrikam", true, ["UAT"]]
      ]
    );
    // Adding again skips what's there.
    const again = await call("/api/signin/add", "POST", { clients: [{ tenantId: OTHER, name: "Fabrikam", environments: [{ url: "https://fabrikam-uat.crm4.dynamics.com", name: "UAT" }] }] });
    assert.deepEqual(again.json.added[0].environments, []);
    assert.equal((await call("/api/admin/connection", "GET", undefined, "fabrikam")).json.connection.route, "user");
    const envs = (await call("/api/admin/environments", "GET", undefined, "contoso")).json;
    assert.deepEqual(
      envs.map((e: any) => [e.name, e.production]).sort(),
      [
        ["DEV", false],
        ["PROD", true]
      ]
    );
    const found = (await call("/api/signin/discover")).json;
    assert.equal(found.tenants[0].clientId, "contoso");
    assert.ok(found.tenants[0].environments.every((e: any) => e.added));
    // Fabrikam's reads use the home sign-in, asked for in Fabrikam's tenant.
    const st = (await call("/api/signin/status", "GET", undefined, "fabrikam")).json;
    assert.deepEqual([st.client.signedIn, st.client.own], [true, false]);
    const lic = await call("/api/licences/summary", "GET", undefined, "fabrikam");
    assert.equal(lic.status, 200, JSON.stringify(lic.json));
    assert.ok(posts.some((p) => p.url === `https://login.microsoftonline.com/${OTHER}/oauth2/v2.0/token` && p.form.get("scope") === "https://graph.microsoft.com/.default offline_access"));
    assert.ok(reads.some((x) => x.startsWith("GET https://graph.microsoft.com/") && x.includes(`Bearer graph-${OTHER}-`)), reads.join("\n"));
    assert.ok(reads.every((x) => x.startsWith("GET ")), "only reads reach Microsoft's services");
  });

  it("shows a reference, not the error itself, when finishing a sign-in fails unexpectedly", async () => {
    const start = await call("/api/signin/start", "POST", {});
    const state = new URL(start.json.url).searchParams.get("state")!;
    const back = await fetch(`${url}/?code=boom&state=${state}`);
    assert.equal(back.status, 500);
    const page = await back.text();
    assert.doesNotMatch(page, /internal-detail-xyz/);
    assert.match(page, /reference SI-[0-9A-F]{8}/);
  });

  it("refuses bad input and signs out", async () => {
    assert.equal((await call("/api/signin/add", "POST", { clients: [] })).status, 400);
    assert.equal((await call("/api/signin/add", "POST", { clients: [{ tenantId: OTHER, name: "X", environments: [{ url: "https://evil.example.com", name: "E" }] }] })).status, 400);
    assert.equal((await call("/api/signin/app", "PUT", { appClientId: "nope" })).status, 400);
    const out = await call("/api/signin/sign-out", "POST", {});
    assert.equal(out.status, 200);
    assert.equal(out.json.microsoftSignOut, "https://login.microsoftonline.com/organizations/oauth2/v2.0/logout", "the page is told how to end the Microsoft session too");
    assert.equal((await call("/api/signin/status")).json.signedIn, false);
    assert.match((await call("/api/licences/summary", "GET", undefined, "fabrikam")).json.error, /haven't signed in/);
  });

  it("suggests short names and reads a tenant from a pasted id", async () => {
    assert.equal(suggestName("Staging", "https://x.crm.dynamics.com"), "PREPROD");
    assert.equal(suggestName("Sales Hub", "https://acme-live.crm.dynamics.com"), "PROD");
    assert.equal(suggestName("Sales Hub", "https://acme.crm.dynamics.com"), "SALES-HUB");
    assert.equal(await tenantFromText(HOME.toUpperCase(), ms as never), HOME);
  });
});
