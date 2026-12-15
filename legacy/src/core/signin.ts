import { trimChar } from "./util.js";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { spawn } from "node:child_process";
import type { AccessToken, DeviceLogin, TokenProvider } from "./auth.js";
import { AuthError } from "./auth.js";
import { dataHome, defaultProtector, readSecure, writeSecure, type Protector } from "./secure.js";

/**
 * Built-in Microsoft sign-in: the console signs people in itself (OAuth 2.0 device code, or the
 * browser with PKCE and a localhost redirect), so it needs neither PowerShell nor the Azure CLI,
 * and doesn't depend on the "Microsoft Azure PowerShell" app, which some organisations block.
 *
 * It signs in through a public client application that Dynamics tenants normally allow:
 * Microsoft's Power Platform CLI app by default, or the Dataverse / XrmToolBox app, or the
 * organisation's own app registration. Tokens are asked for per resource from one refresh token.
 */

export const SIGNIN_APPS: Record<string, { id: string; name: string; browser: boolean }> = {
  pac: { id: "9cee029c-6210-4654-90bb-17e6e9d36617", name: "Power Platform CLI", browser: true },
  dataverse: { id: "51f81489-12ee-4a9e-aaae-a2591f45987d", name: "Dataverse / XrmToolBox", browser: false }
};
/** The app the built-in sign-in uses unless the config names another: Microsoft's Power Platform CLI app, which every tenant allows. */
export const DEFAULT_SIGNIN_APP = SIGNIN_APPS.pac!.id;
/** The name to show for a sign-in app's client ID ("your organisation's app (…)" for one we don't know). */
export const appName = (clientId: string) => Object.values(SIGNIN_APPS).find((a) => a.id === clientId)?.name ?? `your organisation's app (${clientId})`;

const LOGIN = "https://login.microsoftonline.com";
/** Any Dataverse permission works for signing in; the Discovery service one is what every user has. */
const SIGNIN_SCOPE = "https://globaldisco.crm.dynamics.com/user_impersonation offline_access openid profile";

type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>;

interface TokenResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  id_token?: string;
  error?: string;
  error_description?: string;
  error_codes?: number[];
}

interface Saved {
  clientId: string;
  tenant?: string;
  account?: string;
  /** The refresh token, encrypted with Windows DPAPI where available. */
  refreshToken: string;
  protectedWith: "dpapi" | "none";
}

/** Turns an Entra ID error into advice. */
export function explainSignInError(r: TokenResponse, clientId: string): string {
  const desc = (r.error_description ?? r.error ?? "").split("\n")[0]!.replace(/Trace ID.*$/i, "").trim();
  const code = r.error_codes?.[0] ?? Number(/AADSTS(\d+)/.exec(desc)?.[1]);
  const app = appName(clientId);
  if (code === 50105) return `Your organisation only lets people it has assigned use the ${app} app. Choose another sign-in app in Settings › Sign-in, or ask an administrator to assign you to it. (${desc})`;
  if (code === 65001 || code === 65004) return `The ${app} app hasn't been approved (consented) in your organisation. Ask an administrator, or choose another sign-in app in Settings › Sign-in. (${desc})`;
  if (code === 53003) return `Your organisation's Conditional Access policies blocked this sign-in. Try the browser option, or ask your administrator. (${desc})`;
  if (code === 700016) return `The sign-in app ${clientId} doesn't exist in this tenant. Check the app ID in Settings › Sign-in, or the tenant. (${desc})`;
  if (code === 7000218 || code === 700025) return `The ${app} app doesn't allow signing in with a code. Use the browser option instead. (${desc})`;
  if (r.error === "invalid_grant" || r.error === "interaction_required") return "Your sign-in has expired or needs to be done again. Sign in again.";
  return desc || "Sign-in failed";
}

