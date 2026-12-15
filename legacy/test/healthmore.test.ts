import { test } from "node:test";
import assert from "node:assert/strict";
import { DataverseClient } from "../src/core/dataverse.js";
import { healthCheckList, runHealthCheck, type EnvHealthCheck, type Finding } from "../src/core/health.js";
import { binaryStrings, endpointsIn, scanDll, secretsIn, zipFiles, AZURE_PLANNED } from "../src/core/healthmore.js";
import { graphReader } from "../src/core/graphread.js";
import { renderHealthDocx } from "../src/core/healthdoc.js";
import { renderHealthHtml } from "../src/core/healthreport.js";
import { zipStore } from "../src/core/docx.js";
import { PROD, fakeTokens, unzipEntry } from "./helpers.js";
import { messyEnvironment, NOW } from "./healthfixture.js";

let cached: { r: EnvHealthCheck; calls: { url: string; method: string }[] } | undefined;
async function run() {
  if (!cached) {
    const f = messyEnvironment();
    const r = await runHealthCheck(new DataverseClient(PROD, fakeTokens, { fetchImpl: f.fn, readOnly: true, maxRetries: 0 }), PROD, { days: 30, now: NOW, graph: graphReader(fakeTokens, f.fn as never) });
    cached = { r, calls: f.calls };
  }
  return cached;
}
const find = (r: EnvHealthCheck, id: string): Finding => {
  const f = r.findings.find((x) => x.id === id);
  assert.ok(f, `no finding ${id}`);
  assert.equal(f.error, undefined, `${id} couldn't run: ${f.error}`);
  return f;
};

test("secrets and endpoints are spotted in text, and framework addresses aren't endpoints", () => {
  assert.deepEqual(secretsIn("DefaultEndpointsProtocol=https;AccountName=a;AccountKey=abcdefghijklmnopqrstuvwxyz0123=="), ["storage or Service Bus key"]);
  assert.ok(secretsIn("https://x.blob.core.windows.net/c?sv=2022-11-02&sig=AbCdEfGhIjKlMnOpQrStUvWx%3D").includes("SAS signature"));
  assert.ok(secretsIn("Server=x;Password=hunter22;").length);
  assert.deepEqual(secretsIn("var name = 'account';"), []);
  assert.deepEqual(endpointsIn("http://schemas.microsoft.com/xrm https://www.w3.org/x https://api.example-erp.net/v1 https://org.crm11.dynamics.com"), ["api.example-erp.net", "org.crm11.dynamics.com"]);
});

test("a compiled file is read for its .NET version, secrets, endpoints and retired libraries, even inside a package", () => {
  const dll = Buffer.concat([Buffer.from("MZ\0.NETFramework,Version=v4.5.2\0Microsoft.IdentityModel.Clients.ActiveDirectory\0"), Buffer.from("x"), Buffer.from("https://api.example-erp.net\0", "utf16le")]);
  assert.match(binaryStrings(dll), /api\.example-erp\.net/, "UTF-16 strings at odd offsets too");
  const s = scanDll(dll);
  assert.equal(s.framework, ".NET Framework 4.5.2");
  assert.deepEqual(s.endpoints, ["api.example-erp.net"]);
  assert.match(s.oldLibraries[0]!, /ADAL/);
  const files = zipFiles(zipStore([["a.nuspec", "x"], ["lib/net462/A.dll", dll]]), (n) => n.endsWith(".dll"));
  assert.deepEqual(files.map((f) => f.name), ["lib/net462/A.dll"]);
  assert.ok(files[0]!.data.equals(dll));
});

test("every new check runs against the environment and only reads", async () => {
  const { r, calls } = await run();
  assert.ok(calls.every((c) => c.method === "GET"), "nothing but reads");
  const ids = ["send-on-behalf", "plugin-secrets", "plugin-endpoints", "plugin-assemblies", "step-config", "step-config-secrets", "service-endpoints", "custom-apis", "app-secrets", "envvar-secrets", "connref-owners", "mailboxes", "security-settings", "heavy-forms", "wide-tables", "housekeeping", "disabled-licensed"];
  for (const id of ids) find(r, id);
  assert.ok(r.areas.some((a) => a.id === "integration" && a.rag === "red"));
  assert.ok(calls.some((c) => c.url.startsWith("https://graph.microsoft.com/v1.0/applications")), "app registrations from Graph");
  assert.equal(healthCheckList().filter((c) => c.area === "integration").length, 5);
});

