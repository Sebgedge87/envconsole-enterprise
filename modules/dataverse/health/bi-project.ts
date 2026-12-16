import { staticProject } from "../../../platform/documents/powerbi.js";
type Row = Record<string, string | number | boolean | null>;
/** The full report's tables (the original console's Power BI tables). */
export type BiTables = { Runs: Row[]; Areas: Row[]; Findings: Row[]; Evidence: Row[]; History: Row[] };
const measures: Record<string, string> = {
  "Environments": "DISTINCTCOUNT(Runs[Environment])",
  "Average score": "AVERAGE(Runs[Score])",
  "Red findings": "SUM(Runs[Red])",
  "Amber findings": "SUM(Runs[Amber])",
  "Passed checks": "SUM(Runs[Passed])",
  "Evidence items": "COUNTROWS(Evidence)"
};
/**
 * A Power BI Desktop project holding a full health check report as static data: runs, areas, every
 * finding, its evidence and the score history. Nothing refreshes; make a new one for newer data.
 */
export function healthProject(client: string, data: BiTables, madeAt: string): Buffer {
  return staticProject({
    title:"Health", data, pages:["HealthOverview","Findings","Evidence"], overview:"Health overview",
    measures, measureTable:"Runs", relationships:[
      { name: "AreasToRuns", fromTable: "Areas", fromColumn: "RunId", toTable: "Runs", toColumn: "RunId" },
      { name: "FindingsToRuns", fromTable: "Findings", fromColumn: "RunId", toTable: "Runs", toColumn: "RunId" },
      { name: "EvidenceToFindings", fromTable: "Evidence", fromColumn: "FindingKey", toTable: "Findings", toColumn: "FindingKey" }
    ],
    draw(page,first,visual) {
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
    },
    readme: `Dataverse health check · ${client} · made ${madeAt.slice(0, 16).replace("T", " ")} UTC
Extract this whole folder and open Health.pbip in Power BI Desktop (Power BI projects enabled).
The data is inside the report: nothing connects or refreshes. Make a new one from the console for newer results.
Pages: Health overview (score, areas, history), Findings (every finding) and Evidence (what each finding is about).
It holds client configuration details: keep it with the client's other documents.`
  });
}
