/** Mailbox health: reads only, flags what's wrong, and downloads as Excel. */
import assert from "node:assert/strict";
import { it } from "node:test";
import { MAILBOXES_HANDLERS, MAILBOXES_MANIFEST, toMailbox } from "../modules/dataverse/mailboxes/index.js";
import { fakeMicrosoft, moduleServer } from "./modulekit.js";

const now = new Date();
const mailboxes = { value: [
  { mailboxid: "m1", name: "Sam Example", emailaddress: "sam@example.com", statecode: 0, emailrouteraccessapproval: 1, incomingemailstatus: 1, outgoingemailstatus: 1, actstatus: 1, incomingemaildeliverymethod: 2, outgoingemaildeliverymethod: 2, lastsuccessfulsynccompletedon: now.toISOString() },
  { mailboxid: "m2", name: "Support queue", emailaddress: "support@example.com", statecode: 0, "_regardingobjectid_value@Microsoft.Dynamics.CRM.lookuplogicalname": "queue", emailrouteraccessapproval: 2, incomingemailstatus: 2, outgoingemailstatus: 0, incomingemaildeliverymethod: 2, outgoingemaildeliverymethod: 2 }
] };

it("reads mailboxes, errors and profiles with GET only, problems first", async () => {
  const ms = fakeMicrosoft([
    ["GET", /\/mailboxes\?/, 200, mailboxes],
    ["GET", /\/tracelogs\?/, 200, { value: [{ createdon: now.toISOString(), level: 3, text: "<b>Email</b> couldn't be received", "_regardingobjectid_value@OData.Community.Display.V1.FormattedValue": "Support queue", "_regardingobjectid_value@Microsoft.Dynamics.CRM.lookuplogicalname": "mailbox" }] }],
    ["GET", /\/emailserverprofiles\?/, 200, { value: [{ emailserverprofileid: "p1", name: "Microsoft Exchange Online", servertype: 4, statecode: 0 }] }]
  ]);
  const s = await moduleServer([{ manifest: MAILBOXES_MANIFEST, handlers: MAILBOXES_HANDLERS }], ms);
  try {
    const r = await s.call("/api/mailboxes/health?environment=dev", "vic");
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.mailboxes[0].name, "Support queue");
    assert.equal(r.json.mailboxes[0].problem, "error");
    assert.deepEqual(r.json.mailboxes[0].why, ["Email address not approved", "Incoming email failing", "Never synchronised"]);
    assert.equal(r.json.mailboxes[1].problem, "none");
    assert.equal(r.json.errors[0].text, "Email couldn't be received");
    assert.equal(r.json.profiles[0].type, "Exchange Online");
    const x = await s.call("/api/mailboxes/health?environment=dev&format=xlsx", "vic");
    assert.equal(x.status, 200);
    assert.equal(x.bytes.subarray(0, 2).toString(), "PK");
    assert.ok(ms.sent.every((m) => m.method === "GET"));
  } finally { s.close(); }
});

it("a mailbox not synchronised for over a day is a warning", () => {
  const m = toMailbox({ mailboxid: "x", emailrouteraccessapproval: 1, incomingemaildeliverymethod: 2, lastsuccessfulsynccompletedon: "2026-12-20T00:00:00Z" }, new Date("2026-12-24T00:00:00Z"));
  assert.equal(m.problem, "warning");
  assert.deepEqual(m.why, ["Not synchronised for over a day"]);
});
