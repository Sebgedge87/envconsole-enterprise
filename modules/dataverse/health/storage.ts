import { list, result, source, unavailable } from "./source.js";

const keys = source(["storage.alternate-keys-without-a-working-index"], "table and key metadata", async (reader) => {
  const tables = await list<{ Keys: { EntityKeyIndexStatus: string }[] }>(reader,
    "EntityDefinitions?$select=LogicalName&$expand=Keys($select=EntityKeyIndexStatus)");
  const states = tables.flatMap((t) => t.Keys.map((key) => key.EntityKeyIndexStatus));
  if (states.some((s) => !s)) throw new Error("Missing index status");
  const failed = states.filter((s) => /fail/i.test(s)).length;
  const pending = states.filter((s) => /pending|inprogress/i.test(s)).length;
  return [result(`${failed} failed indexes and ${pending} still building.`,
    "Review duplicate values before rebuilding failed indexes. Recheck pending keys.", pending > 0, failed > 0)];
});

const housekeeping = source(["storage.duplicate-detection-and-bulk-delete-jobs"], "duplicate rules and bulk deletion history", async (reader) => {
  const rules = await list<{ baseentityname: string; statecode: number }>(reader, "duplicaterules?$select=baseentityname,statecode");
  const jobs = await list<{ isrecurring?: boolean; failurecount?: number }>(reader,
    "bulkdeleteoperations?$select=isrecurring,failurecount&$orderby=createdon desc", 500);
  const missing = ["account", "contact", "lead"].filter((name) => !rules.some((r) => r.statecode === 1 && r.baseentityname === name));
  const failed = jobs.filter((j) => j.isrecurring !== false && (j.failurecount ?? 0) > 0).length;
  return [result(`${failed} recurring deletion jobs have failures.` + (missing.length ? " No active duplicate rule for " + missing.join(", ") + "." : ""),
    "Review rule coverage and failed deletions.", missing.length + failed > 0)];
});

// Thresholds in millions, as in EnvironmentConsole's large-tables check.
const limits: [string, number, number][] = [
  ["activitypointer", 5, 20], ["incident", 2, 10], ["customeraddress", 2, 10], ["annotation", 2, 10],
  ["post", 1, 5], ["postfollow", 1, 5], ["appnotification", 1, 5], ["flowrun", 5, 20],
  ["conversationtranscript", 1, 5], ["tracelog", 1, 5]
];
const large = source(["storage.tables-that-grow-without-limit"], "table counts", async (reader) => {
  let seen = 0, red = false;
  const flagged: string[] = [];
  for (const [name, amberLimit, redLimit] of limits) {
    const response = await reader.get<{ EntityRecordCountCollection?: { Keys: string[]; Values: number[] } }>(
      `RetrieveTotalRecordCount(EntityNames=@p)?@p=['${name}']`).catch(() => undefined);
    const counts = response?.EntityRecordCountCollection;
    const count = counts?.Values?.[counts.Keys?.indexOf(name) ?? -1];
    if (count == null || !Number.isSafeInteger(count) || count < 0) continue;
    seen++;
    if (count >= amberLimit * 1000000) flagged.push(name + " (" + count.toLocaleString("en-GB") + ")");
    if (count >= redLimit * 1000000) red = true;
  }
  if (!seen) return [unavailable("No table counts available. Check table access.")];
  return [result(`${seen} of ${limits.length} tables counted. ${flagged.join(", ")}`.trim(),
    "Review retention and archiving for the largest tables.", flagged.length > 0, red)];
});
export const storageSources = [keys, housekeeping, large];
