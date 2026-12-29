import assert from "node:assert/strict";
import { generateKeyPairSync, createVerify, X509Certificate } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { APP_INSIGHTS, appInsightsReader, kql } from "../connectors/app-insights/index.js";
import { AZURE, azureReader } from "../connectors/azure/index.js";
import { BUSINESS_CENTRAL, bcAdminReader } from "../connectors/business-central/index.js";
import { DATAVERSE, dataverseReader } from "../connectors/dataverse/index.js";
import { GRAPH, graphReader } from "../connectors/graph/index.js";
import { POWER_AUTOMATE, adminReader, flowReader } from "../connectors/power-automate/index.js";
import { SHAREPOINT, siteReader } from "../connectors/sharepoint/index.js";
import { BUILT_IN_ROLES } from "../platform/identity/permissions.js";
import { checkConnection, keyVaultSecrets, providerFor, saveConnection, splitPem, ConnectionError, type Connection } from "../platform/connect/connections.js";
import { ConnectorError, createReader, errorFor, type ConnectorManifest, type Reader } from "../platform/connect/contract.js";
import { ConnectorHub } from "../platform/connect/hub.js";
import { appProvider, clientAssertion, onBehalfOfProvider, TokenCache, type TokenProvider } from "../platform/connect/tokens.js";
import { runChange, type ChangeKind } from "../platform/changes/changes.js";
import { createWriter, type Writer } from "../platform/changes/writer.js";
import { EventBus } from "../platform/kernel/events.js";
import { MemoryBackend, OrgStore } from "../platform/storage/store.js";
import type { TenantContext } from "../platform/tenancy/context.js";

const ctx = (clientId = "acme", principal = "sam"): TenantContext => ({ orgId: "org-a", clientId, principal: { id: principal, kind: "staff" } });
const tokens = { token: async () => "t" };

