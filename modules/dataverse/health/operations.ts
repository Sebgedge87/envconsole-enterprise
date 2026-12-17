import { customerProcesses } from "./deprecated.js";
import { list, result, source, unavailable } from "./source.js";

const since = (days: number) => new Date(Date.now() - days * 86400000).toISOString();
const firstParty = /^(Microsoft|Mscrm)\./i;
type Step = { solutionid?: string; mode: number; filteringattributes?: string; sdkmessageid: { name: string }; plugintypeid?: { typename: string } };

const steps = source(["design.plugin-steps-without-filtering-attributes", "design.plugins-on-retrieve"],
  "plug-in registrations, messages and publishers", async (reader) => {
    const all = await customerProcesses<Step>(reader,
      "sdkmessageprocessingsteps?$select=mode,filteringattributes,solutionid&$expand=sdkmessageid($select=name),plugintypeid($select=typename)&$filter=customizationlevel eq 1 and ishidden/Value eq false and statecode eq 0");
    const custom = all.filter((s) => !firstParty.test(s.plugintypeid?.typename ?? ""));
    const updates = custom.filter((s) => s.sdkmessageid.name === "Update" && !s.filteringattributes?.trim()).length;
    const reads = custom.filter((s) => s.mode === 0 && ["Retrieve", "RetrieveMultiple"].includes(s.sdkmessageid.name)).length;
    return [result(`${updates} Update steps run for every field change.`, "Limit each step to the fields it uses.", updates > 0, updates >= 10, "Red at 10 or more. Amber from 1 to 9."),
      result(`${reads} synchronous steps run when records are read.`, "Review the impact on form and list loading times.", reads > 0)];
  });

const tracing = source(["security.plugin-trace-log-level", "processes.plugin-errors", "processes.slow-synchronous-plugins"],
  "organisation settings and plug-in traces", async (reader, selected) => {
    const settings = await reader.get<{ value: { plugintracelogsetting: number }[] }>("organizations?$select=plugintracelogsetting");
    const level = settings.value[0]?.plugintracelogsetting;
    if (level == null || ![0, 1, 2].includes(level)) throw new Error("Missing setting");
    const setting = result(`Tracing is set to ${["Off", "Exceptions", "All"][level]}.`, "Use Exceptions outside troubleshooting.", level === 2);
    if (!selected.has("processes.plugin-errors") && !selected.has("processes.slow-synchronous-plugins")) return [setting];
    if (!level) {
      const off = unavailable("Plug-in tracing is off. No trace history can be assessed.");
      return [setting, off, off];
    }
    const traces = await list<{ typename?: string; performanceexecutionduration?: number; mode: number; exceptiondetails?: string }>(reader,
      "plugintracelogs?$select=typename,performanceexecutionduration,mode,exceptiondetails&$filter=createdon ge " + since(7) + "&$orderby=createdon desc", 5000)
      .catch(() => undefined);
    if (!traces) return [setting];
    const custom = traces.filter((t) => !firstParty.test(t.typename ?? ""));
    const errors = custom.filter((t) => t.exceptiondetails?.trim()).length;
    const durations = custom.filter((t) => t.mode !== 1 && t.performanceexecutionduration != null).map((t) => t.performanceexecutionduration!);
    const worst = Math.max(0, ...durations);
    const valueFor = () => {
      if (!durations.length) return unavailable("No synchronous run durations were recorded in seven days.");
      return result(`Longest recorded synchronous run in seven days was ${worst / 1000} seconds.${level === 1 ? " Only exceptions were recorded." : ""}`,
        "Move slow work outside the save transaction.", worst >= 10000, worst >= 60000);
    };
    return [setting, result(`${errors} recorded plug-in errors in seven days.`, "Review repeated exceptions in the trace log.", errors > 0, errors >= 50, "Red at 50 or more. Amber from 1 to 49."),
      valueFor()];
  });

const imports = source(["configuration.solution-import-failures"], "solution import history", async (reader) => {
  const jobs = await list<{ completedon?: string; progress?: number; solutionname?: string }>(reader,
    "importjobs?$select=solutionname,progress,completedon&$filter=createdon ge " + since(30) + "&$orderby=createdon desc", 2000);
  const failed = jobs.filter((j) => j.completedon && (j.progress ?? 0) < 100);
  const repeated = new Set(failed.map((j) => j.solutionname || "")).size < failed.length;
  return [result(`${failed.length} failed imports in 30 days.${repeated ? " A solution failed more than once." : ""}`,
    "Open solution history and review the import logs for missing dependencies.", !!failed.length, repeated)];
});

