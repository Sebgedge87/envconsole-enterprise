// Lists every Microsoft endpoint each function (module) can call, read from the code, not run.
// Usage: node scripts/api-endpoints.mjs [out.json]   (default docs/api-endpoints.json)
//
// How it works: the TypeScript compiler reads the project with its type checker. For each module in
// apps/modules.ts (and the admin module) it starts from every route handler, job, overview tile and
// change runner, follows each function, method and constant they reach, and collects the addresses
// found there: the path given to a reader call (get, all, getAll, text, armGet, azureGet, graphGet,
// writer send/request) and any string shaped like a Microsoft address (an OData query, an
// api-version or a Microsoft host). Paths are normalised the way the call meter names them
// (platform/connect/meter.ts endpointOf), so the list lines up with measured calls.
import ts from "typescript";
import { writeFileSync } from "node:fs";
import { resolve, relative, sep } from "node:path";

const root = resolve(import.meta.dirname, "..");
const out = resolve(root, process.argv[2] ?? "docs/api-endpoints.json");
const cfg = ts.getParsedCommandLineOfConfigFile(resolve(root, "tsconfig.json"), {}, { ...ts.sys, onUnRecoverableConfigFileDiagnostic: (d) => { throw new Error(ts.flattenDiagnosticMessageText(d.messageText, "\n")); } });
const program = ts.createProgram(cfg.fileNames, cfg.options);
const checker = program.getTypeChecker();
const rel = (f) => relative(root, f).split(sep).join("/");
const ours = (f) => !f.isDeclarationFile && !rel(f.fileName).startsWith("test/") && !rel(f.fileName).includes("/test/") && !rel(f.fileName).startsWith("node_modules") && !rel(f.fileName).includes("/demo/");

/** Reader and writer methods whose first argument (or second, for method-first calls) is the address. */
const PATH_FIRST = new Set(["get", "all", "getAll", "text", "armGet", "azureGet", "graphGet", "graphAll", "getText"]);
const METHOD_FIRST = new Set(["send", "request", "requestAbsolute"]);
/** Declarations not followed: the transport itself, which only joins a base to the path it is given. */
const TRANSPORT = /^(platform\/connect\/|platform\/changes\/writer\.ts|platform\/http\/|platform\/storage\/)/;
const MS_HOST = /https:\/\/([a-z0-9.-]*\.)?(microsoft\.com|azure\.com|azure\.net|dynamics\.com|sharepoint\.com|applicationinsights\.io|powerplatform\.com|office\.com|office365\.com|windows\.net|powerapps\.com)/i;
const ODATA = /[?&]\$(select|filter|top|expand|apply|orderby|count|search)=|fetchXml=|api-version=/;
/** Links people open (portals, docs), not API calls. */
const PORTAL = /https:\/\/(admin\.powerplatform\.microsoft\.com|make\.powerapps\.com|make\.powerautomate\.com|portal\.azure\.com|entra\.microsoft\.com|admin\.microsoft\.com|learn\.microsoft\.com|docs\.microsoft\.com|go\.microsoft\.com|aka\.ms|businesscentral\.dynamics\.com\/\?|admin\.teams|security\.microsoft\.com|compliance\.microsoft\.com|myapps|support\.microsoft|www\.microsoft\.com|msrc\.microsoft\.com\/update-guide|developer\.microsoft\.com|json-schemas)|main\.aspx/i;
const SIGN_IN = /login\.microsoftonline\.com|login\.windows\.net|\/oauth2\//i;

function resolveSym(node) {
  let s = checker.getSymbolAtLocation(node);
  if (s && s.flags & ts.SymbolFlags.Alias) { try { s = checker.getAliasedSymbol(s); } catch { /* keep */ } }
  return s;
}

