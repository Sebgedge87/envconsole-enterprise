# Design pack 3: Health check review

Status: **Approved, 14 December 2026**; amended 14 December 2026 (a separate health check per platform, agreed in the function review)

Builds on: [02-platform-core.md](02-platform-core.md) and [03-connectors-core-functions.md](03-connectors-core-functions.md) (both approved). Editable copy: https://claude.ai/artifact/9unfzbwTwULKcChS8DNdV9

The health check is the core product: a Red, Amber, Green review of a client's environment, with a score, a trend and a report the client receives. It comes across in the initial phase, in Essentials. This pack reviews it before it moves: which checks stay, how they're named, scored, run and reported.

## 1. Today

All file references are in the current console (`src/core/`).

| File | Lines | What it does |
|---|---|---|
| `health.ts` | 1,596 | The checks, areas, findings, `runHealthCheck`, top recommendations, pseudonymising |
| `healthmore.ts` | 822 | Further checks: plug-in code scanning (secrets, endpoints, old libraries), step detail, app registrations |
| `healthscore.ts` | 172 | Score 0–100 per run and per area, bands, per-check overrides |
| `healthtrend.ts` | 200 | One summary per run, kept per environment; compares each run with the last |
| `healthreport.ts` | 248 | HTML report, CSV, Excel tables, snapshot files |
| `healthdoc.ts` | 294 | Word report |
| `businesscentral.ts` | 437 | Business Central health check, its own page and score |
| `sharepoint.ts` | 681 | SharePoint health check, its own page |
| `powerpages.ts` | 562 | Power Pages checks (also an area of the main check) |

Tests: `health`, `healthmore`, `healthportal`, `healthscore`, `healthtrend`, plus a shared messy-environment fixture.

**69 checks in 9 areas:**

| Area | Checks | Score weight |
|---|---|---|
| Security and access | 16 | 25 |
| Failed and long-running processes | 7 | 20 |
| ALM and configuration | 11 | 15 |
| Plugins and integrations | 5 | 15 |
| Process design | 11 | 10 |
| Data and storage | 8 | 10 |
| Power Pages sites | 9 | 10 |
| Web resources (JavaScript) | 1 | 5 |
| Microsoft health rule sets | 1 | none (shown, not scored) |

Score: each area starts at 100, loses 15 per red and 5 per amber; areas are weighted; a red in security caps the total at 69. Weights, costs and single checks can be changed in Settings.

**Known problems:**

1. **Check IDs are positions.** Checks are named `c0`, `c1`… by their place in the list. Adding or reordering a check silently moves score overrides and trend history to the wrong check.
2. **One 1,600-line file.** Checks, areas, wording and the run loop live together, so a change to one check touches the file every check lives in.
3. **Three health checks, three scores.** Dataverse, Business Central and SharePoint each have their own page, score and report.
4. **"Not run" and "green" are close.** A check that couldn't run (missing permission) is marked, but the score leaves the area out rather than saying the score is partial.
5. **The score model is one per install.** A partner can't hold its own model, and old runs depend on the model being saved with them.
6. **Not checked against a real tenant.** The estate review's top risk: almost every check was built against stand-in data.
7. **Azure is left out** and has to be run separately.

## 2. Who it's for

- **Consultants and architects:** run it, read the findings, write recommendations.
- **Account managers and practice leads:** the score, the trend, and the client report.
- **Client contacts (Client viewer role):** read the published report and findings, read-only.
- **Support:** the scheduled run and what got worse since last time.

## 3. Redesign

