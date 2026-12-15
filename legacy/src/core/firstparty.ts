import type { DataverseClient } from "./dataverse.js";
import type { Job } from "./jobs.js";
import { isMicrosoftPublisher } from "./solutions.js";

/**
 * Microsoft's own (first-party) components can't be changed by a customer, so reviews and alerts
 * leave them out. The rules are shared by the health check and the Alerts page.
 */

/** Microsoft name prefixes (tables, variables, connection references, web resources). */
export const MS_PREFIX = /^(msdyn|mscrm|msdynce|msfp|adx|mspp|msa|cc|msevtmgt|mspcat|msdynmkt|mserp|msft|msdyncrm|appcommon|ribbon)_/i;
/** Plugin code that belongs to Microsoft (first-party apps and the platform). */
export const MS_CODE = /^(Microsoft|Mscrm)\./i;
/**
 * System job types people start or configure (so failures are theirs to fix): bulk email, imports,
 * duplicate detection, quick campaigns, bulk delete, sample data, translations, and email processing.
 * Everything else is the platform's own housekeeping.
 */
export const PEOPLE_JOBS = new Set([2, 3, 4, 5, 7, 8, 11, 13, 38, 50, 51, 52, 59]);

/** IDs of solutions published by Microsoft. */
export async function microsoftSolutionIds(client: DataverseClient): Promise<Set<string>> {
  const rows = await client.getAll<{ solutionid: string; publisherid?: { uniquename?: string; friendlyname?: string; customizationprefix?: string } | null }>(
    "solutions?$select=solutionid&$expand=publisherid($select=uniquename,friendlyname,customizationprefix)"
  );
  return new Set(
    rows
      .filter((r) => isMicrosoftPublisher({ uniqueName: r.publisherid?.uniquename ?? "", friendlyName: r.publisherid?.friendlyname ?? "", prefix: r.publisherid?.customizationprefix ?? "" }))
      .map((r) => r.solutionid.toLowerCase())
  );
}

export interface FirstPartyFilter {
  isMsFlow(flowId?: string): boolean;
  isMsPlugin(typeName: string): boolean;
  isOurJob(job: Job): boolean;
  isMsName(name: string): boolean;
}

/** Works out what's Microsoft's in this environment. If it can't tell, it keeps everything. */
export async function firstPartyFilter(client: DataverseClient): Promise<FirstPartyFilter> {
  const settle = <T>(p: Promise<T>, fallback: T) => p.catch(() => fallback);
  const [ms, workflows, steps] = await Promise.all([
    settle(microsoftSolutionIds(client), new Set<string>()),
    settle(client.getAll<{ workflowid: string; name: string; category: number; solutionid?: string | null }>("workflows?$select=workflowid,name,category,solutionid&$filter=type eq 1"), null),
    settle(
      client.getAll<{ sdkmessageprocessingstepid: string; solutionid?: string | null; plugintypeid?: { typename?: string } | null }>(
        "sdkmessageprocessingsteps?$select=sdkmessageprocessingstepid,solutionid&$expand=plugintypeid($select=typename)&$filter=customizationlevel eq 1"
      ),
      null
    )
  ]);
  const isMs = (id?: string | null) => !!id && ms.has(id.toLowerCase());
  const msFlows = new Set((workflows ?? []).filter((w) => w.category === 5 && isMs(w.solutionid)).map((w) => w.workflowid.toLowerCase()));
  const ourWorkflows = workflows ? new Set(workflows.filter((w) => w.category === 0 && !isMs(w.solutionid)).map((w) => w.name.toLowerCase())) : null;
  const ourSteps = steps ? new Set(steps.filter((s) => !MS_CODE.test(s.plugintypeid?.typename ?? "") && !isMs(s.solutionid)).map((s) => s.sdkmessageprocessingstepid.toLowerCase())) : null;
  return {
    isMsFlow: (id) => !!id && msFlows.has(id.toLowerCase()),
    isMsPlugin: (t) => MS_CODE.test(t),
    isOurJob: (j) => {
      if (j.operationType === undefined) return true;
      if (j.operationType === 10) return ourWorkflows ? ourWorkflows.has(j.name.toLowerCase()) : true;
      if (j.operationType === 1) return ourSteps ? !!j.stepId && ourSteps.has(j.stepId) : true;
      return PEOPLE_JOBS.has(j.operationType);
    },
    isMsName: (n) => MS_PREFIX.test(n)
  };
}
