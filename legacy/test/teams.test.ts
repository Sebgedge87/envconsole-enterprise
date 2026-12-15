import { test } from "node:test";
import assert from "node:assert/strict";
import { DataverseClient } from "../src/core/dataverse.js";
import { teamDetail } from "../src/core/security.js";
import { groupMembers } from "../src/core/entragroups.js";
import { DEV, fakeFetch, fakeTokens } from "./helpers.js";

const GROUP = "ab3d2d79-42e4-4df8-a719-8854120b4638";

test("a team's roles and members, in each business unit that has a team by that name", async () => {
  const f = fakeFetch((c) => {
    const u = decodeURIComponent(c.url);
    if (u.includes("/teams?")) {
      assert.match(u, /name eq 'Example O''Team'/, "quotes in the name are escaped");
      return { body: { value: [{
        name: "Example O'Team", teamtype: 2, azureactivedirectoryobjectid: GROUP, isdefault: false,
        "membershiptype@OData.Community.Display.V1.FormattedValue": "Members and guests",
        "_businessunitid_value@OData.Community.Display.V1.FormattedValue": "Example BU",
        teamroles_association: [{ name: "Sales Person" }, { name: "Basic User" }, { name: "Sales Person" }],
        teammembership_association: [
          { fullname: "Sam Example", domainname: "Sam@Example.com", isdisabled: false },
          { fullname: "Alex Example", domainname: "alex@example.com", isdisabled: true },
          { fullname: "# Integration", domainname: "integration@example.com", applicationid: "x" }
        ]
      }] } };
    }
    return undefined;
  });
  const [t] = await teamDetail(new DataverseClient(DEV, fakeTokens, { fetchImpl: f.fn }), "Example O'Team");
  assert.deepEqual(t!.roles, ["Basic User", "Sales Person"]);
  assert.equal(t!.kind, "Entra security group");
  assert.equal(t!.businessUnit, "Example BU");
  assert.deepEqual(t!.members.map((m) => `${m.name}|${m.login}|${m.disabled}|${m.app}`), ["# Integration|integration@example.com|false|true", "Alex Example|alex@example.com|true|false", "Sam Example|sam@example.com|false|false"]);
  await assert.rejects(teamDetail(new DataverseClient(DEV, fakeTokens, { fetchImpl: f.fn }), "  "), /Not a team name/);
});

test("an Entra group's members, nested groups included, page by page", async () => {
  const f = fakeFetch((c) => {
    if (c.url.endsWith(`/groups/${GROUP}?$select=id,displayName`)) return { body: { id: GROUP, displayName: "Example Legacy Users" } };
    if (c.url.includes("/transitiveMembers/microsoft.graph.user") && !c.url.includes("skiptoken")) {
      assert.equal(c.headers.ConsistencyLevel, "eventual");
      return { body: { value: [{ displayName: "Sam Example", userPrincipalName: "Sam@Example.com", accountEnabled: true, userType: "Member" }], "@odata.nextLink": `https://graph.microsoft.com/v1.0/groups/${GROUP}/transitiveMembers/microsoft.graph.user?$skiptoken=2` } };
    }
    if (c.url.includes("skiptoken=2")) return { body: { value: [{ displayName: "Guest Example", userPrincipalName: "guest_example.org#EXT#@example.com", accountEnabled: false, userType: "Guest" }] } };
    return undefined;
  });
  const g = await groupMembers(fakeTokens, GROUP, f.fn as never);
  assert.equal(g.name, "Example Legacy Users");
  assert.deepEqual(g.members.map((m) => `${m.name}|${m.enabled}|${m.guest}`), ["Guest Example|false|true", "Sam Example|true|false"]);
  assert.equal(g.members[1]!.login, "sam@example.com");

  const refused = fakeFetch(() => ({ status: 403, body: { error: { message: "Insufficient privileges to complete the operation." } } }));
  await assert.rejects(groupMembers(fakeTokens, GROUP, refused.fn as never), /GroupMember\.Read\.All.*reader app/);
  await assert.rejects(groupMembers(fakeTokens, "not-a-guid"), /Not a group ID/);
});
