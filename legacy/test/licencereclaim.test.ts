// Licences to reclaim: licence holders cross-referenced with sign-ins in every environment.
import { test } from "node:test";
import assert from "node:assert/strict";
import { licenceReclaim, pseudonymiseReclaim, reclaimCsv, type LicenceHolder } from "../src/core/licencereclaim.js";
import type { PersonActivity, UserActivity } from "../src/core/useractivity.js";

const now = new Date("2026-12-09T09:00:00Z");
const person = (login: string, lastSignIn?: string, avgDays = 10, createdOn = "2025-01-01T00:00:00Z"): PersonActivity => ({ userId: login, name: login, login, createdOn, lastSignIn, months: [], avgDays });
const env = (name: string, people: PersonActivity[], accessLogged = true): UserActivity => ({ env: name, url: `https://${name}.example.com`, months: [], accessLogged, people, capped: [], fromStore: [] });
const holder = (login: string, licences = ["Dynamics 365 Sales Enterprise"], enabled = true): LicenceHolder => ({ name: login, login, enabled, licences });

test("a licence is kept when its holder signs in to any environment, and reclaimable only when they sign in to none", () => {
  const holders = [holder("sam@example.com"), holder("idle@example.com"), holder("off@example.com", undefined, false), holder("ghost@example.com"), holder("rare@example.com"), holder("tm@example.com", ["Dynamics 365 Team Members"])];
  const reports = [
    env("DEV", [person("sam@example.com", "2026-12-01T09:00:00Z"), person("idle@example.com", "2026-07-01T09:00:00Z")]),
    env("PROD", [person("idle@example.com"), person("rare@example.com", "2026-12-05T09:00:00Z", 0.5), person("tm@example.com", "2026-12-05T09:00:00Z", 0.3)])
  ];
  const r = licenceReclaim(holders, reports, now);
  const v = Object.fromEntries(r.rows.map((x) => [x.login, x.verdict]));
  assert.deepEqual(v, { "sam@example.com": "in-use", "idle@example.com": "reclaim", "off@example.com": "reclaim", "ghost@example.com": "check", "rare@example.com": "light", "tm@example.com": "in-use" });
  const idle = r.rows.find((x) => x.login === "idle@example.com")!;
  assert.deepEqual([idle.lastEnv, idle.userIn], ["DEV", ["DEV", "PROD"]], "the latest sign-in across environments");
  assert.deepEqual(r.totals, { holders: 6, reclaim: 2, check: 1, light: 1, "in-use": 2 });
  assert.equal(r.rows[0]!.verdict, "reclaim", "the ones to act on come first");
});

test("when sign-ins aren't logged where someone is a user, they're marked to check, not reclaimed", () => {
  const r = licenceReclaim([holder("a@example.com"), holder("b@example.com")], [env("DEV", [person("a@example.com")], false), env("PROD", [person("b@example.com")]), env("UAT", [person("b@example.com")], false)], now);
  assert.deepEqual(r.rows.map((x) => [x.login, x.verdict]), [["a@example.com", "check"], ["b@example.com", "check"]]);
  assert.match(r.notes.join(" "), /aren't logged in DEV, UAT/);
});

test("names can be hidden, and the Excel rows carry the reason", () => {
  const r = pseudonymiseReclaim(licenceReclaim([holder("sam@example.com")], [env("DEV", [])], now));
  assert.deepEqual([r.rows[0]!.name, r.rows[0]!.login], ["Person 1", ""]);
  assert.match(reclaimCsv(r), /^"Suggestion","Person".*\r\n"Check","Person 1","","Dynamics 365 Sales Enterprise","Yes"/);
});