test("plugin code: the secret, fixed addresses, full trust, old framework and ADAL are found; Microsoft's left out", async () => {
  const { r } = await run();
  const sec = find(r, "plugin-secrets");
  assert.equal(sec.rag, "red");
  assert.deepEqual(sec.evidence.map((e) => [e.label, e.detail]), [["Example.Plugins", "storage or Service Bus key"]]);
  const ep = find(r, "plugin-endpoints");
  assert.equal(ep.rag, "amber");
  assert.match(ep.evidence[0]!.detail!, /api\.example-erp\.net, org\.crm11\.dynamics\.com/);
  assert.ok(!/schemas\.microsoft/.test(ep.evidence[0]!.detail!));
  const asm = find(r, "plugin-assemblies");
  assert.equal(asm.rag, "red");
  const legacy = asm.evidence.find((e) => e.label.startsWith("Example.Legacy"))!;
  assert.match(legacy.detail!, /full trust/);
  assert.match(legacy.detail!, /4\.5\.2/);
  assert.match(legacy.detail!, /ADAL/);
  assert.match(asm.evidence.find((e) => e.label.startsWith("Example.Plugins"))!.detail!, /unmanaged in a managed environment/);
  assert.ok(!asm.evidence.some((e) => /Microsoft|Packaged/.test(e.label)), "Microsoft's assembly left out; the packaged one (4.7.1, sandboxed) is fine");
  assert.match(asm.summary, /1 deployed as plugin packages/);
});

test("plugin steps: disabled run-as user, kept jobs, busy tables, all-column images, duplicates, switched off; secrets in step settings", async () => {
  const { r } = await run();
  const st = find(r, "step-config");
  assert.equal(st.rag, "red");
  const groups = (g: string) => st.evidence.filter((e) => e.group === g).map((e) => e.label);
  assert.deepEqual(groups("Runs as a disabled user"), ["Audit: Update of contact"]);
  assert.deepEqual(groups("Asynchronous, keeps every finished job"), ["Notify ERP: Create of account"]);
  assert.deepEqual(groups("Synchronous on a very busy table"), ["Email stamp: Create of email"]);
  assert.deepEqual(groups("Image takes every column"), ["Email stamp: Create of email"]);
  assert.deepEqual(groups("Registered more than once"), ["Twice: Update of lead", "Twice again: Update of lead"]);
  assert.deepEqual(groups("Switched off"), ["Old step"]);
  assert.ok(!st.evidence.some((e) => /Microsoft/.test(e.label)));
  const sec = find(r, "step-config-secrets");
  assert.equal(sec.rag, "red");
  assert.deepEqual(sec.evidence.map((e) => e.label), ["Notify ERP: Create of account"]);
  assert.ok(!JSON.stringify(sec).includes("hunter22"), "the secret itself is never shown");
});

