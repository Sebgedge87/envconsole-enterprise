import { list, result, source, unavailable } from "./source.js";

const settings = source(["design.performance-settings"], "organisation settings", async (reader) => {
  const response = await reader.get<{ value: { quickfindrecordlimitenabled?: boolean; orgdborgsettings?: string }[] }>(
    "organizations?$select=quickfindrecordlimitenabled,orgdborgsettings");
  const org = response.value[0];
  if (org?.quickfindrecordlimitenabled == null) return [unavailable("Check read access to Quick Find settings.")];
  const xml = org.orgdborgsettings ?? "";
  const lookup = /<LookupCharacterCountBeforeResolve>([^<]*)<\//i.exec(xml)?.[1];
  const address = /<(CreateEmptyAddressRecordsForEmptyAddresses|DisableEmptyAddressRecordCreation|EnableEmptyAddressRecordCreation)>([^<]*)<\//i.exec(xml);
  const issues: string[] = [];
  if (!org.quickfindrecordlimitenabled) issues.push("Quick Find limit off");
  if (lookup != null && Number(lookup) < 3) issues.push("lookup searches before three characters");
  if (address && /^(true|1)$/i.test(address[2]!.trim()) === /^(Create|Enable)/i.test(address[1]!)) issues.push("empty addresses created");
  return [result(issues.length ? issues.join(", ") + "." : "No performance settings flagged.",
    "Review search and address settings in the Power Platform admin centre.", issues.length > 0, !org.quickfindrecordlimitenabled)];
});

const views = source(["design.views-that-make-slow-queries"], "system and personal views", async (reader) => {
  const system = await list<{ fetchxml?: string }>(reader, "savedqueries?$select=fetchxml&$filter=statecode eq 0");
  const personal = await list<{ fetchxml?: string }>(reader, "userqueries?$select=fetchxml");
  const slow = [...system, ...personal].filter(({ fetchxml: xml = "" }) =>
    /operator="(not-)?like"\s+value="%/i.test(xml) || /value="%[^"]*"\s+operator="(not-)?like"/i.test(xml) ||
    (xml.match(/<attribute\s/gi) ?? []).length > 100 || /<link-entity[^>]*>[\s\S]*?<order\s/i.test(xml));
  return [result(`${slow.length} views use leading wildcards, over 100 columns or linked sorting.`,
    "Use begins-with searches, fewer columns and sorting on the main table.", slow.length > 0)];
});
export const performanceSources = [settings, views];
