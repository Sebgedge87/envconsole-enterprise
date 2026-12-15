import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BuiltinTokenProvider, explainSignInError, SIGNIN_APPS, type Protector } from "../src/core/signin.js";
import { AuthError, createProvider } from "../src/core/auth.js";
import { validateConfig } from "../src/core/config.js";
import { readSecure } from "../src/core/secure.js";

const PAC = SIGNIN_APPS.pac!.id;
const idToken = (tid: string, upn: string) => `x.${Buffer.from(JSON.stringify({ tid, preferred_username: upn })).toString("base64url")}.y`;
const noProtect: Protector = { kind: "none", protect: async (s) => s, unprotect: async (s) => s };
const tmpCache = () => join(mkdtempSync(join(tmpdir(), "pcx-signin-")), "signin.json");

/** A fake Microsoft identity platform. */
function fakeLogin(opts: { pendingPolls?: number; refreshError?: Record<string, unknown> } = {}) {
  const calls: { url: string; form: URLSearchParams }[] = [];
  let polls = 0;
  const fetchImpl = async (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => {
    const form = new URLSearchParams(init.body ?? "");
    calls.push({ url, form });
    const json = (body: unknown, status = 200) => ({ ok: status < 300, status, text: async () => JSON.stringify(body) });
    if (url.endsWith("/devicecode")) return json({ device_code: "DEV-CODE", user_code: "ABCD-EFGH", verification_uri: "https://microsoft.com/devicelogin", interval: 1, expires_in: 900 });
    if (form.get("grant_type") === "urn:ietf:params:oauth:grant-type:device_code") {
      if (polls++ < (opts.pendingPolls ?? 1)) return json({ error: "authorization_pending" }, 400);
      return json({ access_token: "AT-signin", refresh_token: "RT-1", expires_in: 3600, id_token: idToken("tenant-guid", "alex@example.com") });
    }
    if (form.get("grant_type") === "authorization_code") return json({ access_token: "AT-browser", refresh_token: "RT-B", expires_in: 3600, id_token: idToken("tenant-guid", "alex@example.com") });
    if (form.get("grant_type") === "refresh_token") {
      if (opts.refreshError) return json(opts.refreshError, 400);
      return json({ access_token: `AT-for-${form.get("scope")}`, refresh_token: "RT-2", expires_in: 3600 });
    }
    return json({ error: "unexpected" }, 400);
  };
  return { fetchImpl, calls };
}

test("sign in with a code, then get tokens for each environment from the one sign-in", async () => {
  const f = fakeLogin();
  const cacheFile = tmpCache();
  const p = new BuiltinTokenProvider(PAC, { fetchImpl: f.fetchImpl, cacheFile, protector: noProtect, sleep: async () => {} });
  const dl = await p.startDeviceLogin();
  assert.equal(dl.code, "ABCD-EFGH");
  assert.equal(dl.url, "https://microsoft.com/devicelogin");
  await dl.done;
  assert.equal(p.account(), "alex@example.com");
  assert.ok(f.calls[0]!.url.startsWith("https://login.microsoftonline.com/organizations/oauth2/v2.0/devicecode"));
  assert.equal(f.calls[0]!.form.get("client_id"), PAC, "the Power Platform CLI app, not Azure PowerShell");

  // A fresh provider (as the next CLI command would be) uses the saved sign-in.
  const again = new BuiltinTokenProvider(PAC, { fetchImpl: f.fetchImpl, cacheFile, protector: noProtect });
  const t = await again.getToken("https://org9b818508.crm4.dynamics.com");
  assert.equal(t.token, "AT-for-https://org9b818508.crm4.dynamics.com/.default offline_access");
  const last = f.calls[f.calls.length - 1]!;
  assert.ok(last.url.includes("/tenant-guid/"), "refreshes against the user's own tenant");
  assert.equal(last.form.get("refresh_token"), "RT-1");
  const admin = await again.getToken("https://service.powerapps.com/");
  assert.match(admin.token, /service\.powerapps\.com\/\.default/);
  assert.equal(JSON.parse(readSecure(cacheFile)).refreshToken, "RT-2", "the newest refresh token is kept");
});

test("browser sign-in uses PKCE and a localhost redirect", async () => {
  const f = fakeLogin();
  let opened = "";
  const p = new BuiltinTokenProvider(PAC, {
    fetchImpl: f.fetchImpl, cacheFile: tmpCache(), protector: noProtect,
    // Play the browser: Microsoft sends the user back to the redirect with a code.
    openBrowser: (url) => {
      opened = url;
      const u = new URL(url);
      const back = new URL(u.searchParams.get("redirect_uri")!);
      back.searchParams.set("code", "AUTH-CODE");
      back.searchParams.set("state", u.searchParams.get("state")!);
      void fetch(back.toString().replace("localhost", "127.0.0.1"));
    }
  });
  await p.login();
  const auth = new URL(opened);
  assert.equal(auth.searchParams.get("code_challenge_method"), "S256");
  assert.match(auth.searchParams.get("redirect_uri")!, /^http:\/\/localhost:\d+$/);
  const exchange = f.calls.find((c) => c.form.get("grant_type") === "authorization_code")!;
  assert.equal(exchange.form.get("code"), "AUTH-CODE");
  assert.ok(exchange.form.get("code_verifier")!.length >= 43);
  assert.equal(p.account(), "alex@example.com");
});

test("a blocked app, consent or an expired sign-in is explained in plain words", async () => {
  assert.match(explainSignInError({ error: "invalid_client", error_codes: [50105], error_description: "AADSTS50105: Your administrator has configured the application ... blocked" }, PAC), /only lets people it has assigned use the Power Platform CLI app.*Settings › Sign-in/);
  assert.match(explainSignInError({ error_description: "AADSTS65001: The user or administrator has not consented" }, PAC), /hasn't been approved/);
  const f = fakeLogin({ refreshError: { error: "invalid_grant", error_description: "AADSTS700082: The refresh token has expired" } });
  const cacheFile = tmpCache();
  const p = new BuiltinTokenProvider(PAC, { fetchImpl: f.fetchImpl, cacheFile, protector: noProtect, sleep: async () => {} });
  await (await p.startDeviceLogin()).done;
  await assert.rejects(p.getToken("https://org.crm4.dynamics.com"), (e: Error) => e instanceof AuthError && (e as AuthError).needsLogin && /Sign in again/.test(e.message));
  const none = new BuiltinTokenProvider(PAC, { fetchImpl: f.fetchImpl, cacheFile: tmpCache(), protector: noProtect });
  await assert.rejects(none.getToken("https://org.crm4.dynamics.com"), (e: Error) => (e as AuthError).needsLogin === true);
});

test("signing out forgets the sign-in; a different app needs a new sign-in", async () => {
  const f = fakeLogin();
  const cacheFile = tmpCache();
  const p = new BuiltinTokenProvider(PAC, { fetchImpl: f.fetchImpl, cacheFile, protector: noProtect, sleep: async () => {} });
  await (await p.startDeviceLogin()).done;
  const other = new BuiltinTokenProvider(SIGNIN_APPS.dataverse!.id, { fetchImpl: f.fetchImpl, cacheFile, protector: noProtect });
  await assert.rejects(other.getToken("https://org.crm4.dynamics.com"), /Not signed in/);
  await p.logout();
  assert.equal(existsSync(cacheFile), false);
});

test("the saved sign-in is encrypted where Windows data protection is available", async () => {
  const f = fakeLogin();
  const cacheFile = tmpCache();
  const dpapi: Protector = { kind: "dpapi", protect: async (s) => `enc(${s})`, unprotect: async (s) => s.replace(/^enc\((.*)\)$/, "$1") };
  const p = new BuiltinTokenProvider(PAC, { fetchImpl: f.fetchImpl, cacheFile, protector: dpapi, sleep: async () => {} });
  await (await p.startDeviceLogin()).done;
  const saved = JSON.parse(readSecure(cacheFile));
  assert.equal(saved.protectedWith, "dpapi");
  assert.equal(saved.refreshToken, "enc(RT-1)");
  const again = new BuiltinTokenProvider(PAC, { fetchImpl: f.fetchImpl, cacheFile, protector: dpapi });
  await again.getToken("https://org.crm4.dynamics.com");
  assert.equal(f.calls[f.calls.length - 1]!.form.get("refresh_token"), "RT-1");
});

test("config accepts the built-in sign-in and an app ID", () => {
  assert.deepEqual(validateConfig({ auth: { provider: "builtin" }, environments: [] }).auth, { provider: "builtin" });
  assert.deepEqual(validateConfig({ auth: { provider: "builtin", clientId: "51f81489-12ee-4a9e-aaae-a2591f45987d" }, environments: [] }).auth, { provider: "builtin", clientId: "51f81489-12ee-4a9e-aaae-a2591f45987d" });
  assert.throws(() => validateConfig({ auth: { provider: "builtin", clientId: "nope" }, environments: [] }), /client\) ID/);
  assert.equal(createProvider("builtin").name, "builtin");
});

test("the dashboard can start a browser sign-in itself, and the finished page closes its window", async () => {
  const f = fakeLogin();
  const p = new BuiltinTokenProvider(PAC, { fetchImpl: f.fetchImpl, cacheFile: tmpCache(), protector: noProtect, openBrowser: () => assert.fail("the dashboard opens the window, not the computer") });
  const { url, done } = await p.startBrowserLogin();
  const u = new URL(url);
  assert.equal(u.searchParams.get("code_challenge_method"), "S256");
  const back = new URL(u.searchParams.get("redirect_uri")!);
  back.searchParams.set("code", "AUTH-CODE");
  back.searchParams.set("state", u.searchParams.get("state")!);
  const page = await (await fetch(back.toString().replace("localhost", "127.0.0.1"))).text();
  assert.match(page, /Signed in/);
  assert.match(page, /window\.close\(\)/);
  assert.match(page, /history\.replaceState/, "the code is taken out of the address bar");
  await done;
  assert.equal(p.account(), "alex@example.com");
});

test("many environments asking at once decrypt the saved sign-in once, and keep the account name", async () => {
  const f = fakeLogin();
  const cacheFile = tmpCache();
  let unprotects = 0;
  let protects = 0;
  const slow: Protector = {
    kind: "dpapi",
    protect: async (s) => { protects++; return `enc(${s})`; },
    unprotect: async (s) => { unprotects++; await new Promise((r) => setTimeout(r, 50)); return s.replace(/^enc\((.*)\)$/, "$1"); }
  };
  const first = new BuiltinTokenProvider(PAC, { fetchImpl: f.fetchImpl, cacheFile, protector: slow, sleep: async () => {} });
  await (await first.startDeviceLogin()).done;
  protects = 0;
  // A new dashboard start: seven environments ask for tokens together.
  const p = new BuiltinTokenProvider(PAC, { fetchImpl: f.fetchImpl, cacheFile, protector: slow });
  const urls = [1, 2, 3, 4, 5, 6, 7].map((n) => `https://org${n}.crm11.dynamics.com`);
  const tokens = await Promise.all(urls.map((u) => p.getToken(u)));
  assert.equal(tokens.length, 7, "none of them is told it isn't signed in");
  assert.equal(unprotects, 1, "the saved sign-in is decrypted once");
  assert.ok(protects <= 2, `the new sign-in is encrypted once it changes, not once per environment (${protects})`);
  assert.equal(p.account(), "alex@example.com", "a refresh doesn't lose who you are");
});

test("a copy that looked before you signed in picks the sign-in up afterwards (a new client's first sign-in)", async () => {
  const f = fakeLogin();
  const cacheFile = tmpCache();
  const reader = new BuiltinTokenProvider(PAC, { fetchImpl: f.fetchImpl, cacheFile, protector: noProtect });
  await assert.rejects(reader.getToken("https://org.crm11.dynamics.com"), /Not signed in/);
  const signer = new BuiltinTokenProvider(PAC, { fetchImpl: f.fetchImpl, cacheFile, protector: noProtect, sleep: async () => {} });
  await (await signer.startDeviceLogin()).done;
  const t = await reader.getToken("https://org.crm11.dynamics.com");
  assert.match(t.token, /^AT-for-https:\/\/org\.crm11\.dynamics\.com/);
});

test("a this-run-only sign-in (the dashboard's) never reads or writes the saved sign-in the CLI uses", async () => {
  const f = fakeLogin();
  const cacheFile = tmpCache();
  // The CLI signs in and saves it.
  const cli = new BuiltinTokenProvider(PAC, { fetchImpl: f.fetchImpl, cacheFile, protector: noProtect, sleep: async () => {} });
  await (await cli.startDeviceLogin()).done;
  const savedBefore = readFileSync(cacheFile, "utf8");
  // The dashboard starts signed out, whatever is saved.
  const dash = new BuiltinTokenProvider(PAC, { fetchImpl: f.fetchImpl, cacheFile, protector: noProtect, sleep: async () => {}, thisRunOnly: true });
  assert.equal(dash.account(), undefined);
  await assert.rejects(dash.getToken("https://org.crm4.dynamics.com"), AuthError);
  // Its own sign-in works for this run, but isn't saved, and signing out leaves the CLI's sign-in alone.
  await (await dash.startDeviceLogin()).done;
  assert.equal(dash.account(), "alex@example.com");
  assert.ok((await dash.getToken("https://org.crm4.dynamics.com")).token.startsWith("AT-for-"));
  assert.equal(readFileSync(cacheFile, "utf8"), savedBefore, "the saved sign-in is unchanged");
  await dash.logout();
  assert.ok(existsSync(cacheFile));
  assert.equal(dash.account(), undefined);
  assert.equal((createProvider("builtin", PAC, { thisRunOnly: true }) as BuiltinTokenProvider).account(), undefined);
});
