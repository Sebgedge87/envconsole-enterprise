import type { Reader } from "../../../platform/connect/contract.js";
import { msPrefix } from "./configuration.js";
import { microsoftPublisher, type Publisher } from "./deprecated.js";
import { capture, list, result, source, unavailable, type Evidence, type RunContext } from "./source.js";

// Shared only inside one run. Validate metadata before using it in an OData path.
const identifier = /^[a-z0-9_]+$/i;
async function tables(reader: Reader, context: RunContext) {
  if (context.tables) return context.tables;
  const rows = await list<{ LogicalName: string }>(reader, "EntityDefinitions?$select=LogicalName&$filter=IsCustomEntity eq true");
  if (rows.some((r) => !r.LogicalName || !identifier.test(r.LogicalName))) throw new Error("Invalid logical name");
  return context.tables = rows.map((r) => r.LogicalName).filter((n) => /^[a-z0-9]+_/i.test(n) && !msPrefix.test(n));
}

// Finish the current batch before starting another or releasing the job.
async function batches<T>(items: T[], size: number, context: RunContext, read: (item: T) => Promise<void>) {
  for (let i = 0; i < items.length; i += size) {
    if (context.stopped()) throw new Error("Stopped");
    const done = await Promise.allSettled(items.slice(i, i + size).map(read));
    for (const item of done) if (item.status === "rejected") throw item.reason;
  }
}

async function recordCounts(reader: Reader, context: RunContext, stopAfter = Infinity, requested?: string[]) {
  const custom = requested ?? await tables(reader, context);
  const counts = context.counts ??= new Map<string, number>();
  const remaining = custom.filter(name => !counts.has(name));
  let used = custom.filter(name => counts.get(name)).length;
  for (let i = 0; i < remaining.length && used < stopAfter; i += 50) {
    if (context.stopped()) throw new Error("Stopped");
    const group = remaining.slice(i, i + 50);
    const { EntityRecordCountCollection: data } = await reader.get<{ EntityRecordCountCollection: { Keys: string[]; Values: number[] } }>(
      "RetrieveTotalRecordCount(EntityNames=@p)?@p=['" + group.join("','") + "']");
    for (const name of group) {
      const count = data.Values[data.Keys.indexOf(name)];
      if (count == null || !Number.isSafeInteger(count) || count < 0) throw new Error("Missing count");
      counts.set(name, count);
      if (count) used++;
    }
  }
  return new Map(custom.filter(name => counts.has(name)).map(name => [name, counts.get(name)!]));
}

const inventory = source(["storage.custom-tables"], "custom table metadata and counts", async (reader, _, context) => {
  const counts = await recordCounts(reader, context);
  const empty = [...counts.values()].filter(n => n === 0).length;
  const ordered = [...counts].sort((a, b) => b[1] - a[1]);
  capture(context, "storage.custom-tables", [...ordered.filter(([, n]) => n > 0).slice(0, 10), ...ordered.filter(([, n]) => !n)]
    .map(([item, n]) => ({ item, detail: n ? n.toLocaleString("en-GB") + " records" : "Empty table" })));
  const largest = [...counts.values()].sort((a,b) => b - a).slice(0, 10);
  const detail = `${empty} of ${counts.size} custom tables are empty.` +
    (largest.length ? " Largest record counts: " + largest.join(", ") + "." : "");
  return [empty >= 10 ? result(detail, "Review unused tables with their owners before removing them through the owning solution.", true)
    : { rating: "info", detail }];
});

const names = source(["storage.records-with-no-name"], "custom table counts, metadata and primary names", async (reader, _, context) => {
  const counts = await recordCounts(reader, context, 40);
  const used = [...counts].filter(([, count]) => count > 0).map(([name]) => name);
  const missing: Evidence[] = [];
  let checked = 0;
  await batches(used.slice(0, 40), 4, context, async (name) => {
    const { PrimaryNameAttribute: field, EntitySetName: set } = await reader.get<{ PrimaryNameAttribute: string | null; EntitySetName: string }>(
      `EntityDefinitions(LogicalName='${name}')?$select=PrimaryNameAttribute,EntitySetName`);
    if (field === null) return;
    if (!field || !set || !identifier.test(field) || !identifier.test(set)) throw new Error("Invalid metadata");
    const rows = await reader.get<{ value: unknown[] }>(`${set}?$select=${field}&$filter=${field} eq null&$top=1`);
    if (rows.value.length) missing.push({ item: name, detail: "Missing primary name in " + field });
    checked++;
  });
  const hits = missing.length;
  capture(context, "storage.records-with-no-name", missing.sort((a,b) => a.item.localeCompare(b.item)));
  return [result(`${hits} of ${checked} custom tables checked contain records without a name.`,
    "Fill the primary name automatically so lookups show a meaningful value.", hits > 0)];
});

