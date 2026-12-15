import { test } from "node:test";
import assert from "node:assert/strict";
import { DataverseClient } from "../src/core/dataverse.js";
import { cascadeReport, fetchCriteria, type CascadeNode } from "../src/core/cascade.js";
import { DEV, fakeFetch, fakeTokens } from "./helpers.js";

const rel = (schema: string, child: string, lookup: string, parent: string, del: string, assign = "NoCascade") => ({ SchemaName: schema, ReferencingEntity: child, ReferencingAttribute: lookup, ReferencedEntity: parent, ReferencedAttribute: `${parent}id`, CascadeConfiguration: { Delete: del, Assign: assign }, IsCustomRelationship: false });
const RELS: Record<string, unknown[]> = {
  account: [
    rel("contact_customer_accounts", "contact", "parentcustomerid", "account", "Cascade", "Cascade"),
    rel("account_parent_account", "account", "parentaccountid", "account", "RemoveLink"),
    rel("opportunity_customer_accounts", "opportunity", "customerid", "account", "Restrict", "Cascade"),
    rel("Account_ActivityPointers", "activitypointer", "regardingobjectid", "account", "Cascade", "Active"),
    rel("Account_Tasks", "task", "regardingobjectid", "account", "Cascade", "Active"),
    rel("account_audit", "audit", "objectid", "account", "NoCascade")
  ],
  contact: [rel("Contact_ActivityPointers", "activitypointer", "regardingobjectid", "contact", "Cascade"), rel("contact_master", "contact", "masterid", "contact", "RemoveLink")],
  activitypointer: [],
  opportunity: []
};
const COUNTS: Record<string, number> = { account: 12, contact: 30, opportunity: 2, activitypointer: 75 };

function env(opts: { aggregateLimit?: boolean } = {}) {
  const fetches: string[] = [];
  const f = fakeFetch((c) => {
    const u = decodeURIComponent(c.url);
    if (/EntityDefinitions\?\$select=LogicalName,DisplayName,PrimaryIdAttribute,IsActivity/.test(u)) {
      return { body: { value: ["account", "contact", "opportunity", "activitypointer", "task", "audit"].map((t) => ({ LogicalName: t, DisplayName: { UserLocalizedLabel: { Label: t[0]!.toUpperCase() + t.slice(1) } }, PrimaryIdAttribute: `${t}id`, IsActivity: t === "task" || t === "activitypointer" })) } };
    }
    const m = /EntityDefinitions\(LogicalName='(\w+)'\)\/OneToManyRelationships/.exec(u);
    if (m) return { body: { value: RELS[m[1]!] ?? [] } };
    if (/ManyToManyRelationships/.test(u)) return { body: { value: [{ SchemaName: "accountleads_association", Entity1LogicalName: "account", Entity2LogicalName: "lead" }] } };
    const s = /EntityDefinitions\(LogicalName='(\w+)'\)\?\$select=EntitySetName/.exec(u);
    if (s) return { body: { EntitySetName: s[1] + "s" } };
    const fx = /fetchXml=(.*)$/.exec(u);
    if (fx) {
      fetches.push(fx[1]!);
      const ent = /<entity name="(\w+)"/.exec(fx[1]!)![1]!;
      if (opts.aggregateLimit && ent === "activitypointer") return { status: 400, body: { error: { code: "0x8004E023", message: "AggregateQueryRecordLimit exceeded. Cannot perform this operation." } } };
      return { body: { value: [{ n: COUNTS[ent] ?? 0 }] } };
    }
    if (u.includes("sdkmessageprocessingsteps")) return { body: { value: [
      { name: "Example.Plugins.AccountDelete: Delete of account", stage: 20, mode: 0, sdkmessageid: { name: "Delete" }, sdkmessagefilterid: { primaryobjecttypecode: "account" }, plugintypeid: { typename: "Example.Plugins.AccountDelete" } },
      { name: "Microsoft.Crm.Something", stage: 40, mode: 1, sdkmessageid: { name: "Delete" }, sdkmessagefilterid: { primaryobjecttypecode: "contact" }, plugintypeid: { typename: "Microsoft.Crm.Something" } },
      { name: "Lead step", stage: 20, mode: 0, sdkmessageid: { name: "Delete" }, sdkmessagefilterid: { primaryobjecttypecode: "lead" }, plugintypeid: { typename: "X" } }
    ] } };
    if (u.includes("workflows?") && u.includes("category eq 0")) return { body: { value: [{ name: "Tidy on delete", primaryentity: "contact" }] } };
    if (u.includes("workflows?") && u.includes("category eq 5")) return { body: { value: [
      { name: "Notify on contact removed", clientdata: JSON.stringify({ properties: { definition: { triggers: { t: { inputs: { parameters: { "subscriptionRequest/entityname": "contact", "subscriptionRequest/message": 6 } } } } } } }) },
      { name: "Only on create", clientdata: JSON.stringify({ properties: { definition: { triggers: { t: { inputs: { parameters: { "subscriptionRequest/entityname": "contact", "subscriptionRequest/message": 1 } } } } } } }) }
    ] } };
    return undefined;
  });
  return { client: new DataverseClient(DEV, fakeTokens, { fetchImpl: f.fn }), fetches, calls: f.calls };
}