test("integrations, security and housekeeping", async () => {
  const { r } = await run();
  const sob = find(r, "send-on-behalf");
  assert.equal(sob.rag, "amber");
  assert.deepEqual(sob.evidence.map((e) => [e.label, e.person]), [["Sales Sam", true]], "only enabled people");
  const se = find(r, "service-endpoints");
  assert.equal(se.rag, "amber", "a key in the webhook address");
  assert.match(se.evidence.find((e) => e.label === "Order webhook")!.detail!, /fn-example-orders\.azurewebsites\.net.*key is in the address/);
  assert.deepEqual(find(r, "custom-apis").evidence.map((e) => e.label), ["fp_Recalculate"]);
  const app = find(r, "app-secrets");
  assert.equal(app.rag, "red", "the only secret expires within 30 days");
  assert.match(app.evidence[0]!.detail!, /expires in 17 days/);
  const ev = find(r, "envvar-secrets");
  assert.equal(ev.rag, "red");
  assert.ok(!JSON.stringify(ev).includes("0123456789abcdef"), "values are never shown");
  assert.equal(find(r, "connref-owners").rag, "red");
  const mb = find(r, "mailboxes");
  assert.equal(mb.rag, "amber");
  assert.deepEqual(mb.evidence.map((e) => e.group), ["Failing", "Not approved"]);
  const sec = find(r, "security-settings");
  assert.equal(sec.rag, "amber");
  assert.deepEqual(sec.evidence.slice(0, 3).map((e) => e.label), ["Inactivity time-out", "Blocked attachment types", "TDS (SQL) endpoint"]);
  assert.match(sec.evidence[1]!.detail!, /\.js/);
  assert.equal(find(r, "heavy-forms").evidence[0]!.detail, "12 tabs");
  assert.deepEqual(find(r, "wide-tables").evidence.map((e) => e.detail), ["461 columns, 41 lookups"]);
  const hk = find(r, "housekeeping");
  assert.equal(hk.rag, "amber");
  assert.match(hk.summary, /none for contact, lead/);
  assert.deepEqual(find(r, "disabled-licensed").evidence.map((e) => e.label), ["Leaver Larry"]);
});

test("without Graph permission, app secrets are noted, not failed", async () => {
  const f = messyEnvironment();
  const graph = graphReader(fakeTokens, (async (url: string, init: never) => (url.includes("graph.microsoft.com") ? { status: 403, ok: false, text: async () => JSON.stringify({ error: { message: "Insufficient privileges" } }) } : f.fn(url, init))) as never);
  const r = await runHealthCheck(new DataverseClient(PROD, fakeTokens, { fetchImpl: f.fn, readOnly: true, maxRetries: 0 }), PROD, { days: 30, now: NOW, graph, only: [`c${healthCheckList().findIndex((c) => c.name === "App registration secrets and certificates")}`] });
  const app = find(r, "app-secrets");
  assert.equal(app.rag, "info");
  assert.match(app.recommendation!, /Application\.Read\.All/);
});

test("the reports say Azure is checked separately (the Azure page), and list what it covers", async () => {
  const { r } = await run();
  const html = renderHealthHtml([r]);
  assert.match(html, /Not covered here: Azure/);
  assert.match(html, /Monitoring › Azure, or pcx azure/);
  for (const x of AZURE_PLANNED) assert.ok(html.includes(x.name.replace(/&/g, "&amp;")), x.name);
  const doc = unzipEntry(renderHealthDocx([r]), "word/document.xml");
  assert.match(doc, /Not covered here: Azure/);
  assert.match(doc, /Key Vault/);
});

test("a quick run of some checks skips the environment summary", async () => {
  const f = messyEnvironment();
  const ids = healthCheckList().filter((c) => c.area === "integration").map((c) => c.id);
  const r = await runHealthCheck(new DataverseClient(PROD, fakeTokens, { fetchImpl: f.fn, readOnly: true, maxRetries: 0 }), PROD, { now: NOW, quick: true, only: ids });
  assert.equal(r.checksRun, ids.length);
  assert.equal(r.currentState, undefined);
  assert.deepEqual(r.inventory, []);
  assert.ok(!f.calls.some((c) => /RetrieveVersion|appmodules/.test(c.url)), "no summary reads");
  assert.ok(r.findings.every((x) => x.area === "integration"));
});

test("the Word report has the score-by-area chart as a picture, and leaves it out when asked", async () => {
  const { r } = await run();
  const zip = renderHealthDocx([r]);
  const rels = unzipEntry(zip, "word/_rels/document.xml.rels");
  assert.match(rels, /media\/image\d+\.png/);
  assert.match(unzipEntry(zip, "word/document.xml"), /Score by area/);
  const png = zip.indexOf(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  assert.ok(png > 0, "a PNG is stored in the document");
  const plain = renderHealthDocx([r], { charts: false });
  assert.doesNotMatch(unzipEntry(plain, "word/document.xml"), /Score by area/);
  assert.ok(plain.length < zip.length);
});
