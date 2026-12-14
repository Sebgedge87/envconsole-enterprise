import { customerProcesses } from "./deprecated.js";
import { list, result, source, unavailable } from "./source.js";

interface Flow {
  workflowid: string;
  solutionid?: string;
  owninguser?: { isdisabled: boolean; applicationid?: string };
}
interface Run {
  _workflow_value?: string;
  duration?: number;
  status: string;
  "status@OData.Community.Display.V1.FormattedValue"?: string;
}

const ownership = source(["configuration.flow-ownership"], "processes, owners and publishers", async (reader) => {
  const flows = await customerProcesses<Flow>(reader,
    "workflows?$select=workflowid,solutionid&$expand=owninguser($select=isdisabled,applicationid)&$filter=category eq 5 and type eq 1 and statecode eq 1");
  const disabled = flows.filter((f) => f.owninguser?.isdisabled).length;
  const personal = flows.filter((f) => f.owninguser && !f.owninguser.isdisabled && !f.owninguser.applicationid).length;
  return [result(`${disabled} active flows have disabled owners and ${personal} have personal owners.`,
    "Review ownership and move business flows to an appropriate service account.", personal > 0, disabled > 0)];
});

const runs = source(["processes.cloud-flow-failure-rate", "design.high-volume-cloud-flows", "design.long-running-cloud-flows"],
  "cloud flow run history, processes and publishers", async (reader) => {
    const since = new Date(Date.now() - 7 * 86400000).toISOString();
    const history = await list<Run>(reader, "flowruns?$select=status,duration,_workflow_value&$filter=starttime ge " + since + "&$orderby=starttime desc");
    const flows = history.length ? await customerProcesses<Flow>(reader,
      "workflows?$select=workflowid,solutionid&$filter=category eq 5 and type eq 1") : [];
    const ids = new Set(flows.map((f) => f.workflowid.toLowerCase()));
    const groups = new Map<string, { count: number; timed: number; total: number; max: number }>();
    let count = 0, failures = 0;
    for (const run of history) {
      const id = run._workflow_value?.toLowerCase();
      if (!id || !ids.has(id)) continue;
      const status = run["status@OData.Community.Display.V1.FormattedValue"] ?? run.status;
      if (!status) throw new Error("Missing status");
      count++;
      if (/fail|fault|timedout/i.test(status)) failures++;
      const g = groups.get(id) ?? { count: 0, timed: 0, total: 0, max: 0 };
      g.count++;
      if (run.duration != null && Number.isFinite(Number(run.duration))) {
        g.timed++;
        g.total += Number(run.duration);
        g.max = Math.max(g.max, Number(run.duration));
      }
      groups.set(id, g);
    }
    if (!count) return Array(3).fill(unavailable("No matching customer flow runs were available in the last seven days."));
    const rate = failures / count;
    const stats = [...groups.values()];
    const busy = stats.filter((g) => g.count >= 500).length;
    const slow = stats.filter((g) => g.max >= 1800000 || (g.timed && g.total / g.timed >= 300000)).length;
    return [
      result(`${failures} of ${count} runs failed in seven days (${(rate * 100).toFixed(1)}%).`,
        "Review the failed runs and their connection references.", rate > 0.02, rate > 0.1),
      result(`${busy} flows ran at least 500 times in seven days.`, "Review trigger conditions to reduce unnecessary runs.", busy > 0),
      stats.some((g) => g.timed) ? result(`${slow} flows averaged at least five minutes or ran for at least 30 minutes in seven days.`,
        "Review delays, loops and repeated calls.", slow > 0) : unavailable("No durations were available.")
    ];
  });

export const flowSources = [ownership, runs];