const wide = source(["storage.very-wide-tables"], "table and column metadata", async (reader, _, context) => {
  const selected = [...(await tables(reader, context)).slice(0, 150), "account", "contact", "lead", "opportunity", "incident"];
  const sizes: Evidence[] = [];
  let flagged = 0, red = 0;
  await batches(selected, 6, context, async (name) => {
    const attributes = await list<{ AttributeOf?: string | null; AttributeType: string }>(reader,
      `EntityDefinitions(LogicalName='${name}')/Attributes?$select=LogicalName,AttributeType,AttributeOf`);
    const cols = attributes.filter((a) => !a.AttributeOf);
    if (!cols.length || cols.some((c) => !c.AttributeType)) throw new Error("Missing columns");
    const lookups = cols.filter((c) => /^(Lookup|Customer|Owner)$/.test(c.AttributeType)).length;
    if (cols.length >= 400 || lookups >= 40) {
      flagged++;
      sizes.push({item: name, detail: `${cols.length} columns, ${lookups} lookups`});
    }
    if (cols.length >= 800) red++;
  });
  capture(context, "storage.very-wide-tables", sizes.sort((a,b) => a.item.localeCompare(b.item)));
  return [result(`${flagged} of ${selected.length} tables have at least 400 columns or 40 lookups. ${red} have at least 800 columns.`,
    "Review unused columns and move rarely used groups to a related table.", flagged > 0, red > 0)];
});

const forms = source(["design.heavy-forms"], "active main forms, table metadata and solution publishers", async (reader, _, context) => {
  const rows = await list<{ formid: string; objecttypecode: string; ismanaged: boolean; solutionid?: string }>(reader,
    "systemforms?$select=formid,objecttypecode,solutionid,ismanaged&$filter=type eq 2 and formactivationstate eq 1", 5000);
  const custom = new Set(await tables(reader, context));
  const microsoft = new Set<string>();
  if (rows.some((r) => r.ismanaged && r.solutionid && !custom.has(r.objecttypecode))) {
    const solutions = await list<{ solutionid: string; publisherid: Publisher }>(reader,
      "solutions?$select=solutionid&$expand=publisherid($select=uniquename,friendlyname,customizationprefix)");
    for (const s of solutions) if (microsoftPublisher(s.publisherid)) microsoft.add(s.solutionid.toLowerCase());
  }
  const sample = rows.filter((r) => custom.has(r.objecttypecode) || !r.ismanaged || !microsoft.has(r.solutionid?.toLowerCase() ?? "")).slice(0, 150);
  let heavy = 0, red = 0;
  await batches(sample, 6, context, async ({ formid }) => {
    if (!/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(formid)) throw new Error("Invalid form ID");
    const { formxml: xml } = await reader.get<{ formxml: string }>(`systemforms(${formid})?$select=formxml`);
    if (!xml) throw new Error("Missing form definition");
    const event = /<event name="onload"[\s\S]*?<\/event>/i.exec(xml)?.[0] ?? "";
    const handlers = (event.match(/<Handler\s/gi) ?? []).length;
    const grids = (xml.match(/classid="\{E7A81278-8635-4D9E-8D4D-59480B391C5B\}"/gi) ?? []).length;
    if (grids > 20 || handlers > 20) red++;
    if (grids > 8 || handlers > 10 || (xml.match(/<tab\s/gi) ?? []).length > 10 || (xml.match(/<control\s/gi) ?? []).length > 300) heavy++;
  });
  return [result(`${heavy} of ${sample.length} main forms may open slowly. ${red} exceed 20 sub-grids or 20 on-load scripts.`,
    "Collapse rarely used grids, split large forms by role and combine on-load handlers.", heavy > 0, red > 0)];
});

interface Relationship {
  ReferencedEntity: string;
  ReferencingEntity: string;
  IsCustomRelationship: boolean;
  CascadeConfiguration?: { Delete?: string };
}

const cascade = source(["storage.cascade-deletes-into-very-large-tables"], "relationship metadata and child table counts",
  async (reader, _, context) => {
    const rows = await list<Relationship>(reader,
      "RelationshipDefinitions/Microsoft.Dynamics.CRM.OneToManyRelationshipMetadata?$select=ReferencedEntity,ReferencingEntity,IsCustomRelationship,CascadeConfiguration");
    const links = rows.filter(r => r.IsCustomRelationship && r.CascadeConfiguration?.Delete === "Cascade" &&
      r.ReferencingEntity !== r.ReferencedEntity);
    const children = [...new Set(links.map(r => r.ReferencingEntity))];
    if (children.length > 200) return [unavailable("More than 200 child tables have cascading deletes. The review would be incomplete.")];
    if (children.some(name => !name || !identifier.test(name))) return [unavailable("A child table name could not be validated.")];
    const counts = await recordCounts(reader, context, Infinity, children);
    const large = links.filter(r => counts.get(r.ReferencingEntity)! >= 1_000_000);
    capture(context, "storage.cascade-deletes-into-very-large-tables", large.map(link => ({
      item: link.ReferencedEntity + " → " + link.ReferencingEntity,
      detail: counts.get(link.ReferencingEntity)!.toLocaleString("en-GB") + " child table records"
    })));
    const veryLarge = large.filter(r => counts.get(r.ReferencingEntity)! >= 5_000_000);
    return [result(`${large.length} of ${links.length} custom cascade relationships affect tables with at least one million rows. ${veryLarge.length} affect tables with at least five million.`,
      "Review the effect of deleting a parent. Consider Remove Link or Restrict where the data model allows it.", large.length > 0, veryLarge.length > 0)];
  });

export const schemaSources = [names, forms, wide, inventory, cascade];
