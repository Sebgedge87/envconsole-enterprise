import { zipStore } from "../../../platform/documents/zip.js";
import { HttpError } from "../../../platform/http/server.js";

const schema = "https://developer.microsoft.com/json-schemas/fabric/";
const item = schema + "item/";
const definition = item + "report/definition/";
const model = "Health.SemanticModel";
const report = "Health.Report";

type Type = "string" | "int64" | "dateTime";
const tables: Record<string, Record<string, Type>> = {
  Runs: { run: "string", environment: "string", at: "dateTime", score: "int64", ran: "int64", total: "int64", red: "int64", amber: "int64" },
  Checks: { run: "string", check: "string", title: "string", area: "string", rating: "string", change: "string" }
};
const measures: Record<string, string> = {
  "Full runs": "COUNTROWS(Runs)",
  "Average score": "AVERAGE(Runs[score])",
  "Coverage": "DIVIDE(SUM(Runs[ran]), SUM(Runs[total]))",
  "Red findings": "SUM(Runs[red])",
  "Amber findings": "SUM(Runs[amber])",
  "Findings": "COUNTROWS(Checks)"
};

/** A local Desktop project. Only the current client identifier travels with the connection. */
export function healthProject(client: string, origin: string): Buffer {
  if (!/^http:\/\/(127\.0\.0\.1|localhost|\[::1\]):[0-9]{1,5}$/.test(origin) || !/^[a-z0-9_.-]+$/i.test(client))
    throw new HttpError(400, "Open the local console to create this Power BI project.");
  const files: [string, string][] = [];
  const json = (path: string, data: object) => files.push([path, JSON.stringify(data, null, 2)]);
  json("Health.pbip", { $schema: schema + "pbip/pbipProperties/1.0.0/schema.json", version: "1.0",
    artifacts: [{ report: { path: report } }], settings: { enableAutoRecovery: true } });
  json(model + "/definition.pbism", { $schema: item + "semanticModel/definitionProperties/1.0.0/schema.json", version: "1.0" });
  const queries = Object.entries(tables).map(([name, fields]) => {
    const columns = Object.entries(fields).map(([column, dataType]) => ({
      name: column, dataType, sourceColumn: column, summarizeBy: "none",
      ...(dataType === "dateTime" ? { formatString: "yyyy-MM-dd HH:mm" } : {})
    }));
    const types = columns.map(c => `{"${c.name}", ${c.dataType === "int64" ? "Int64.Type" : c.dataType === "dateTime" ? "type datetime" : "type text"}}`);
    const expression = [
      "let",
      `  Source = Json.Document(Web.Contents("${origin}", [RelativePath="api/health/powerbi", Query=[format="json"], Headers=[#"x-client"="${client}"]])),`,
      `  Rows = Table.FromRecords(Source[${name.toLowerCase()}], {${columns.map(c => JSON.stringify(c.name)).join(", ")}}, MissingField.UseNull),`,
      ...(name === "Runs" ? ['  Utc = Table.TransformColumns(Rows, {{"at", each DateTimeZone.RemoveZone(DateTimeZone.FromText(_)), type datetime}}),'] : []),
      `  Typed = Table.TransformColumnTypes(${name === "Runs" ? "Utc" : "Rows"}, {${types.join(", ")}})`,
      "in Typed"
    ];
    files.push([name + ".pq", expression.join("\n")]);
    return { name, columns, partitions: [{ name, mode: "import", source: { type: "m", expression } }],
      ...(name === "Runs" ? { measures: Object.entries(measures).map(([key, expression]) => ({
        name: key, expression, formatString: key === "Coverage" ? "0.0%" : key === "Average score" ? "0.0" : "#,0"
      })) } : {}) };
  });
  json(model + "/model.bim", { name: "Health", compatibilityLevel: 1567, model: { culture: "en-GB", defaultPowerBIDataSourceVersion: "powerBI_V3",
    tables: queries, relationships: [{ name: "ChecksToRuns", fromTable: "Checks", fromColumn: "run", toTable: "Runs", toColumn: "run" }] } });
  json(report + "/definition.pbir", { $schema: item + "report/definitionProperties/2.0.0/schema.json", version: "4.0", datasetReference: { byPath: { path: "../" + model } } });
  const root = report + "/definition/";
  json(root + "version.json", { $schema: definition + "versionMetadata/1.0.0/schema.json", version: "2.0.0" });
  json(root + "report.json", { $schema: definition + "report/2.0.0/schema.json", themeCollection: {} });
  const pages = ["HealthOverview", "FindingAnalysis"];
  json(root + "pages/pages.json", { $schema: definition + "pagesMetadata/1.0.0/schema.json", pageOrder: pages, activePageName: pages[0] });
  for (const page of pages) {
    const path = root + "pages/" + page + "/";
    const first = page === pages[0];
    json(path + "page.json", { $schema: definition + "page/2.0.0/schema.json", name: page,
      displayName: first ? "Health overview" : "Finding analysis", displayOption: "FitToPage", width: 1280, height: 720 });
    let z = 0;
    const visual = (visualType: string, x: number, y: number, width: number, height: number, roles: Record<string, string[]>) => {
      const name = page + "Visual" + (++z);
      const queryState = Object.fromEntries(Object.entries(roles).map(([role, props]) => [role, { projections: props.map(prop => {
        const [entity, property] = prop.split(".");
        const kind = entity === "Runs" && Object.hasOwn(measures, property!) ? "Measure" : "Column";
        return { field: { [kind]: { Expression: { SourceRef: { Entity: entity } }, Property: property } }, queryRef: prop };
      }) }] ));
      json(path + "visuals/" + name + "/visual.json", { $schema: definition + "visualContainer/2.1.0/schema.json", name,
        position: { x, y, z, width, height, tabOrder: z }, visual: { visualType, query: { queryState } } });
    };
    visual("slicer", 16, 16, 300, 128, { Values: ["Runs.environment"] });
    visual("slicer", 332, 16, 340, 128, { Values: ["Runs.at"] });
    if (first) {
      visual("card", 688, 16, 176, 128, { Values: ["Runs.Full runs"] });
      visual("card", 880, 16, 176, 128, { Values: ["Runs.Average score"] });
      visual("card", 1072, 16, 192, 128, { Values: ["Runs.Coverage"] });
      visual("lineChart", 16, 160, 720, 538, { Category: ["Runs.at"], Series: ["Runs.environment"], Y: ["Runs.Average score"] });
      visual("clusteredColumnChart", 752, 160, 512, 538, { Category: ["Runs.environment"], Y: ["Runs.Red findings", "Runs.Amber findings"] });
    } else {
      visual("slicer", 688, 16, 280, 128, { Values: ["Checks.rating"] });
      visual("slicer", 984, 16, 280, 128, { Values: ["Checks.change"] });
      visual("barChart", 16, 160, 504, 538, { Category: ["Checks.area"], Series: ["Checks.rating"], Y: ["Runs.Findings"] });
      visual("tableEx", 536, 160, 728, 538, { Values: ["Runs.environment", "Runs.at", "Checks.title", "Checks.rating", "Checks.change", "Runs.Findings"] });
    }
  }
  files.push(["README.txt", `Dataverse health · client ${client}
Extract this whole folder. Start the matching local console at ${origin} on this PC.
Use current Power BI Desktop with Power BI projects and enhanced report format enabled.
Open Health.pbip and choose Refresh. Choose Anonymous for this loopback address only.
The local console supplies its own local identity. Do not expose this endpoint to the network.
The report imports up to 100 recent saved runs per environment, excluding partial and stopped runs.
Use the time slicer to select one run. Averages and counts otherwise span the selected runs.
Refresh again after a health check. No automatic cloud refresh is configured.
For an existing report, paste Runs.pq and Checks.pq into separate blank queries in Advanced Editor.
Relate Runs[run] (one) to Checks[run] (many). Times are UTC. Protect saved files as client data.`]);
  return zipStore(files);
}
