import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { startLocal } from "../apps/local/main.js";
import { MemoryBackend } from "../platform/storage/store.js";

const TENANT = "11111111-2222-3333-4444-555555555555";
const APP = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
const idToken = (claims: object) => `x.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.y`;

describe("local mode: signing in to a client tenant", () => {
  const backend = new MemoryBackend();
  const posts: { url: string; form: URLSearchParams }[] = [];
  const reads: string[] = [];
  let refreshCount = 0;
  let challenge = "";
  // Stand-in for Microsoft: the token endpoint and Graph.
  const ms = async (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) => {
    if (url.startsWith("https://login.microsoftonline.com/")) {
      const form = new URLSearchParams(init?.body ?? "");
      posts.push({ url, form });
      if (form.get("grant_type") === "authorization_code") {
        if (createHash("sha256").update(form.get("code_verifier") ?? "").digest("base64url") !== challenge) return new Response(JSON.stringify({ error: "invalid_grant", error_description: "AADSTS501481: bad verifier" }), { status: 400 });
        return new Response(JSON.stringify({ access_token: "a0", refresh_token: "refresh-one", id_token: idToken({ preferred_username: "sam@example.com", name: "Sam Example" }), expires_in: 3600 }));
      }
      if (form.get("grant_type") === "refresh_token") {
        refreshCount++;
        return new Response(JSON.stringify({ access_token: `graph-${refreshCount}`, refresh_token: `refresh-${refreshCount + 1}`, expires_in: 3600 }));
      }
      return new Response("{}", { status: 400 });
    }
    reads.push(`${init?.method ?? "GET"} ${url} ${init?.headers?.authorization ?? (init?.headers as unknown as Headers)?.get?.("authorization") ?? ""}`);
    return new Response(JSON.stringify({ value: [] }), { status: 200, headers: { "content-type": "application/json" } });
  };
  let url = "";
  let close = () => {};
  const call = async (path: string, method = "GET", body?: unknown, client = "acme") => {
    const r = await fetch(url + path, { method, headers: { ...(client ? { "x-client": client } : {}), ...(body ? { "content-type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    const text = await r.text();
    let json: any = text;
    try {
      json = JSON.parse(text);
    } catch {
      // HTML pages
    }
    return { status: r.status, json, text };
  };

  before(async () => {
    const s = await startLocal({ backend, port: 0, staticDir: "/nonexistent", signInFetch: ms as never });
    url = s.url;
    close = () => s.server.close();
    assert.equal((await call("/api/admin/clients", "POST", { id: "acme", name: "Acme" }, "")).status, 200);
    await call("/api/admin/plan", "PUT", { plan: "professional" }, "");
    assert.equal((await call("/api/admin/connection", "PUT", { tenantId: TENANT, route: "partner-app" })).status, 200);
  });
  after(() => close());

  it("says what's missing before sign-in, and reads say where to sign in", async () => {
    let st = await call("/api/signin/status");
    assert.deepEqual([st.json.signedIn, st.json.app], [false, null]);
    assert.equal((await call("/api/signin/start", "POST", {})).status, 400);
    assert.equal((await call("/api/signin/app", "PUT", { appClientId: "nope" })).status, 400);
    assert.equal((await call("/api/signin/app", "PUT", { appClientId: APP })).status, 200);
    st = await call("/api/signin/status");
    assert.equal(st.json.app, APP);
    const r = await call("/api/licences/summary");
    assert.match(r.json.error, /haven't signed in to this client/);
  });

  it("signs in with PKCE, keeps the refresh token encrypted, and reads with the person's own token", async () => {
    const start = await call("/api/signin/start", "POST", {});
    const u = new URL(start.json.url);
    assert.equal(u.origin + u.pathname, `https://login.microsoftonline.com/${TENANT}/oauth2/v2.0/authorize`);
    assert.equal(u.searchParams.get("client_id"), APP);
    assert.equal(u.searchParams.get("code_challenge_method"), "S256");
    assert.match(u.searchParams.get("redirect_uri") ?? "", /^http:\/\/localhost:\d+\/signin\/callback$/);
    challenge = u.searchParams.get("code_challenge")!;
    const state = u.searchParams.get("state")!;
    const back = await fetch(`${url}/signin/callback?state=${state}&code=the-code`);
    assert.equal(back.status, 200);
    assert.match(await back.text(), /signed in to this client as sam@example\.com/);
    const st = await call("/api/signin/status");
    assert.deepEqual([st.json.signedIn, st.json.account], [true, "sam@example.com"]);
    // Nothing in the store holds the token in plain text.
    const all = JSON.stringify([...(backend as unknown as { data: Map<string, unknown> }).data ?? []]);
    assert.ok(!all.includes("refresh-one"));
    // The same sign-in can't be used twice.
    assert.equal((await fetch(`${url}/signin/callback?state=${state}&code=x`)).status, 400);
    const r = await call("/api/licences/summary");
    assert.equal(r.status, 200, JSON.stringify(r.json));
    const refresh = posts.filter((p) => p.form.get("grant_type") === "refresh_token");
    assert.equal(refresh[0]!.form.get("refresh_token"), "refresh-one");
    assert.equal(refresh[0]!.form.get("scope"), "https://graph.microsoft.com/.default offline_access");
    assert.ok(reads.some((x) => x.startsWith("GET https://graph.microsoft.com/") && x.endsWith("Bearer graph-1")), reads.join("\n"));
    assert.ok(reads.every((x) => x.startsWith("GET ")));
  });

  it("refuses a callback from another site's sign-in, and signs out", async () => {
    assert.equal((await fetch(`${url}/signin/callback?state=made-up&code=x`)).status, 400);
    assert.equal((await call("/api/signin/sign-out", "POST", {})).status, 200);
    assert.equal((await call("/api/signin/status")).json.signedIn, false);
  });
});
