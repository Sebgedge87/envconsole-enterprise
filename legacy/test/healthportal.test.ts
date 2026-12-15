import { test } from "node:test";
import assert from "node:assert/strict";
import { DataverseClient } from "../src/core/dataverse.js";
import { JS_RULES, runHealthCheck, type EnvHealthCheck } from "../src/core/health.js";
import { PROD, fakeFetch, fakeTokens } from "./helpers.js";

/** An environment with just enough for the checks taken from the implementation portal's rules. */
async function run(): Promise<EnvHealthCheck> {
  const COUNTS: Record<string, number> = { activitypointer: 6_200_000, incident: 120_000, customeraddress: 2_500_000, annotation: 40_000, post: 10, ex_payment: 6_000_000, ex_note: 1_200_000 };
  const f = fakeFetch((c) => {
    const u = decodeURIComponent(c.url);
    const count = /RetrieveTotalRecordCount\(EntityNames=@p\)\?@p=\[(.*)\]/.exec(u);
    if (count) {
      const names = count[1]!.split(",").map((x) => x.replace(/'/g, ""));
      const known = names.filter((n) => COUNTS[n] !== undefined);
      if (!known.length) return { status: 400, body: { error: { message: "not countable" } } };
      return { body: { EntityRecordCountCollection: { Keys: known, Values: known.map((n) => COUNTS[n]) } } };
    }
    if (u.includes("EntityDefinitions(LogicalName='activitypointer')?$select=IsRetentionEnabled")) return { body: { IsRetentionEnabled: false } };
    if (u.includes("$expand=Keys(")) return { body: { value: [
      { LogicalName: "contact", Keys: [{ SchemaName: "ex_membershipnumber", EntityKeyIndexStatus: "Failed" }] },
      { LogicalName: "account", Keys: [{ SchemaName: "ex_ref", EntityKeyIndexStatus: "Active" }] }
    ] } };
    if (u.includes("/incidents?fetchXml=") && u.includes("responsiblecontactid")) return { body: { value: [{ n: 37 }] } };
    if (u.includes("/organizations?$select=quickfindrecordlimitenabled")) return { body: { value: [{ quickfindrecordlimitenabled: false, orgdborgsettings: "<OrgSettings><LookupCharacterCountBeforeResolve>0</LookupCharacterCountBeforeResolve></OrgSettings>" }] } };
    if (u.includes("/importjobs?")) return { body: { value: [
      { solutionname: "ExampleCore", progress: 40, completedon: "2026-11-10T10:00:00Z" },
      { solutionname: "ExampleCore", progress: 55, completedon: "2026-11-11T10:00:00Z" },
      { solutionname: "ExampleCore", progress: 100, completedon: "2026-11-12T10:00:00Z" }
    ] } };
    if (u.includes("RelationshipDefinitions/Microsoft.Dynamics.CRM.OneToManyRelationshipMetadata")) return { body: { value: [
      { SchemaName: "ex_member_payment", ReferencedEntity: "ex_member", ReferencingEntity: "ex_payment", IsCustomRelationship: true, CascadeConfiguration: { Delete: "Cascade" } },
      { SchemaName: "ex_member_note", ReferencedEntity: "ex_member", ReferencingEntity: "ex_note", IsCustomRelationship: true, CascadeConfiguration: { Delete: "RemoveLink" } }
    ] } };
    if (u.includes("/savedqueries?")) return { body: { value: [
      { name: "Find by name", returnedtypecode: "contact", fetchxml: '<fetch><entity name="contact"><attribute name="fullname"/><filter><condition attribute="fullname" operator="like" value="%smith%"/></filter></entity></fetch>' },
      { name: "By account name", returnedtypecode: "contact", fetchxml: '<fetch><entity name="contact"><attribute name="fullname"/><link-entity name="account" from="accountid" to="parentcustomerid"><order attribute="name"/></link-entity></entity></fetch>' },
      { name: "Fine", returnedtypecode: "contact", fetchxml: '<fetch><entity name="contact"><attribute name="fullname"/><order attribute="fullname"/></entity></fetch>' }
    ] } };
    if (u.includes("/userqueries?")) return { body: { value: [] } };
    return undefined;
  });
  return runHealthCheck(new DataverseClient(PROD, fakeTokens, { fetchImpl: f.fn, readOnly: true, maxRetries: 0 }), PROD, { days: 30, now: new Date("2026-11-19T06:00:00Z") });
}

test("checks from the implementation portal's rules", async () => {
  const r = await run();
  const find = (id: string) => r.findings.find((f) => f.id === id)!;
  const big = find("large-tables");
  assert.equal(big.rag, "amber");
  assert.match(big.summary, /Activities \(6,200,000\).*Customer addresses \(2,500,000\)/);
  assert.ok(big.evidence.some((e) => /Long-term retention for activities/.test(e.label) && e.detail === "off"));
  assert.ok(!big.evidence.some((e) => e.group === "tracelog"), "a table that can't be counted is left out");

  assert.equal(find("key-indexes").rag, "red");
  assert.equal(find("key-indexes").evidence[0]!.label, "contact.ex_membershipnumber");
  assert.equal(find("responsible-contact").rag, "amber");
  assert.match(find("responsible-contact").summary, /37 cases use/);
  const org = find("org-settings");
  assert.equal(org.rag, "red", "the Quick Find limit is off");
  assert.ok(org.evidence.some((e) => /lookup/i.test(e.label) && /^0/.test(e.detail!)));
  assert.equal(find("import-failures").rag, "red", "the same solution failed twice");
  assert.equal(find("cascade-large").rag, "red");
  assert.deepEqual(find("cascade-large").evidence.map((e) => e.label), ["ex_member_payment"], "only cascade-delete, and only into a big table");
  assert.deepEqual(find("view-queries").evidence.map((e) => e.detail), ["view · leading wildcard (%…)", "view · sorted by a linked table's column"]);
});

test("script checks for old jQuery and forms saved from script", () => {
  const old = JS_RULES.find((x) => x.id === "jquery-old")!;
  const s = (text: string) => ({ name: "x.js", size: text.length, text });
  assert.ok(old.test("/*! jQuery v2.1.1 | (c) jQuery Foundation */", s("")));
  assert.ok(!old.test("/*! jQuery v3.7.1 | (c) OpenJS Foundation */", s("")));
  const save = JS_RULES.find((x) => x.id === "form-save")!;
  assert.ok(save.test("function onLoad(ctx){ ctx.getFormContext().data.save(); }", s("")));
  assert.ok(!save.test("formContext.data.entity.getId()", s("")));
});