1. **A check catalogue with stable IDs.** Each check is an entry with a lasting ID such as `security.system-admins`, its area, what it reads, how it's rated, its recommendation, effort, plan tag and version. A one-off map turns `c0`…`c68` into the new IDs, so overrides and history carry over.
2. **One file per check, grouped by area,** in the Health & governance module. The run loop knows nothing about single checks.
3. **A separate health check per platform** (amended 14 Dec 2026, function review #20). Dataverse / Power Platform, Business Central, SharePoint and Azure each have their own health check: own page, Run, findings, score, trend and report, because they are distinct platforms. Business Central and SharePoint run when the client has those add-ons; Azure whenever the client has Azure resources connected. They share one check catalogue, run engine, score model and finding records; each finding carries its `product`. A combined view for the client comes from the client service report, not from a combined health check.
4. **Partial scores say so.** A run with checks that couldn't run shows "Score from 58 of 69 checks", and each not-run check says what permission it needs.
5. **Score model per organisation, saved with each run,** so a change to the model never rewrites old scores.
6. **Runs as a job:** queued, one environment per job, progress shown live, cancellable, read-only by construction (pack 2 readers).
7. **Findings are records,** kept per run, so "new", "fixed" and "still open" come from comparing records, not text.

Two further changes, decided 14 Dec 2026:

- **Retired features stay detectable.** The Dialogs and Deprecated Responsible Contact checks fold into the existing "Deprecated Microsoft products" check, which reports them (and any other retired feature still in use) as amber with a migration recommendation. Older systems still get told; the list drops to 67 checks.
- **Azure becomes its own health check,** like Business Central and SharePoint: the checks in today's `azure.ts` (resources behind webhooks, Service Bus, Key Vault expiry, storage, Logic Apps, Azure Advisor), with its own score. It's included in Essentials and Professional, and runs whenever the client has an Azure subscription connected.

## 4. Approach detail

### Check entry

```ts
interface CheckDef {
  id: string;                 // "security.system-admins", never reused
  area: AreaId;
  product: "dataverse" | "business-central" | "sharepoint" | "azure";
  name: string;
  what: string;               // what it looks at, plain words
  rating: string;             // how Red, Amber and Green are decided
  reads: string[];            // connector paths, for the "what we read" list
  plan: "essentials" | "professional";
  version: number;
  run(ctx: CheckContext): Promise<Finding[]>;
}
```

### Finding record

`{ runId, checkId, rag, title, summary, evidence[], recommendation, effort, quickWin, notRun?: { reason, fix }, internal?: boolean }`

- Evidence never holds a secret's value: only where it was found and what kind it is (from `secretsIn`).
- `internal` marks evidence a client contact never sees (for example, names of staff accounts).

### Plan split

| Essentials | Professional |
|---|---|
| All Dataverse areas except Power Pages; score; trend; what changed since last run; Word and HTML report | Power Pages area; Solution Checker results; risk register export; Power BI export; scheduled delivery of the client report |

Business Central and SharePoint sections follow the client's add-ons, at the client's plan level (pack 1, part 11). The Azure section is in both plans, whenever the client has Azure resources connected.

### Score

- Same rules as today by default (weights, 15 and 5, the security cap of 69). Microsoft health rule sets are now shown and scored, with weight 10; where they haven't been run in the environment, they count as not run.
- Model held per organisation in Admin › Health score; each run stores the model it used.
- Per-check overrides keyed by stable ID.
- A product score is shown only when at least half its checks ran; otherwise "Not enough checks ran".

### Runs

- `health.run` job per environment; several environments run side by side, limited per client.
- Triggered on demand, or by the Monitoring module's schedule (monthly by default).
- Progress events drive the page; Stop cancels between checks.
- Read-only: only the pack 2 readers are available inside a check.

### Events and permissions

- Events: `health.run.started`, `health.run.finished` (score, red, amber, fixed, new), `health.finding.new`, `health.finding.fixed`. Monitoring, Reports and Usage & value listen.
- Permissions: `health.run`, `health.read`, `health.model.manage`, `health.report.publish` (makes it visible to client contacts).

## 5. Screens

New boards on the shell canvas, in the approved soft style, light and phone:

- **Health check, one page per platform** (Dataverse, Business Central, SharePoint, Azure): its score, area tiles with red and amber counts, the findings list (filter by area, rating, new or fixed), and Run.
- **Run progress:** each area ticking through, Stop, and checks that couldn't run with their fix.
- **Finding detail:** what was found, the rating rule, evidence, recommendation and effort, and its history across runs.
- **Trend:** score over time per platform, and what changed since the last run.
- **Admin › Health score:** weights, costs, security cap, per-check overrides, with a preview of how the last run would score.
- **Client contact view:** the published report and findings, no internal evidence.
- Empty state (never run), error state (no access), partial run.

## 6. Expected outputs

| Output | Format | Internal or client | Plan |
|---|---|---|---|
| Health report | Word and PDF, with the organisation's branding | Client | Essentials |
| Interactive report | HTML | Both | Essentials |
| Findings | Excel | Internal | Essentials |
| Risk register | Excel | Internal | Professional |
| Power BI dataset | CSV/Excel | Internal | Professional |
| Check catalogue | Excel: every check, what it reads, how it's rated | Both | Essentials |

The Word report keeps today's sections (summary with score and charts, each area with findings, recommendations, how this was worked out) in a neutral layout with the organisation's branding. Each output gets a sample from demo data before sign-off.

## 7. Acceptance criteria

1. Every check has a stable ID; a test fails if an ID is removed or reused.
2. The `c0`…`c68` map moves every existing override and trend point to the right check; tested with saved runs.
3. Adding a check doesn't change any existing score or trend point.
4. A check can only use the pack 2 readers; it can't send anything but GET.
5. A check that couldn't run is shown as not run, with the permission it needs, and never counts as green.
6. The score says how many checks it's based on; below half, no score is shown.
7. Each run stores the score model it used; changing the model doesn't change old scores.
8. Business Central and SharePoint health checks run only for clients with those add-ons; the Azure health check runs on both plans whenever an Azure subscription is connected; Power Pages only on Professional. Each platform has its own health check, score and report; there is no combined number or combined report.
9. No finding stores a secret's value.
10. A client contact sees only published reports for their client, and never internal evidence.
11. New, fixed and still-open findings come from comparing finding records between runs.
12. A run can be stopped; a stopped run is saved as incomplete and doesn't move the trend.
13. With the same input as today's tests and fixture, every carried-over check gives the same rating.
14. The Word report opens in Word, uses the organisation's branding in a neutral layout, keeps today's sections, and matches the demo sample.
15. Parity: the use cases `health`, `healthtrend`, `bchealth` and `sphealth` are all covered.
16. Dialogs and Deprecated Responsible Contact still in use are reported by the Deprecated Microsoft products check.
17. Microsoft health rule sets count towards the Dataverse score, and count as not run where they haven't been run.
18. Before sign-off, the health check is run on one real environment as part of testing, and each red and amber finding is compared with what the maker portal shows; differences are fixed or explained.

## 8. Moving the data

- Trend points and saved runs move into the client that owns the environment, with check IDs mapped from `c0`…`c68`.
- The install's score model becomes the organisation's model, and older runs keep the model saved with them.
- Saved snapshot files (`health/` folder) are imported as runs where they can be read; otherwise kept as attachments.

## 9. Risks and open questions

1. **Retired checks. Decided 14 Dec 2026:** Dialogs and Deprecated Responsible Contact fold into the Deprecated Microsoft products check, so older systems that still use them are still told.
2. **Microsoft health rule sets. Decided 14 Dec 2026:** shown and scored (weight 10).
3. **Scores. Decided 14 Dec 2026:** one per platform, no combined number. **Amended 14 Dec 2026:** each platform is a separate health check with its own page and report.
4. **Word layout. Decided 14 Dec 2026:** neutral layout with the organisation's branding, keeping today's sections.
5. **Real-tenant check. Decided 14 Dec 2026:** yes, as part of testing (criterion 18).
6. **Azure. Decided 14 Dec 2026:** its own health check and score (amended from "section" the same day), like Business Central and SharePoint. It's included in Essentials and Professional whenever the client has Azure resources connected, not sold as an add-on.
7. **Risk:** the real-tenant run may show checks rating differently from stand-in data; time for fixes is in the estimate.

## 10. Size estimate

About 4.5 weeks (23 days), after packs 1 and 2:

| Piece | Estimate |
|---|---|
| Check catalogue, stable IDs and the ID map (67 checks) | 2 days |
| Split the checks into one file each, by area | 3 days |
| Run as a job: queue, progress, stop | 2 days |
| Finding records and run comparison | 2 days |
| Score model per organisation, versioned, partial scores, rule sets scored | 1 day |
| Business Central and SharePoint health checks (add-on gated) | 2 days |
| Azure health check from `azure.ts` (runs when a subscription is connected) | 2 days |
| Reports: Word, HTML, Excel, risk register, Power BI, catalogue | 3 days |
| Pages: health check, progress, finding, trend, score admin, client view | 3 days |
| Moving the data | 1 day |
| Tests: parity with today's fixture, isolation, plan gating | 1 day |
| Real-environment run, comparison with the maker portal, fixes | 1 day |
