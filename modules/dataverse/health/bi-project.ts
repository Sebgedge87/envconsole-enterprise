import { zipStore } from "../../../platform/documents/zip.js";

const schema = "https://developer.microsoft.com/json-schemas/fabric/";
const item = schema + "item/";
const definition = item + "report/definition/";
const model = "Health.SemanticModel";
const report = "Health.Report";

type Type = "string" | "double" | "dateTime" | "boolean";
type Row = Record<string, string | number | boolean | null>;
/** The full report's tables (the original console's Power BI tables). */
export type BiTables = { Runs: Row[]; Areas: Row[]; Findings: Row[]; Evidence: Row[]; History: Row[] };
const DATES = new Set(["RanAt"]);
const typeOf = (rows: Row[], col: string): Type => DATES.has(col) ? "dateTime"
  : rows.some((r) => typeof r[col] === "number") ? "double" : rows.some((r) => typeof r[col] === "boolean") ? "boolean" : "string";
const measures: Record<string, string> = {
  "Environments": "DISTINCTCOUNT(Runs[Environment])",
  "Average score": "AVERAGE(Runs[Score])",
  "Red findings": "SUM(Runs[Red])",
  "Amber findings": "SUM(Runs[Amber])",
  "Passed checks": "SUM(Runs[Passed])",
  "Evidence items": "COUNTROWS(Evidence)"
};
/** An M text literal: the data is embedded, so the report needs no connection. */
const mText = (s: string) => '"' + s.replace(/"/g, '""').replace(/\r?\n/g, '#(lf)') + '"';

/**
 * A Power BI Desktop project holding a full health check report as static data: runs, areas, every
 * finding, its evidence and the score history. Nothing refreshes; make a new one for newer data.
 */
export function healthProject(client: string, data: BiTables, madeAt: string): Buffer {
  const files: [string, string][] = [];
  const json = (path: string, data: object) => files.push([path, JSON.stringify(data, null, 2)]);
  json("Health.pbip", { $schema: schema + "pbip/pbipProperties/1.0.0/schema.json", version: "1.0",
    artifacts: [{ report: { path: report } }], settings: { enableAutoRecovery: true } });
  json(model + "/definition.pbism", { $schema: item + "semanticModel/definitionProperties/1.0.0/schema.json", version: "1.0" });
  const queries = (Object.keys(data) as (keyof BiTables)[]).map((name) => {
    const rows = data[name];
    const names = [...new Set(rows.flatMap((r) => Object.keys(r)))];
    const columns = names.map((column) => {
      const dataType = typeOf(rows, column);
      return { name: column, dataType, sourceColumn: column, summarizeBy: "none", ...(dataType === "dateTime" ? { formatString: "yyyy-MM-dd HH:mm" } : {}) };
    });
    const types = columns.map((c) => `{"${c.name}", ${c.dataType === "double" ? "type number" : c.dataType === "dateTime" ? "type datetime" : c.dataType === "boolean" ? "type logical" : "type text"}}`);
    const dated = columns.some((c) => c.dataType === "dateTime");
    const expression = [
      "let",
      `  Source = Json.Document(${mText(JSON.stringify(rows))}),`,
      `  Rows = Table.FromRecords(Source, {${columns.map((c) => JSON.stringify(c.name)).join(", ")}}, MissingField.UseNull),`,
      ...(dated ? ['  Utc = Table.TransformColumns(Rows, {{"RanAt", each DateTimeZone.RemoveZone(DateTimeZone.FromText(_)), type datetime}}),'] : []),
      `  Typed = Table.TransformColumnTypes(${dated ? "Utc" : "Rows"}, {${types.join(", ")}})`,
      "in Typed"
    ];
    return { name, columns, partitions: [{ name, mode: "import", source: { type: "m", expression } }],
      ...(name === "Runs" ? { measures: Object.entries(measures).map(([key, expression]) => ({ name: key, expression, formatString: key === "Average score" ? "0.0" : "#,0" })) } : {}) };
  });
  json(model + "/model.bim", { name: "Health", compatibilityLevel: 1567, model: { culture: "en-GB", defaultPowerBIDataSourceVersion: "powerBI_V3",
    tables: queries, relationships: [
      { name: "AreasToRuns", fromTable: "Areas", fromColumn: "RunId", toTable: "Runs", toColumn: "RunId" },
      { name: "FindingsToRuns", fromTable: "Findings", fromColumn: "RunId", toTable: "Runs", toColumn: "RunId" },
      { name: "EvidenceToFindings", fromTable: "Evidence", fromColumn: "FindingKey", toTable: "Findings", toColumn: "FindingKey" }
    ] } });
  json(report + "/definition.pbir", { $schema: item + "report/definitionProperties/2.0.0/schema.json", version: "4.0", datasetReference: { byPath: { path: "../" + model } } });
  const root = report + "/definition/";
  json(root + "version.json", { $schema: definition + "versionMetadata/1.0.0/schema.json", version: "2.0.0" });
  json(root + "report.json", { $schema: definition + "report/2.0.0/schema.json", themeCollection: {} });
  const pages = ["HealthOverview", "Findings", "Evidence"];
  json(root + "pages/pages.json", { $schema: definition + "pagesMetadata/1.0.0/schema.json", pageOrder: pages, activePageName: pages[0] });
  for (const page of pages) {
    const path = root + "pages/" + page + "/";
    const first = page === pages[0];
    json(path + "page.json", { $schema: definition + "page/2.0.0/schema.json", name: page,
      displayName: first ? "Health overview" : page, displayOption: "FitToPage", width: 1280, height: 720 });
    let z = 0;
    const visual = (visualType: string, x: number, y: number, width: number, height: number, roles: Record<string, string[]>) => {
      const name = page + "Visual" + (++z);
      const queryState = Object.fromEntries(Object.entries(roles).map(([role, props]) => [role, { projections: props.map(prop => {
        const [entity, property] = prop.split(".");
        const kind = Object.hasOwn(measures, property!) ? "Measure" : "Column";
        return { field: { [kind]: { Expression: { SourceRef: { Entity: entity } }, Property: property } }, queryRef: prop };
      }) }] ));
      json(path + "visuals/" + name + "/visual.json", { $schema: definition + "visualContainer/2.1.0/schema.json", name,
        position: { x, y, z, width, height, tabOrder: z }, visual: { visualType, query: { queryState } } });
    };
    visual("slicer", 16, 16, 300, 128, { Values: ["Runs.Environment"] });
    if (first) {
      visual("card", 332, 16, 300, 128, { Values: ["Runs.Average score"] });
      visual("card", 648, 16, 200, 128, { Values: ["Runs.Red findings"] });
      visual("card", 864, 16, 200, 128, { Values: ["Runs.Amber findings"] });
      visual("card", 1080, 16, 184, 128, { Values: ["Runs.Passed checks"] });
      visual("clusteredBarChart", 16, 160, 620, 538, { Category: ["Areas.Area"], Y: ["Areas.Score"] });
      visual("lineChart", 652, 160, 612, 538, { Category: ["History.RanAt"], Series: ["History.Environment"], Y: ["History.Score"] });
    } else if (page === "Findings") {
      visual("slicer", 332, 16, 300, 128, { Values: ["Findings.Rating"] });
      visual("slicer", 648, 16, 300, 128, { Values: ["Findings.AreaId"] });
      visual("tableEx", 16, 160, 1248, 538, { Values: ["Findings.Rating", "Findings.Title", "Findings.Summary", "Findings.Recommendation", "Findings.Effort", "Findings.EvidenceCount"] });
    } else {
      visual("slicer", 332, 16, 600, 128, { Values: ["Findings.Title"] });
      visual("tableEx", 16, 160, 1248, 538, { Values: ["Findings.Title", "Evidence.Item", "Evidence.Detail", "Evidence.Group"] });
    }
  }
  files.push(["README.txt", `Dataverse health check · ${client} · made ${madeAt.slice(0, 16).replace("T", " ")} UTC
Extract this whole folder and open Health.pbip in Power BI Desktop (Power BI projects enabled).
The data is inside the report: nothing connects or refreshes. Make a new one from the console for newer results.
Pages: Health overview (score, areas, history), Findings (every finding) and Evidence (what each finding is about).
It holds client configuration details: keep it with the client's other documents.`]);
  return zipStore(files);
}
