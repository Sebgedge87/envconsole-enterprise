import { inflateRawSync } from "node:zlib";
import type { DataverseClient } from "./dataverse.js";
import type { EnvConfig } from "./config.js";
import type { EnvVar } from "./configdata.js";
import type { GraphRead } from "./graphread.js";
import type { AreaId, Evidence, Finding } from "./health.js";
import { MS_CODE, MS_PREFIX } from "./firstparty.js";
import { mapLimit } from "./util.js";
import { listUnmanagedLayers, type PermittedLayer } from "./unmanagedlayers.js";

/**
 * More health checks: plugin code and registrations, integrations (service endpoints, webhooks,
 * custom APIs, app registrations), secrets kept in the wrong place, email, security settings,
 * forms, wide tables and housekeeping. Like every check, they only read.
 */

/** What these checks need from the health check's shared reads. */
export interface MoreLoader {
  client: DataverseClient;
  env: EnvConfig;
  now: Date;
  days: number;
  graph?: GraphRead;
  permittedLayers?: PermittedLayer[];
  users(): Promise<{ systemuserid: string; fullname?: string; domainname?: string; applicationid?: string | null; accessmode?: number; systemuserroles_association?: { name: string; _roletemplateid_value?: string | null }[] }[]>;
  envVars(): Promise<EnvVar[]>;
  customTables(): Promise<string[]>;
  isMicrosoftSolution(id?: string | null): Promise<boolean>;
  /** A read shared between checks, made once. */
  shared<T>(key: string, fn: () => Promise<T>): Promise<T>;
}

export interface MoreCheck {
  name: string;
  area: AreaId;
  what: string;
  returns: string;
  rating: string;
  run: (d: MoreLoader) => Promise<Finding | Finding[]>;
}

const n = (x: number) => x.toLocaleString("en-GB");
const plural = (k: number, word: string, many = `${word}s`) => `${n(k)} ${k === 1 ? word : many}`;
const v = (k: number, one: string, many: string) => (k === 1 ? one : many);
const isMsName = (s: string) => MS_PREFIX.test(s) || MS_CODE.test(s);

// ------------------------------------------------------------------ secrets, URLs and plugin files

