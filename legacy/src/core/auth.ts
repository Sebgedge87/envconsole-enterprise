import { isValidTenant, normaliseResource, type AuthProviderName } from "./config.js";
import { join } from "node:path";
import { BuiltinTokenProvider, type BuiltinOptions } from "./signin.js";
import { dataHome } from "./secure.js";
import { runCapturing, runInteractive, runProcess, type CapturedProcess, type CapturingRunner, type InteractiveRunner, type Runner } from "./proc.js";

/**
 * Sign-in for Dataverse and the other Microsoft APIs: the TokenSource the rest of the code asks for
 * tokens, and the three ways to get them (the built-in sign-in in signin.ts, the Azure CLI, Azure
 * PowerShell), with tokens cached until they're nearly expired.
 */

export interface AccessToken {
  token: string;
  expiresOn: Date;
}

export interface TokenProvider {
  readonly name: AuthProviderName;
  /** Gets a token for a Dataverse environment URL (the resource). */
  getToken(resource: string, tenantId?: string): Promise<AccessToken>;
  /** Signs in interactively in this terminal. */
  login(tenantId?: string, deviceCode?: boolean): Promise<void>;
  /** Signs out of the borrowed session. */
  logout(): Promise<void>;
  /** Starts a browser sign-in and returns its address for the caller to open, and when it finishes. Optional. */
  startBrowserLogin?(tenantId?: string): Promise<{ url: string; done: Promise<void>; cancel?: () => void }>;
  /** Starts a sign-in with a code (no window on this machine). Optional. */
  startDeviceLogin?(tenantId?: string): Promise<DeviceLogin>;
}

/** A sign-in waiting for the user to enter `code` at `url`. */
export interface DeviceLogin {
  code: string;
  url: string;
  /** Resolves when the user has finished signing in; rejects if it fails or times out. */
  done: Promise<void>;
  cancel(): void;
}

const CODE_RE = /enter the code\s+([A-Z0-9-]{6,12})/i;
const URL_RE = /(https:\/\/(?:www\.)?(?:microsoft\.com\/devicelogin|login\.microsoft\.com\/device|aka\.ms\/devicelogin))/i;

/** Runs a device-code sign-in command and resolves once the code appears in its output. */
function deviceLoginFrom(start: (onOutput: (t: string) => void) => CapturedProcess, toolName: string): Promise<DeviceLogin> {
  return new Promise((resolveStart, rejectStart) => {
    let buf = "";
    let started = false;
    const proc = start((t) => {
      // eslint-disable-next-line no-control-regex
      buf += t.replace(/\x1b\[[0-9;]*m/g, "");
      if (started) return;
      const code = CODE_RE.exec(buf)?.[1];
      if (code) {
        started = true;
        resolveStart({
          code,
          url: URL_RE.exec(buf)?.[1] ?? "https://microsoft.com/devicelogin",
          done: proc.done.then((r) => {
            if (r.code !== 0) throw new AuthError(`${toolName} sign-in did not complete`);
          }),
          cancel: () => proc.kill()
        });
      }
    });
    const output = () => buf.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).slice(-8).join("\n") || "(no output)";
    const timer = setTimeout(() => {
      if (!started) {
        proc.kill();
        rejectStart(new DeviceLoginError(`${toolName} did not show a sign-in code within 30 seconds.`, output()));
      }
    }, 30_000);
    void proc.done.then((r) => {
      clearTimeout(timer);
      if (!started) rejectStart(r.notFound ? new AuthError(`${toolName} was not found.`) : new DeviceLoginError(`${toolName} stopped before showing a sign-in code.`, output()));
    });
  });
}

/** A code sign-in that failed to start; `output` is what the tool printed, for diagnosis. */
export class DeviceLoginError extends Error {
  constructor(
    message: string,
    readonly output: string
  ) {
    super(message);
  }
}

