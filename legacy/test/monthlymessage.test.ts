import { test } from "node:test";
import assert from "node:assert/strict";
import { auditPairs, clientMessage, csmMessage, messageCard, messageDocx, messageMarkdown, monthBefore, monthlyMessages, postMessage, technicalMessage } from "../src/core/monthlymessage.js";
import { saveMonthlyAudit, type MonthlyAudit } from "../src/core/changes.js";
import type { Store } from "../src/core/store.js";
import { PROD } from "./helpers.js";

/** Tests for the monthly message: three write-ups of the audits, Markdown, Word, Teams. */

function memoryStore(): Store {
  const records = new Map<string, Map<string, unknown>>();
  const state = new Map<string, string>();
  return {
    putRecord: async (col: string, id: string, data: unknown) => {
      if (!records.has(col)) records.set(col, new Map());
      records.get(col)!.set(id, structuredClone(data));
    },
    getRecord: async <T>(col: string, id: string) => records.get(col)?.get(id) as T | undefined,
    listRecords: async <T>(col: string, limit = 1000) =>
      [...(records.get(col) ?? new Map()).entries()].sort(([a], [b]) => a.localeCompare(b)).slice(0, limit).map(([id, data]) => ({ id, data: data as T })),
    getState: async (k: string) => state.get(k),
    putState: async (k: string, v: string) => { state.set(k, v); }
  } as unknown as Store;
}

const audit = (id: string, o: Partial<MonthlyAudit> = {}): MonthlyAudit => ({
  id, env: { name: "PROD", url: PROD.url }, ranAt: `${id}-28T00:00:00Z`, files: [], errors: [],
  changes: { month: id, days: 30, daysWithChanges: 12, counts: { added: 10, changed: 30, removed: 2, total: 42 }, byArea: { Component: 40, Setting: 2 }, byPerson: [{ name: "Sam Example", changes: 20 }], bySolution: [{ name: "ex_core", changes: 25 }], perDay: [] },
  ...o
});
const now = audit("2026-11", {
  health: { score: 72, label: "Fair", red: 2, amber: 5, previousScore: 68, worse: 1, better: 3 },
  signIns: { activeUsers: 36, signIns: 1200, accessLogged: true }, pageLoad: { avgMs: 1800, p95Ms: 4100, views: 900 },
  releases: { coming: 12, automatic: 3, touchYours: 2, top: [{ product: "Dynamics 365 Customer Service", feature: "Improved case form layout", date: "2027-01-15", automatic: true }] }
});
const before = audit("2026-10", { signIns: { activeUsers: 42, signIns: 1300, accessLogged: true }, pageLoad: { avgMs: 2000, p95Ms: 4500, views: 850 } });

test("client summary: plain words, what got better, and what's coming", () => {
  const m = clientMessage("2026-11", [{ audit: now, previous: before }]);
  const text = messageMarkdown(m);
  assert.equal(m.title, "Your systems in November 2026");
  assert.match(text, /Health score: 72 out of 100 \(fair\), up 4 on last time\./);
  assert.match(text, /3 items from the last check are now better\./);
  assert.match(text, /42 updates were made to the system over 12 days/);
  assert.match(text, /36 people used it, signing in 1,200 times \(down from 42\)/);
  assert.match(text, /Pages opened in 1\.8 seconds on average, 10% faster than the month before\./);
  assert.match(text, /Improved case form layout \(Dynamics 365 Customer Service, January 2027\)/);
  assert.doesNotMatch(text, /amber|ex_core|Sam Example/, "no technical detail for the client");
});

test("customer success report: a rating, adoption, value, risks and next steps", () => {
  const m = csmMessage("2026-11", [{ audit: now, previous: before }]);
  const s = m.sections[0]!;
  assert.equal(s.heading, "PROD: At risk", "fewer people, red findings, worse findings and automatic updates");
  assert.ok(s.lines.includes("Adoption: 36 people active, 1,200 sign-ins (-14% on the month before)."));
  assert.ok(s.lines.some((l) => /^Value: Pages 10% faster/.test(l)));
  assert.ok(s.lines.some((l) => /^Risk: Fewer people using it: down 14%/.test(l)));
  assert.ok(s.lines.some((l) => /^Next: Brief the client on the Microsoft updates/.test(l)));
  assert.match(m.intro, /1 at risk/);
  const calm = csmMessage("2026-11", [{ audit: audit("2026-11", { signIns: { activeUsers: 40, signIns: 900, accessLogged: true }, health: { score: 90, label: "Good", red: 0, amber: 1, worse: 0, better: 1 } }) }]);
  assert.equal(calm.sections[0]!.heading, "PROD: Healthy");
});

test("technical: every figure, and what couldn't be read", () => {
  const t = messageMarkdown(technicalMessage("2026-11", [{ audit: { ...now, errors: ["Sign-ins: no access"] }, previous: before }]));
  assert.match(t, /Health score 72 \(Fair\), \+4 since the last run; 2 red and 5 amber findings/);
  assert.match(t, /By area: Component 40, Setting 2\./);
  assert.match(t, /Most changed solutions: ex_core \(25\)/);
  assert.match(t, /Page load: average 1,800 ms, 95% within 4,100 ms, 900 pages \(average 2,000 ms the month before\)/);
  assert.match(t, /Not complete: Sign-ins: no access/);
});

test("from the store: the month and the one before; Word, Teams card and posting", async () => {
  const store = memoryStore();
  await saveMonthlyAudit(store, before);
  await saveMonthlyAudit(store, now);
  assert.equal(monthBefore("2026-01"), "2025-12");
  const pairs = await auditPairs(store, [{ url: PROD.url }], "2026-11");
  assert.equal(pairs[0]!.previous?.id, "2026-10");
  const ms = await monthlyMessages(store, [{ url: PROD.url }], "2026-11");
  assert.deepEqual(ms.map((m) => m.kind), ["technical", "client", "csm"]);
  assert.deepEqual(await monthlyMessages(store, [{ url: PROD.url }], "2026-09"), []);
  assert.equal(messageDocx(ms[1]!).subarray(0, 2).toString(), "PK");
  const card = messageCard(ms[2]!, "https://console.example.com/#/overview") as { attachments: { content: { body: { text: string }[]; actions: { url: string }[] } }[] };
  assert.equal(card.attachments[0]!.content.body[1]!.text, "For the customer success manager");
  assert.equal(card.attachments[0]!.content.actions[0]!.url, "https://console.example.com/#/monthly");
  const sent: { url: string; body: string }[] = [];
  const fetchImpl = (async (url: string, init: { body: string }) => { sent.push({ url, body: init.body }); return { ok: true, status: 200, text: async () => "" }; }) as unknown as typeof fetch;
  await postMessage("https://example.webhook.office.com/webhookb2/abc", ms[1]!, { fetchImpl });
  assert.match(sent[0]!.body, /Your systems in November 2026/);
  await assert.rejects(postMessage("http://example.com/hook", ms[1]!, { fetchImpl }));
});