export interface BuiltinOptions {
  /**
   * Keep the sign-in in memory for this run only: the saved sign-in (signin.json) is neither read nor
   * written, so every start needs a fresh sign-in. The dashboard uses this; the CLI doesn't.
   */
  thisRunOnly?: boolean;
  /** What to ask for when signing in (default: Dataverse). The Business Central sign-in app asks for Business Central. */
  scope?: string;
  fetchImpl?: FetchLike;
  cacheFile?: string;
  protector?: Protector;
  openBrowser?: (url: string) => void;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

function openInBrowser(url: string): void {
  const [cmd, args] = process.platform === "win32" ? ["rundll32", ["url.dll,FileProtocolHandler", url]] : process.platform === "darwin" ? ["open", [url]] : ["xdg-open", [url]];
  try {
    spawn(cmd as string, args as string[], { stdio: "ignore", detached: true }).on("error", () => {}).unref();
  } catch {
    /* the URL is also shown to the user */
  }
}

const tenantOf = (idToken?: string): { tid?: string; upn?: string } => {
  try {
    const p = JSON.parse(Buffer.from(idToken!.split(".")[1]!, "base64url").toString("utf8")) as { tid?: string; preferred_username?: string; upn?: string };
    return { tid: p.tid, upn: p.preferred_username ?? p.upn };
  } catch {
    return {};
  }
};

/**
 * The page Microsoft sends the browser back to. On success it closes itself: a window the dashboard
 * opened always can; a tab opened another way usually can't, so it says so and drops the code from the address.
 */
function signedInPage(ok: boolean): string {
  const title = ok ? "Signed in" : "Sign-in didn't finish";
  const text = ok ? "This window closes by itself. If it doesn't, close it and go back to Env Console." : "Close this window, go back to Env Console and try again.";
  return `<!doctype html><meta charset="utf-8"><title>Env Console sign-in</title><body style="font:16px Segoe UI,sans-serif;padding:40px;color:#0A4873"><h1>${title}</h1><p>${text}</p>` +
    `<script>history.replaceState(null,"",location.pathname);${ok ? "setTimeout(function(){window.close()},600);" : ""}</script>`;
}

/** The built-in Microsoft sign-in: signs in through the browser (or a device code), keeps the refresh token (protected) on this machine, and gets tokens for each environment and API from it. */
export class BuiltinTokenProvider implements TokenProvider {
  readonly name = "builtin" as const;
  private readonly fetchImpl: FetchLike;
  private readonly cacheFile: string;
  private readonly protector: Protector;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;
  private refreshToken?: string;
  private tenant?: string;
  private loaded = false;

  constructor(
    readonly clientId: string = DEFAULT_SIGNIN_APP,
    private readonly opts: BuiltinOptions = {}
  ) {
    this.fetchImpl = opts.fetchImpl ?? (globalThis.fetch as unknown as FetchLike);
    this.cacheFile = opts.cacheFile ?? join(dataHome(), "signin.json");
    this.protector = opts.protector ?? defaultProtector();
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.now = opts.now ?? Date.now;
  }

  private endpoint(path: "token" | "devicecode" | "authorize", tenant?: string): string {
    return `${LOGIN}/${encodeURIComponent(tenant || this.tenant || "organizations")}/oauth2/v2.0/${path}`;
  }

