/**
 * Data model (function 4): a list of tables (typed, pasted, or read from an Excel or CSV file) checked
 * against one Dataverse environment: which are there and what they are, and every relationship they
 * take part in, with its cardinality, lookup column and cascade rules. Downloads as an Excel data
 * dictionary or a Mermaid diagram for draw.io and wikis.
 *
 * The logic is the original console's legacy/src/core/datamodel.ts, unchanged, through the bridge.
 * Reads only: table definitions are read with GET. The routes are POST because the list of tables goes
 * in the body; an uploaded file is read and nothing is kept.
 */
import { checkDataModel, cleanTableList, dataModelWorkbook, mermaidDiagram, type ModelReport } from "../../../legacy/src/core/datamodel.js";
import { legacyClient } from "../../../platform/legacy/bridge.js";
import { readXlsx } from "../../../platform/documents/xlsx.js";
import type { RouteCall, RouteHandler } from "../../../platform/http/server.js";
import { HttpError } from "../../../platform/http/server.js";
import type { ModuleManifest } from "../../../platform/kernel/manifest.js";
import { DATAVERSE } from "../../../connectors/dataverse/index.js";

const F = "datamodel";
const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
/** The most rows and columns of each sheet sent back from an uploaded file. */
const SHEET_ROWS = 2000;
const SHEET_COLS = 40;

/** The Data model module's manifest. */
export const DATAMODEL_MANIFEST: ModuleManifest = {
  id: "datamodel",
  version: "1.0.0",
  name: "Data model",
  dependsOn: [],
  permissions: [{ id: "datamodel.read", name: "Check the data model", description: "Check a list of tables against an environment and see their relationships." }],
  features: [{ id: F, name: "Data model", plan: "essentials", useCases: ["datamodel"] }],
  routes: [
    { method: "POST", path: "/api/datamodel/check", permission: "datamodel.read", feature: F, changesClientSystem: false },
    { method: "POST", path: "/api/datamodel/xlsx", permission: "datamodel.read", feature: F, changesClientSystem: false },
    { method: "POST", path: "/api/datamodel/mermaid", permission: "datamodel.read", feature: F, changesClientSystem: false },
    { method: "POST", path: "/api/datamodel/sheets", permission: "datamodel.read", feature: F, changesClientSystem: false }
  ],
  pages: [{ route: "#/datamodel", title: "Data model", group: "Dataverse & Power Platform", permission: "datamodel.read", feature: F }],
  jobs: [],
  reports: [{ id: "datamodel.dictionary", name: "Data dictionary", audience: "client", formats: ["xlsx"], feature: F,
    description: "Tables, columns and relationships for the tables you choose. Choose the tables on the Data model page.",
    page: "#/datamodel" }],
  mcpTools: [],
  useCases: ["datamodel"]
};

/** Checks the environment and tables in the body. */
async function check(c: RouteCall): Promise<{ env: string; envName: string; report: ModelReport }> {
  const b = (c.body ?? {}) as { environment?: unknown; tables?: unknown };
  let names: string[];
  try {
    names = cleanTableList(Array.isArray(b.tables) ? b.tables.map(String) : []);
  } catch (err) {
    throw new HttpError(400, (err as Error).message);
  }
  if (!names.length) throw new HttpError(400, "Add at least one table name.");
  const e = await c.environment(typeof b.environment === "string" ? b.environment : null);
  if (e.kind !== "dataverse") throw new HttpError(400, `${e.name} isn't a Dataverse environment.`);
  const report = await checkDataModel(legacyClient(e, { hub: await c.systems(), connector: DATAVERSE }), names);
  return { env: e.id, envName: e.name, report };
}

const day = () => new Date().toISOString().slice(0, 10);
const safe = (s: string) => s.replace(/[^A-Za-z0-9_-]+/g, "-");

/** The sheets of an uploaded Excel workbook as text, for picking the column of table names. Nothing is kept. */
export function workbookSheets(file: unknown): { sheets: { name: string; rows: string[][] }[] } {
  if (!Buffer.isBuffer(file) || !file.length) throw new HttpError(400, "Send the Excel workbook (.xlsx) as the request body.");
  let sheets;
  try {
    sheets = readXlsx(file);
  } catch (err) {
    throw new HttpError(400, `The file couldn't be read: ${(err as Error).message}.`);
  }
  const out = sheets
    .map((s) => ({ name: s.name, rows: s.rows.slice(0, SHEET_ROWS).map((r) => r.slice(0, SHEET_COLS).map((v) => String(v ?? "").slice(0, 200))) }))
    .filter((s) => s.rows.some((r) => r.some((v) => v.trim())));
  if (!out.length) throw new HttpError(400, "That file has no rows in it.");
  return { sheets: out };
}

/** The Data model module's route handlers. */
export const DATAMODEL_HANDLERS: Record<string, RouteHandler> = {
  "POST /api/datamodel/check": async (c) => {
    const r = await check(c);
    return { ...r.report, env: r.env, diagram: mermaidDiagram(r.report, { withinListOnly: true }) };
  },
  "POST /api/datamodel/xlsx": async (c) => {
    const r = await check(c);
    return { file: dataModelWorkbook(r.report, r.envName), type: XLSX, name: `data-model-${safe(r.env)}-${day()}.xlsx` };
  },
  "POST /api/datamodel/mermaid": async (c) => {
    const r = await check(c);
    const within = (c.body as { within?: unknown }).within !== false;
    return { file: mermaidDiagram(r.report, { withinListOnly: within }), type: "text/plain; charset=utf-8", name: `data-model-${safe(r.env)}-${day()}.mmd` };
  },
  "POST /api/datamodel/sheets": async (c) => workbookSheets(c.body)
};
