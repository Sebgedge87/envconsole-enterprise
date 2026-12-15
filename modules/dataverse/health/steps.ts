import { customerProcesses } from "./deprecated.js";
import { list, result, source, unavailable } from "./source.js";

interface Step {
  sdkmessageprocessingstepid: string;
  mode: number;
  stage: number;
  statecode: number;
  asyncautodelete?: boolean;
  solutionid?: string;
  _eventhandler_value?: string;
  sdkmessageid?: { name?: string };
  sdkmessagefilterid?: { primaryobjecttypecode?: string };
  plugintypeid?: { typename?: string };
  impersonatinguserid?: { fullname?: string; isdisabled?: boolean };
}
interface Image { attributes?: string | null; _sdkmessageprocessingstepid_value?: string }

const BUSY_TABLES = new Set(["email", "activitypointer", "activityparty", "annotation", "task", "phonecall", "appointment", "post", "postfollow", "connection", "principalobjectaccess"]);

/** Inspect registrations without retrieving step configurations or storing names and IDs. */
export const stepConfiguration = source(["integrations.plugin-step-configuration"], "plug-in steps, images and solution publishers",
  async (reader, _, context) => {
    const rows = await customerProcesses<Step>(reader,
      "sdkmessageprocessingsteps?$select=sdkmessageprocessingstepid,mode,stage,statecode,asyncautodelete,solutionid,_eventhandler_value" +
      "&$expand=sdkmessageid($select=name),sdkmessagefilterid($select=primaryobjecttypecode),plugintypeid($select=typename),impersonatinguserid($select=fullname,isdisabled)" +
      "&$filter=customizationlevel eq 1 and ishidden/Value eq false");
    const steps = rows.filter(r => !/^(Microsoft|Mscrm)\./i.test(r.plugintypeid?.typename ?? ""));
    if (!steps.length) return [{ rating: "info", detail: "No customer plug-in steps found." }];
    if (steps.some(s => !s.sdkmessageprocessingstepid || !s.sdkmessageid?.name || !Number.isInteger(s.stage) ||
      ![0, 1].includes(s.mode) || ![0, 1].includes(s.statecode))) return [unavailable("Some plug-in registration details are missing.")];
    if (context.stopped()) throw new Error("Stopped");
    const images = await list<Image>(reader, "sdkmessageprocessingstepimages?$select=attributes,_sdkmessageprocessingstepid_value");
    const ids = new Set(steps.map(s => s.sdkmessageprocessingstepid.toLowerCase()));
    const registrations = new Map<string, number>();
    const counts = {
      "disabled run-as user": 0, "named run-as user": 0, "successful jobs retained": 0,
      "synchronous on busy tables": 0, "inactive steps": 0, "duplicate registrations": 0,
      "images with every column": images.filter(i => ids.has(i._sdkmessageprocessingstepid_value?.toLowerCase() ?? "") && !i.attributes?.trim()).length
    };
    for (const s of steps) {
      const user = s.impersonatinguserid;
      if (user?.isdisabled) counts["disabled run-as user"]++;
      else if (user?.fullname && user.fullname !== "SYSTEM") counts["named run-as user"]++;
      if (s.statecode !== 0) { counts["inactive steps"]++; continue; }
      const message = s.sdkmessageid!.name!;
      const table = s.sdkmessagefilterid?.primaryobjecttypecode ?? "none";
      if (s.mode === 1 && s.asyncautodelete === false) counts["successful jobs retained"]++;
      if (s.mode === 0 && BUSY_TABLES.has(table) && /^(Create|Update|Delete)$/.test(message)) counts["synchronous on busy tables"]++;
      const handler = s.plugintypeid?.typename || s._eventhandler_value;
      if (handler) {
        const key = JSON.stringify([handler, message, table, s.stage, s.mode]).toLowerCase();
        registrations.set(key, (registrations.get(key) ?? 0) + 1);
      }
    }
    for (const n of registrations.values()) if (n > 1) counts["duplicate registrations"] += n;
    const issues = Object.entries(counts).filter(([, n]) => n).map(([label, n]) => label + ": " + n);
    return [result(`${steps.length} customer steps reviewed. ` + (issues.length ? issues.join(", ") + "." : "No issues found."),
      "Review run-as accounts, remove duplicate or unused steps, limit image columns and move suitable work to asynchronous processing.",
      issues.length > 0, counts["disabled run-as user"] > 0)];
  });
