import { ConnectorError, type Reader } from "../../../platform/connect/contract.js";

/** Two retired features form part of the same check. Only presence is retained. */
export const deprecated = {
  id: "process-design.deprecated-microsoft-products",
  version: 1,
  name: "Deprecated Microsoft products",
  area: "design",
  probes: [
    {
      id: "dialogs", title: "Active dialogs", permission: "Read access to processes",
      path: "workflows?$select=workflowid&$filter=category eq 1 and statecode eq 1 and type eq 1&$top=1",
      recommendation: "Replace active dialogs with a canvas app or a business process flow."
    },
    {
      id: "responsible-contact", title: "Cases using Responsible Contact", permission: "Read access to cases",
      path: "incidents?$select=incidentid&$filter=_responsiblecontactid_value ne null&$top=1",
      recommendation: "Review affected cases and migrate the retired lookup to Primary Contact."
    }
  ]
} as const;

export interface Finding {
  id: string;
  title: string;
  rating: "amber" | "green" | "not-run";
  detail: string;
  change?: "New" | "Still open" | "Fixed";
}

/** Check one source with a read-only connector. Never copy response data or raw errors to findings. */
export async function inspect(reader: Pick<Reader, "get">, probe: typeof deprecated.probes[number]): Promise<Finding> {
  const { id, title } = probe;
  try {
    const response = await reader.get<{ value: unknown[] }>(probe.path);
    if (!Array.isArray(response.value)) throw new Error("Missing result");
    return response.value.length
      ? { id, title, rating: "amber", detail: probe.recommendation }
      : { id, title, rating: "green", detail: "No matching records visible to this account." };
  } catch (e) {
    const reason = e instanceof ConnectorError && e.kind === "permission" ? "Access denied." : "Could not read this source.";
    return { id, title, rating: "not-run", detail: reason + " " + probe.permission + " is required. Check the connection and try again." };
  }
}
