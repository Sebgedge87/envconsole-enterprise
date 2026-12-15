# Hand-off: where the build is and what comes next

Branch `codex/dataverse-area-1` combines the health work with the legacy bridge from 528f888. Run history (including For a record), Solutions, Apps & features and Background jobs are registered. See [PARITY](PARITY.md) for remaining gaps. The header shows the account menu and Light and Dark controls.
Run history uses the original range parser for custom UTC periods and an ECharts heatmap for local failure times. Solutions uses the same managed status comparison on screen and in Excel.

Branch `codex/dataverse-health-reports` adds Word export for individual saved Dataverse reviews with an ECharts ratings chart rendered by resvg. Excel findings and Word scoring details are also available. Area 1 remains in progress.
Admin › Health score supports organisation settings, individual deductions and exclusions, the security cap and a preview against a recent complete run.
## What this is
Env Console Enterprise is the modular, multi-organisation rebuild of Env Console. A partner (organisation) looks after client tenants. For each client it reads Dataverse / Power Platform, Business Central, SharePoint, Azure and Microsoft 365, checks their health, and makes guarded changes.

The design is in `docs/design/`:

| File | What it covers |
|---|---|
| 00 | Enterprise review |
| 01 | Design direction |
| 02 | Pack 1, platform core |
| 03 | Pack 2, connectors and core functions |
| 04 | Pack 3, health check |
| 05 | Carry-over list, with the owner's answers A–F |
| 06 | Function-by-function review |

**The function list is the source of truth for scope:** 54 functions, grouped by platform, at the end of `06-function-review.md`.

## Before you start: access to the current console
Porting depends on reading the current console. Give this workspace read access to the repo **Sebgedge87/EnvironmentConsole** (`src/core`, `public/pages`, `test`). Never push to it. If you can't open it, stop and ask the owner rather than rewriting from the design docs.

## How the code fits together
- **Request path** (`platform/http/server.ts`):
  - It authenticates the request and builds the tenancy context (organisation, and the client from the `x-client` header).
  - `ModuleRegistry.authorise` (`platform/kernel/registry.ts`) checks the route, the feature and the permission against the manifests.
  - The handler gets a `RouteCall`:
    - `environment(id)`: one of this client's environments.
    - `systems()`: the connector hub, for reading.
    - `change(kind, {environmentId, items, reason}, writer)`: one environment.
    - `batch(kind, {changes, reason})`: several environments; always waits for approval.
    - `apply(approval)`: carries out an approved request as the person who asked.
- **Connectors** (`connectors/*`): readers that only send GET. Example: `dataverseReader(address, hub.use(DATAVERSE))` gives `get` and `all` with paging. Errors are shared `ConnectorError`s (`platform/connect/contract.ts`).
- **Change route** (`platform/changes/`):
  - `changes.ts`: risk levels, item limits, reason rules, `needsApproval`, the environment lock, and an audit entry per item.
  - `approvals.ts`: requests with stored parts per environment, decide, cancel, and Applied or Failed.
  - `runners.ts`: each module registers a runner per change-kind prefix (see `apps/modules.ts`), so approved changes are carried out on approval.
- **Storage:** `OrgStore` (`platform/storage/store.ts`), with records partitioned by organisation. There are file, memory and Azure Table backends.
- **Web shell** (`apps/web/src`, React 18 + Fluent UI v9, bundled by `scripts/build-web.mjs`):

  | File | What's in it |
  |---|---|
  | `main.tsx` | Shell and menu |
  | `pages.tsx` | Admin pages, `useData`, `useAction`, `Head`, `State` |
  | `kit.tsx` | `useEnvironment`, `Section`, `DataTable`, `LineChart`, `EnvMatrix`, `EnvPills`, `useChange`, `Reason` |
  | `modules.tsx` | Capacity, Licences, Role builder, Approvals |
  | `sidebyside.tsx` | Flows & plug-ins, Connections & variables |