/** The text of a string-ish expression, with `${x}` written as `{x}` and constants inlined. */
function render(e, depth = 0) {
  if (!e || depth > 6) return undefined;
  if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) return e.text;
  if (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isNonNullExpression(e)) return render(e.expression, depth);
  if (ts.isTemplateExpression(e)) return e.head.text + e.templateSpans.map((s) => sub(s.expression, depth) + s.literal.text).join("");
  if (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const l = render(e.left, depth + 1) ?? sub(e.left, depth), r = render(e.right, depth + 1) ?? sub(e.right, depth);
    return l + r;
  }
  if (ts.isIdentifier(e)) {
    const d = resolveSym(e)?.valueDeclaration;
    if (d && ts.isVariableDeclaration(d) && d.initializer && ts.getCombinedNodeFlags(d) & ts.NodeFlags.Const) return render(d.initializer, depth + 1);
  }
  return undefined;
}
function sub(e, depth) {
  if (ts.isCallExpression(e) && ts.isIdentifier(e.expression) && /^(encodeURIComponent|encodeURI|String|esc|quote|odataString)$/.test(e.expression.text) && e.arguments[0]) return sub(e.arguments[0], depth);
  const r = render(e, depth + 1);
  if (r !== undefined) return r;
  const name = (ts.isPropertyAccessExpression(e) ? e.name.text : ts.isIdentifier(e) ? e.text : ts.isCallExpression(e) ? (ts.isPropertyAccessExpression(e.expression) ? e.expression.name.text : e.expression.getText()) : "x").slice(0, 24);
  return `{${name}}`;
}

