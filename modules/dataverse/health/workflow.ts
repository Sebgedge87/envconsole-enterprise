import type { Reader } from "../../../platform/connect/contract.js";
import { catalogue } from "./catalogue.js";
import { customerProcesses, type Finding } from "./deprecated.js";

export const workflowChecks = [
  { id: "design.classic-workflows", mode: 0, red: 25, advice: "Microsoft recommends replacing classic background workflows with Power Automate cloud flows, and the classic process screens depend on browser XSLT, which Edge 159 and Chrome 158 removed. Plan the move, starting with the busiest workflows." },
  { id: "design.realtime-workflows", mode: 1, red: 10, advice: "Real-time workflows are still a valid choice where logic must run inside the save, as flows can't. Review delays during saves, and use business rules or Power Fx for simple logic and plug-ins for heavy transactional work." }
] as const;

/** Read both modes together once per run. Keep only counts in the saved findings. */
export async function workflowFindings(reader: Reader): Promise<Finding[]> {
  const processes = await customerProcesses(reader,
    "workflows?$select=mode,solutionid&$filter=type eq 1 and category eq 0 and statecode eq 1").catch(() => undefined);
  return workflowChecks.map(({ id, mode, red, advice }) => {
    const title = catalogue.find((check) => check.id === id)!.name;
    if (!processes) return { id, title, rating: "not-run", detail: "Could not check workflows. Check read access to processes, solutions and publishers." };
    const count = processes.filter((p) => (p.mode ?? 0) === mode).length;
    const ratingValue = () => {
      if (count >= red) return "red";
      if (count) return "amber";
      return "green";
    };
    return { id, title, rating: ratingValue(),
      detail: count ? `${count} switched on. Red at ${red} or more. ${advice}` : "No matching workflows switched on." };
  });
}