/** A sign-in problem. needsLogin is true when signing in again would fix it (the page shows a Sign in button). */
export class AuthError extends Error {
  constructor(message: string, readonly needsLogin = false) {
    super(message);
  }
}

/**
 * Microsoft refusing a token (not allowed for this app, or consent missing), told apart from "not signed in".
 * Checked first: these messages also mention login.microsoftonline.com, "az login" or "Connect-AzAccount".
 * Returns the error to throw, keeping Microsoft's first line, or undefined when it isn't a refusal.
 */
function refusal(tool: string, res: string, msg: string): AuthError | undefined {
  if (/AADSTS65002|preauthori/i.test(msg)) return new AuthError(`AADSTS65002: Microsoft doesn't allow ${tool} to get a token for ${res}. (${firstLine(msg)})`);
  if (/AADSTS65001|consent/i.test(msg)) return new AuthError(`AADSTS65001: an administrator hasn't consented to ${tool} for ${res}. (${firstLine(msg)})`);
  return undefined;
}

function checkTenant(tenantId?: string): void {
  if (tenantId && !isValidTenant(tenantId)) throw new AuthError(`Invalid tenant: ${tenantId}`);
}

/** Last line of output that parses as a JSON object (tools may print warnings first). */
function lastJson(stdout: string): Record<string, unknown> | undefined {
  const lines = stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).reverse();
  for (const l of lines) {
    if (!l.startsWith("{")) continue;
    try {
      return JSON.parse(l) as Record<string, unknown>;
    } catch {
      /* keep looking */
    }
  }
  try {
    return JSON.parse(stdout) as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

// ---------------------------------------------------------------- PowerShell (Az.Accounts)

// Values reach the script through environment variables, never by building script text.
const PS_GET_TOKEN = `
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Import-Module Az.Accounts -ErrorAction Stop
# Use the browser, not the Windows sign-in prompt (WAM), which often fails to show when started from another program.
try { Update-AzConfig -EnableLoginByWam $false -Scope Process -WarningAction SilentlyContinue | Out-Null } catch { }
$p = @{ ResourceUrl = $env:PCX_RESOURCE }
if ($env:PCX_TENANT) { $p.TenantId = $env:PCX_TENANT }
$t = Get-AzAccessToken @p -WarningAction SilentlyContinue
$tok = $t.Token
if ($tok -is [System.Security.SecureString]) { $tok = [System.Net.NetworkCredential]::new('', $tok).Password }
[pscustomobject]@{ token = $tok; expiresOn = $t.ExpiresOn.UtcDateTime.ToString('o') } | ConvertTo-Json -Compress
`;

const PS_LOGOUT = `
$ErrorActionPreference = 'SilentlyContinue'
Import-Module Az.Accounts
Disconnect-AzAccount | Out-Null
Clear-AzContext -Force | Out-Null
`;

const PS_LOGIN = `
$ErrorActionPreference = 'Stop'
Import-Module Az.Accounts -ErrorAction Stop
# Use the browser, not the Windows sign-in prompt (WAM), which often fails to show when started from another program.
try { Update-AzConfig -EnableLoginByWam $false -Scope Process -WarningAction SilentlyContinue | Out-Null } catch { }
$p = @{}
if ($env:PCX_TENANT) { $p.TenantId = $env:PCX_TENANT }
if ($env:PCX_DEVICE -eq '1') { $p.UseDeviceAuthentication = $true }
# pcx does not use Azure subscriptions: skip the subscription picker and the per-tenant warnings.
try { Update-AzConfig -LoginExperienceV2 Off -Scope Process -WarningAction SilentlyContinue | Out-Null } catch { }
# Device code needs its instructions shown; otherwise hide the module's banners and announcements.
# The sign-in code arrives as a warning or host message: pass every message on as plain text, straight away.
if ($p.UseDeviceAuthentication) {
  try { $PSStyle.OutputRendering = 'PlainText' } catch { }
  Connect-AzAccount @p *>&1 | ForEach-Object {
    if ($_ -is [System.Management.Automation.WarningRecord] -or $_ -is [System.Management.Automation.InformationRecord] -or $_ -is [System.Management.Automation.ErrorRecord] -or $_ -is [string]) {
      [Console]::Out.WriteLine([string]$_); [Console]::Out.Flush()
    }
  }
}
else { Connect-AzAccount @p -WarningAction SilentlyContinue *> $null }
$c = Get-AzContext
Write-Host ("Signed in as " + $c.Account.Id + " (tenant " + $c.Tenant.Id + ")")
`;

function encodePs(script: string): string {
  return Buffer.from(script, "utf16le").toString("base64");
}

/** Gets tokens from Azure PowerShell (Get-AzAccessToken). One of the three ways to sign in, with the built-in sign-in and the Azure CLI. */
export class PowerShellTokenProvider implements TokenProvider {
  readonly name = "azps" as const;
  constructor(
    private readonly run: Runner = runProcess,
    private readonly interactive: InteractiveRunner = runInteractive,
    private readonly shells: string[] = process.platform === "win32" ? ["pwsh", "powershell"] : ["pwsh"],
    private readonly capture: CapturingRunner = runCapturing
  ) {}

  startDeviceLogin(tenantId?: string): Promise<DeviceLogin> {
    checkTenant(tenantId);
    const env = { ...process.env, PCX_TENANT: tenantId ?? "", PCX_DEVICE: "1" };
    return deviceLoginFrom((onOut) => this.capture(this.shells[0]!, ["-NoProfile", "-OutputFormat", "Text", "-EncodedCommand", encodePs(PS_LOGIN)], onOut, { env }), "PowerShell");
  }

  async getToken(resource: string, tenantId?: string): Promise<AccessToken> {
    const res = normaliseResource(resource);
    checkTenant(tenantId);
    const env = { ...process.env, PCX_RESOURCE: res, PCX_TENANT: tenantId ?? "" };
    for (const shell of this.shells) {
      const r = await this.run(shell, ["-NoProfile", "-NonInteractive", "-OutputFormat", "Text", "-EncodedCommand", encodePs(PS_GET_TOKEN)], { env });
      if (r.notFound) continue;
      if (r.code !== 0) {
        const msg = r.stderr.trim() || r.stdout.trim();
        const refused = refusal("Azure PowerShell", res, msg);
        if (refused) throw refused;
        if (/Run Connect-AzAccount|Connect-AzAccount to log ?in|No account|not logged in|expired|AADSTS700082|AADSTS50173|AADSTS70043/i.test(msg)) {
          throw new AuthError("Not signed in to Azure PowerShell (or the sign-in expired). Run Connect-AzAccount, or: pcx auth login", true);
        }
        if (/Az\.Accounts/i.test(msg) && /not loaded|could not be found|not found/i.test(msg)) {
          throw new AuthError("The Az.Accounts PowerShell module is missing. Run in PowerShell: Install-Module Az.Accounts -Scope CurrentUser");
        }
        throw new AuthError(`PowerShell could not get a token for ${res}: ${firstLine(msg)}`);
      }
      const j = lastJson(r.stdout);
      if (!j || typeof j.token !== "string" || !j.token) throw new AuthError("PowerShell returned no token");
      const exp = new Date(String(j.expiresOn));
      return { token: j.token, expiresOn: Number.isNaN(exp.getTime()) ? new Date(Date.now() + 30 * 60_000) : exp };
    }
    throw new AuthError("PowerShell 7 (pwsh) was not found. Install it, or set auth.provider to \"azcli\".");
  }

  async logout(): Promise<void> {
    for (const shell of this.shells) {
      const r = await this.run(shell, ["-NoProfile", "-NonInteractive", "-OutputFormat", "Text", "-EncodedCommand", encodePs(PS_LOGOUT)]);
      if (!r.notFound) return;
    }
  }

  async login(tenantId?: string, deviceCode = false): Promise<void> {
    checkTenant(tenantId);
    const env = { ...process.env, PCX_TENANT: tenantId ?? "", PCX_DEVICE: deviceCode ? "1" : "0" };
    for (const shell of this.shells) {
      const r = await this.interactive(shell, ["-NoProfile", "-OutputFormat", "Text", "-EncodedCommand", encodePs(PS_LOGIN)], { env });
      if (r.notFound) continue;
      if (r.code !== 0) throw new AuthError("PowerShell sign-in did not complete");
      return;
    }
    throw new AuthError("PowerShell 7 (pwsh) was not found. Install it, or set auth.provider to \"azcli\".");
  }
}

// ---------------------------------------------------------------- Azure CLI

export class AzureCliTokenProvider implements TokenProvider {
  readonly name = "azcli" as const;
  constructor(
    private readonly run: Runner = runProcess,
    private readonly interactive: InteractiveRunner = runInteractive,
    private readonly cmd: string = process.platform === "win32" ? "az.cmd" : "az",
    private readonly capture: CapturingRunner = runCapturing
  ) {}

  startDeviceLogin(tenantId?: string): Promise<DeviceLogin> {
    checkTenant(tenantId);
    const args = ["login", "--allow-no-subscriptions", "--use-device-code"];
    if (tenantId) args.push("--tenant", tenantId);
    return deviceLoginFrom((onOut) => this.capture(this.cmd, args, onOut), "Azure CLI");
  }

  async getToken(resource: string, tenantId?: string): Promise<AccessToken> {
    const res = normaliseResource(resource);
    checkTenant(tenantId);
    const args = ["account", "get-access-token", "--resource", res, "--output", "json"];
    if (tenantId) args.push("--tenant", tenantId);
    const r = await this.run(this.cmd, args);
    if (r.notFound) throw new AuthError("Azure CLI (az) was not found. Install it, or set auth.provider to \"azps\".");
    if (r.code !== 0) {
      const msg = r.stderr.trim();
      const refused = refusal("the Azure CLI", res, msg);
      if (refused) throw refused;
      if (/Please run 'az login'|az login|AADSTS70043|AADSTS700082|refresh token|not logged in/i.test(msg)) {
        throw new AuthError("Not signed in to the Azure CLI (or the sign-in expired). Run az login, or: pcx auth login", true);
      }
      throw new AuthError(`Azure CLI could not get a token for ${res}: ${firstLine(msg)}`);
    }
    const j = lastJson(r.stdout);
    if (!j || typeof j.accessToken !== "string") throw new AuthError("Azure CLI returned no token");
    let exp: Date;
    if (typeof j.expires_on === "number") exp = new Date(j.expires_on * 1000);
    else exp = new Date(String(j.expiresOn ?? ""));
    return { token: j.accessToken, expiresOn: Number.isNaN(exp.getTime()) ? new Date(Date.now() + 30 * 60_000) : exp };
  }

  async logout(): Promise<void> {
    await this.run(this.cmd, ["logout"]);
  }

  async login(tenantId?: string, deviceCode = false): Promise<void> {
    checkTenant(tenantId);
    const args = ["login", "--allow-no-subscriptions"];
    if (tenantId) args.push("--tenant", tenantId);
    if (deviceCode) args.push("--use-device-code");
    const r = await this.interactive(this.cmd, args);
    if (r.notFound) throw new AuthError("Azure CLI (az) was not found.");
    if (r.code !== 0) throw new AuthError("Azure CLI sign-in did not complete");
  }
}

function firstLine(s: string): string {
  return (s.split(/\r?\n/).find((l) => l.trim()) ?? "unknown error").trim().slice(0, 300);
}

// ---------------------------------------------------------------- cache

/** What the Dataverse client needs: a token for its environment. */
export interface TokenSource {
  token(resource: string): Promise<string>;
}

/** Caches tokens per environment until five minutes before expiry; shares in-flight requests. */
export class TokenCache implements TokenSource {
  private readonly cache = new Map<string, AccessToken>();
  private readonly pending = new Map<string, Promise<AccessToken>>();

  constructor(
    private provider: TokenProvider,
    private tenantId?: string,
    private readonly now: () => number = Date.now
  ) {}

  /** Switch sign-in method (e.g. from PowerShell to the built-in sign-in); drops cached tokens. */
  setProvider(provider: TokenProvider): void {
    this.provider = provider;
    this.cache.clear();
  }

  /** Switch tenant (e.g. after the tenant setting changes); drops cached tokens. */
  setTenant(tenantId?: string): void {
    this.tenantId = tenantId;
    this.cache.clear();
  }

  async token(resource: string): Promise<string> {
    const key = normaliseResource(resource);
    const hit = this.cache.get(key);
    if (hit && hit.expiresOn.getTime() - this.now() > 5 * 60_000) return hit.token;
    let p = this.pending.get(key);
    if (!p) {
      p = this.provider.getToken(key, this.tenantId).finally(() => this.pending.delete(key));
      this.pending.set(key, p);
    }
    const t = await p;
    this.cache.set(key, t);
    return t.token;
  }

  clear(): void {
    this.cache.clear();
  }
}

/** Makes the token provider the config asks for: the built-in Microsoft sign-in, the Azure CLI or Azure PowerShell. */
export function createProvider(name: AuthProviderName, clientId?: string, o: { thisRunOnly?: boolean } = {}): TokenProvider {
  if (name === "builtin") return new BuiltinTokenProvider(clientId, { thisRunOnly: o.thisRunOnly });
  return name === "azcli" ? new AzureCliTokenProvider() : new PowerShellTokenProvider();
}

/** What the Business Central and SharePoint sign-in app asks for when you sign in: Business Central, plus a refresh token for the other APIs it's allowed. */
export const APP_SIGNIN_SCOPE = "https://api.businesscentral.dynamics.com/.default offline_access openid profile";
/** Where the Business Central and SharePoint sign-in app's sign-in is saved (encrypted), apart from your normal one. */
export const appSignInFile = () => join(dataHome(), "signin-app.json");

/**
 * The Business Central and SharePoint sign-in app: your organisation's own app registration, signed in to
 * separately from your normal sign-in and used only for those two (see signInWays).
 * @param clientId The app registration's Application (client) ID.
 */
export function appSignInProvider(clientId: string, o: { cacheFile?: string; fetchImpl?: BuiltinOptions["fetchImpl"] } = {}): BuiltinTokenProvider {
  return new BuiltinTokenProvider(clientId, { cacheFile: o.cacheFile ?? appSignInFile(), scope: APP_SIGNIN_SCOPE, ...(o.fetchImpl ? { fetchImpl: o.fetchImpl } : {}) });
}

/**
 * The ways in, in the order to try them: the Business Central and SharePoint sign-in app when it's set up,
 * your own sign-in, then (on your own machine) the Azure CLI and Azure PowerShell.
 * Used for APIs the console's own sign-in app may be refused (Power Automate, Business Central, SharePoint).
 * @param app Tokens from the Business Central and SharePoint sign-in app, when one is set up.
 */
export function signInWays(own: TokenSource, tenantId?: string, app?: TokenSource): { label: string; tokens: TokenSource }[] {
  return [
    ...(app ? [{ label: "the Business Central sign-in app", tokens: app }] : []),
    { label: "your sign-in", tokens: own },
    { label: "Azure CLI", tokens: new TokenCache(new AzureCliTokenProvider(), tenantId) },
    { label: "Azure PowerShell", tokens: new TokenCache(new PowerShellTokenProvider(), tenantId) }
  ];
}
