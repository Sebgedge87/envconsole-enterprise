import { test } from "node:test";
import assert from "node:assert/strict";
import { DataverseClient } from "../src/core/dataverse.js";
import { findOrigin } from "../src/core/auditorigin.js";
import { findPeople, personActivity, personByLogin } from "../src/core/auditexplorer.js";
import { DEV, fakeFetch, fakeTokens } from "./helpers.js";

const REC = "bbbbbbbb-0000-0000-0000-000000000001";
const AT = "2026-11-12T10:00:00Z";
const FLOW_A = "f0000000-0000-0000-0000-00000000000a";
const FLOW_B = "f0000000-0000-0000-0000-00000000000b";
const FV = "@OData.Community.Display.V1.FormattedValue";
const trigger = (entity: string, message: number) => JSON.stringify({ properties: { definition: { triggers: { t: { inputs: { parameters: { "subscriptionRequest/entityname": entity, "subscriptionRequest/message": message } } } } } } });

test("what made a change: jobs on the record then, flows running then, and what's set up to run", async () => {
  const f = fakeFetch((c) => {
    const u = decodeURIComponent(c.url);
    if (u.includes("/asyncoperations?")) {
      assert.match(u, new RegExp(`_regardingobjectid_value eq ${REC}`));
      return { body: { value: [{ name: "Recalculate membership", [`operationtype${FV}`]: "Workflow", [`statuscode${FV}`]: "Succeeded", startedon: "2026-11-12T09:59:58Z", completedon: "2026-11-12T10:00:01Z" }] } };
    }
    if (u.includes("/workflows?") && u.includes("category eq 5")) return { body: { value: [
      { workflowid: FLOW_A, name: "Membership renewals", clientdata: trigger("rhs_membership", 3) },
      { workflowid: FLOW_B, name: "Nightly tidy", clientdata: JSON.stringify({ actions: { a: { inputs: { parameters: { entityName: "rhs_memberships" } } } } }) },
      { workflowid: "f0000000-0000-0000-0000-00000000000c", name: "Unrelated", clientdata: trigger("contact", 3) }
    ] } };
    if (u.includes("/flowruns?")) return { body: { value: [
      { _workflow_value: FLOW_B, starttime: "2026-11-12T09:58:00Z", endtime: "2026-11-12T10:02:00Z", status: "Succeeded" },
      { _workflow_value: "f0000000-0000-0000-0000-00000000000c", starttime: "2026-11-12T09:59:00Z", endtime: "2026-11-12T10:01:00Z" }
    ] } };
    if (u.includes("sdkmessageprocessingsteps")) return { body: { value: [
      { name: "RHS.Plugins.Membership: Update of rhs_membership", stage: 40, mode: 0, filteringattributes: "rhs_status,rhs_enddate", sdkmessagefilterid: { primaryobjecttypecode: "rhs_membership" }, plugintypeid: { typename: "RHS.Plugins.Membership" } },
      { name: "Only for other columns", stage: 20, mode: 0, filteringattributes: "rhs_notes", sdkmessagefilterid: { primaryobjecttypecode: "rhs_membership" }, plugintypeid: { typename: "X" } },
      { name: "Microsoft.Crm.Something", stage: 40, mode: 1, filteringattributes: null, sdkmessagefilterid: { primaryobjecttypecode: "rhs_membership" }, plugintypeid: { typename: "Microsoft.Crm.Something" } },
      { name: "Other table", stage: 40, mode: 0, sdkmessagefilterid: { primaryobjecttypecode: "contact" }, plugintypeid: { typename: "X" } }
    ] } };
    if (u.includes("/workflows?") && u.includes("category eq 0")) return { body: { value: [{ name: "Status change email", primaryentity: "rhs_membership", triggeronupdateattributelist: "rhs_status", mode: 0 }] } };
    if (u.includes("EntityDefinitions(LogicalName='rhs_membership')")) return { body: { EntitySetName: "rhs_memberships" } };
    return undefined;
  });
  const r = await findOrigin(new DataverseClient(DEV, fakeTokens, { fetchImpl: f.fn }), { table: "rhs_membership", recordId: REC, at: AT, category: "updated", columns: ["rhs_status"] });
  assert.deepEqual(r.candidates.map((c) => `${c.likelihood}|${c.kind}|${c.name}`), [
    "ran then|background job|Recalculate membership",
    "running then|cloud flow|Nightly tidy",
    "registered|cloud flow|Membership renewals",
    "registered|plug-in step|RHS.Plugins.Membership: Update of rhs_membership",
    "registered|classic workflow|Status change email",
    "registered|plug-in step|Microsoft.Crm.Something"
  ]);
  assert.equal(r.candidates.at(-1)!.microsoft, true);
  assert.ok(f.calls.every((c) => c.method === "GET"), "reads only");
  await assert.rejects(findOrigin(new DataverseClient(DEV, fakeTokens, { fetchImpl: f.fn }), { table: "x;drop", at: AT, category: "updated", columns: [] }), /Not a table name/);
});

