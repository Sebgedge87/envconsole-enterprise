import { deflateRawSync, inflateRawSync } from "node:zlib";
import { zipStore } from "./zip.js";

const schema = "https://developer.microsoft.com/json-schemas/fabric/";
const item = schema + "item/";
const definition = item + "report/definition/";
type Type = "string" | "double" | "dateTime" | "boolean";
type Row = Record<string, string | number | boolean | null>;
const DATES = new Set(["RanAt"]);
const typeOf = (rows: Row[], col: string): Type => {
  if (DATES.has(col)) return "dateTime";
  if (rows.some((r) => typeof r[col] === "number")) return "double";
  if (rows.some((r) => typeof r[col] === "boolean")) return "boolean";
  return "string";
};

type Visual = (kind:string,x:number,y:number,width:number,height:number,roles:Record<string,string[]>)=>void;
interface Project {
  title:string; data:Record<string,Row[]>; pages:string[]; overview:string; readme:string;
  numeric?:string[]; measureTable:string; measures:Record<string,string>;
  relationships:{name:string;fromTable:string;fromColumn:string;toTable:string;toColumn:string}[];
  draw:(page:string,first:boolean,visual:Visual)=>void;
}
/** A self-contained Desktop project. Only schema names supplied by code enter M expressions. */
export function staticProject(o:Project):Buffer {
  const {title,data,pages,measures}=o;
  const model=title+".SemanticModel", report=title+".Report";
  const mChunk=(s:string)=>'"'+s.replace(/#/g,"#(#)").replace(/"/g,'""')+'"';
  const mText=(s:string)=>{
    if(s.length<=16000)return mChunk(s);
    const parts:string[]=[];
    for(let i=0;i<s.length;i+=16000)parts.push(mChunk(s.slice(i,i+16000)));
    return parts.join(" & ");
  };
  const files: [string, string][] = [];
  const json = (path: string, data: object) => files.push([path, JSON.stringify(data, null, 2)]);
  json(title+".pbip", { $schema: schema + "pbip/pbipProperties/1.0.0/schema.json", version: "1.0",
    artifacts: [{ report: { path: report } }], settings: { enableAutoRecovery: true } });
  json(model + "/definition.pbism", { $schema: item + "semanticModel/definitionProperties/1.0.0/schema.json", version: "1.0" });
  const queries = Object.keys(data).map((name) => {
    const rows = data[name]!;
    const names = [...new Set(rows.flatMap((r) => Object.keys(r)))];
    const columns = names.map((column) => {
      const dataType = o.numeric?.includes(column) ? "double" : typeOf(rows, column);
      return { name: column, dataType, sourceColumn: column, summarizeBy: "none", ...(dataType === "dateTime" ? { formatString: "yyyy-MM-dd HH:mm" } : {}) };
    });
    const types = columns.map((c) => {
      const textPart = () => {
        if (c.dataType === "double") return "type number";
        if (c.dataType === "dateTime") return "type datetime";
        if (c.dataType === "boolean") return "type logical";
        return "type text";
      };
      return `{"${c.name}", ${textPart()}}`;
    });
    const dated = columns.some((c) => c.dataType === "dateTime");
    const expression = [
      "let",
      // Embedded the way Power BI's own "Enter data" does: deflated JSON as Base64, so it loads offline.
      `  Source = Json.Document(Binary.Decompress(Binary.FromText(${mText(deflateRawSync(Buffer.from(JSON.stringify(rows), "utf8")).toString("base64"))}, BinaryEncoding.Base64), Compression.Deflate), 65001),`,
      `  Rows = Table.FromRecords(Source, {${columns.map((c) => JSON.stringify(c.name)).join(", ")}}, MissingField.UseNull),`,
      ...(dated ? ['  Utc = Table.TransformColumns(Rows, {{"RanAt", each DateTimeZone.RemoveZone(DateTimeZone.FromText(_)), type datetime}}),'] : []),
      `  Typed = Table.TransformColumnTypes(${dated ? "Utc" : "Rows"}, {${types.join(", ")}})`,
      "in Typed"
    ];
    return { name, columns, partitions: [{ name, mode: "import", source: { type: "m", expression } }],
      ...(name === o.measureTable ? { measures: Object.entries(measures).map(([key, expression]) => {
        const formatStringValue = () => {
          if (key === "Average score") return "0.0";
          if (/ GB$/.test(key)) return "#,0.00";
          return "#,0";
        };
        return ({ name: key, expression, formatString: formatStringValue() });
      }) } : {}) };
  });
  json(model + "/model.bim", { name: title, compatibilityLevel: 1567, model: { culture: "en-GB", defaultPowerBIDataSourceVersion: "powerBI_V3",
    tables: queries, relationships:o.relationships } });
  json(report + "/definition.pbir", { $schema: item + "report/definitionProperties/2.0.0/schema.json", version: "4.0", datasetReference: { byPath: { path: "../" + model } } });
  const root = report + "/definition/";
  json(root + "version.json", { $schema: definition + "versionMetadata/1.0.0/schema.json", version: "2.0.0" });
  json(root + "report.json", { $schema: definition + "report/2.0.0/schema.json", themeCollection: {} });
  json(root + "pages/pages.json", { $schema: definition + "pagesMetadata/1.0.0/schema.json", pageOrder: pages, activePageName: pages[0] });
  for (const page of pages) {
    const path = root + "pages/" + page + "/";
    const first = page === pages[0];
    json(path + "page.json", { $schema: definition + "page/2.0.0/schema.json", name: page,
      displayName: first ? o.overview : page, displayOption: "FitToPage", width: 1280, height: 720 });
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
    o.draw(page,first,visual);
  }
  files.push(["README.txt",o.readme]);
  return zipStore(files);
}

/** The data embedded in a project's model.bim text, as JSON text (one array per table, joined), for checking what a project holds. */
export function embeddedData(bimText: string): string {
  const tables = (JSON.parse(bimText) as { model: { tables: { partitions?: { source: { expression: string[] | string } }[] }[] } }).model.tables;
  return tables.flatMap((t) => t.partitions ?? []).map((p) => {
    const m = [p.source.expression].flat().join("\n");
    const inner = /Binary\.FromText\(([\s\S]*?), BinaryEncoding\.Base64\)/.exec(m)?.[1] ?? "";
    return inflateRawSync(Buffer.from(inner.replace(/[" &]/g, ""), "base64")).toString("utf8");
  }).join("\n");
}