const GUID = /^[{(]?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}[)}]?$/i;
const SKIP = /^(api|data|v\d+(\.\d+)*|beta)$/i;
const BASE_SUB = /^\{(base|root|url|host|origin|org|api|endpoint|resource|address|site|siteUrl|env|environment|tenant|baseUrl|apiBase|BASE|ROOT|GRAPH|ARM|instance|web|server|vault|uri|u|b|next|link|nextLink)\}$/i;
/** The endpoint name, as the call meter writes it. */
function endpoint(raw) {
  let t = raw.replace(/^https?:\/\/[^/{]+/i, "");
  t = t.split("?")[0].split("#")[0];
  const parts = t.split("/").filter(Boolean);
  while (parts.length && BASE_SUB.test(parts[0])) parts.shift();
  const segs = parts.filter((s) => !SKIP.test(s)).map((s) => {
    if (GUID.test(s) || /^\d+$/.test(s) || /^\{[^}]*(id|Id|ID|guid|key|Key|sub|subscription)\}$/.test(s)) return "{id}";
    const open = s.indexOf("(");
    return (open > 0 ? `${s.slice(0, open)}()` : s).replace(/[^A-Za-z0-9_.(){}@$-]/g, "").slice(0, 60);
  });
  return segs.slice(0, 6).join("/") || "/";
}
function hostOf(raw) { const m = /^https?:\/\/([^/{]+)/i.exec(raw); return m ? m[1].toLowerCase() : undefined; }

const GRAPHY = /^(users|groups|subscribedSkus|servicePrincipals|applications|organization|directoryRoles|auditLogs|reports|admin\/serviceAnnouncement|identity|policies|security|drives|me|domains|roleManagement|deviceManagement|directory|communications)\b/;
/** Which Microsoft service an address belongs to: by host or path shape, then by the reader it is read through, then by file. */
function service(raw, file, hint) {
  const t = raw, path = endpoint(raw);
  if (/management\.azure\.com|(^|\/|\})subscriptions(\/|$|\?)/i.test(t)) return "Azure Resource Manager";
  if (/api\.bap\.microsoft\.com|api\.powerplatform\.com|api\.flow\.microsoft\.com|api\.powerapps\.com|Microsoft\.(BusinessAppPlatform|PowerApps|ProcessSimple)|scopes\/admin/i.test(t)) return "Power Platform admin";
  if (/graph\.microsoft\.com|^\/?(v1\.0|beta)\//i.test(t)) return "Microsoft Graph";
  if (/openai\.azure\.com|openai\/deployments/i.test(t)) return "Azure OpenAI (Assistant model)";
  if (/vault\.azure\.net|^\{vault/i.test(t)) return "Key Vault";
  if (/applicationinsights\.io|api\.loganalytics/i.test(t)) return "Application Insights";
  if (/\/feed\b|\/rss\b|\.rss|\/blog\//i.test(t)) return "Microsoft public feeds";
  if (/msrc|cvrf/i.test(t)) return "MSRC security updates";
  if (/releaseplans|releaseplanner/i.test(t)) return "Release planner (public)";
  if (/globaldisco|discovery\/v2/i.test(t)) return "Dataverse discovery";
  if (/businesscentral|(^|\/|\})companies\b|applications\/BusinessCentral/i.test(t)) return "Business Central";
  if (/sharepoint\.com|_api\//i.test(t)) return "SharePoint";
  if (hint) return hint;
  if (/api-version=/i.test(t)) return /azure/i.test(rel(file)) || path.startsWith("{") ? "Azure Resource Manager" : "Power Platform admin";
  const f = rel(file);
  if (/business-?central|bcread/i.test(f)) return "Business Central";
  if (/sharepoint|spread/i.test(f)) return "SharePoint";
  if (/msrc/i.test(f)) return "MSRC security updates";
  if (/app-?insights/i.test(f)) return "Application Insights";
  if (/(graph|licen|entragroups|tenant\/)/i.test(f) && GRAPHY.test(path)) return "Microsoft Graph";
  return "Dataverse Web API";
}
function safeType(n) { try { return checker.typeToString(checker.getTypeAtLocation(n)); } catch { return ""; } }
/** The service a call's reader points at, from its name, type and how it was made. */
function readerHint(call) {
  const callee = call.expression;
  const name = ts.isPropertyAccessExpression(callee) ? callee.name.text : ts.isIdentifier(callee) ? callee.text : "";
  if (name === "armGet") return "Azure Resource Manager";
  if (name === "graphGet" || name === "graphAll") return "Microsoft Graph";
  const recv = ts.isPropertyAccessExpression(callee) ? callee.expression : ts.isIdentifier(callee) ? callee : undefined;
  if (!recv) return undefined;
  let text = recv.getText();
  try { text += " " + checker.typeToString(checker.getTypeAtLocation(recv)); } catch { /* none */ }
  const d = ts.isIdentifier(recv) ? resolveSym(recv)?.valueDeclaration : undefined;
  if (d && (ts.isVariableDeclaration(d) || ts.isParameter(d))) text += " " + (d.initializer?.getText() ?? "") + " " + (d.type?.getText() ?? "");
  if (/adminReader|POWER_AUTOMATE|\bbap/i.test(text)) return "Power Platform admin";
  if (/azureReader|\bARM\b|AzureDeps/.test(text)) return "Azure Resource Manager";
  if (/siteReader|SharePoint/i.test(text)) return "SharePoint";
  if (/graph/i.test(text)) return "Microsoft Graph";
  if (/\bbc|BcRead|central/i.test(text)) return "Business Central";
  if (/sharepoint|\bsp\b|SpRead|spread/i.test(text)) return "SharePoint";
  if (/insight/i.test(text)) return "Application Insights";
  if (/dataverse|DataverseClient|\bdv\b|DATAVERSE/i.test(text)) return "Dataverse Web API";
  return undefined;
}
/** The nearest call an address is passed to (directly or inside a template or join). */
function enclosingCall(x) {
  for (let p = x.parent, i = 0; p && i < 4; p = p.parent, i++) if (ts.isCallExpression(p)) return p; else if (!(ts.isTemplateSpan(p) || ts.isTemplateExpression(p) || ts.isBinaryExpression(p) || ts.isParenthesizedExpression(p))) return undefined;
  return undefined;
}

/**
 * Fills in `{param}` from the literal arguments of every call of the enclosing helper in the same file,
 * e.g. list("App Service", "Microsoft.Web/sites", …) for `/providers/${provider}`.
 */
function expandParams(node, raw) {
  let f = node.parent;
  while (f && !(ts.isArrowFunction(f) || ts.isFunctionExpression(f) || ts.isFunctionDeclaration(f) || ts.isMethodDeclaration(f))) f = f.parent;
  if (!f) return [raw];
  const nameNode = ts.isFunctionDeclaration(f) || ts.isMethodDeclaration(f) ? f.name : ts.isVariableDeclaration(f.parent) ? f.parent.name : undefined;
  const sym = nameNode && checker.getSymbolAtLocation(nameNode);
  if (!sym) return [raw];
  let out = [raw];
  f.parameters.forEach((prm, i) => {
    if (!ts.isIdentifier(prm.name) || !raw.includes(`{${prm.name.text}}`)) return;
    const values = new Set();
    const look = (n) => {
      if (ts.isCallExpression(n)) {
        const c = ts.isIdentifier(n.expression) ? n.expression : ts.isPropertyAccessExpression(n.expression) ? n.expression.name : undefined;
        if (c && checker.getSymbolAtLocation(c) === sym && n.arguments[i]) { const v = render(n.arguments[i]); if (v !== undefined) values.add(v); }
      }
      ts.forEachChild(n, look);
    };
    look(node.getSourceFile());
    if (values.size) out = out.flatMap((r) => [...values].map((v) => r.split(`{${prm.name.text}}`).join(v)));
  });
  return out;
}

/** Follows everything reachable from a start node and returns the endpoints found. */
function scan(startNodes) {
  const seen = new Set(), found = new Map(), runtime = new Set();
  const queue = [...startNodes];
  const add = (raw0, node, method, hint) => { for (const raw of raw0 ? expandParams(node, raw0) : []) addOne(raw, node, method, hint); };
  const addOne = (raw, node, method, hint) => {
    if (!raw || SIGN_IN.test(raw) || (PORTAL.test(raw) && !/\/feed\b|\/rss\b/i.test(raw)) || /\s/.test(raw.split("?")[0]) || /example\./i.test(raw)) return;
    if (/^https?:\/\//i.test(raw) && !MS_HOST.test(raw)) return;
    const ep = endpoint(raw);
    if (ep === "/" || /^(\{[^}]*\}\/?)+$/.test(ep)) { runtime.add(fnName(node)); return; }
    const file = node.getSourceFile().fileName;
    const svc = service(raw, file, hint);
    const m = (method ?? "GET").toUpperCase();
    const key = `${svc}|${m}|${ep}`;
    if (!found.has(key)) found.set(key, { service: svc, method: m, path: ep, host: hostOf(raw), from: new Set() });
    found.get(key).from.add(`${rel(file)}:${node.getSourceFile().getLineAndCharacterOfPosition(node.getStart()).line + 1}`);
  };
  const leafArgs = new Set();
  while (queue.length) {
    const n = queue.pop();
    if (!n || seen.has(n)) continue;
    seen.add(n);
    const visit = (x) => {
      if (ts.isCallExpression(x)) {
        const callee = x.expression;
        const name = ts.isPropertyAccessExpression(callee) ? callee.name.text : ts.isIdentifier(callee) ? callee.text : undefined;
        const callable = name && ts.isIdentifier(callee) && !PATH_FIRST.has(name) && /BcRead|GraphRead|SpRead/.test(safeType(callee));
        if (name && (PATH_FIRST.has(name) || METHOD_FIRST.has(name) || name === "update" || callable)) {
          const recv = ts.isPropertyAccessExpression(callee) ? callee.expression : undefined;
          const isMapGet = name === "get" && recv && /Map|Set|headers|params|searchParams|cache|store|byId|index/i.test(checker.typeToString(checker.getTypeAtLocation(recv)) + recv.getText());
          if (!isMapGet) {
            const methodFirst = METHOD_FIRST.has(name);
            const pathArg = x.arguments[methodFirst ? 1 : 0];
            const method = methodFirst ? render(x.arguments[0]) : name === "update" ? "PATCH" : "GET";
            if (pathArg) {
              leafArgs.add(pathArg);
              const r = render(pathArg);
              if (r !== undefined) add(r, pathArg, method, readerHint(x));
              else if (name !== "get" && name !== "update" && (!ts.isIdentifier(pathArg) || !/url|next|link/i.test(pathArg.text))) runtime.add(fnName(x));
            }
          }
        }
      }
      if ((ts.isStringLiteral(x) || ts.isNoSubstitutionTemplateLiteral(x) || ts.isTemplateExpression(x)) && !leafArgs.has(x) && !inLeafArg(x)) {
        const r = render(x);
        if (r && (ODATA.test(r) || MS_HOST.test(r))) { const c = enclosingCall(x); add(r, x, methodNear(x), c && readerHint(c)); }
      }
      if (ts.isIdentifier(x) || ts.isPrivateIdentifier(x)) follow(x);
      ts.forEachChild(x, visit);
    };
    const inLeafArg = (x) => { for (let p = x.parent; p; p = p.parent) { if (leafArgs.has(p)) return true; if (ts.isCallExpression(p)) return false; } return false; };
    const follow = (id) => { for (const d of resolveSym(id)?.declarations ?? []) followDecl(d); };
    const followDecl = (d) => {
      {
        if (seen.has(d)) return;
        seen.add(d);
        const sf = d.getSourceFile();
        if (!ours(sf) || TRANSPORT.test(rel(sf.fileName)) || rel(sf.fileName).startsWith("apps/web/")) return;
        if (ts.isFunctionDeclaration(d) || ts.isMethodDeclaration(d) || ts.isConstructorDeclaration(d) || ts.isGetAccessor(d)) { if (d.body) queue.push(d.body); }
        else if (ts.isVariableDeclaration(d) && d.initializer) queue.push(d.initializer);
        else if (ts.isPropertyAssignment(d)) queue.push(d.initializer);
        else if (ts.isShorthandPropertyAssignment(d)) { const v = checker.getShorthandAssignmentValueSymbol(d); for (const vd of v?.declarations ?? []) if (vd !== d) followDecl(vd); }
        else if (ts.isPropertyDeclaration(d) && d.initializer) queue.push(d.initializer);
        else if (ts.isClassDeclaration(d)) { for (const m of d.members) if (ts.isConstructorDeclaration(m) && m.body) queue.push(m.body); }
      }
    };
    visit(n);
  }
  return { found, runtime };
}
/** The HTTP method written next to an address, e.g. { method: "PATCH", url }. */
function methodNear(x) {
  for (let p = x.parent, i = 0; p && i < 3; p = p.parent, i++) {
    if (ts.isObjectLiteralExpression(p)) {
      const m = p.properties.find((q) => ts.isPropertyAssignment(q) && q.name.getText() === "method");
      const r = m && render(m.initializer);
      if (r && /^(GET|POST|PATCH|PUT|DELETE)$/i.test(r)) return r;
    }
  }
  return "GET";
}
function fnName(node) {
  for (let p = node; p; p = p.parent) {
    if ((ts.isFunctionDeclaration(p) || ts.isMethodDeclaration(p)) && p.name) return `${p.name.getText()} (${rel(p.getSourceFile().fileName)})`;
    if (ts.isVariableDeclaration(p) && ts.isIdentifier(p.name)) return `${p.name.text} (${rel(p.getSourceFile().fileName)})`;
    if (ts.isPropertyAssignment(p) && p.name) return `${p.name.getText().replace(/"/g, "")} (${rel(p.getSourceFile().fileName)})`;
  }
  return rel(node.getSourceFile().fileName);
}

// ---- start points from apps/modules.ts ------------------------------------------------------------
const modulesFile = program.getSourceFile(resolve(root, "apps/modules.ts"));
const adminFile = program.getSourceFile(resolve(root, "platform/admin/admin.ts"));
const decl = (id) => { const s = resolveSym(id); const d = s?.valueDeclaration ?? s?.declarations?.[0]; return d; };
const initOf = (expr) => {
  if (ts.isIdentifier(expr)) { const d = decl(expr); return d && ts.isVariableDeclaration(d) ? d.initializer : undefined; }
  if (ts.isCallExpression(expr)) { // HANDLERS(point): the object the function returns
    const d = decl(ts.isIdentifier(expr.expression) ? expr.expression : expr.expression.name);
    const body = d && (ts.isVariableDeclaration(d) ? d.initializer : d);
    let ret;
    const look = (n) => { if (ts.isReturnStatement(n) && n.expression && ts.isObjectLiteralExpression(n.expression)) ret ??= n.expression; ts.forEachChild(n, look); };
    if (body && (ts.isArrowFunction(body) || ts.isFunctionExpression(body) || ts.isFunctionDeclaration(body))) {
      if (ts.isObjectLiteralExpression(body.body)) return body.body;
      if (ts.isParenthesizedExpression(body.body) && ts.isObjectLiteralExpression(body.body.expression)) return body.body.expression;
      look(body.body ?? body);
    }
    return ret ?? body;
  }
  return expr;
};
/** Named start points of a handlers/jobs/tiles/runners value: one per property where it is an object. */
function entries(expr, kind, depth = 0) {
  let init = initOf(expr);
  while (init && (ts.isAsExpression(init) || ts.isSatisfiesExpression?.(init) || ts.isParenthesizedExpression(init))) init = init.expression;
  if (init && ts.isObjectLiteralExpression(init)) {
    return init.properties.flatMap((p) => {
      if (ts.isSpreadAssignment(p)) return depth < 4 ? entries(p.expression, kind, depth + 1) : [];
      const name = p.name ? p.name.getText().replace(/^["'`]|["'`]$/g, "") : "?";
      const node = ts.isPropertyAssignment(p) ? p.initializer : p;
      if (kind === "runner" && ts.isPropertyAssignment(p) && !ts.isObjectLiteralExpression(p.initializer)) {
        const inner = initOf(p.initializer);
        if (inner && ts.isObjectLiteralExpression(inner)) return entries(p.initializer, kind, depth + 1).map((e) => ({ ...e, name: `${name}${e.name}` }));
      }
      return [{ kind, name, node: ts.isShorthandPropertyAssignment(p) ? p.name : node }];
    });
  }
  if (init && ts.isCallExpression(init)) { // Object.fromEntries(Object.entries(ROUTES).map(...))
    let inner;
    const look = (n) => { if (!inner && ts.isIdentifier(n)) { const i = initOf(n); if (i && ts.isObjectLiteralExpression(i)) inner = n; } ts.forEachChild(n, look); };
    look(init);
    if (inner) return entries(inner, kind, depth + 1).map((e) => ({ ...e, extra: init }));
  }
  return init ? [{ kind, name: "(all)", node: init }] : [];
}
function manifestInfo(expr) {
  const i = initOf(expr);
  const prop = (k) => { const p = i && ts.isObjectLiteralExpression(i) ? i.properties.find((q) => ts.isPropertyAssignment(q) && q.name.getText() === k) : undefined; return p ? render(p.initializer) : undefined; };
  return { id: prop("id") ?? expr.getText(), name: prop("name") ?? prop("title") };
}

const list = [];
const coreDecl = modulesFile.statements.filter(ts.isVariableStatement).flatMap((s) => [...s.declarationList.declarations]).find((d) => d.name.getText() === "CORE_MODULES");
const arr = coreDecl.initializer;
const adminId = adminFile.statements.filter(ts.isVariableStatement).flatMap((s) => [...s.declarationList.declarations]);
const adminM = adminId.find((d) => d.name.getText() === "ADMIN_MANIFEST"), adminH = adminId.find((d) => d.name.getText() === "ADMIN_HANDLERS");
list.push({ manifest: adminM.name, parts: [["handlers", adminH.name]] });
for (const el of arr.elements) {
  if (!ts.isObjectLiteralExpression(el)) continue;
  const get = (k) => el.properties.find((p) => ts.isPropertyAssignment(p) && p.name.getText() === k)?.initializer;
  list.push({ manifest: get("manifest"), parts: ["handlers", "jobs", "tiles", "runners"].filter(get).map((k) => [k, get(k)]) });
}

/** Why a function has no Microsoft endpoints of its own. */
const NO_CALLS = {
  admin: "Reads and writes only the console's own store (clients, environments, people, settings).",
  journeys: "Also reads each marketing table it finds (journeys, emails, text and push messages, segments, triggers, compliance profiles, consent, domains, quotas) by its entity set name, which comes from the table list, so the paths aren't fixed in the code.",
  delivery: "Calls the console's own report routes (each report's function makes the Microsoft calls) and posts a note to the Teams webhook address you give it."
};
const KIND = { handlers: "route", jobs: "job", tiles: "tile", runners: "runner" };
const result = { generated: new Date().toISOString().slice(0, 10), note: "Read from the code by scripts/api-endpoints.mjs. Each endpoint is one the function can call; how many calls it makes depends on the data and the buttons used.", modules: [] };
for (const m of list) {
  const info = manifestInfo(m.manifest);
  const starts = m.parts.flatMap(([k, v]) => entries(v, KIND[k]));
  const all = new Map(); const runtime = new Set();
  const byStart = [];
  for (const s of starts) {
    const { found, runtime: rt } = scan([s.node, ...(s.extra ? [s.extra] : [])]);
    for (const r of rt) runtime.add(r);
    if (!found.size) continue;
    byStart.push({ kind: s.kind, name: s.name, endpoints: [...found.values()].map((e) => `${e.method} ${e.path}`).sort() });
    for (const [k, e] of found) { const prev = all.get(k); if (prev) { for (const f of e.from) prev.from.add(f); if (s.kind === "runner") prev.runner = true; else prev.read = true; } else all.set(k, { ...e, runner: s.kind === "runner", read: s.kind !== "runner" }); }
  }
  const services = {};
  for (const e of [...all.values()].sort((a, b) => a.path.localeCompare(b.path))) {
    (services[e.service] ??= []).push({ method: e.method, path: e.path, change: e.method !== "GET", ...(e.runner && !e.read ? { onlyWhenApproved: true } : {}), ...(e.host ? { host: e.host } : {}), from: [...e.from].sort()[0] });
  }
  result.modules.push({ id: info.id, name: info.name, endpointCount: all.size, services, startPoints: byStart, ...(NO_CALLS[info.id] ? { note: NO_CALLS[info.id] } : {}) });
}
writeFileSync(out, JSON.stringify(result, null, 1) + "\n");
const empty = result.modules.filter((m) => !m.endpointCount && !m.note).map((m) => m.id);
console.log(`${result.modules.length} functions, ${result.modules.reduce((n, m) => n + m.endpointCount, 0)} endpoints → ${rel(out)}`);
for (const m of result.modules) console.log(`  ${m.id.padEnd(22)} ${String(m.endpointCount).padStart(4)}  ${Object.entries(m.services).map(([s, l]) => `${s} ${l.length}`).join(", ")}`);
if (empty.length) console.log(`No endpoints found: ${empty.join(", ")}`);