- **Worked example to copy:**
  - `modules/dataverse/components/index.ts`: manifest, reads, change kinds, a batch, whole-environment changes and a runner;
  - `test/sidebyside.test.ts`: a stand-in Microsoft that keeps state;
  - `test/modulekit.ts`: a test server with org admin `alex`, consultant `con` and viewer `vic`.

## Done
| Piece | Where |
|---|---|
| Phase 1: kernel, tenancy, store, permissions, entitlements, audit, change route, approvals, lock, web server, admin, Azure Table backend, migration, web shell | commits up to b48ee2f |
| Pack 2: connector readers; Capacity, Licences, Role builder (with Excel), Environment variables, Flows & plug-ins | |
| Local mode sign-in, and "Sign in with Microsoft finds your clients" | |
| Carry-over step 1: shell, Your settings, theme pills, Ctrl+K, pinned pages | 1b0c01c |
| Function review and gaps A–H (54 functions) | b136193 |
| Modules grouped by platform | ee46283 |
| Carry-over step 2 | 4dae094, 30f2577 |

Carry-over step 2 is every environment side by side:
- **Flows & plug-ins:** owner, owner's account off, last changed, failures in 7 days, and turn everything off / on / back on.
- **Connections & variables:** owners, and which flows use what.
- **Batches** always wait for approval and are applied once approved.
- **Approvals page:** Applied or Failed per environment, the approver's note, cancel, and the waiting count.
- **Approvals access:** everyone with client access sees requests and the waiting count. Only approvers can decide other people's requests. Requesters can cancel their own waiting requests, even as viewers.

- **Carry-over step 3:** Licences planning and environment comparison, managed role confirmation, automatic role changes and undo on approval, Capacity Excel export. Verified against EnvironmentConsole main 4ea6fbb. Environment counts use its aggregate FetchXML, read/write people filter and caltype grouping.

- **Console usability:** successful local sign-in closes its tab where allowed. Environment lists support search and collapse. Personal palettes, organisation tint and alternating table rows work in both themes.

- **Pack 3, first Dataverse check:** `modules/dataverse/health` checks all customer dialog definitions, cases with Responsible Contact and the six retired product families from EnvironmentConsole main 4ea6fbb. Version 2 keeps the shipped ID for history and scores in ALM and configuration. The case query checks for presence only. The page supports on-demand runs, Stop between reads, saved history and comparisons. `platform/health/score.ts` implements weighted areas, coverage and the security cap. Each run saves the default model. Coverage uses the planned 67 checks on Professional or 58 on Essentials. The score is withheld below half coverage.

- **Action dialogs:** variable editing now opens from Actions, scoped to editable environments and the selected client. Changes, approval decisions and administration use dialogs.

