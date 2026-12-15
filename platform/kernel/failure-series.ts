/** Seven UTC dates through the read date. Only complete, dated sources supply counts. */
export interface FailureSeries {
  environment: string;
  name: string;
  kind: "Cloud flows" | "Plug-ins" | "Workflows" | "Other jobs";
  at: string;
  days: Record<string, number>;
}