/** A stand-in fetch that records requests and answers from a function. */
function recorder(answer: (url: string, method: string) => { status?: number; body?: unknown; headers?: Record<string, string> } = () => ({ body: { value: [] } })) {
  const seen: { url: string; method: string; headers: Record<string, string>; body?: string }[] = [];
  const fetch = (async (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => {
    seen.push({ url, method: init.method, headers: init.headers, ...(init.body ? { body: init.body } : {}) });
    const a = answer(url, init.method);
    return new Response(a.body === undefined ? "" : typeof a.body === "string" ? a.body : JSON.stringify(a.body), { status: a.status ?? 200, headers: a.headers ?? {} });
  }) as unknown as typeof globalThis.fetch;
  return { fetch, seen };
}

const every: [ConnectorManifest, (f: typeof fetch) => Reader, string][] = [
  [DATAVERSE, (fetch) => dataverseReader("https://example.crm11.dynamics.com", { tokens, fetch }), "https://example.crm11.dynamics.com/api/data/v9.2/"],
  [GRAPH, (fetch) => graphReader({ tokens, fetch }), "https://graph.microsoft.com/v1.0/"],
  [POWER_AUTOMATE, (fetch) => flowReader("Default-1234", { tokens, fetch }), "https://api.flow.microsoft.com/"],
  [AZURE, (fetch) => azureReader("00000000-0000-0000-0000-000000000001", { tokens, fetch }), "https://management.azure.com/subscriptions/"],
  [APP_INSIGHTS, (fetch) => appInsightsReader("00000000-0000-0000-0000-000000000002", { tokens, fetch }), "https://api.applicationinsights.io/v1/apps/"],
  [BUSINESS_CENTRAL, (fetch) => bcAdminReader({ tokens, fetch }), "https://api.businesscentral.dynamics.com/admin/"],
  [SHAREPOINT, (fetch) => siteReader("https://example.sharepoint.com/sites/Projects", { tokens, fetch }), "https://example.sharepoint.com/sites/Projects/_api/"]
];

describe("connector readers", () => {
  for (const [m, make, base] of every) {
    it(`${m.name}: only GET, only its own hosts, no unsafe paths`, async () => {
      const r = recorder((url) => (url.includes("page1") ? { body: { value: [1], "@odata.nextLink": "https://evil.example.com/steal" } } : { body: { value: [1, 2], "@odata.nextLink": `${base}page1` } }));
      const reader = make(r.fetch);
      assert.ok(reader.base.startsWith(base));
      await assert.rejects(reader.all("things"), (e: unknown) => e instanceof ConnectorError && e.kind === "refused");
      assert.ok(r.seen.every((s) => s.method === "GET"));
      assert.ok(r.seen.every((s) => new URL(s.url).host === new URL(base).host), "no request left its host");
      for (const bad of ["https://evil.example.com/x", "/etc/passwd", "../other", "a/../../b", "a\\b"]) await assert.rejects(reader.get(bad), ConnectorError);
      assert.throws(() => createReader(m, { base: "https://evil.example.com/", tokens }), ConnectorError);
      assert.throws(() => createReader(m, { base: base.replace("https:", "http:"), tokens }), ConnectorError);
    });
  }

  it("follows paging and retries when busy", async () => {
    let n = 0;
    const r = recorder((url) => (n++ === 0 ? { status: 429, headers: { "retry-after": "1" } } : url.includes("skip") ? { body: { value: [3] } } : { body: { value: [1, 2], "@odata.nextLink": "https://graph.microsoft.com/v1.0/users?skip=2" } }));
    const waits: number[] = [];
    const g = createReader(GRAPH, { base: "https://graph.microsoft.com/v1.0/", tokens, fetch: r.fetch, sleep: async (ms) => void waits.push(ms) });
    assert.deepEqual(await g.all("users"), [1, 2, 3]);
    assert.deepEqual(waits, [1000]);
  });

  it("words errors the same way for every connector, with the fix", () => {
    assert.equal(errorFor(GRAPH, 403, JSON.stringify({ error: { message: "Insufficient privileges" } })).kind, "permission");
    assert.match(errorFor(GRAPH, 403, "{}").fix ?? "", /User\.Read\.All/);
    assert.equal(errorFor(DATAVERSE, 401, JSON.stringify({ error: { message: "AADSTS65001: consent needed" } })).kind, "consent");
    assert.equal(errorFor(AZURE, 503, "").kind, "unavailable");
    assert.equal(errorFor(AZURE, 404, "").kind, "not-found");
  });

  it("runs KQL as a GET and returns rows as objects", async () => {
    const r = recorder(() => ({ body: { tables: [{ name: "t", columns: [{ name: "page", type: "string" }, { name: "ms", type: "real" }], rows: [["Contact", 812]] }] } }));
    const rows = await kql(appInsightsReader("00000000-0000-0000-0000-000000000002", { tokens, fetch: r.fetch }), "pageViews | summarize avg(duration) by name");
    assert.deepEqual(rows, [{ page: "Contact", ms: 812 }]);
    assert.equal(r.seen[0]?.method, "GET");
    assert.match(r.seen[0]?.url ?? "", /query\?timespan=P90D&query=pageViews/);
  });

  it("uses the right token audience per connector", async () => {
    const asked: string[] = [];
    const t = { token: async (res: string) => (asked.push(res), "t") };
    const r = recorder();
    await dataverseReader("https://example.crm11.dynamics.com", { tokens: t, fetch: r.fetch }).get("WhoAmI");
    await adminReader({ tokens: t, fetch: r.fetch }).get("environments");
    await flowReader("Default-1", { tokens: t, fetch: r.fetch }).get("flows");
    assert.deepEqual(asked, ["https://example.crm11.dynamics.com", "https://service.powerapps.com/", "https://service.flow.microsoft.com/"]);
  });
});

const QUERY_READS: Record<string, RegExp> = {
  "connectors/azure/index.ts": /RESOURCE_GRAPH_URL = "https:\/\/management\.azure\.com\/providers\/Microsoft\.ResourceGraph\/resources\?api-version=[0-9-]+";[\s\S]*\(RESOURCE_GRAPH_URL, init\)[\s\S]*costQueryUrl = \(subscriptionId: string\) => `https:\/\/management\.azure\.com\/subscriptions\/\$\{subscriptionId\}\/providers\/Microsoft\.CostManagement\/query\?api-version=[0-9-]+`;[\s\S]*\(COST_URL \+ skip, init\)/
};

describe("no writes outside the change route", () => {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
  // Sign-in to Entra ID and the console's own storage aren't client systems; the writer is the change route.
  const allowed = new Set(["platform/changes/writer.ts", "platform/connect/tokens.ts", "platform/connect/delegated.ts", "platform/storage/azuretable.ts"]);
  const walk = async (dir: string): Promise<string[]> => {
    const out: string[] = [];
    for (const e of await readdir(join(root, dir), { withFileTypes: true }).catch(() => [])) {
      const p = `${dir}/${e.name}`;
      if (e.isDirectory()) out.push(...(await walk(p)));
      else if (p.endsWith(".ts")) out.push(p);
    }
    return out;
  };

  it("finds no POST, PATCH, PUT or DELETE sent from any other file", async () => {
    const files = [...(await walk("platform")), ...(await walk("connectors")), ...(await walk("modules"))];
    const bad: string[] = [];
    for (const f of files) {
      if (allowed.has(f)) continue;
      let text = await readFile(join(root, f), "utf8");
      // Query reads sent by POST that change nothing (HANDOFF, staged items 3 and 12): allowed only
      // in these files, and only to their one fixed query address.
      const queryRead = QUERY_READS[f];
      if (queryRead) {
        assert.match(text, queryRead, `${f} must POST only to its fixed query address`);
        text = text.replace(/method: "POST", headers/g, "method: \"GET\", headers");
      }
      // A manifest's route declaration ({ method: "POST", path: ... }) isn't a request.
      if (/method\s*:\s*["'`](POST|PATCH|PUT|DELETE)["'`](?!\s*,\s*path\s*:)/i.test(text)) bad.push(f);
      if (/fetch\([^)]*\{[^}]*method\s*:\s*[a-z]/i.test(text) && !/method\s*:\s*["'`]GET["'`]/.test(text)) bad.push(`${f} (method from a variable)`);
    }
    assert.deepEqual(bad, []);
  });

  it("refuses a writer outside a running change, and allows one inside", async () => {
    const r = recorder(() => ({ status: 204 }));
    const store = new OrgStore(new MemoryBackend(), ctx());
    const kind: ChangeKind<string> = { id: "component.on", name: "Turn on", risk: "low", permission: "components.change", describe: (s) => s };
    let kept: Writer | undefined;
    const res = await runChange(
      { store, access: { roles: BUILT_IN_ROLES, assignments: [{ principal: "sam", roleId: "org-admin" }] }, featureOn: true },
      ctx(),
      kind,
      { target: { id: "env-dev", name: "DEV", production: false }, items: ["flow-1"] },
      async (item, _signal, ticket) => {
        kept = createWriter(ticket, DATAVERSE, { base: "https://example.crm11.dynamics.com/api/data/v9.2/", tokens, fetch: r.fetch });
        await kept.send("PATCH", `workflows(${item})`, { statecode: 1 });
        return { before: "off", after: "on" };
      }
    );
    assert.equal(res.status, "applied");
    assert.equal(r.seen[0]?.method, "PATCH");
    await assert.rejects((kept as Writer).send("PATCH", "workflows(x)", {}), /only be sent while the change route/);
  });
});

describe("sign-in and the token cache", () => {
  it("keeps tokens apart per organisation, client and resource, and renews early", async () => {
    let now = 0;
    let n = 0;
    const provider: TokenProvider = { id: "app:x", acquire: async (tenant, resource) => ({ token: `${tenant}|${resource}|${++n}`, expiresAt: now + 3_600_000 }) };
    const cache = new TokenCache(() => now);
    const a = cache.source(ctx("acme"), { id: "acme", tenantId: "t-acme" }, provider);
    const b = cache.source(ctx("other"), { id: "other", tenantId: "t-other" }, provider);
    const [x, y] = await Promise.all([a.token("https://graph.microsoft.com"), a.token("https://graph.microsoft.com")]);
    assert.equal(x, y, "one request for two callers");
    assert.match(await b.token("https://graph.microsoft.com"), /^t-other\|/);
    assert.notEqual(await a.token("https://management.azure.com/"), x);
    now = 3_600_000 - 4 * 60_000;
    assert.notEqual(await a.token("https://graph.microsoft.com"), x, "renewed five minutes before expiry");
    assert.throws(() => cache.source(ctx("acme"), { id: "other", tenantId: "t" }, provider), /different client/);
  });

  it("signs in as an app with a secret or a certificate, and on behalf of a person", async () => {
    const r = recorder(() => ({ body: { access_token: "tok", expires_in: 3600 } }));
    const p = appProvider({ clientId: "11111111-1111-1111-1111-111111111111", credential: async () => ({ kind: "secret", secret: "s3cret" }), fetch: r.fetch as never });
    assert.equal((await p.acquire("contoso.example.com", "https://graph.microsoft.com")).token, "tok");
    const form = new URLSearchParams(r.seen[0]?.body);
    assert.equal(r.seen[0]?.url, "https://login.microsoftonline.com/contoso.example.com/oauth2/v2.0/token");
    assert.equal(form.get("grant_type"), "client_credentials");
    assert.equal(form.get("scope"), "https://graph.microsoft.com/.default");
    const obo = onBehalfOfProvider({ clientId: "c", credential: async () => ({ kind: "secret", secret: "s" }), userToken: "user-jwt", personId: "sam", fetch: r.fetch as never });
    await obo.acquire("t1", "https://example.crm11.dynamics.com");
    const f2 = new URLSearchParams(r.seen[1]?.body);
    assert.equal(f2.get("requested_token_use"), "on_behalf_of");
    assert.equal(f2.get("assertion"), "user-jwt");
    await assert.rejects(p.acquire("bad tenant/../", "x"), /tenant id isn't valid/);
    const refused = recorder(() => ({ status: 400, body: { error: "invalid_client", error_description: "AADSTS7000215: Invalid client secret provided.\r\nTrace ID: x" } }));
    await assert.rejects(appProvider({ clientId: "c", credential: async () => ({ kind: "secret", secret: "x" }), fetch: refused.fetch as never }).acquire("t", "r"), /AADSTS7000215/);
  });

  it("builds a certificate assertion Entra ID can check", () => {
    const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    // A self-signed certificate isn't needed to check the signature: verify with the public key directly.
    const certPem = SELF_SIGNED;
    const keyPem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
    const jwt = clientAssertion("app-1", "https://login.microsoftonline.com/t/oauth2/v2.0/token", { certificatePem: certPem, privateKeyPem: keyPem }, 1_800_000_000_000);
    const [h, p, s] = jwt.split(".") as [string, string, string];
    const header = JSON.parse(Buffer.from(h, "base64url").toString());
    assert.equal(header.alg, "RS256");
    assert.ok(header["x5t#S256"]);
    assert.equal(JSON.parse(Buffer.from(p, "base64url").toString()).iss, "app-1");
    assert.ok(createVerify("RSA-SHA256").update(`${h}.${p}`).verify(publicKey, Buffer.from(s, "base64url")));
    assert.ok(new X509Certificate(certPem));
  });
});

describe("connections", () => {
  const conn: Connection = { clientId: "acme", tenantId: "contoso.example.com", route: "own-app", appClientId: "22222222-2222-2222-2222-222222222222", credentialName: "acme-console", credentialKind: "secret" };

  it("saves only names of secrets, checks what's given, and audits it", async () => {
    const store = new OrgStore(new MemoryBackend(), ctx());
    await saveConnection(store, ctx(), { ...conn, secret: "should not be kept" } as Connection);
    assert.equal(JSON.stringify(await store.getRecord("connection", "acme")).includes("should not"), false);
    await assert.rejects(saveConnection(store, ctx(), { ...conn, tenantId: "not a tenant" }), ConnectionError);
    await assert.rejects(saveConnection(store, ctx(), { ...conn, credentialName: undefined } as Connection), ConnectionError);
  });

  it("reads the app's secret from Key Vault only when signing in", async () => {
    const got: string[] = [];
    const r = recorder(() => ({ body: { access_token: "tok", expires_in: 3600 } }));
    const p = providerFor(conn, { get: async (n) => (got.push(n), "value") }, { clientId: "partner", credentialName: "partner-secret", credentialKind: "secret" }, { fetch: r.fetch as never });
    assert.deepEqual(got, []);
    await p.acquire("contoso.example.com", "https://graph.microsoft.com");
    assert.deepEqual(got, ["acme-console"]);
    assert.equal(new URLSearchParams(r.seen[0]?.body).get("client_id"), conn.appClientId);
    assert.throws(() => splitPem("nothing"), ConnectionError);
  });

  it("reads Key Vault with GET only, and treats a missing secret as absent", async () => {
    const r = recorder((url) => (url.includes("missing") ? { status: 404 } : { body: { value: "abc" } }));
    const kv = keyVaultSecrets({ vaultUrl: "https://example.vault.azure.net", token: async () => "t", fetch: r.fetch });
    assert.equal(await kv.get("present"), "abc");
    assert.equal(await kv.get("missing"), undefined);
    assert.ok(r.seen.every((s) => s.method === "GET"));
    assert.throws(() => keyVaultSecrets({ vaultUrl: "https://evil.example.com", token: async () => "" }), ConnectionError);
  });

  it("checks each connector, keeps the states, and tells others only when something changed", async () => {
    const store = new OrgStore(new MemoryBackend(), ctx());
    const events: string[] = [];
    const bus = new EventBus(() => undefined);
    bus.on("connection.changed", (e) => void events.push(e.name));
    const probes = [
      { manifest: GRAPH, read: async () => ({}) },
      { manifest: DATAVERSE, read: async () => Promise.reject(errorFor(DATAVERSE, 401, JSON.stringify({ error: { message: "AADSTS65001" } }))) },
      { manifest: AZURE, read: async () => Promise.reject(errorFor(AZURE, 403, "{}")) },
      { manifest: BUSINESS_CENTRAL, off: true, read: async () => ({}) }
    ];
    const states = await checkConnection(store, ctx(), "acme", probes, bus);
    assert.deepEqual(states.map((s) => s.state), ["connected", "needs-consent", "missing-permission", "off"]);
    assert.match(states[2]?.fix ?? "", /Reader on the subscription/);
    await checkConnection(store, ctx(), "acme", probes, bus);
    assert.equal(events.length, 1);
  });

  it("refuses add-on connectors for a client without the add-on, and counts reads", () => {
    const hub = new ConnectorHub(ctx(), { clientId: "acme", addOns: [] }, conn, new TokenCache(), { id: "x", acquire: async () => ({ token: "t", expiresAt: Date.now() + 3_600_000 }) });
    assert.throws(() => hub.tokens(BUSINESS_CENTRAL), /Business Central add-on/);
    assert.throws(() => hub.tokens(SHAREPOINT), /SharePoint add-on/);
    assert.ok(hub.tokens(GRAPH));
    hub.onRead("graph");
    hub.onRead("graph");
    assert.deepEqual(hub.reads(), { graph: 2 });
    const unconnected = new ConnectorHub(ctx(), { clientId: "acme", addOns: [] }, undefined, new TokenCache(), { id: "x", acquire: async () => ({ token: "t", expiresAt: 0 }) });
    assert.throws(() => unconnected.tokens(GRAPH), /isn't connected/);
  });
});

// A throwaway self-signed certificate (example.com), only used to compute the x5t#S256 thumbprint.
const SELF_SIGNED = `-----BEGIN CERTIFICATE-----
MIIBgTCCASegAwIBAgIUR0H+hK8H+ent0o/TjQHucn857HYwCgYIKoZIzj0EAwIw
FjEUMBIGA1UEAwwLZXhhbXBsZS5jb20wHhcNMjYxMjE0MTAxODUyWhcNMzYxMjEx
MTAxODUyWjAWMRQwEgYDVQQDDAtleGFtcGxlLmNvbTBZMBMGByqGSM49AgEGCCqG
SM49AwEHA0IABLOQSa1T1Kfqwl7DfNM9EXpp3DMzO8YcWlOnDyhk8R7nOjd+GsJ/
rFPFeacZ9nU2JJC5Ezei1JwfwnDc169zH2ejUzBRMB0GA1UdDgQWBBTnMVLCsPz8
gKa1ZoVAQSvQrUIH5DAfBgNVHSMEGDAWgBTnMVLCsPz8gKa1ZoVAQSvQrUIH5DAP
BgNVHRMBAf8EBTADAQH/MAoGCCqGSM49BAMCA0gAMEUCIHwUDWBeOYRQJL8YBZrQ
eT9AMS1MuPAtKZ7qUF+EbgR2AiEAqnUuy70Kh6RyrghmbIjGlMv2RiYtlVrXGNTa
y6/qPRM=
-----END CERTIFICATE-----`;
