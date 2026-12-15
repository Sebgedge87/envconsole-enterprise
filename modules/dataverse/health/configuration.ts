import { capture, list, result, source } from "./source.js";
import { microsoftPublisher, type Publisher } from "./deprecated.js";

const publisher = source(["configuration.default-publisher"], "solutions and publishers", async (reader) => {
  const rows = await list<{ uniquename: string; publisherid?: Publisher }>(reader,
    "solutions?$select=uniquename&$expand=publisherid($select=uniquename,friendlyname,customizationprefix)&$filter=isvisible eq true");
  const custom = rows.filter((s) => !["Default", "Active", "Basic"].includes(s.uniquename) && !microsoftPublisher(s.publisherid));
  if (custom.some((s) => !s.publisherid?.customizationprefix)) throw new Error("Missing prefix");
  const count = custom.filter((s) => /^(new|cr[0-9a-f]{3})$/.test(s.publisherid!.customizationprefix!)).length;
  return [result(`${count} solutions use default publisher prefixes.`, "Use a dedicated publisher for new work.", count > 0)];
});

export const msPrefix = /^(msdyn|mscrm|msdynce|msfp|adx|mspp|msa|cc|msevtmgt|mspcat|msdynmkt|mserp|msft|msdyncrm|appcommon|ribbon)_/i;
const variables = source(["configuration.environment-variables"], "environment variable definitions and values", async (reader) => {
  const rows = await list<{ schemaname: string; type: number; defaultvalue?: string;
    environmentvariabledefinition_environmentvariablevalue: { value?: string }[] }>(reader,
    "environmentvariabledefinitions?$select=schemaname,type,defaultvalue&$filter=type ne 100000005&$expand=environmentvariabledefinition_environmentvariablevalue($select=value)");
  const count = rows.filter((r) => r.type !== 100000005 && !msPrefix.test(r.schemaname) &&
    !r.defaultvalue && !r.environmentvariabledefinition_environmentvariablevalue[0]?.value).length;
  return [result(`${count} non-secret variables have no current or default value.`,
    "Review missing values in Connections & variables before deployment.", count > 0)];
});

const owners = source(["configuration.connection-references-owned-by-people"], "connection references and their owners", async (reader) => {
  const rows = await list<{ connectionreferencelogicalname: string;
    owninguser: { fullname: string; isdisabled: boolean; applicationid?: string | null } | null }>(reader,
    "connectionreferences?$select=connectionreferencelogicalname&$expand=owninguser($select=fullname,isdisabled,applicationid)");
  const custom = rows.filter((r) => !msPrefix.test(r.connectionreferencelogicalname));
  let disabled = 0, personal = 0;
  for (const { owninguser: owner } of custom) {
    if (owner === null) continue; // Team-owned.
    if (typeof owner?.isdisabled !== "boolean") throw new Error("Missing owner status");
    if (owner.isdisabled) disabled++;
    else if (!owner.applicationid && !/^(SYSTEM|# )/.test(owner.fullname)) personal++;
  }
  return [result(`Of ${custom.length} custom connection references, ${disabled} have disabled owners and ${personal} have personal owners.`,
    "Use a service account or service principal so flows keep running when people leave.", personal > 0, disabled > 0)];
});

const connections = source(["configuration.connection-references"], "connection references", async (reader, _, context) => {
  const rows = (await list<{ connectionreferencelogicalname: string; connectionid?: string | null }>(reader, "connectionreferences?$select=connectionreferencelogicalname,connectionid"))
    .filter(row => !msPrefix.test(row.connectionreferencelogicalname));
  const disconnected = rows.filter(row => !row.connectionid?.trim());
  const missing = disconnected.length;
  capture(context, "configuration.connection-references", disconnected.map(row => ({
    item: row.connectionreferencelogicalname, detail: "No connection assigned"
  })));
  return [result(`${missing} of ${rows.length} connection references have no connection.`,
    "Connect these references using service accounts so dependent flows can run.", missing > 0, missing > 0 && !!context.production)];
});

export const configurationSources = [publisher, variables, owners, connections];