- **Overview (#37 and 1.10)** opens on all accessible clients with a per-client view, moveable and resizable tiles, pending approvals and recent request history. Home reads stored data only. The cloud flow read saves failure counts for today (UTC) and seven days. Home shows known red findings with partial coverage. Without confirmed reds it still says "Not checked yet". Connect Alerts when its source exists.
- **Display** uses the design font stack across Fluent and charts, lighter unselected buttons and consistent gaps below actions. Overview and Licences support named column layouts stored per person in this browser.

- **Pack 3 catalogue and workflow checks.** `modules/dataverse/health/catalogue.ts` maps c0–c68 from EnvironmentConsole 4ea6fbb to 67 permanent IDs, including the three aliases for retired features. The nine Power Pages entries require Professional. From version 3, runs save each check ID, version, area and rating. Classic background and real-time workflows share a read and exclude Microsoft publishers.

- **Pack 3, Dataverse version 4.** 24 of 67 checks implemented, including all seven in Failed and long-running processes. The 21 additions cover c0–c5, c9–c15, c18, c20, c21, c26, c40, c43, c53 and c58. The grouped sources in `access.ts`, `flows.ts` and `operations.ts` share reads for related results. Only summaries persist. Checks with missing data are excluded from coverage. Compare against a real test tenant before release, especially permissions and data volumes.

- **Health check selection, version 5.** The run dialog lists available checks by area. The server validates the selection and skips unrelated reads. Selected runs are available in history. Overview keeps the last complete all-check run. Earlier results retain their original check counts. Results show area filters and a breakdown of findings versus checks.

- **Health trends** now sit inside Health check. The last 100 runs supply the saved ratings, coverage and score. Stopped, targeted and wholly unreadable runs do not move the trend. The parity report maps original IDs to the agreed destinations from the function review.

- **Version 6** adds c23, c24, c36, c37, c39, c42 and c57. Up to 31 checks can run. Essentials requires 29 readings to score and Professional requires 34. This is partial coverage pending the other 36 checks and real-tenant validation.

- **Version 7** adds c31, c52, c55 and c56 from the original health and healthmore sources. 35 of 67 checks are available. Professional can now score with 34 successful checks. The form and table samples share custom table metadata within one run. Verify request volumes and visibility on a test tenant.
- **Version 8** adds c19, c22, c27, c29, c30, c32, c33 and c34. 43 of 67 checks are available. Information contributes to coverage only. Enterprise has a production flag but no managed-test classification, so c19 and c22 apply stricter ratings only in production. Verify Solution Health Hub labels on localised tenants.
- **Version 9** adds c16, c17, c48, c49 and c54. 48 of 67 checks are available. Role checks share the root role list, use up to four simultaneous privilege reads and report incomplete coverage over 60 custom roles. Verify settings visibility and privilege depths on a test tenant.
- **Version 10** adds c41 and c46. 50 of 67 checks are available. Cascade checks reuse table counts within a run. Step configuration uses registration metadata and image column selections only.

- **Version 11** adds c25 and carries the original check descriptions and criteria into the picker, saved findings and catalogue workbook. 51 of 67 checks are runnable. Saved reviews have offline HTML, Word and Excel exports, rating filters and up to ten recommendations by severity. Earlier runs retain the data originally captured.
- **Finding detail** shows history from recent reviews. Internal evidence for c25, c27, c31, c41 and c56 is stored separately under the environment’s health collection name with an `-evidence` suffix and a run ID. Only staff with health read access can retrieve it. Include that collection in retention and deletion work. The first 100 items per finding are saved. No raw record values, connection IDs or names of people are included.
- **Still missing from the original workflow** are evidence for the other checks, effort and quick-win ranking, the complete client report layout, interactive multi-environment exports and independent checker, checklist and layer workflows. The review downloads are internal. Publication, PDF, risk register and Power BI exports remain outstanding. The number of runnable checks is not a measure of parity.

- **Multi-environment health reviews** use the original sequential selection flow with per-environment progress, Stop, saved runs and a comparison matrix. The browser coordinates the requests. Closing the page abandons pending environments. This is still awaiting the shared job queue.

- **Help** is in Shared and linked from each current page. The build bundles the same guide as docs/USER-GUIDE.md. Add a section and a route in apps/web/src/help.tsx with each new page. Search and section links work locally. The comparison now has 57 original use cases without a declared owner, including merges and retired pages.

Run `npm test` for the combined Enterprise and legacy suite.

## How to port (agreed 15 Dec 2026)
**The original console's code is already in this repo, unchanged.** Wire it up; don't rewrite it.
- **`legacy/src/core`, `legacy/src/mcp`, `legacy/src/demo`**: the original's logic, copied as it is from EnvironmentConsole main 4ea6fbb.
- **`legacy/test`**: the original's 53 tests for that code. They run with `npm test`, and must keep passing.
- **`platform/legacy/bridge.ts`** is the only way platform code reaches it:
  - `legacyClient(environment, { hub, connector: DATAVERSE })` gives the original `DataverseClient`, read-only, with the client's own connection. A write through it is refused before anything is sent.
  - `legacyStore(store, ctx)` gives the original `Store`, kept per organisation and client.
  - Add the same for Graph, BC, SharePoint and Azure when the first area needs them (`graphread.ts`, `bcread.ts`, `sharepoint.ts`, `azure.ts`).
- **Worked example: Background jobs (#14).**
  - `modules/dataverse/jobs/index.ts` has the manifest and routes, and calls the original's `listProblemJobs` through the bridge.
  - The page is `apps/web/src/jobs.tsx`.
  - The test is `test/jobs.test.ts`.
  - The page now compares environments, exports Excel and supports single-job Cancel and Resume through the change route. The API checks the current problem again before execution.

**For each area:**
1. Add a module under its platform folder. Its routes call the `legacy/src/core` functions through the bridge.
2. Rebuild the page in React with Fluent UI v9 and the kit (`Section`, `DataTable`, `EnvMatrix`, pills, `Choice`), following the original page in `public/pages` (in the EnvironmentConsole repo) for content and behaviour.
3. Anything that changes a client system becomes a change kind with a writer, on the change route. Never call a legacy write directly.
4. Adapt that area's server tests from the original repo (`test/*.test.ts` that use `src/server`) to the module.
5. Use the support libraries (see Libraries): ECharts, TanStack, React Flow, and for Word the ported `legacy/src/core/docx.ts`, `reportcharts.ts` and resvg (already installed).

**Rules:**
- **Don't rewrite logic that's in `legacy/`.** Fix it there only if it's wrong, and say so in the commit.
- **Agreed carry-overs are built without asking.** Anything decided in `06-function-review.md` (keep, merge, information check, folded into the health check) is the spec. Ask the owner only about things that are new, or different from both the original and the review.
- **The original keeps running for real work** until the parity report is empty.
- **After each area,** update `docs/USER-GUIDE.md`, this file and `PARITY.md`, then commit.

## Next steps, in order
Function numbers are from the list of 54 in `06-function-review.md`. Sources are in the original repo (`src/core/*.ts`, `public/pages/*.js`).

1. **Finish the Dataverse health check (12)**, with its reports (`04-health-check-review.md`).
   - **Sources:** `health.ts`, `healthmore.ts`, `healthscore.ts`, `healthtrend.ts`, `healthreport.ts`, `healthdoc.ts`, `powerbi.ts`, `checklist.ts`, `solutionchecker.ts`, `layers.ts`, `unmanagedlayers.ts`; pages `health.js`, `healthtrend.js`, `checker.js`, `checklist.js`, `layers.js`, `plugins.js`.
   - **Checks:** port the remaining checks using the catalogue IDs, with per-check read paths, rating criteria and recommendations. Run it as a job, with findings records, trends and the organisation's model editor. Gap G (Advisor and Managed Environments recommendations) is one of its areas. Folded areas can still be run on their own.
   - **Libraries:** this step ports the Word builder (`docx.ts`), `reportcharts.ts` and resvg.
2. **Data & automation:** Run history with "for a record" (13), Background jobs (14), Solutions (6), Apps & features (7).
   - **Sources:** `runs.ts`, `recordruns.ts`, `jobs.ts`, `solutions.ts`, `appsfeatures.ts`; pages `runs.js`, `recordruns.js`, `jobs.js`, `solutions.js`, `appsfeatures.js`.
3. **Compare and change:** Environment compare (8, with solution compare, drift and readiness), What changed (10), Support view (11), Dependency impact (9), Data model (4), Delete & update check (5), Connection handover (3).
   - Function 8 is wired through the read-only bridge. The overview, solution components, drift and release checks share a page and workbook. Line comparisons check solution membership again. Live deployment verification remains.
   - **Sources:** `envcompare.ts`, `compare.ts`, `drift.ts`, `deploymentreadiness.ts`, `sourcereadiness.ts`, `changes.ts`, `cmdb.ts`, `discovery.ts`, `baselines.ts`, `dependencies.ts`, `datamodel.ts`, `cascade.ts`, `connectionhandover.ts`; pages `envcompare.js`, `compare.js`, `drift.js`, `changes.js`, `discovery.js`, `dependencies.js`, `datamodel.js`, `cascade.js`, `handover.js`, `operations.js`.
   - **Libraries:** brings React Flow, for the data-model and dependency diagrams.
4. **Security & usage:** Security roles (16), User settings (18), Audit explorer (19), Usage & performance with Power Pages and the page-open test (15), Expiring & broken (21).
   - **Sources:** `security.ts`, `roleassign.ts`, `usersettings.ts`, `auditexplorer.ts`, `audit.ts`, `usage.ts`, `powerpages.ts`, `pagetest.ts`, `expiring.ts`; pages `security.js`, `roleassign.js`, `usersettings.js`, `auditexplorer.js`, `usage.js`, `powerpages.js`, `expiring.js`.
5. **Tenant:** environments & DLP (32), Licences & activity with licences to reclaim (33), App registrations and guests (34), Microsoft service health (49, new: agree first).
   - **Sources:** `governance.ts`, `useractivity.ts`, `licencereclaim.ts`, `entragroups.ts`; pages `governance.js`, `useractivity.js`, `activity.js`.
6. **Business Central (22–26, 52, 53).** Function 52 is new (agree first); function 53 is new too (agree first).
   - **Sources:** `businesscentral.ts`, `bcread.ts`, `bcmonthly.ts`; pages `bc.js`, `bcenvs.js`, `bcoverview.js`.
7. **SharePoint (27–29, 54).** Function 54 is new (agree first).
   - **Sources:** `sharepoint.ts`; pages `sp.js`, `spoverview.js`, `spsites.js`.
8. **Azure (30, 31, 51).** Function 51 is new (agree first).
   - **Sources:** `azure.ts`, `keyvault.ts`; page `azure.js`.
9. **Shared:** Alerts (36), Reports (37), client and technical reports (38), Value delivered with improvements (39), monthly record (40), Risk register (41), weekly digest with Message Center (42), Release wave (43), Help (45), What the console can read (50, new: agree first).
   - **Sources:** `alerts.ts`, `monitoring.ts`, `report.ts`, `servicereport.ts`, `monthlymessage.ts`, `monthlyrun.ts`, `valuereport.ts`, `improvements.ts`, `riskregister.ts`, `digest.ts`, `messagecenter.ts`, `releaseplans.ts`, `releasereport.ts`; pages `alerts.js`, `reports.js`, `value.js`, `improvements.js`, `risks.js`, `digest.js`, `releasewave.js`, `help.js`.
10. **Add-ons:** Assistant panel (46), MCP connector (47), demo data across every platform (48).
    - **Sources:** `assistant.ts`, `assistanttools.ts`, `src/mcp`, `src/demo`.
11. **Hosted sign-in with Entra** (pack 1). In the same step, local secrets move to DPAPI. The local sign-in key is still a plain file in `.data/keys`, so port `src/core/secure.ts`.
12. **Carry-over items, as their pages arrive** (`05-carry-over.md`):
    - 1.5: page groups with tabs;
    - 1.7: a help link on every page;
    - 1.8: a Refresh button on every page that reads live;
    - 1.9: environment colours on badges everywhere;
    - 3.6: a link to Licences to reclaim;
    - 5.7: a link to the handover page.
13. **Design packs 4–8 only where an area needs new design.** A straight carry-over works from the original page and the function review. New functions (49–54, the vulnerability scanner) are designed and agreed with the owner before they're built.
14. **Moving a current install (phase 7):** finish `pcx migrate`. A file store or Azure tables install becomes one organisation, with its environments grouped into clients by project (pack 1, part 8).
15. **Enterprise operations (phase 8):**
    - Bicep for UK South, with UK West as the pair;
    - backups and a tested restore;
    - Application Insights and alerts for the console itself;
    - a security review and a pen-test checklist;
    - documents for buyers (security, data handling, SLA).

## Retiring the old console
Run `npm run parity -- ../EnvironmentConsole` against a read-only checkout after building. Add `--strict` to fail while gaps remain. See [PARITY.md](PARITY.md) for the 4ea6fbb comparison. The work menu now has Overview, and Ctrl+K includes authorised pages hidden from the menu.
The parity test (pack 1, criterion 12) reads the original's use cases (`src/core/usecases.ts`, `USE_CASES`) and lists any not yet covered by a module manifest's use-case ids. The old console is retired only when that list is empty and the owner signs it off.

## Libraries (decided 14 Dec 2026)
The rule: move a library from the current console only if it is worth it, and use a better option where there is one. Each library goes in only with the page or report that first needs it, pinned to an exact version.

| In the current console | Decision | Why |
|---|---|---|
| ECharts 6.1.0 (charts) | **Moved.** `apps/web/src/charts.tsx` loads only the chart types used (`echarts/core`). `LineChart` in `kit.tsx` is a wrapper round it. | It is already agreed in the design direction. It gives tooltips, zoom, dark mode and readings, and it can make SVG for reports. |
| Tabulator 6.3.1 (tables) | **Don't move.** Keep `DataTable`. **TanStack Table 8.21.3** supports optional column resizing, moving and saved views under `DataTable`. | Tabulator draws its own HTML outside React and Fluent. TanStack fits the stack and keeps the Fluent look. |
| Cytoscape 3.30.4 (diagrams) | **Replace with React Flow (`@xyflow/react`)** when the first diagram page arrives (data model, dependencies). | It is React-native and takes Fluent tokens. Nothing needs it yet. |
| Own Word builder (`src/core/docx.ts`) | **Port** to `platform/documents/docx.ts`, next to `xlsx.ts` and `zip.ts`. No new library. | It is our own tested code (carry-over rule). |
| resvg-js 2.6.2 (chart SVG to PNG for Word) | **Move with the Word builder**, together with `src/core/reportcharts.ts`. | Word reports need PNG charts. It runs on Windows and Azure. |

## Proposed, not yet agreed: vulnerability scanner (owner's idea, 14 Dec 2026)
The owner wants a scanner that checks client environments against Microsoft's Security Update Guide (https://msrc.microsoft.com/update-guide/vulnerability).
- **Public disclosures** are read without sign-in, through the public MSRC CVRF API (`api.msrc.microsoft.com/cvrf/v3.0/…`, GET only).
- **Private disclosures** need sign-in.
- The vulnerabilities are matched against what the console already reads: Business Central versions, Dataverse and solution versions, Power Pages, SharePoint, and Azure resources.

Before building, plan these with the owner:
- which products and versions can really be matched;
- where it runs (local, hosted, scheduled, or per platform);
- what private disclosures need (which sign-in and which API);
- how findings show (alerts, the health check, reports).

It would become a new function on the list of 54, probably shared across platforms.

## Open questions for the owner
- **Local mode has one person.** A batch or whole-environment change asked for there can never be approved, because the requester can't approve their own request. Options: let them self-approve with a warning and a log entry, or allow these changes on the hosted site only. Undecided.
- **Plan split:** the split between Essentials and Professional (pack 1, part 11) is still a proposal to agree.
- **SLA targets:** to be set before phase 8.
- **Synapse Link and data export status (gap H):** marked "later".

## How to check work
- Run `npm test`.
- Check pages in a browser (Playwright, which is already installed in most sandboxes):
  - Start a server built like `test/modulekit.ts`, but with `staticDir: "dist/web"` and `runners: runnersOf(CORE_MODULES)` (`apps/modules.ts`).
  - Use two browser contexts with `extraHTTPHeaders: { "x-test-user": "con" }` and `{ "x-test-user": "alex" }`, so one person asks and the other approves.
  - Use a stand-in fetch that records requests.
- Check each page in light, dark and a 390-px phone layout:
  - no console errors;
  - no sideways page scroll;
  - no PATCH or POST reaches the stand-in before approval.