test("application users and built-in accounts can be looked up too, and calling accounts are shown", async () => {
  const APP = "c0000000-0000-0000-0000-000000000001";
  const f = fakeFetch((c) => {
    const u = decodeURIComponent(c.url);
    if (u.includes("/systemusers?") && u.includes("contains(")) return { body: { value: [
      { systemuserid: "u1", fullname: "# Membership integration", applicationid: APP },
      { systemuserid: "u2", fullname: "SYSTEM" },
      { systemuserid: "u3", fullname: "Sam Smith", domainname: "Sam@Example.com" }
    ] } };
    if (u.includes(`applicationid eq ${APP}`)) return { body: { value: [{ systemuserid: "aaaaaaaa-0000-0000-0000-000000000009", fullname: "# Membership integration", applicationid: APP }] } };
    if (u.includes("fullname eq 'SYSTEM' and domainname eq null")) return { body: { value: [{ systemuserid: "aaaaaaaa-0000-0000-0000-000000000008", fullname: "SYSTEM" }] } };
    if (u.includes("/audits?")) return { body: { value: [{ auditid: "a1", createdon: AT, action: 2, objecttypecode: "rhs_membership", _userid_value: "x1", _callinguserid_value: "x2", [`_callinguserid_value${FV}`]: "# Payments app", transactionid: "t1" }] } };
    return undefined;
  });
  const client = new DataverseClient(DEV, fakeTokens, { fetchImpl: f.fn });
  const people = await findPeople(client, "mem");
  assert.deepEqual(people.map((p) => `${p.kind}|${p.login}`), [`application|app:${APP}`, "system|name:SYSTEM", "person|sam@example.com"]);
  assert.equal((await personByLogin(client, `app:${APP}`))?.name, "# Membership integration", "found by application ID, the same in every environment");
  assert.equal((await personByLogin(client, "name:SYSTEM"))?.kind, "system");
  const a = await personActivity(client, `app:${APP}`, new Date("2026-11-01"));
  assert.deepEqual([a.entries[0]!.callingUser, a.entries[0]!.transactionId], ["# Payments app", "t1"]);
});

test("bulk delete and import jobs in the period, the person's own first, with their counts", async () => {
  const { bulkJobs } = await import("../src/core/auditexplorer.js");
  const ME = "aaaaaaaa-0000-0000-0000-000000000001";
  const f = fakeFetch((c) => {
    const u = decodeURIComponent(c.url);
    if (u.includes("/systemusers?")) return { body: { value: [{ systemuserid: ME, fullname: "Sam", domainname: "sam@example.com" }] } };
    if (u.includes("/bulkdeleteoperations?")) return { body: { value: [
      { name: "Tidy old memberships", successcount: 4999, failurecount: 1, isrecurring: true, createdon: "2026-11-12T10:00:00Z", _createdby_value: ME, [`_createdby_value${FV}`]: "Sam", [`statuscode${FV}`]: "Succeeded" },
      { name: "Someone else's", successcount: 3, createdon: "2026-11-11T10:00:00Z", _createdby_value: "other", [`_createdby_value${FV}`]: "Pat" }
    ] } };
    if (u.includes("/asyncoperations?")) {
      assert.match(u, /operationtype eq 13 or operationtype eq 5 or operationtype eq 17/);
      return { body: { value: [
        { name: "Tidy old memberships", operationtype: 13, startedon: "2026-11-12T10:00:01Z" },
        { name: "Import of members.csv", operationtype: 5, startedon: "2026-11-12T09:00:00Z", _ownerid_value: ME, [`_ownerid_value${FV}`]: "Sam", [`statuscode${FV}`]: "Succeeded" }
      ] } };
    }
    return undefined;
  });
  const jobs = await bulkJobs(new DataverseClient(DEV, fakeTokens, { fetchImpl: f.fn }), "sam@example.com", new Date("2026-11-01"));
  assert.deepEqual(jobs.map((j) => `${j.kind}|${j.name}|${j.byThisPerson}|${j.deleted ?? ""}`), [
    "bulk delete|Tidy old memberships|true|4999",
    "import|Import of members.csv|true|",
    "bulk delete|Someone else's|false|3"
  ], "a bulk delete's own system job isn't listed twice");
  assert.equal(jobs[0]!.recurring, true);
});

test("what made a delete: a bulk job running at that moment, on any record", async () => {
  const f = fakeFetch((c) => {
    const u = decodeURIComponent(c.url);
    if (u.includes("/asyncoperations?") && u.includes("operationtype eq 13")) return { body: { value: [{ name: "Tidy old memberships", [`operationtype${FV}`]: "Bulk Delete", startedon: "2026-11-12T09:59:00Z" }] } };
    if (u.includes("/asyncoperations?")) return { body: { value: [] } };
    if (u.includes("EntityDefinitions(")) return { body: { EntitySetName: "rhs_memberships" } };
    return { body: { value: [] } };
  });
  const r = await findOrigin(new DataverseClient(DEV, fakeTokens, { fetchImpl: f.fn }), { table: "rhs_membership", recordId: REC, at: AT, category: "deleted", columns: [] });
  assert.deepEqual(r.candidates.map((c) => `${c.likelihood}|${c.name}`), ["running then|Tidy old memberships"]);
  assert.match(r.candidates[0]!.why, /Bulk Delete job/);
});