/** Text that looks like a secret: connection strings with keys, SAS signatures, client secrets, private keys, passwords. */
export const SECRET_PATTERNS: { name: string; re: RegExp }[] = [
  { name: "storage or Service Bus key", re: /(AccountKey|SharedAccessKey)\s*=\s*[A-Za-z0-9+/]{20,}/i },
  { name: "SAS signature", re: /[?&]sig=[A-Za-z0-9%+/]{20,}/i },
  { name: "client secret", re: /(client_?secret|ClientSecret)["'\s]*[:=]\s*["']?[A-Za-z0-9~._\-]{16,}/i },
  { name: "connection string with a password", re: /(Password|Pwd)\s*=\s*[^;"'\s]{4,}/i },
  { name: "private key", re: /-----BEGIN (RSA |EC |ENCRYPTED )?PRIVATE KEY-----/ },
  { name: "function key", re: /([?&]code=|x-functions-key["'\s:]+)[A-Za-z0-9_\-]{30,}={0,2}/i },
  { name: "API key", re: /(api[_-]?key|subscription-key|Ocp-Apim-Subscription-Key)["'\s]*[:=]\s*["']?[A-Za-z0-9]{24,}/i }
];
/** The kinds of secret that appear in some text (keys, SAS signatures, client secrets, passwords, private keys), by name. Never returns the secret itself. */
export function secretsIn(text: string): string[] {
  return SECRET_PATTERNS.filter((p) => p.re.test(text)).map((p) => p.name);
}

/** Hosts that appear in framework metadata, signing certificates and XML namespaces: not endpoints. */
const BENIGN_HOST = /(^|\.)(w3\.org|schemas\.microsoft\.com|schemas\.xmlsoap\.org|schemas\.datacontract\.org|schemas\.openxmlformats\.org|purl\.org|tempuri\.org|microsoft\.com|aka\.ms|digicert\.com|symcb\.com|symcd\.com|verisign\.com|globalsign\.com|sectigo\.com|comodoca\.com|usertrust\.com|thawte\.com|entrust\.net|json-schema\.org|newtonsoft\.com|newtonking\.com|nuget\.org|github\.com|localhost|example\.com|example\.org|xmlns\.com|ietf\.org|oasis-open\.org|openid\.net)$/i;
/** The web hosts some text calls (from http and https addresses), leaving out standard Microsoft, XML and certificate addresses. */
export function endpointsIn(text: string): string[] {
  const hosts = new Set<string>();
  for (const m of text.matchAll(/https?:\/\/([A-Za-z0-9.-]+\.[A-Za-z]{2,})(:\d+)?/g)) {
    const h = m[1]!.toLowerCase();
    if (!BENIGN_HOST.test(h)) hosts.add(h);
  }
  return [...hosts].sort((a, b) => a.localeCompare(b));
}

/** Readable strings in a compiled file: ASCII (names, metadata) and UTF-16 (the string literals in .NET code). */
export function binaryStrings(buf: Buffer, min = 5): string {
  const out: string[] = [];
  let cur = "";
  for (let i = 0; i < buf.length; i++) {
    const c = buf[i]!;
    if (c >= 32 && c < 127) cur += String.fromCharCode(c);
    else { if (cur.length >= min) out.push(cur); cur = ""; }
  }
  if (cur.length >= min) out.push(cur);
  cur = "";
  for (let i = 0; i + 1 < buf.length; i += 2) {
    const c = buf[i]!, hi = buf[i + 1]!;
    if (hi === 0 && c >= 32 && c < 127) cur += String.fromCharCode(c);
    else { if (cur.length >= min) out.push(cur); cur = ""; }
    // Strings can start on odd bytes too; a second pass handles that.
  }
  if (cur.length >= min) out.push(cur);
  cur = "";
  for (let i = 1; i + 1 < buf.length; i += 2) {
    const c = buf[i]!, hi = buf[i + 1]!;
    if (hi === 0 && c >= 32 && c < 127) cur += String.fromCharCode(c);
    else { if (cur.length >= min) out.push(cur); cur = ""; }
  }
  if (cur.length >= min) out.push(cur);
  return out.join("\n");
}

/** The most one file in a zip may unpack to, and all of them together (a zip bomb stops here). */
export const ZIP_LIMITS = { file: 50_000_000, total: 200_000_000 };

/** The files in a zip (a NuGet plugin package, or an Excel workbook), read without unpacking to disk. */
export function zipFiles(zip: Buffer, want: (name: string) => boolean): { name: string; data: Buffer }[] {
  let total = 0;
  let eocd = -1;
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 65_557); i--) if (zip.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error("not a zip file");
  const count = zip.readUInt16LE(eocd + 10);
  let p = zip.readUInt32LE(eocd + 16);
  const out: { name: string; data: Buffer }[] = [];
  for (let k = 0; k < count && p + 46 <= zip.length; k++) {
    if (zip.readUInt32LE(p) !== 0x02014b50) break;
    const method = zip.readUInt16LE(p + 10), size = zip.readUInt32LE(p + 20);
    const nameLen = zip.readUInt16LE(p + 28), extraLen = zip.readUInt16LE(p + 30), commentLen = zip.readUInt16LE(p + 32), local = zip.readUInt32LE(p + 42);
    const name = zip.subarray(p + 46, p + 46 + nameLen).toString("utf8");
    p += 46 + nameLen + extraLen + commentLen;
    if (!want(name) || size > 50_000_000) continue;
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    const raw = zip.subarray(start, start + size);
    let data: Buffer;
    try {
      // The size a zip states for itself can't be trusted: the unpacking itself is limited.
      data = method === 8 ? inflateRawSync(raw, { maxOutputLength: ZIP_LIMITS.file }) : Buffer.from(raw);
    } catch (e) {
      if ((e as { code?: string }).code === "ERR_BUFFER_TOO_LARGE" || /maxOutputLength|too large/i.test((e as Error).message)) throw new Error(`${name} in the file unpacks to more than ${ZIP_LIMITS.file / 1_000_000} MB`);
      throw e;
    }
    total += data.length;
    if (total > ZIP_LIMITS.total) throw new Error(`The file unpacks to more than ${ZIP_LIMITS.total / 1_000_000} MB`);
    out.push({ name, data });
  }
  return out;
}

export interface ScannedAssembly {
  name: string;
  version?: string;
  /** "Sandbox" or "None" (full trust). */
  isolation: string;
  /** Where the code is kept: Database, Disk, GAC, or a plugin package. */
  source: string;
  package?: string;
  managed?: boolean;
  framework?: string;
  secrets: string[];
  endpoints: string[];
  /** Libraries it uses that are retired or don't belong in a plugin. */
  oldLibraries: string[];
  /** The code couldn't be read (too large, or not in Dataverse). */
  unread?: string;
}

const OLD_LIBS: [RegExp, string][] = [
  [/Microsoft\.IdentityModel\.Clients\.ActiveDirectory/, "ADAL (retired; use MSAL or a managed identity)"],
  [/Microsoft\.Xrm\.Tooling\.Connector/, "Xrm.Tooling.Connector (a client library, not for plugins)"],
  [/Microsoft\.Crm\.Sdk\.Proxy/, "Microsoft.Crm.Sdk.Proxy (the 2011 SDK)"],
  [/System\.Data\.SqlClient/, "System.Data.SqlClient (direct database connections)"]
];

/** Reads one compiled file for its .NET version, secrets, endpoints and retired libraries. */
export function scanDll(buf: Buffer): Pick<ScannedAssembly, "framework" | "secrets" | "endpoints" | "oldLibraries"> {
  const text = binaryStrings(buf);
  const fw = /\.NET(Framework|Standard|CoreApp),Version=v(\d+\.\d+(?:\.\d+)?)/.exec(text);
  return {
    framework: fw ? `${fw[1] === "Framework" ? ".NET Framework" : fw[1] === "Standard" ? ".NET Standard" : ".NET"} ${fw[2]}` : undefined,
    secrets: secretsIn(text),
    endpoints: endpointsIn(text),
    oldLibraries: OLD_LIBS.filter(([re]) => re.test(text)).map(([, w]) => w)
  };
}
const fwTooOld = (fw?: string) => !!fw && /Framework/.test(fw) && compareVer(fw.replace(/^\D+/, ""), "4.6.2") < 0;
const fwWrongKind = (fw?: string) => !!fw && !/Framework/.test(fw);
function compareVer(a: string, b: string): number {
  const x = a.split(".").map(Number), y = b.split(".").map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0);
  return 0;
}

const SOURCES: Record<number, string> = { 0: "Database", 1: "Disk", 2: "GAC", 3: "Azure web app", 4: "File store" };

/** Your plugin assemblies, with their code read (Microsoft's left out). */
export function scannedAssemblies(d: MoreLoader): Promise<ScannedAssembly[]> {
  return d.shared("assemblies", async () => {
    type Row = { pluginassemblyid: string; name: string; version?: string; isolationmode?: number; sourcetype?: number; ismanaged?: boolean; publickeytoken?: string | null; solutionid?: string | null; _packageid_value?: string | null };
    const sel = "pluginassemblies?$select=pluginassemblyid,name,version,isolationmode,sourcetype,ismanaged,publickeytoken,solutionid,_packageid_value";
    const rows = await d.client.getAll<Row>(`${sel}&$filter=customizationlevel eq 1`).catch(() => d.client.getAll<Row>(sel));
    const ours: Row[] = [];
    for (const r of rows) if (!isMsName(r.name) && (r.publickeytoken ?? "").toLowerCase() !== "31bf3856ad364e35" && !(await d.isMicrosoftSolution(r.solutionid))) ours.push(r);
    const packages = new Map<string, Promise<{ name: string; files: { name: string; data: Buffer }[] }>>();
    const pkg = (id: string) => {
      let p = packages.get(id);
      if (!p) {
        p = d.client.get<{ name?: string; uniquename?: string; content?: string | null }>(`pluginpackages(${id})?$select=name,uniquename,content`).then((x) => ({
          name: x.uniquename || x.name || id,
          files: x.content ? zipFiles(Buffer.from(x.content, "base64"), (f) => /\.dll$/i.test(f) && /^lib\//i.test(f)) : []
        }));
        packages.set(id, p);
      }
      return p;
    };
    return mapLimit(ours.slice(0, 80), 4, async (r) => {
      const base: ScannedAssembly = { name: r.name, version: r.version, isolation: r.isolationmode === 1 ? "None" : "Sandbox", source: r._packageid_value ? "Plugin package" : SOURCES[r.sourcetype ?? 0] ?? "Database", managed: r.ismanaged, secrets: [], endpoints: [], oldLibraries: [] };
      try {
        if (r._packageid_value) {
          const p = await pkg(r._packageid_value);
          base.package = p.name;
          const file = p.files.find((f) => f.name.toLowerCase().endsWith(`/${r.name.toLowerCase()}.dll`)) ?? p.files[0];
          if (!file) return { ...base, unread: "the package has no plugin file" };
          return { ...base, ...scanDll(file.data) };
        }
        if (r.sourcetype && r.sourcetype !== 0) return { ...base, unread: `kept on ${SOURCES[r.sourcetype] ?? "the server"}, not in Dataverse` };
        const x = await d.client.get<{ content?: string | null }>(`pluginassemblies(${r.pluginassemblyid})?$select=content`);
        if (!x.content) return { ...base, unread: "no code stored" };
        return { ...base, ...scanDll(Buffer.from(x.content, "base64")) };
      } catch (e) {
        return { ...base, unread: (e as Error).message.slice(0, 120) };
      }
    });
  });
}

// ------------------------------------------------------------------ plugin step registrations

export interface DetailedStep {
  id: string;
  name: string;
  message: string;
  table: string;
  stage: number;
  /** 0 synchronous, 1 asynchronous. */
  mode: number;
  on: boolean;
  handler: string;
  asyncAutoDelete?: boolean;
  config?: string;
  hasSecure: boolean;
  runAs?: { name: string; disabled: boolean };
}

/** Your plug-in steps with everything the step checks need (run-as user, async clean-up, configuration, secure configuration), read once per health check run. */
export function detailedSteps(d: MoreLoader): Promise<DetailedStep[]> {
  return d.shared("steps-detailed", async () => {
    type Row = {
      sdkmessageprocessingstepid: string; name: string; mode: number; stage: number; statecode: number; asyncautodelete?: boolean; configuration?: string | null; solutionid?: string | null;
      _sdkmessageprocessingstepsecureconfigid_value?: string | null; _eventhandler_value?: string | null;
      sdkmessageid?: { name?: string } | null; sdkmessagefilterid?: { primaryobjecttypecode?: string } | null; plugintypeid?: { typename?: string } | null;
      impersonatinguserid?: { fullname?: string; isdisabled?: boolean } | null;
    };
    const rows = await d.client.getAll<Row>(
      "sdkmessageprocessingsteps?$select=sdkmessageprocessingstepid,name,mode,stage,statecode,asyncautodelete,configuration,solutionid,_sdkmessageprocessingstepsecureconfigid_value,_eventhandler_value" +
        "&$expand=sdkmessageid($select=name),sdkmessagefilterid($select=primaryobjecttypecode),plugintypeid($select=typename),impersonatinguserid($select=fullname,isdisabled)" +
        "&$filter=customizationlevel eq 1 and ishidden/Value eq false"
    );
    const out: DetailedStep[] = [];
    for (const r of rows) {
      const handler = r.plugintypeid?.typename ?? "";
      if (MS_CODE.test(handler) || (await d.isMicrosoftSolution(r.solutionid))) continue;
      out.push({
        id: r.sdkmessageprocessingstepid, name: r.name, message: r.sdkmessageid?.name ?? "", table: r.sdkmessagefilterid?.primaryobjecttypecode ?? "none",
        stage: r.stage, mode: r.mode, on: r.statecode === 0, handler: handler || r._eventhandler_value || "", asyncAutoDelete: r.asyncautodelete, config: r.configuration ?? undefined,
        hasSecure: !!r._sdkmessageprocessingstepsecureconfigid_value,
        runAs: r.impersonatinguserid ? { name: r.impersonatinguserid.fullname ?? "", disabled: !!r.impersonatinguserid.isdisabled } : undefined
      });
    }
    return out;
  });
}

const BUSY_TABLES = new Set(["email", "activitypointer", "activityparty", "annotation", "task", "phonecall", "appointment", "post", "postfollow", "connection", "principalobjectaccess"]);
const STAGES: Record<number, string> = { 10: "pre-validation", 20: "pre-operation", 40: "post-operation", 45: "post-operation" };

// ------------------------------------------------------------------ the checks

const AUTH_TYPES: Record<number, string> = { 1: "ACS (retired)", 2: "SAS key", 3: "SAS token", 4: "Webhook key", 5: "HTTP header", 6: "Key in the URL (query string)", 7: "Connection string", 8: "Access key", 9: "Managed identity" };
const CONTRACTS: Record<number, string> = { 1: "Service Bus relay (one-way)", 2: "Service Bus queue", 3: "Service Bus relay (REST)", 4: "Service Bus relay (two-way)", 5: "Service Bus topic", 6: "Service Bus queue", 7: "Event Hub", 8: "Webhook", 9: "Event Grid", 10: "Data lake" };

/** The health checks for plugins and integrations, secrets, email, security settings, forms, wide tables and housekeeping. Each says what it reads, returns and how it's rated; health.ts adds them to its list. */
export const MORE_CHECKS: MoreCheck[] = [
  {
    name: "Send email on behalf of others",
    area: "security",
    what: "People who let any other user send email on their behalf (Personal Options › Email › Allow other users to send email on your behalf).",
    returns: "Each person with the setting on.",
    rating: "Amber: anyone. For information: nobody.",
    run: async (d) => {
      const rows = await d.client.getAll<{ systemuserid: string; issendasallowed?: boolean }>("usersettingscollection?$select=systemuserid,issendasallowed&$filter=issendasallowed eq true", 20_000);
      const users = new Map((await d.users()).filter((u) => !u.applicationid).map((u) => [u.systemuserid.toLowerCase(), u]));
      const on = rows.map((r) => users.get(r.systemuserid.toLowerCase())).filter((u): u is NonNullable<typeof u> => !!u);
      return {
        id: "send-on-behalf", area: "security", title: "Send email on behalf of others",
        rag: on.length ? "amber" : "green",
        summary: on.length ? `${plural(on.length, "person", "people")} ${v(on.length, "lets", "let")} any other user send email from their address.` : "Nobody lets other users send email on their behalf.",
        criteria: "Amber: anyone has Allow other users to send email on your behalf switched on.",
        recommendation: "Switch it off for everyone who doesn't need it (Personal Options › Email, or the User settings page here). For shared addresses, use a queue mailbox instead, so email is sent from the queue, not by one person for another.",
        effort: "S", quickWin: true,
        evidence: on.map((u) => ({ label: u.fullname ?? u.domainname ?? u.systemuserid, detail: u.domainname, person: true }))
      };
    }
  },
  {
    name: "Plugin code: secrets and hard-coded endpoints",
    area: "integration",
    what: "The compiled code of your plugin assemblies and plugin packages, read for connection strings, keys, client secrets, passwords and fixed web addresses. The code is read, never run.",
    returns: "Each assembly with what kind of secret it holds, and the web addresses it calls.",
    rating: "Red: any secret in the code. Amber: a fixed Dynamics 365 address, or other fixed endpoints.",
    run: async (d) => {
      const a = await scannedAssemblies(d);
      const withSecrets = a.filter((x) => x.secrets.length);
      const withEndpoints = a.filter((x) => x.endpoints.length);
      const dyn = withEndpoints.filter((x) => x.endpoints.some((h) => /\.dynamics\.com$/.test(h)));
      const unread = a.filter((x) => x.unread);
      return [
        {
          id: "plugin-secrets", area: "integration", title: "Secrets in plugin code",
          rag: withSecrets.length ? "red" : a.length ? "green" : "info",
          summary: !a.length ? "There are no custom plugin assemblies." : withSecrets.length ? `${plural(withSecrets.length, "plugin assembly", "plugin assemblies")} ${v(withSecrets.length, "has", "have")} what looks like a secret written into the code. Anyone who can export the solution can read it.` : `No secrets found in the code of ${plural(a.length - unread.length, "plugin assembly", "plugin assemblies")}.`,
          criteria: "Red: text in the code that looks like a key, SAS signature, client secret, password or private key.",
          recommendation: "Move the secret to the step's secure configuration, an environment variable of type Secret (Azure Key Vault), or better, use a managed identity so there's no secret at all. Then change (rotate) the secret, as it has been exposed.",
          effort: "M",
          evidence: [...withSecrets.map((x) => ({ label: x.name, detail: x.secrets.join(", "), group: x.package })), ...unread.map((x) => ({ label: x.name, detail: `not read: ${x.unread}` }))]
        },
        {
          id: "plugin-endpoints", area: "integration", title: "Fixed web addresses in plugin code",
          rag: dyn.length || withEndpoints.length ? "amber" : a.length ? "green" : "info",
          summary: withEndpoints.length ? `${plural(withEndpoints.length, "plugin assembly", "plugin assemblies")} ${v(withEndpoints.length, "calls", "call")} fixed addresses${dyn.length ? `, ${n(dyn.length)} of them a Dynamics 365 environment` : ""}. The same code then calls the same place from every environment, test included.` : a.length ? "No fixed web addresses found in plugin code." : "There are no custom plugin assemblies.",
          criteria: "Amber: any fixed address in the code that isn't a standard Microsoft or XML address.",
          recommendation: "Read addresses from an environment variable (or the step's configuration), so test environments call test systems. These addresses also show which Azure and other services the plugins depend on.",
          effort: "S",
          evidence: withEndpoints.map((x) => ({ label: x.name, detail: x.endpoints.slice(0, 8).join(", ") + (x.endpoints.length > 8 ? ` and ${x.endpoints.length - 8} more` : ""), group: x.package }))
        }
      ];
    }
  },
  {
    name: "Plugin assemblies: isolation, framework and deployment",
    area: "integration",
    what: "How each of your plugin assemblies is registered: sandboxed or full trust, where its code is kept, the .NET version it's built for, and retired libraries it uses.",
    returns: "Each assembly with what's wrong with how it's built or registered.",
    rating: "Red: full trust (not sandboxed), not .NET Framework, or code kept on disk or in the GAC. Amber: older than .NET Framework 4.6.2, retired libraries (ADAL), or unmanaged assemblies in a managed environment.",
    run: async (d) => {
      const a = await scannedAssemblies(d);
      const ev: Evidence[] = [];
      let red = false, amber = false;
      for (const x of a) {
        const why: string[] = [];
        if (x.isolation === "None") { why.push("full trust (not sandboxed)"); red = true; }
        if (/Disk|GAC/.test(x.source)) { why.push(`code kept on ${x.source}`); red = true; }
        if (fwWrongKind(x.framework)) { why.push(`built for ${x.framework}; plugins must be .NET Framework 4.6.2 or later`); red = true; }
        if (fwTooOld(x.framework)) { why.push(`built for ${x.framework}; 4.6.2 or later is needed`); amber = true; }
        if (x.oldLibraries.length) { why.push(`uses ${x.oldLibraries.join(", ")}`); amber = true; }
        if (d.env.managed && x.managed === false) { why.push("unmanaged in a managed environment"); amber = true; }
        if (why.length) ev.push({ label: `${x.name}${x.version ? ` ${x.version}` : ""}`, detail: why.join("; "), group: x.package ?? x.source });
      }
      const pk = a.filter((x) => x.package).length;
      return {
        id: "plugin-assemblies", area: "integration", title: "Plugin assemblies",
        rag: red ? "red" : amber ? "amber" : a.length ? "green" : "info",
        summary: !a.length ? "There are no custom plugin assemblies." : ev.length ? `${plural(ev.length, "of your plugin assemblies", "of your plugin assemblies")} ${v(ev.length, "needs", "need")} attention (of ${n(a.length)}; ${n(pk)} deployed as plugin packages).` : `All ${plural(a.length, "plugin assembly", "plugin assemblies")} are sandboxed, kept in Dataverse and built for a supported .NET Framework (${n(pk)} as plugin packages).`,
        criteria: "Red: full trust, not .NET Framework, or code outside Dataverse. Amber: older than .NET Framework 4.6.2, retired libraries, or unmanaged in a managed environment.",
        recommendation: "Register assemblies in the sandbox, built for .NET Framework 4.6.2 or later; move dependent libraries into a plugin package rather than merging them; replace ADAL with MSAL or a managed identity; deploy through a managed solution.",
        effort: "M",
        evidence: ev
      };
    }
  },
  {
    name: "Plugin step configuration",
    area: "integration",
    what: "How each of your plugin steps is set up: who it runs as, whether asynchronous steps clear up their system jobs, synchronous steps on very busy tables, images that take every column, steps registered twice, and steps switched off.",
    returns: "Each step and what's wrong with it, grouped by problem.",
    rating: "Red: runs as a disabled user. Amber: any of the others.",
    run: async (d) => {
      const steps = await detailedSteps(d);
      const ids = new Set(steps.map((s) => s.id.toLowerCase()));
      const images = await d.client.getAll<{ name: string; attributes?: string | null; _sdkmessageprocessingstepid_value?: string }>("sdkmessageprocessingstepimages?$select=name,attributes,_sdkmessageprocessingstepid_value", 20_000).catch(() => []);
      const byId = new Map(steps.map((s) => [s.id.toLowerCase(), s]));
      const ev: Evidence[] = [];
      const add = (group: string, s: DetailedStep, detail: string) => ev.push({ label: s.name, detail, group, ...(s.runAs?.name && detail.includes(s.runAs.name) ? { people: [s.runAs.name] } : {}) });
      for (const s of steps) {
        if (s.runAs?.disabled) add("Runs as a disabled user", s, `runs as ${s.runAs.name}`);
        else if (s.runAs && s.runAs.name && s.runAs.name !== "SYSTEM") add("Runs as a named person", s, `runs as ${s.runAs.name}; use the calling user, or an application user`);
        if (s.on && s.mode === 1 && s.asyncAutoDelete === false) add("Asynchronous, keeps every finished job", s, `${s.message} of ${s.table}: turn on Delete AsyncOperation if StatusCode = Successful`);
        if (s.on && s.mode === 0 && BUSY_TABLES.has(s.table) && /^(Create|Update|Delete)$/.test(s.message)) add("Synchronous on a very busy table", s, `${s.message} of ${s.table}, ${STAGES[s.stage] ?? `stage ${s.stage}`}`);
        if (!s.on) add("Switched off", s, `${s.message} of ${s.table}: remove it if it's no longer needed`);
      }
      for (const im of images) {
        const s = byId.get((im._sdkmessageprocessingstepid_value ?? "").toLowerCase());
        if (s && ids.has(s.id.toLowerCase()) && !(im.attributes ?? "").trim()) add("Image takes every column", s, `image ${im.name}: list only the columns the code reads`);
      }
      const seen = new Map<string, DetailedStep[]>();
      for (const s of steps.filter((x) => x.on)) {
        const k = `${s.handler}|${s.message}|${s.table}|${s.stage}|${s.mode}`.toLowerCase();
        seen.set(k, [...(seen.get(k) ?? []), s]);
      }
      for (const group of seen.values()) if (group.length > 1) for (const s of group) add("Registered more than once", s, `${group.length} identical steps: ${s.message} of ${s.table}, so the code runs ${group.length} times`);
      const red = ev.some((e) => e.group === "Runs as a disabled user");
      const groups = [...new Set(ev.map((e) => e.group))];
      return {
        id: "step-config", area: "integration", title: "Plugin step configuration",
        rag: red ? "red" : ev.length ? "amber" : steps.length ? "green" : "info",
        summary: ev.length ? `${plural(new Set(ev.map((e) => e.label)).size, "plugin step")} with set-up problems: ${groups.map((g) => g!.toLowerCase()).join("; ")}.` : steps.length ? `The ${plural(steps.length, "custom plugin step")} are set up well.` : "There are no custom plugin steps.",
        criteria: "Red: a step runs as a disabled user (it fails). Amber: a named person, asynchronous steps that keep every finished job, synchronous steps on very busy tables, images with every column, duplicate steps, or steps switched off.",
        recommendation: "Fix in the Plugin Registration Tool: run as the calling user, turn on deleting successful asynchronous jobs, move busy-table work to asynchronous, give images only the columns needed, and remove duplicate and unused steps.",
        effort: "S", quickWin: true,
        evidence: ev
      };
    }
  },
  {
    name: "Secrets in plugin step settings",
    area: "security",
    what: "The unsecure configuration of your plugin steps (anyone who can read the step can read it), checked for keys, passwords and connection strings.",
    returns: "Each step whose unsecure configuration holds what looks like a secret.",
    rating: "Red: any.",
    run: async (d) => {
      const steps = await detailedSteps(d);
      const bad = steps.filter((s) => s.config && secretsIn(s.config).length);
      return {
        id: "step-config-secrets", area: "security", title: "Secrets in plugin step settings",
        rag: bad.length ? "red" : "green",
        summary: bad.length ? `${plural(bad.length, "plugin step")} ${v(bad.length, "keeps", "keep")} what looks like a secret in its unsecure configuration, which anyone who can read plugin steps can see, and which travels in solutions.` : `No secrets in the unsecure configuration of ${plural(steps.length, "plugin step")} (${n(steps.filter((s) => s.hasSecure).length)} use secure configuration).`,
        criteria: "Red: unsecure step configuration that looks like a key, password, SAS signature or connection string.",
        recommendation: "Move it to the step's secure configuration (not exported in solutions, readable only by administrators), or to an environment variable of type Secret backed by Azure Key Vault; then rotate the secret.",
        effort: "S", quickWin: true,
        evidence: bad.map((s) => ({ label: s.name, detail: secretsIn(s.config!).join(", ") }))
      };
    }
  },
  {
    name: "Service endpoints and webhooks",
    area: "integration",
    what: "Where Dataverse sends events: Service Bus, Event Hub, Event Grid and webhooks, how each authenticates, and the address.",
    returns: "Each endpoint with its type, how it signs in, and where it points.",
    rating: "Red: retired ACS authentication, or a plain http:// address. Amber: a key passed in the URL. For information otherwise.",
    run: async (d) => {
      const rows = await d.client.getAll<{ name: string; contract?: number; authtype?: number; url?: string | null; namespaceaddress?: string | null; path?: string | null; solutionid?: string | null }>("serviceendpoints?$select=name,contract,authtype,url,namespaceaddress,path,solutionid");
      const ours: typeof rows = [];
      for (const r of rows) if (!isMsName(r.name) && !(await d.isMicrosoftSolution(r.solutionid))) ours.push(r);
      const host = (r: (typeof rows)[number]) => { try { return new URL((r.url || r.namespaceaddress || "").replace(/^sb:/, "https:")).host; } catch { return r.url || r.namespaceaddress || ""; } };
      const ev: Evidence[] = ours.map((r) => {
        const why: string[] = [];
        if (r.authtype === 1) why.push("ACS authentication is retired");
        if (/^http:\/\//i.test(r.url ?? "")) why.push("not encrypted (http://)");
        if (r.authtype === 6) why.push("the key is in the address, so it shows up in logs");
        return { label: r.name, detail: `${CONTRACTS[r.contract ?? 0] ?? "Endpoint"} · ${AUTH_TYPES[r.authtype ?? 0] ?? "unknown sign-in"} · ${host(r)}${r.path ? `/${r.path}` : ""}${why.length ? ` · ${why.join("; ")}` : ""}`, group: CONTRACTS[r.contract ?? 0] ?? "Other" };
      });
      const red = ours.some((r) => r.authtype === 1 || /^http:\/\//i.test(r.url ?? ""));
      const amber = ours.some((r) => r.authtype === 6);
      const keys = ours.filter((r) => r.authtype !== 9).length;
      return {
        id: "service-endpoints", area: "integration", title: "Service endpoints and webhooks",
        rag: red ? "red" : amber ? "amber" : "info",
        summary: ours.length ? `${plural(ours.length, "endpoint")} receive events from Dataverse; ${n(keys)} sign in with a key or token rather than a managed identity.` : "Dataverse doesn't send events to any Service Bus, Event Hub, Event Grid or webhook endpoint.",
        criteria: "Red: ACS authentication (retired) or http://. Amber: a key in the URL. Otherwise for information.",
        recommendation: "Use managed identity where the endpoint supports it, or keep keys short-lived and rotated; send keys in a header, never the address. These endpoints are also the Azure services to review (see Azure, below).",
        effort: "M",
        evidence: ev
      };
    }
  },
  {
    name: "Custom APIs anyone can call",
    area: "security",
    what: "Your custom APIs, and whether calling each needs a privilege.",
    returns: "Each custom API with no privilege required.",
    rating: "Amber: any custom API that isn't private and needs no privilege.",
    run: async (d) => {
      const rows = await d.client.getAll<{ uniquename: string; displayname?: string; executeprivilegename?: string | null; isprivate?: boolean; isfunction?: boolean; solutionid?: string | null }>("customapis?$select=uniquename,displayname,executeprivilegename,isprivate,isfunction,solutionid");
      const ours: typeof rows = [];
      for (const r of rows) if (!isMsName(r.uniquename) && !(await d.isMicrosoftSolution(r.solutionid))) ours.push(r);
      const open = ours.filter((r) => !r.executeprivilegename && !r.isprivate);
      return {
        id: "custom-apis", area: "security", title: "Custom APIs anyone can call",
        rag: open.length ? "amber" : ours.length ? "green" : "info",
        summary: ours.length ? (open.length ? `${plural(open.length, "custom API")} of ${n(ours.length)} can be called by any user, because no privilege is required.` : `All ${plural(ours.length, "custom API")} need a privilege or are private.`) : "There are no custom APIs.",
        criteria: "Amber: a custom API that isn't private and has no Execute Privilege Name.",
        recommendation: "Set Execute Privilege Name on each custom API to a privilege only the right roles hold (for example prvWrite on the table it changes), and check in the code too.",
        effort: "S",
        evidence: open.map((r) => ({ label: r.uniquename, detail: `${r.displayname ?? ""}${r.isfunction ? " (function)" : " (action)"}` }))
      };
    }
  },
  {
    name: "App registration secrets and certificates",
    area: "integration",
    what: "The app registrations behind your application users, read from Microsoft Graph: client secrets and certificates that have expired or expire soon. Needs Application.Read.All.",
    returns: "Each app with its secrets and certificates and when they expire.",
    rating: "Red: an app whose credentials have all expired, or expire within 30 days. Amber: within 90 days, or a secret valid for more than two years.",
    run: async (d) => {
      const apps = (await d.users()).filter((u) => u.applicationid && u.accessmode === 4);
      const base = { id: "app-secrets", area: "integration" as AreaId, title: "App registration secrets and certificates" };
      const criteria = "Red: all credentials expired, or the newest expires within 30 days. Amber: within 90 days, or a client secret valid for over two years.";
      const recommendation = "Add a new secret or certificate before the old one expires and update the integration; prefer certificates or managed identity over client secrets, and keep secrets to 6–12 months. Set a reminder from this list.";
      if (!apps.length) return { ...base, rag: "info", summary: "There are no application users.", criteria, evidence: [] };
      if (!d.graph) return { ...base, rag: "info", summary: "Microsoft Graph isn't available here, so app registrations weren't read.", criteria, recommendation, evidence: [] };
      type Cred = { displayName?: string | null; endDateTime?: string; startDateTime?: string };
      const ev: Evidence[] = [];
      let red = false, amber = false, notOurs = 0;
      const day = 86_400_000;
      // The first read says whether Graph lets the console read app registrations at all.
      try {
        await d.graph<{ value: unknown[] }>("/v1.0/applications?$top=1&$select=appId");
      } catch (e) {
        const status = (e as { status?: number }).status;
        if (status === 401 || status === 403) return { ...base, rag: "info", summary: "Microsoft Graph didn't allow reading app registrations, so their secrets weren't checked.", criteria, recommendation: "Grant the console's sign-in app the Application.Read.All permission (an administrator consents once), or check Certificates & secrets for each app in the Entra admin centre.", evidence: [] };
        throw e;
      }
      await mapLimit(apps.slice(0, 60), 4, async (u) => {
        const r = await d.graph!<{ value: { displayName: string; passwordCredentials?: Cred[]; keyCredentials?: Cred[] }[] }>(`/v1.0/applications?$filter=appId eq '${u.applicationid}'&$select=displayName,appId,passwordCredentials,keyCredentials`);
        const app = r.value[0];
        if (!app) { notOurs++; ev.push({ label: u.fullname ?? String(u.applicationid), detail: `app ${u.applicationid} isn't registered in this tenant (a vendor's or Microsoft's app); its secrets are the vendor's to manage`, group: "Other tenants' apps" }); return; }
        const creds = [...(app.passwordCredentials ?? []).map((c) => ({ ...c, kind: "secret" })), ...(app.keyCredentials ?? []).map((c) => ({ ...c, kind: "certificate" }))];
        if (!creds.length) { ev.push({ label: app.displayName, detail: "no secrets or certificates (uses managed identity or federated credentials)", group: "Fine" }); return; }
        const latest = Math.max(...creds.map((c) => new Date(c.endDateTime ?? 0).getTime()));
        const left = Math.floor((latest - d.now.getTime()) / day);
        const long = creds.filter((c) => c.kind === "secret" && c.startDateTime && c.endDateTime && new Date(c.endDateTime).getTime() - new Date(c.startDateTime).getTime() > 2 * 366 * day);
        const list = creds.map((c) => `${c.kind}${c.displayName ? ` "${c.displayName}"` : ""} ${c.endDateTime ? `expires ${c.endDateTime.slice(0, 10)}` : ""}`).join("; ");
        if (left < 0) { red = true; ev.push({ label: app.displayName, detail: `all expired (${list})`, group: "Expired" }); }
        else if (left <= 30) { red = true; ev.push({ label: app.displayName, detail: `newest expires in ${n(left)} days (${list})`, group: "Expires within 30 days" }); }
        else if (left <= 90) { amber = true; ev.push({ label: app.displayName, detail: `newest expires in ${n(left)} days (${list})`, group: "Expires within 90 days" }); }
        else if (long.length) { amber = true; ev.push({ label: app.displayName, detail: `secret valid for over two years (${list})`, group: "Long-lived secrets" }); }
        else ev.push({ label: app.displayName, detail: `newest expires in ${n(left)} days`, group: "Fine" });
      });
      const issues = ev.filter((e) => !/Fine|Other tenants/.test(e.group ?? "")).length;
      return {
        ...base, rag: red ? "red" : amber ? "amber" : "green",
        summary: issues ? `${plural(issues, "app registration")} behind application users ${v(issues, "has", "have")} secrets or certificates expired, expiring soon, or valid too long (${plural(apps.length, "application user")}${notOurs ? `, ${n(notOurs)} from other tenants` : ""}).` : `Secrets and certificates of the apps behind ${plural(apps.length, "application user")} are in date${notOurs ? ` (${n(notOurs)} from other tenants not checked)` : ""}.`,
        criteria, recommendation, effort: "S", quickWin: true,
        evidence: ev
      };
    }
  },
  {
    name: "Secrets in environment variables",
    area: "security",
    what: "Environment variables of type Text or JSON whose name or value looks like a secret (they should be type Secret, kept in Azure Key Vault). Values are never shown.",
    returns: "Each variable and why it looks like a secret.",
    rating: "Red: the value looks like a secret. Amber: the name suggests one (key, password, token, secret).",
    run: async (d) => {
      const vars = (await d.envVars()).filter((x) => !x.secret);
      const ev: Evidence[] = [];
      let red = false;
      for (const x of vars) {
        const val = `${x.currentValue ?? ""}\n${x.defaultValue ?? ""}`;
        const found = secretsIn(val);
        if (found.length) { red = true; ev.push({ label: x.schemaName, detail: `value looks like a ${found.join(", ")} (type ${x.type})` }); }
        else if (/(secret|password|passwd|pwd|apikey|api_key|token|connectionstring|clientsecret|sas)/i.test(x.schemaName) && val.trim()) ev.push({ label: x.schemaName, detail: `name suggests a secret, kept as plain ${x.type}` });
      }
      return {
        id: "envvar-secrets", area: "security", title: "Secrets in environment variables",
        rag: red ? "red" : ev.length ? "amber" : "green",
        summary: ev.length ? `${plural(ev.length, "environment variable")} may hold a secret in plain text, readable by anyone who can read environment variables and exported with solutions.` : "No plain-text environment variable looks like a secret.",
        criteria: "Red: the value looks like a key, password or connection string. Amber: the name suggests a secret.",
        recommendation: "Use an environment variable of type Secret pointing to Azure Key Vault, then rotate the secret.",
        effort: "S",
        evidence: ev
      };
    }
  },
  {
    name: "Connection references owned by people",
    area: "alm",
    what: "Who owns each of your connection references: a disabled user (flows break), or a person rather than a service account.",
    returns: "Each connection reference and its owner.",
    rating: "Red: owned by a disabled user. Amber: owned by a person.",
    run: async (d) => {
      const rows = await d.client.getAll<{ connectionreferencelogicalname: string; connectionreferencedisplayname?: string; connectorid?: string; owninguser?: { fullname?: string; isdisabled?: boolean; applicationid?: string | null } | null }>("connectionreferences?$select=connectionreferencelogicalname,connectionreferencedisplayname,connectorid&$expand=owninguser($select=fullname,isdisabled,applicationid)");
      const ours = rows.filter((r) => !MS_PREFIX.test(r.connectionreferencelogicalname));
      const disabled = ours.filter((r) => r.owninguser?.isdisabled);
      const people = ours.filter((r) => r.owninguser && !r.owninguser.isdisabled && !r.owninguser.applicationid && !/^(SYSTEM|# )/.test(r.owninguser.fullname ?? ""));
      const conn = (r: (typeof rows)[number]) => (r.connectorid ?? "").split("/").pop()?.replace(/^shared_/, "") ?? "";
      return {
        id: "connref-owners", area: "alm", title: "Connection references owned by people",
        rag: disabled.length ? "red" : people.length ? "amber" : ours.length ? "green" : "info",
        summary: ours.length ? `${n(disabled.length)} owned by disabled users and ${n(people.length)} by people, of ${plural(ours.length, "connection reference")}.` : "There are no custom connection references.",
        criteria: "Red: owned by a disabled user. Amber: owned by a person, not a service account.",
        recommendation: "Have a service account (or service principal) own the connection references and their connections, so flows keep running when people leave.",
        effort: "S",
        evidence: [...disabled.map((r) => ({ label: r.connectionreferencedisplayname || r.connectionreferencelogicalname, detail: `${conn(r)} · owner disabled: ${r.owninguser?.fullname}`, group: "Disabled owner", people: [r.owninguser?.fullname ?? ""] })), ...people.map((r) => ({ label: r.connectionreferencedisplayname || r.connectionreferencelogicalname, detail: `${conn(r)} · owned by ${r.owninguser?.fullname}`, group: "Owned by a person", people: [r.owninguser?.fullname ?? ""] }))]
      };
    }
  },
  {
    name: "Server-side sync mailboxes",
    area: "processes",
    what: "Mailboxes that use server-side synchronisation: whether they're approved, and whether incoming and outgoing email last worked.",
    returns: "Each mailbox that's failing, waiting for approval or rejected.",
    rating: "Red: 10 or more failing. Amber: any failing, waiting for approval or rejected.",
    run: async (d) => {
      const rows = await d.client.getAll<{ name: string; emailaddress?: string; emailrouteraccessapproval?: number; incomingemailstatus?: number; outgoingemailstatus?: number; incomingemaildeliverymethod?: number; outgoingemaildeliverymethod?: number }>(
        "mailboxes?$select=name,emailaddress,emailrouteraccessapproval,incomingemailstatus,outgoingemailstatus,incomingemaildeliverymethod,outgoingemaildeliverymethod&$filter=statecode eq 0", 20_000
      );
      const sss = rows.filter((r) => r.incomingemaildeliverymethod === 2 || r.outgoingemaildeliverymethod === 2);
      const ev: Evidence[] = [];
      let failing = 0;
      for (const r of sss) {
        const why: string[] = [];
        if (r.emailrouteraccessapproval === 2 || r.emailrouteraccessapproval === 0) why.push("email address not approved");
        if (r.emailrouteraccessapproval === 3) why.push("approval rejected");
        if (r.incomingemaildeliverymethod === 2 && r.incomingemailstatus === 2) why.push("incoming failing");
        if (r.outgoingemaildeliverymethod === 2 && r.outgoingemailstatus === 2) why.push("outgoing failing");
        if (why.some((w) => /failing/.test(w))) failing++;
        if (why.length) ev.push({ label: r.name, detail: `${r.emailaddress ?? ""} · ${why.join(", ")}`, group: why.some((w) => /failing/.test(w)) ? "Failing" : "Not approved" });
      }
      return {
        id: "mailboxes", area: "processes", title: "Server-side sync mailboxes",
        rag: failing >= 10 ? "red" : ev.length ? "amber" : sss.length ? "green" : "info",
        summary: sss.length ? (ev.length ? `${plural(ev.length, "mailbox", "mailboxes")} of ${n(sss.length)} using server-side sync ${v(ev.length, "has", "have")} a problem: ${n(failing)} failing, ${n(ev.length - failing)} not approved.` : `All ${plural(sss.length, "mailbox", "mailboxes")} using server-side sync are approved and working.`) : "No mailbox uses server-side synchronisation.",
        criteria: "Red: 10 or more mailboxes failing. Amber: any failing, waiting for approval, or rejected.",
        recommendation: "Approve the email addresses (Settings › Email configuration › Mailboxes, or the Power Platform admin centre), then Test & Enable each mailbox and read its alerts for the cause.",
        effort: "S",
        evidence: ev
      };
    }
  },
  {
    name: "Security settings",
    area: "security",
    what: "Environment settings that protect sign-ins and data: session and inactivity time-outs, the IP firewall, IP cookie binding, the TDS (SQL) endpoint, and which file types are blocked as attachments.",
    returns: "Each setting and its value.",
    rating: "Amber: no inactivity time-out in a managed environment, risky file types not blocked, or the TDS endpoint on. For information otherwise.",
    run: async (d) => {
      const org = (await d.client.get<{ value: Record<string, unknown>[] }>("organizations")).value[0] ?? {};
      const xml = String(org.orgdborgsettings ?? "");
      const flag = (k: string) => (k in org ? org[k] : undefined);
      const tds = flag("enabletdsendpoint") ?? (/<EnableTDSEndpoint>\s*true/i.test(xml) ? true : /<EnableTDSEndpoint>\s*false/i.test(xml) ? false : undefined);
      const blocked = String(flag("blockedattachments") ?? "").toLowerCase().split(/[;,\s]+/).map((x) => x.replace(/^\./, "")).filter(Boolean);
      const risky = ["exe", "js", "vbs", "ps1", "bat", "cmd", "hta", "msi", "scr", "jar", "dll"].filter((x) => !blocked.includes(x));
      const issues: Evidence[] = [];
      if (d.env.managed && flag("inactivitytimeoutenabled") === false) issues.push({ label: "Inactivity time-out", detail: "off: signed-in sessions stay open on unattended computers" });
      if (blocked.length && risky.length) issues.push({ label: "Blocked attachment types", detail: `${risky.map((x) => `.${x}`).join(", ")} can be uploaded` });
      if (tds === true) issues.push({ label: "TDS (SQL) endpoint", detail: "on: anyone with read access can query data with SQL tools and Power BI; check it's needed" });
      const fmt = (x: unknown, unit = "") => (x === undefined || x === null ? "not read" : x === true ? "on" : x === false ? "off" : `${x}${unit}`);
      const info: Evidence[] = [
        { label: "Session time-out", detail: `${fmt(flag("sessiontimeoutenabled"))}${flag("sessiontimeoutinmins") ? `, ${flag("sessiontimeoutinmins")} minutes` : ""}` },
        { label: "Inactivity time-out", detail: `${fmt(flag("inactivitytimeoutenabled"))}${flag("inactivitytimeoutinmins") ? `, ${flag("inactivitytimeoutinmins")} minutes` : ""}` },
        { label: "IP firewall", detail: fmt(flag("enableipbasedfirewallrule")) },
        { label: "IP-based cookie binding", detail: fmt(flag("enableipbasedcookiebinding")) },
        { label: "TDS (SQL) endpoint", detail: fmt(tds) },
        { label: "Blocked attachment types", detail: blocked.length ? `${n(blocked.length)} types` : "not read" }
      ];
      return {
        id: "security-settings", area: "security", title: "Security settings",
        rag: issues.length ? "amber" : "green",
        summary: issues.length ? `${plural(issues.length, "setting")} to review: ${issues.map((i) => i.label.toLowerCase()).join(", ")}.` : "Time-outs, attachment blocking and the SQL endpoint are set sensibly.",
        criteria: "Amber: no inactivity time-out in a managed environment, risky file types allowed as attachments, or the TDS endpoint on.",
        recommendation: "Power Platform admin centre › the environment › Settings › Privacy + Security: set an inactivity time-out, block executable and script file types, and consider the IP firewall and cookie binding; turn the TDS endpoint off unless reports use it.",
        effort: "S", quickWin: true,
        evidence: [...issues, ...info.filter((x) => !issues.some((i) => i.label === x.label))]
      };
    }
  },
  {
    name: "Heavy forms",
    area: "design",
    what: "Active main forms of custom tables and customised forms: tabs, sub-grids, controls and scripts that run on load, which slow every form open.",
    returns: "Each heavy form with its counts.",
    rating: "Red: over 20 sub-grids or 20 on-load scripts. Amber: over 10 tabs, 8 sub-grids, 300 controls or 10 on-load scripts.",
    run: async (d) => {
      const forms = await d.client.getAll<{ formid: string; name: string; objecttypecode: string; solutionid?: string | null; ismanaged?: boolean }>("systemforms?$select=formid,name,objecttypecode,solutionid,ismanaged&$filter=type eq 2 and formactivationstate eq 1", 5000);
      const custom = new Set(await d.customTables().catch(() => [] as string[]));
      const pick: typeof forms = [];
      for (const f of forms) if (custom.has(f.objecttypecode) || f.ismanaged === false || !(await d.isMicrosoftSolution(f.solutionid))) pick.push(f);
      const read = await mapLimit(pick.slice(0, 150), 6, async (f) => {
        const x = await d.client.get<{ formxml?: string }>(`systemforms(${f.formid})?$select=formxml`).catch(() => ({}) as { formxml?: string });
        const xml = x.formxml ?? "";
        const onload = /<event name="onload"[\s\S]*?<\/event>/i.exec(xml)?.[0] ?? "";
        return { f, tabs: (xml.match(/<tab\s/gi) ?? []).length, subgrids: (xml.match(/classid="\{E7A81278-8635-4D9E-8D4D-59480B391C5B\}"/gi) ?? []).length, controls: (xml.match(/<control\s/gi) ?? []).length, onload: (onload.match(/<Handler\s/gi) ?? []).length };
      });
      const ev: Evidence[] = [];
      let red = false;
      for (const r of read) {
        const why: string[] = [];
        if (r.subgrids > 20 || r.onload > 20) red = true;
        if (r.tabs > 10) why.push(`${r.tabs} tabs`);
        if (r.subgrids > 8) why.push(`${r.subgrids} sub-grids`);
        if (r.controls > 300) why.push(`${r.controls} controls`);
        if (r.onload > 10) why.push(`${r.onload} scripts on load`);
        if (why.length) ev.push({ label: `${r.f.objecttypecode}: ${r.f.name}`, detail: why.join(", "), group: r.f.objecttypecode });
      }
      return {
        id: "heavy-forms", area: "design", title: "Heavy forms",
        rag: red ? "red" : ev.length ? "amber" : "green",
        summary: ev.length ? `${plural(ev.length, "main form")} of ${n(read.length)} checked ${v(ev.length, "is", "are")} heavy enough to open slowly.` : `None of the ${plural(read.length, "main form")} checked is heavy.`,
        criteria: "Red: over 20 sub-grids or 20 on-load scripts. Amber: over 10 tabs, 8 sub-grids, 300 controls or 10 on-load scripts.",
        recommendation: "Move rarely used sub-grids to collapsed tabs (they load when opened), split very large forms by role, and combine on-load scripts into one handler.",
        effort: "M",
        evidence: ev
      };
    }
  },
  {
    name: "Very wide tables",
    area: "data",
    what: "How many columns and lookups each custom table (and Account, Contact, Lead, Opportunity, Case) has.",
    returns: "Each table near the limits, with its column and lookup counts.",
    rating: "Red: 800 or more columns. Amber: 400 or more columns, or 40 or more lookups.",
    run: async (d) => {
      const tables = [...new Set([...(await d.customTables().catch(() => [] as string[])).slice(0, 150), "account", "contact", "lead", "opportunity", "incident"])];
      const counts = await mapLimit(tables, 6, async (t) => {
        const r = await d.client.get<{ value: { AttributeType?: string; AttributeOf?: string | null }[] }>(`EntityDefinitions(LogicalName='${t}')/Attributes?$select=LogicalName,AttributeType,AttributeOf`).catch(() => ({ value: [] }));
        const cols = r.value.filter((a) => !a.AttributeOf);
        return { t, cols: cols.length, lookups: cols.filter((a) => /^(Lookup|Customer|Owner)$/.test(a.AttributeType ?? "")).length };
      });
      const wide = counts.filter((c) => c.cols >= 400 || c.lookups >= 40).sort((a, b) => b.cols - a.cols);
      return {
        id: "wide-tables", area: "data", title: "Very wide tables",
        rag: wide.some((c) => c.cols >= 800) ? "red" : wide.length ? "amber" : "green",
        summary: wide.length ? `${plural(wide.length, "table")} ${v(wide.length, "has", "have")} very many columns or lookups, which slows saves and queries and nears Dataverse's limits.` : `None of the ${plural(counts.length, "table")} checked is near the column or lookup limits.`,
        criteria: "Red: 800 or more columns. Amber: 400 or more columns, or 40 or more lookups.",
        recommendation: "Remove unused columns, and move groups of rarely used columns to a related table.",
        effort: "L",
        evidence: wide.map((c) => ({ label: c.t, detail: `${n(c.cols)} columns, ${n(c.lookups)} lookups` }))
      };
    }
  },
  {
    name: "Duplicate detection and bulk delete jobs",
    area: "data",
    what: "Whether duplicate detection rules are published for accounts, contacts and leads, and whether scheduled bulk delete jobs are failing.",
    returns: "The active duplicate rules, and each bulk delete job with its failures.",
    rating: "Amber: no active rule for accounts, contacts or leads, or a recurring bulk delete job with failures.",
    run: async (d) => {
      const rules = await d.client.getAll<{ name: string; baseentityname?: string; statecode?: number }>("duplicaterules?$select=name,baseentityname,statecode");
      type Bd = { name: string; isrecurring?: boolean; nextrun?: string | null; failurecount?: number; successcount?: number; statecode?: number };
      const bulk = await d.client.getAll<Bd>("bulkdeleteoperations?$select=name,isrecurring,nextrun,failurecount,successcount,statecode&$orderby=createdon desc", 500).catch(() => d.client.getAll<Bd>("bulkdeleteoperations?$select=name,failurecount,successcount&$orderby=createdon desc", 500));
      const active = rules.filter((r) => r.statecode === 1);
      const missing = ["account", "contact", "lead"].filter((t) => !active.some((r) => r.baseentityname === t));
      const failing = bulk.filter((b) => b.isrecurring !== false && (b.failurecount ?? 0) > 0);
      const ev: Evidence[] = [
        ...missing.map((t) => ({ label: t, detail: "no active duplicate detection rule", group: "Duplicate detection" })),
        ...active.map((r) => ({ label: r.name, detail: `active rule on ${r.baseentityname}`, group: "Duplicate detection" })),
        ...failing.map((b) => ({ label: b.name, detail: `${n(b.failurecount ?? 0)} failed, ${n(b.successcount ?? 0)} deleted${b.nextrun ? ` · next run ${b.nextrun.slice(0, 10)}` : ""}`, group: "Bulk delete failures" })),
        ...bulk.filter((b) => b.isrecurring && !failing.includes(b)).map((b) => ({ label: b.name, detail: `recurring${b.nextrun ? `, next run ${b.nextrun.slice(0, 10)}` : ""}`, group: "Bulk delete jobs" }))
      ];
      return {
        id: "housekeeping", area: "data", title: "Duplicate detection and bulk delete jobs",
        rag: missing.length || failing.length ? "amber" : "green",
        summary: `${n(active.length)} active duplicate detection ${v(active.length, "rule", "rules")}${missing.length ? ` (none for ${missing.join(", ")})` : ""}; ${n(bulk.filter((b) => b.isrecurring).length)} recurring bulk delete jobs${failing.length ? `, ${n(failing.length)} with failures` : ""}.`,
        criteria: "Amber: no active rule for accounts, contacts or leads, or a recurring bulk delete job with failures.",
        recommendation: "Publish duplicate detection rules for the tables people create by hand, and schedule bulk deletes to clear completed system jobs, old audit-heavy records and imports; look into jobs that fail.",
        effort: "S",
        evidence: ev
      };
    }
  },
  {
    name: "Disabled users who still have a licence",
    area: "security",
    what: "Disabled users that Dataverse still shows as licensed.",
    returns: "Each disabled, licensed user.",
    rating: "Amber: any.",
    run: async (d) => {
      const rows = await d.client.getAll<{ fullname: string; domainname?: string }>("systemusers?$select=fullname,domainname&$filter=isdisabled eq true and islicensed eq true and accessmode eq 0");
      return {
        id: "disabled-licensed", area: "security", title: "Disabled users who still have a licence",
        rag: rows.length ? "amber" : "green",
        summary: rows.length ? `${plural(rows.length, "disabled user")} still ${v(rows.length, "shows", "show")} as licensed: licences that could be reused.` : "No disabled user still has a licence.",
        criteria: "Amber: any disabled user marked as licensed.",
        recommendation: "Remove the licence in the Microsoft 365 admin centre (the Licences page here shows who holds each one).",
        effort: "S", quickWin: true,
        evidence: rows.map((r) => ({ label: r.fullname, detail: r.domainname, person: true }))
      };
    }
  },
  {
    name: "Unmanaged layers in a managed environment",
    area: "alm",
    what: "Components from managed solutions that were then changed directly in a test or production environment (unmanaged layers, or active customisations). Development environments aren't checked: layers are expected there.",
    returns: "Solution by solution: each managed solution's layers with their type and table, and how many each has; permitted layers are listed separately.",
    rating: "Red: 20 or more in a managed environment. Amber: any. Permitted layers don't count.",
    run: async (d) => {
      const base = { id: "unmanaged-layers", area: "alm" as const, title: "Unmanaged layers in a managed environment" };
      if (!d.env.managed) return { ...base, rag: "info", summary: "Not checked: this isn't a managed (test or production) environment, where unmanaged layers are expected.", criteria: "", evidence: [] };
      const { layers, solutions } = await listUnmanagedLayers(d.client, d.permittedLayers ?? []);
      const open = layers.filter((l) => !l.permitted);
      const kept = layers.length - open.length;
      const detail = (l: (typeof layers)[number]) =>
        [l.typeLabel, l.table, (l.solutions?.length ?? 0) > 1 ? `also on ${l.solutions!.slice(1).join(", ")}` : "", l.permitted ? `permitted (${l.permitted.rule})` : ""].filter(Boolean).join(" · ");
      const group = (l: (typeof layers)[number]) => l.solutions?.[0] ?? "Microsoft or no solution found";
      const worst = solutions.filter((s) => s.open).slice(0, 3).map((s) => `${s.name} ${n(s.open)}`);
      const unread = solutions.filter((s) => s.error).map((s) => s.name);
      const bySolution = worst.length ? ` Most are on ${worst.join(", ")}.` : "";
      const unreadNote = unread.length ? ` Couldn't check ${unread.join(", ")}.` : "";
      let rag: Finding["rag"] = "green";
      if (open.length >= 20) rag = "red";
      else if (open.length) rag = "amber";
      const keptNote = kept ? ` (${n(kept)} more permitted)` : "";
      const noneText = kept ? "No unmanaged layers other than permitted ones." : "No unmanaged layers.";
      const summary = open.length
        ? `${plural(open.length, "component")} ${v(open.length, "has", "have")} an unmanaged layer on top of a managed solution, so later imports of that solution won't change what people see${keptNote}.${bySolution}${unreadNote}`
        : noneText + unreadNote;
      return {
        ...base,
        rag,
        summary,
        criteria: "Red: 20 or more. Amber: any. Layers on the permitted list don't count.",
        recommendation: "Make the change in development and deploy it in the managed solution, then remove the layer (Solutions › Unmanaged layers). Add layers that must stay to the permitted list with a reason.",
        effort: "M",
        evidence: [...open, ...layers.filter((l) => l.permitted)].slice(0, 500).map((l) => ({ label: l.displayName || l.name, detail: detail(l), group: group(l) }))
      };
    }
  }
];

/**
 * What the Azure side can be checked for. Not part of the health check itself (Azure needs its own
 * sign-in): run separately on the Azure page or with `pcx azure` (src/core/azure.ts). Listed so the
 * review says what it doesn't cover. Azure Synapse Link isn't checked yet.
 */
export const AZURE_PLANNED: { name: string; what: string }[] = [
  { name: "Function and web apps", what: "HTTPS only, minimum TLS version, plain FTP, stopped apps, and runtimes out of support." },
  { name: "Key Vault", what: "Soft delete and purge protection, access policies compared with Azure roles, and secrets and certificates that have expired, expire soon or never expire." },
  { name: "Service Bus and Event Hubs", what: "Dead-lettered messages on the queues Dataverse posts to, minimum TLS version and shared access keys." },
  { name: "Logic Apps", what: "Failed runs in the last day, and ones turned off." },
  { name: "Application Insights", what: "Exceptions and failed requests in the last day for the services plugins and webhooks call." },
  { name: "Azure Advisor", what: "Microsoft's own recommendations (security, reliability, cost) for the resources Dataverse depends on." },
  { name: "Storage accounts", what: "Public access, secure transfer, minimum TLS version and shared keys." },
  { name: "Managed identities", what: "Apps Dataverse calls without one, and identities with Owner or Contributor over a whole subscription or resource group." }
];
/** How Azure would be checked once that's added (read-only, Reader role), shown in the checks panel and the reports. */
export const AZURE_HOW = "Azure isn't part of this health check: it needs its own sign-in. Run the Azure checks separately (Monitoring › Azure, or pcx azure). They only read (GET requests to Azure Resource Manager, so nothing in Azure can be changed) with your Azure CLI sign-in or the hosted site's managed identity; an account with only the Reader role is enough. Resources Dataverse points to (webhook and service endpoint addresses, environment variable values) are marked and listed first.";