type Mailbox = { incomingemaildeliverymethod: number; outgoingemaildeliverymethod: number; incomingemailstatus: number;
  outgoingemailstatus: number; emailrouteraccessapproval: number };
const mail = source(["processes.server-side-sync-mailboxes"], "mailboxes", async (reader) => {
  const rows = await list<Mailbox>(reader,
    "mailboxes?$select=emailrouteraccessapproval,incomingemailstatus,outgoingemailstatus,incomingemaildeliverymethod,outgoingemaildeliverymethod&$filter=statecode eq 0");
  const sync = rows.filter((m) => m.incomingemaildeliverymethod === 2 || m.outgoingemaildeliverymethod === 2);
  if (!sync.length) return [unavailable("No active mailboxes use server-side synchronisation.")];
  const failed = sync.filter((m) => (m.incomingemaildeliverymethod === 2 && m.incomingemailstatus === 2) ||
    (m.outgoingemaildeliverymethod === 2 && m.outgoingemailstatus === 2)).length;
  const pending = sync.filter((m) => [0, 2, 3].includes(m.emailrouteraccessapproval)).length;
  return [result(`Of ${sync.length} mailboxes, ${failed} are failing and ${pending} lack approval.`,
    "Review approval status and mailbox alerts.", failed + pending > 0, failed >= 10)];
});

interface Job {
  name?: string;
  operationtype?: number;
  statuscode: number;
  statecode: number;
  createdon: string;
  _owningextensionid_value?: string;
}
const peopleJobs = new Set([2, 3, 4, 5, 7, 8, 11, 13, 38, 50, 51, 52, 59]);
const jobs = source(["processes.failed-system-jobs", "processes.stuck-system-jobs"],
  "system jobs, workflows, plug-in registrations and publishers", async (reader) => {
    const now = Date.now();
    const twoHoursAgo = new Date(now - 7200000).toISOString();
    const recent = await list<Job>(reader,
      "asyncoperations?$select=name,operationtype,statuscode,statecode,createdon,_owningextensionid_value&$filter=createdon ge " +
      since(30) + " and (statuscode eq 31 or statecode eq 1 or statecode eq 0 or (statuscode eq 20 and startedon le " +
      twoHoursAgo + "))&$orderby=createdon desc", 5000);
    const workflows = recent.some((j) => j.operationtype === 10)
      ? await customerProcesses<{ name: string; solutionid?: string }>(reader,
        "workflows?$select=name,solutionid&$filter=type eq 1 and category eq 0") : [];
    const names = new Set(workflows.map((w) => w.name.toLowerCase()));
    const registrations = recent.some((j) => j.operationtype === 1)
      ? await customerProcesses<{ sdkmessageprocessingstepid: string; solutionid?: string; plugintypeid?: { typename: string } }>(reader,
        "sdkmessageprocessingsteps?$select=sdkmessageprocessingstepid,solutionid&$expand=plugintypeid($select=typename)&$filter=customizationlevel eq 1 and ishidden/Value eq false") : [];
    const ids = new Set(registrations.filter((r) => !firstParty.test(r.plugintypeid?.typename ?? ""))
      .map((r) => r.sdkmessageprocessingstepid.toLowerCase()));
    const ours = recent.filter((j) => {
      if (j.operationtype === 10) return names.has(j.name?.toLowerCase() ?? "");
      if (j.operationtype === 1) return ids.has(j._owningextensionid_value?.toLowerCase() ?? "");
      return j.operationtype === undefined || peopleJobs.has(j.operationtype);
    });
    const failed = ours.filter((j) => j.statuscode === 31).length;
    const stuck = ours.filter((j) => j.statuscode !== 31 && (j.statecode === 1 || j.statuscode === 20 ||
      (j.statecode === 0 && Date.parse(j.createdon) <= now - 3600000))).length;
    return [result(`${failed} failed jobs in 30 days.`, "Review recurring failures in System Jobs.", failed > 0, failed >= 20, "Red at 20 or more. Amber from 1 to 19."),
      result(`${stuck} suspended, waiting or long-running jobs in 30 days.`, "Check waiting conditions and long-running operations.", stuck > 0, stuck >= 20, "Red at 20 or more. Amber from 1 to 19.")];
  });

export const operationSources = [steps, tracing, imports, mail, jobs];