test("deleting accounts: what's deleted too, what's cleared, what blocks it, and what runs", async () => {
  const { client, fetches, calls } = env();
  const fetchXml = `<fetch><entity name="account"><attribute name="name"/><order attribute="name"/><filter><condition attribute="statecode" operator="eq" value="1"/></filter></entity></fetch>`;
  const r = await cascadeReport(client, "account", { action: "delete", depth: 3, scope: { kind: "fetchxml", fetchXml } });
  const kids: Record<string, CascadeNode> = Object.fromEntries(r.root.children.map((c) => [c.relationship ?? "", c]));
  assert.equal(kids.contact_customer_accounts!.effect, "deleted");
  assert.equal(kids.account_parent_account!.effect, "cleared");
  assert.equal(kids.opportunity_customer_accounts!.effect, "blocks");
  assert.equal(kids.Account_ActivityPointers!.effect, "deleted");
  assert.equal(kids.Account_Tasks, undefined, "activities are counted once, through the activity table");
  assert.equal(kids.account_audit, undefined, "no cascade, not listed");
  // The contacts' own activities are deleted a level further down.
  assert.equal(kids.contact_customer_accounts!.children.find((c) => c.table === "activitypointer")?.effect, "deleted");
  // Counts: the root, and each level joined back to the chosen accounts.
  assert.equal(r.root.count, 12);
  assert.equal(kids.contact_customer_accounts!.count, 30);
  assert.equal(r.summary.blockedNow, true, "2 opportunities would stop the delete");
  assert.equal(r.summary.deleted, 30 + 75 + 75);
  const deep = fetches.find((x) => x.includes('<entity name="activitypointer"') && x.includes('name="contact"'))!;
  assert.match(deep, /<link-entity name="contact" from="contactid" to="regardingobjectid"[^>]*><link-entity name="account" from="accountid" to="parentcustomerid"[^>]*><filter><condition attribute="statecode"/);
  assert.ok(!deep.includes('<attribute name="name"/>') && !deep.includes("<order"), "the query's columns and sorting are dropped");
  assert.deepEqual(r.manyToMany, ["accountleads_association (lead)"]);
  // What else runs: steps on the affected tables (not on lead), the classic workflow, the delete flow.
  assert.deepEqual(r.triggers.map((t) => `${t.kind}:${t.name}:${t.microsoft}`), [
    "plug-in step:Example.Plugins.AccountDelete: Delete of account:false",
    "cloud flow:Notify on contact removed:false",
    "classic workflow:Tidy on delete:false",
    "plug-in step:Microsoft.Crm.Something:true"
  ]);
  assert.ok(calls.every((c) => c.method === "GET"), "a check only ever reads");
});

test("rules only (no counts), depth, loops, owner change, and limits", async () => {
  const { client, fetches } = env();
  const rules = await cascadeReport(client, "account", { action: "delete", depth: 1 });
  assert.equal(fetches.length, 0, "no records counted without a scope");
  assert.equal(rules.root.children.find((c) => c.table === "contact")!.stopped, true, "depth 1: contacts have more below");
  const assign = await cascadeReport(client, "account", { action: "assign" });
  assert.deepEqual(assign.root.children.map((c) => `${c.table}:${c.effect}`).sort(), ["activitypointer:follows-active", "contact:follows", "opportunity:follows"]);
  const limited = await cascadeReport(env({ aggregateLimit: true }).client, "account", { action: "delete", scope: { kind: "all" } });
  const acts = limited.root.children.find((c) => c.table === "activitypointer")!;
  assert.deepEqual([acts.count, acts.countAtLeast], [50000, true]);
  await assert.rejects(cascadeReport(client, "account", { action: "delete", scope: { kind: "ids", ids: ["nope"] } }), /Not a record ID/);
  await assert.rejects(cascadeReport(client, "nosuch", { action: "delete" }), /no table called nosuch/);
  assert.throws(() => fetchCriteria(`<fetch><entity name="contact"/></fetch>`, "account"), /FetchXML/);
  assert.throws(() => fetchCriteria(`<fetch><entity name="account"><![CDATA[x]]></entity></fetch>`, "account"), /CDATA/);
  const ids = await cascadeReport(env().client, "account", { action: "delete", depth: 1, scope: { kind: "ids", ids: ["{aaaaaaaa-0000-0000-0000-000000000001}"] } });
  assert.equal(ids.root.count, 12);
});