  private async post(url: string, form: Record<string, string>): Promise<TokenResponse> {
    // A time limit, so a sign-in service that never answers can't leave the sign-in waiting for ever.
    const res = await this.fetchImpl(url, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" }, body: new URLSearchParams(form).toString(), signal: AbortSignal.timeout(30_000) });
    const text = await res.text();
    try {
      return JSON.parse(text) as TokenResponse;
    } catch {
      return { error: "bad_response", error_description: `Sign-in service returned HTTP ${res.status}` };
    }
  }

  /** Reads the saved sign-in once. Everyone asking at the same time waits for the same read (decrypting it starts a process on Windows). */
  private loading?: Promise<void>;
  private load(): Promise<void> {
    this.loading ??= this.readSaved();
    return this.loading;
  }
  private async readSaved(): Promise<void> {
    if (this.loaded) return;
    this.loaded = true;
    if (this.opts.thisRunOnly || !existsSync(this.cacheFile)) return;
    try {
      const s = JSON.parse(readSecure(this.cacheFile)) as Saved;
      if (s.clientId !== this.clientId) return; // signed in with another app: sign in again
      this.tenant = s.tenant;
      this.upn = s.account;
      this.refreshToken = s.protectedWith === "dpapi" ? await this.protector.unprotect(s.refreshToken) : s.refreshToken;
    } catch {
      /* unreadable cache: sign in again */
    }
  }

  /** What was last written to the cache file, so an unchanged sign-in isn't encrypted and written again. */
  private savedState = "";
  private upn?: string;
  private saving: Promise<void> = Promise.resolve();
  private save(r: TokenResponse): Promise<void> {
    // One save at a time: several environments refreshing together would otherwise each start an encryption process.
    this.saving = this.saving.then(() => this.writeSaved(r), () => this.writeSaved(r));
    return this.saving;
  }
  private async writeSaved(r: TokenResponse): Promise<void> {
    if (r.refresh_token) this.refreshToken = r.refresh_token;
    const who = tenantOf(r.id_token);
    if (who.tid) this.tenant = who.tid;
    // A refresh doesn't say who you are: keep the account from the sign-in.
    if (who.upn) this.upn = who.upn;
    if (!this.refreshToken) return;
    const state = `${this.refreshToken}|${this.tenant ?? ""}|${this.upn ?? ""}`;
    if (state === this.savedState) return;
    if (this.opts.thisRunOnly) return; // kept in memory only (see BuiltinOptions.thisRunOnly), so nothing to encrypt
    let stored = this.refreshToken;
    let protectedWith: Saved["protectedWith"] = "none";
    if (this.protector.kind === "dpapi") {
      try {
        stored = await this.protector.protect(this.refreshToken);
        protectedWith = "dpapi";
      } catch {
        stored = this.refreshToken;
      }
    }
    const saved: Saved = { clientId: this.clientId, tenant: this.tenant, account: this.upn, refreshToken: stored, protectedWith };
    mkdirSync(dirname(this.cacheFile), { recursive: true, mode: 0o700 });
    writeSecure(this.cacheFile, JSON.stringify(saved, null, 2));
    this.savedState = state;
  }

  /** Sign-in with a code shown to the user (works on any machine, no redirect needed). */
  async startDeviceLogin(tenantId?: string): Promise<DeviceLogin> {
    const r = (await this.post(this.endpoint("devicecode", tenantId), { client_id: this.clientId, scope: this.opts.scope ?? SIGNIN_SCOPE })) as TokenResponse & { device_code?: string; user_code?: string; verification_uri?: string; interval?: number; expires_in?: number };
    if (!r.device_code || !r.user_code) throw new AuthError(explainSignInError(r, this.clientId));
    let cancelled = false;
    const deadline = this.now() + (r.expires_in ?? 900) * 1000;
    const done = (async () => {
      let interval = Math.max(r.interval ?? 5, 1) * 1000;
      for (;;) {
        await this.sleep(interval);
        if (cancelled) throw new AuthError("Sign-in was cancelled");
        if (this.now() > deadline) throw new AuthError("The sign-in code expired. Start again.");
        const t = await this.post(this.endpoint("token", tenantId), { grant_type: "urn:ietf:params:oauth:grant-type:device_code", client_id: this.clientId, device_code: r.device_code! });
        if (t.access_token) {
          await this.save(t);
          return;
        }
        if (t.error === "authorization_pending") continue;
        if (t.error === "slow_down") {
          interval += 5000;
          continue;
        }
        throw new AuthError(explainSignInError(t, this.clientId));
      }
    })();
    return { code: r.user_code, url: r.verification_uri ?? "https://microsoft.com/devicelogin", done, cancel: () => void (cancelled = true) };
  }

  /** Signs in: in the browser (with a localhost redirect), or with a code when asked or when the app can't use the browser. */
  async login(tenantId?: string, deviceCode?: boolean): Promise<void> {
    if (deviceCode || Object.values(SIGNIN_APPS).find((a) => a.id === this.clientId)?.browser === false) {
      const d = await this.startDeviceLogin(tenantId);
      process.stdout.write(`\nTo sign in, open ${d.url} and enter the code ${d.code}\n\n`);
      return d.done;
    }
    const b = await this.startBrowserLogin(tenantId, (url) => {
      process.stdout.write(`\nA browser window opens for you to sign in. If it doesn't, open:\n${url}\n\n`);
      (this.opts.openBrowser ?? openInBrowser)(url);
    });
    return b.done;
  }

  /**
   * Starts a browser sign-in and returns the Microsoft sign-in address straight away, for the caller to
   * open (the dashboard opens it in a window of its own, which can then close itself), and `done`,
   * which settles once the user has signed in. `open` is called with the address if given.
   */
  startBrowserLogin(tenantId?: string, open?: (url: string) => void): Promise<{ url: string; done: Promise<void>; cancel: () => void }> {
    const verifier = randomBytes(32).toString("base64url");
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    const state = randomBytes(16).toString("base64url");
    return new Promise((started, failedToStart) => {
      let redirect = "";
      let cancel = () => {};
      const got = new Promise<string>((resolve, reject) => {
        const server = createServer((req, res) => {
          const u = new URL(req.url ?? "/", "http://localhost");
          if (u.pathname !== "/") return void res.writeHead(404).end();
          const err = u.searchParams.get("error_description") ?? u.searchParams.get("error");
          const ok = !err && u.searchParams.get("state") === state && u.searchParams.get("code");
          res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
          res.end(signedInPage(!!ok));
          clearTimeout(timer);
          server.close();
          if (ok) resolve(u.searchParams.get("code")!);
          else reject(new AuthError(err ? explainSignInError({ error_description: err }, this.clientId) : "Sign-in didn't finish"));
        });
        const timer = setTimeout(() => {
          server.close();
          reject(new AuthError("Sign-in timed out after 5 minutes. Try again, or sign in with a code."));
        }, 5 * 60_000);
        // Closing the sign-in window in the console stops waiting, so another sign-in can start straight away.
        cancel = () => {
          clearTimeout(timer);
          server.close();
          reject(new AuthError("Sign-in was cancelled."));
        };
        server.on("error", failedToStart);
        server.listen(0, "127.0.0.1", () => {
          redirect = `http://localhost:${(server.address() as { port: number }).port}`;
          const auth = new URL(this.endpoint("authorize", tenantId));
          auth.search = new URLSearchParams({ client_id: this.clientId, response_type: "code", redirect_uri: redirect, scope: this.opts.scope ?? SIGNIN_SCOPE, state, code_challenge: challenge, code_challenge_method: "S256", prompt: "select_account" }).toString();
          const url = auth.toString();
          open?.(url);
          started({ url, done, cancel });
        });
      });
      const done = got.then(async (code) => {
        const t = await this.post(this.endpoint("token", tenantId), { grant_type: "authorization_code", client_id: this.clientId, code, redirect_uri: redirect, code_verifier: verifier, scope: this.opts.scope ?? SIGNIN_SCOPE });
        if (!t.access_token) throw new AuthError(explainSignInError(t, this.clientId));
        await this.save(t);
      });
      // Nobody may be waiting yet; the caller picks the result up from `done`.
      done.catch(() => undefined);
    });
  }

  async getToken(resource: string, tenantId?: string): Promise<AccessToken> {
    await this.load();
    if (!this.refreshToken) {
      // Signed in since this was last read (by the dashboard, or pcx auth login in another window): read it again.
      this.loaded = false;
      this.loading = undefined;
      await this.load();
    }
    if (!this.refreshToken) throw new AuthError("Not signed in. Sign in first.", true);
    const scope = `${trimChar(resource, "/")}/.default offline_access`;
    const t = await this.post(this.endpoint("token", tenantId), { grant_type: "refresh_token", client_id: this.clientId, refresh_token: this.refreshToken, scope });
    if (!t.access_token) {
      const needsLogin = t.error === "invalid_grant" || t.error === "interaction_required";
      throw new AuthError(explainSignInError(t, this.clientId), needsLogin);
    }
    await this.save(t);
    return { token: t.access_token, expiresOn: new Date(this.now() + (t.expires_in ?? 3600) * 1000) };
  }

  async logout(): Promise<void> {
    this.refreshToken = undefined;
    this.tenant = undefined;
    this.upn = undefined;
    this.savedState = "";
    // Signing out of a this-run-only sign-in leaves the CLI's saved sign-in alone.
    if (!this.opts.thisRunOnly) rmSync(this.cacheFile, { force: true });
  }

  /** Who is signed in, from the saved sign-in (no network); for a this-run-only sign-in, from memory. */
  account(): string | undefined {
    if (this.opts.thisRunOnly) return this.refreshToken ? this.upn : undefined;
    try {
      return (JSON.parse(readSecure(this.cacheFile)) as Saved).account;
    } catch {
      return undefined;
    }
  }
}

/** Kept here too for code that imported it from the sign-in module. */
export { defaultProtector, type Protector } from "./secure.js";
