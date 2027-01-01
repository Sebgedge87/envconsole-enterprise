# Hand-off: where the build is and what comes next

Functions 49–54 are wired for synthetic testing. Business Central includes company queues and version snapshots. SharePoint compares visible access snapshots and rejects sampled reads. Validate permissions and endpoint support with live tenants before release.

Long reads and actions show a delayed Fluent dialog. Health and tenant capacity show measured progress. Capacity polling is scoped to the current organisation, client, principal and request on the collecting server. See [scope](NEW-FUNCTIONS.md).

Function 51 reads Consumption workflow outcomes, Functions telemetry and Service Bus counts. Functions 49 and 50 use the Graph service health API and on-demand read checks for client managers. Tests use synthetic Microsoft responses.

Tenant capacity includes environment discovery, tenant storage allowances (used vs allowance, remaining/overage), per-environment last sign-in checks and storage reduction suggestions, 30-day per-client snapshot history, automatic/CSV table measurements, and downloadable Word (with charts), Excel (with native chart), offline Power BI (`Capacity.pbip`) and offline interactive HTML BI reports. Local sign-in and client switching are available in the header.

Health now reads existing Solution Checker jobs and issues, Power Platform Advisor and Managed Environments governance recommendations (gap G), shows live audit settings down to individual columns with guarded environment/table/column auditing changes through the change route, inspects unmanaged layers with per-component solution history, Excel export and guarded layer removal through the change route, and runs the standard build checklist plus custom JSON/CSV templates with HTML/CSV exports, client-, environment- and version-scoped manual answers, and approval-gated automatic fixes through the change route. Multi-environment health runs now execute on a server-side queue (`POST /api/health/batch`, `GET /api/health/batch`, `POST /api/health/batch/stop`) so closing the browser tab does not interrupt remaining environments. The check picker includes the seven plug-in and integration checks from the function review. Clients lists (discovered tenants, saved clients, saved environments, and Connection / Your sign-in) now use responsive tiles.

Updated 14 December 2026. Branch `claude/phase1-skeleton` (main moved to de44aaf at the owner’s request).

## Plans in local mode (17 December 2026)

Right to be forgotten is on Essentials. `ensureLocalAdmin` (`apps/local/main.ts`) sets the plan to Professional when none has been chosen, so `npm run local` shows every page; a plan changed under Settings is kept (`test/localplan.test.ts`).

## Handover to a service principal (17 December 2026)

`findPerson` in `modules/dataverse/handover` also finds application users: by `applicationid` when given a GUID, else by `domainname`, then by `fullname` among application users (two matches refused). An app's `login` is its app id, so apply and undo plan again against the same record. The plan has `to.app` and `owned` (flows whose owner is the person handing over); with the owner option every owned flow gets an owner-only item. Tests: the "service principal" block in `test/handover.test.ts`.

## Finding pages (17 December 2026)

Every page was already in a menu; the problem was finding them. Ctrl+K (`GoTo` in `apps/web/src/prefs.tsx`) now matches all words against page names, `SYNONYMS` (route → other words) and the page's help section (`helpText`/`searchHelp` in `help.tsx`), and lists matching help topics; results are ranked name, synonym, help text, help topic, with a note saying why. Menu groups (`Menu` in `main.tsx`) start folded with a count; choices are kept in `ece.navOpen`; the group with the open page is always open. The Power Platform menu went from about 2,000px to about 520px.

## Right to be forgotten (17 December 2026)

`modules/dataverse/forget` (page `#/forget`, permissions `forget.read` and `forget.change`). One person (a parent record found by id or `emailaddress1`, then related tables through their lookups, two levels) or whole tables. Preview is GET only and returns counts and made-up values, never current values. Run goes through `c.change` with kind `forget.anonymise` (medium risk, reason always, approval in production, typed environment name, at most 5,000 records); runner `FORGET_RUNNER`. Items and audit entries hold table, record id, column names and the seed only; `fakeValue` derives each value from an HMAC of the seed, so approved runs write the same values. Not covered: attachments. Audit history (18 December 2026): `/api/forget/tables` and the preview read `IsAuditEnabled` per table and `organizations` `isauditenabled`/`auditretentionperiodv2`; a table counts as audited when both are on (the table alone when the setting can't be read). Request field `auditHistory`: `delete` (default) sets `audit` on items for audited tables, and the writer calls the `DeleteRecordChangeHistory` action (`Target` with `@odata.type` and the primary key) after the PATCH, so the update's own audit row goes too; `keep` leaves it; `only` makes items with no columns for every record found on audited tables, so earlier runs can be cleaned up. The console's audit entry keeps `auditEntriesDeleted` (a count). A failed deletion fails the item with a message pointing to `only`. Not yet checked against a real environment: the action's parameter shape and the privilege's name in the error. Email address text copies (activityparty `addressused`, email `sender`/`torecipients`) are deliberately left as they are; parties are lookups and follow the anonymised contact (owner's decision, 17 December 2026). Value style (`marked`, `realistic`, `blank`) is stored on each item, defaulting to marked; `/api/forget/examples` shows sample values without reading Microsoft, and `/api/forget/seeds` keeps the last 20 seeds run (client state `forget/seeds`). One person mode also takes `parent.fetchXml`: `fetchCriteria` keeps only its filters, our own query reads the primary key and ticked columns (at most 1,000 starting records), and related records are read in batches of 50 with `Microsoft.Dynamics.CRM.In`. Tests: `test/forget.test.ts`.

## Branding and menu update (17 December 2026)

`platform/documents/brand.ts` brands every Word and HTML file the server sends (hook in the file answer in `platform/http/server.ts`; a handler can opt out with `brand: false`). Word: your logo and product name go in a page header (`word/headerBrand.xml`, or prepended to an existing default/first header), so it shows on every page; the client logo and "Prepared by … for …" are the first body paragraphs (page 1). Any brand colour is accepted: `platform/branding/colour.ts` `onBrand` picks white or #1b1b1b text on it, `textOnLight` darkens it only as far as 4.5:1 on white for buttons, links and reports. `Directory.branding()` returns both (`onBrand`, `textColour`), never saved; modules pass `textColour` to documents. Settings › Branding has a colour picker. Jobs nobody has set run from 4 am (`DEFAULT_HOUR`). The side menu is sticky and scrolls on its own on desktop.

## Executive dashboard (17 December 2026)

`GET /api/overview/executive` (`platform/http/executive.ts`, handled in `server.ts` like the other overview routes) runs `readTiles` for every visible client the person has `client.read` on, with that client's plan and permissions, so it shows kept readings only. `?format=xlsx` gives a Clients sheet (one column per tile, coloured by tone, with a bar chart of the first numeric tile) and a Details sheet with each tile's note. The page is `#/exec` (admin manifest, group Shared, `apps/web/src/executive.tsx`). Selecting a figure picks that client and opens the tile's page.

## Custom health rules (17 December 2026)

`modules/dataverse/health/rules.ts`: per-client rules (`client/<id>/health/rules`): `off`, `at-least` amber/red, `points` (a per-check override merged into the org model), `count-over` (sum of `support[].count`). `scoreWithRules` is used by the health run and by `POST /api/health/rules/preview`, which re-scores the latest full run. Findings keep `ruledFrom` and `rule`, so `unruled` can recover the found ratings. Rules are saved with `client.manage` and audited. The Health page has a Rules tab. Reports print the rule after the finding's detail.

## Report delivery (17 December 2026)

`modules/shared/delivery` (page `#/delivery`, group Shared) keeps per-client deliveries (report route, format, environment/month query, daily/weekly/monthly, day, hour, folder, Teams) and a summary log (`client/<id>/delivery/log`, one record per period and delivery, which also stops a second run in the same period). The hourly job `delivery.send` fetches the report through `platform/jobs/selffetch.ts`, which `apps/local/main.ts` points at its own HTTP server, so a delivered file matches the Reports page download, branding included. A hosted console doesn't set it, and the job says so. Files are written only to the folder. Teams notes use the legacy `validateWebhook`. Reports with an `ask.period` aren't offered yet.

## Codex branches (17 December 2026)

The three `codex/*` branches were checked against main feature by feature. All 43 Dataverse health check IDs, environment compare and data model drift, solution compare, readiness, custom run periods, the failure heatmap, scoring rules and the tenant probes were already on main in their current form. The one missing piece, finding history, was ported as a dialog on the Health findings table (`FindingHistory` in `apps/web/src/health.tsx`). It was ported without the branch's saved evidence, because evidence is read live and never stored. The branches were then deleted.

## Admin Console update

The product is now called Admin Console. A saved branding name equal to the old default, "Env Console", shows as the new name; references to migrating from the original Env Console stay as they are. Clients is now two columns on wide screens: clients and environments on the left, with sign-in, connection and read checks beside them. Help has an index (`#/help`) and a page per topic (`#/help/<topic>`); old `#/help?s=` links redirect. The menu has a More footer (All pages `#/pages`, other workspaces, Settings), Ctrl+K searches every workspace, and changing page scrolls to the top. Reports declare `run` (`ReportRun` in `platform/kernel/manifest.ts`: a POST route, how environments are passed, an optional poll and ready route); the Reports page offers **Run and download** when the download answers 404/409 or `ready` lists no finished run, and only to people allowed to run it. Cards without a download link to their page. Tiles can return `series` (health score, capacity GB and page load per environment), drawn as `MultiLineChart` on the Overview. `npm run help-shots` takes the Help screenshots from the fictional demo into `apps/web/help/*.jpg` (copied to `dist/web/help` by the build). Power Pages has its own menu page (`#/powerpages`). The capacity Power BI project embeds its data as deflated Base64 (as Power BI's Enter data does) and uses `barChart`, not the non-existent `stackedBarChart`; it still needs checking in Power BI Desktop.

## Reporting and monitoring update

Health report downloads accept client and author details by POST. Word, supporting Excel and offline HTML are available together as a ZIP. Licence and audit reports are separate live reads with source permissions. Local mode generates a refreshable Power BI project. Desktop verification is outstanding. The organisation-wide health model now supports per-check deductions under Administration. Run history includes daily charts and an hourly failure heatmap. The profile menu is the administration entry point.

## Workspace update

The client workspace picker uses authorised menu entries. Tenant includes governance, licensing, activity, application expiry and guests. Business Central and SharePoint have environment and site reviews. Assistant filters saved overview figures locally, offers permission-filtered queries using the original tool schemas, and supports organisation-configured model-backed chat (`POST /api/assistant/chat`) over those same read-only tools. MCP exposes client_overview and the twelve original read tools over stateless HTTP, filtered by client entitlements and user permissions. The administration menu uses organisation or client management permission and filters each destination separately.

Seven-day Run history and Background jobs reads now save daily counts per environment for Overview, each behind its source permission. No raw failures are copied. Health check selection uses expandable sections with independent group selection.

## Report and branding update

Dataverse health exports now show changes and partial coverage. Word includes a ratings chart, priorities and the saved scoring rules. Excel adds a Priorities sheet. New runs retain effort and quick-win advice where supplied. Branding can clear a personal colour override.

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

- **Version 7** adds c31, c52, c55 and c56 from the original health and healthmore sources. 35 of 67 checks are available. Later: the other 32 run through the original code via the read-only bridge (modules/dataverse/health/legacy.ts), so all 67 are available; rewrite them one by one into sources over time. Professional can now score with 34 successful checks. The form and table samples share custom table metadata within one run. Verify request volumes and visibility on a test tenant.

- **Multi-environment health reviews** use the original sequential selection flow with per-environment progress, Stop, saved runs and a comparison matrix. The browser coordinates the requests. Closing the page abandons pending environments. This is still awaiting the shared job queue.

- **Help** is in Shared and linked from each current page. The build bundles the same guide as docs/USER-GUIDE.md. Add a section and a route in apps/web/src/help.tsx with each new page. Search and section links work locally. The comparison now has 57 original use cases without a declared owner, including merges and retired pages.

Tests: 150 pass.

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
  - Still to do there, from the original page (`public/pages/jobs.js`):
    - every environment side by side (`EnvMatrix`);
    - Cancel and Resume, as a change kind on the change route;
    - Excel instead of CSV.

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

## Overview tiles and the chart kit (15 December 2026)
- Modules add overview tiles with `tiles: TileDef[]` in the manifest (each tile's route must be one of the module's pages) and `XXX_TILES: Record<string, TileWork>` registered in `apps/modules.ts`. `GET /api/overview/tiles` (`platform/kernel/tiles.ts`) fills the tiles a person may see for the chosen client. Tile work reads kept data only, never a connector. A failing tile reports its error and the rest still show.
- Tiles so far: health score, failed flow runs, database storage, changes this week, page load, expiring & broken. New areas (Tenant, BC, SharePoint, Azure) should add their own tiles the same way.
- Reports: each `ReportDef` now has `description`, `page` (the page it is made on) and, when it can be made on demand, `route` (a GET route of the module; the chosen format goes in `format`) and `ask` (the query names for environment, month and period). `GET /api/overview/reports` lists the reports a person may make (`registry.reports`), and `#/reports` (Shared) shows them. New modules add their reports the same way.
- Chart kit in `apps/web/src/charts.tsx`, exported from `kit.tsx`: `BarChart`, `StackedColumns`, `DonutChart`, `Sparkline`, `LineChart`, `ReadingChart`. Colours come from tones (`accent`, `bad`, `warn`, `good`, `muted`) that map to the page's tokens, so they follow the branding colour and light or dark mode. Use `DataTable` for tables.

## Health reports (15 December 2026)
- Word and HTML health reports use `renderHealthDocx` / `renderHealthHtml` from `legacy/` on a live full check (`liveFullCheck` in `modules/dataverse/health/legacy.ts`), made for the download only and never stored. If the read fails, the summary versions from the saved run are used.
- The Power BI project (`bi-project.ts`) now embeds the legacy `powerBiTables` (Runs, Areas, Findings, Evidence, History) as static data, with no refresh.
- Fixed in `legacy/src/core/usersettings.ts`: `paginglimit` isn't a column on `organization`, so it's no longer read as an organisation default (it stays a per-user setting).

## Next steps, in order
Function numbers are from the list of 54 in `06-function-review.md`. Sources are in the original repo (`src/core/*.ts`, `public/pages/*.js`).

1. **Finish the Dataverse health check (12)**, with its reports (`04-health-check-review.md`).
   - **Sources:** `health.ts`, `healthmore.ts`, `healthscore.ts`, `healthtrend.ts`, `healthreport.ts`, `healthdoc.ts`, `powerbi.ts`, `checklist.ts`, `solutionchecker.ts`, `layers.ts`, `unmanagedlayers.ts`; pages `health.js`, `healthtrend.js`, `checker.js`, `checklist.js`, `layers.js`, `plugins.js`.
   - **Checks:** port the remaining checks using the catalogue IDs, with per-check read paths, rating criteria and recommendations. Run it as a job, with findings records, trends and the organisation's model editor. Gap G (Advisor and Managed Environments recommendations) is one of its areas. Folded areas can still be run on their own.
   - **Libraries:** this step ports the Word builder (`docx.ts`), `reportcharts.ts` and resvg.
2. **Data & automation:** Run history with "for a record" (13), Background jobs (14), Solutions (6), Apps & features (7).
   - **Sources:** `runs.ts`, `recordruns.ts`, `jobs.ts`, `solutions.ts`, `appsfeatures.ts`; pages `runs.js`, `recordruns.js`, `jobs.js`, `solutions.js`, `appsfeatures.js`.
3. **Compare and change:** Environment compare (8, with solution compare, drift and readiness), What changed (10), Support view (11), Dependency impact (9), Data model (4), Delete & update check (5), Connection handover (3).
   - **Sources:** `envcompare.ts`, `compare.ts`, `drift.ts`, `deploymentreadiness.ts`, `sourcereadiness.ts`, `changes.ts`, `cmdb.ts`, `discovery.ts`, `baselines.ts`, `dependencies.ts`, `datamodel.ts`, `cascade.ts`, `connectionhandover.ts`; pages `envcompare.js`, `compare.js`, `drift.js`, `changes.js`, `discovery.js`, `dependencies.js`, `datamodel.js`, `cascade.js`, `handover.js`, `operations.js`.
   - **Libraries:** brings React Flow, for the data-model and dependency diagrams.
- **Client scope of kept data:** the store is the organisation's and environment ids are only unique within a client, so every module now keeps per-environment data under `client/<clientId>/…` (capacity, flow switch-offs, connection handover, usage, user settings, role assignment, role builder snapshots, expiring). Data kept under the old keys during development isn't moved. `test/clientscope.test.ts` guards it.
- **Branding colour:** the organisation's colour (or a personal palette) now drives Fluent's brand ramp and the accent colour (`platform/branding/colour.ts`, `apps/web/src/brandtheme.ts`), so buttons, pills, links, focus, selection and charts follow it in light and dark.
4. **Security & usage:** Security roles (16), User settings (18) and Audit explorer (19, including read-only Purview query listing/CSV export and approval-gated Purview search creation through `AUDITEXPLORER_RUNNER`) are done. Usage & performance with Power Pages (15) is done too (the local page-open test uses Edge and a separate profile for each organisation and client; Business Central usage moves to the Business Central area). Expiring & broken (21) is done for Dataverse & Power Platform: trials and broken connections, with owners, what stops, a daily check and the reminders due (posting them waits for Alerts in the Shared area; app secrets go to Tenant, Key Vault and Azure alerts to Azure). Area 4 is complete.
   - **Sources:** `security.ts`, `roleassign.ts`, `usersettings.ts`, `auditexplorer.ts`, `audit.ts`, `usage.ts`, `powerpages.ts`, `pagetest.ts`, `expiring.ts`; pages `security.js`, `roleassign.js`, `usersettings.js`, `auditexplorer.js`, `usage.js`, `powerpages.js`, `expiring.js`.
5. **Tenant:** environments & DLP (32), Licences & activity with licences to reclaim (33), App registrations and guests (34), Microsoft service health (49, new: agree first).
   - Function 32 uses governanceReport and a separate check of tracked Dataverse flow references. Creator, owner and last use are displayed when supplied. Direct connections with explicit API names are included. Check admin field availability on a real tenant.
   - Function 33 combines Graph holders with the original monthly userActivity and licenceReclaim logic. Function 34 uses appCredentials and appUserIds, with an independent Graph guest read. Validate audit retention, licensing and delegated permissions with a test tenant. Service health still needs agreement.
   - **Sources:** `governance.ts`, `useractivity.ts`, `licencereclaim.ts`, `entragroups.ts`; pages `governance.js`, `useractivity.js`, `activity.js`.
6. **Business Central (22–26, 52, 53).** Function 52 is new (agree first); function 53 is new too (agree first).
   - Functions 22–26 are on the Business Central workspace, including per-user BC sign-ins (`auditLogs/signIns` filtered to Business Central) and deployment blocker evidence in environment comparison. Live reports, internal workbooks, monthly snapshots, comparison, Graph account matching and Application Insights need live verification.
   - **Sources:** `businesscentral.ts`, `bcread.ts`, `bcmonthly.ts`; pages `bc.js`, `bcenvs.js`, `bcoverview.js`.
7. **SharePoint (27–29, 54).** Function 54 is new (agree first).
   - Site reports, library and folder sizes, sampled sharing and item permissions with creator/editor attribution, storage growth, health, internal Excel, nested folder browsing, daily health history, client Word summaries, and approval-gated sharing-link and guest removal through the change route (`SP_RUNNER`) are available.
   - **Sources:** `sharepoint.ts`; pages `sp.js`, `spoverview.js`, `spsites.js`.
8. **Azure (30, 31, 51).** Function 51 approved by owner.
   - Wired client subscription health checks, resource counts, resource-level inventory, Dataverse link matching, daily score history, scoped Application Insights telemetry, Key Vault expiry metadata, shared Alerts integration, internal Excel workbook and client Word summaries.
   - **Sources:** `azure.ts`, `keyvault.ts`; page `azure.js`.
9. **Shared:** Alerts (36), Reports (37), client and technical reports (38), Value delivered with improvements (39), monthly record (40), Risk register (41), weekly digest with Message Center (42), Release wave (43), Help (45), What the console can read (50, new: agree first).
   - Reports includes the tenant workbooks and links to BC and SharePoint exports, filtered by permissions. Audit log and CSV can isolate connection sign-ins/sign-outs (`scope=signins`) and deduplicated console access history (`scope=access`).
   - Weekly digest and Message Center are on demand under Support view permissions. Release wave impact uses the latest Support view discovery, planner import or fetch and saved posts. Word, Markdown and Excel exports are available as appropriate. No scheduled digest or sending.
   - Value delivered and Improvements compare saved Enterprise Dataverse reviews using the original calculations, estimates and exports. Includes monthly licence estimates and a cumulative savings chart, recorded flow days, saved page loads and BC audits. Data depends on source page coverage.
   - **Sources:** `alerts.ts`, `monitoring.ts`, `report.ts`, `servicereport.ts`, `monthlymessage.ts`, `monthlyrun.ts`, `valuereport.ts`, `improvements.ts`, `riskregister.ts`, `digest.ts`, `messagecenter.ts`, `releaseplans.ts`, `releasereport.ts`; pages `alerts.js`, `reports.js`, `value.js`, `improvements.js`, `risks.js`, `digest.js`, `releasewave.js`, `help.js`.
10. **Add-ons:** Assistant panel (46), MCP connector (47), demo data across every platform (48).
    - `npm run demo` runs a separate in-memory client on loopback port 4851. The original demo transport supplies all platforms. Discovery and health are populated on startup. Sign-in, external collection and client changes are blocked.
    - **Sources:** `assistant.ts`, `assistanttools.ts`, `src/mcp`, `src/demo`.
11. **Hosted sign-in with Entra** (pack 1). Windows sign-in keys now use the original DPAPI protector with verified migration. Validate on Windows. Hosted Entra uses App Service Authentication and independent token verification. See HOSTED.md for configuration and pending staging checks.
12. **Carry-over items (`05-carry-over.md`):**
    - Done: 1.5 (page groups with tabs), 1.7 (help link on every page, checked by `test/webkit.test.ts`), 1.8 (Refresh buttons on live pages), 1.9 (consistent environment badge colours across `useEnvironment`, `EnvPills`, `EnvMatrix` and `EnvBadge`), 3.6 (link to Licences to reclaim on Licences), 5.7 (link to Connection handover on Connections & variables).
13. **Design packs 4–8 only where an area needs new design.** A straight carry-over works from the original page and the function review. New functions (49–54, the vulnerability scanner) are designed and agreed with the owner before they're built.
14. **Moving a current install (phase 7):** finish `pcx migrate`. A file store or Azure tables install becomes one organisation, with its environments grouped into clients by project (pack 1, part 8).
    - The bundle importer targets local files or an existing Azure Table and previews duplicate records. Monthly, change, process and performance records now follow the client. Remaining work includes source export verification, archive reconciliation and a live Azure rehearsal.
15. **Enterprise operations (phase 8):**
    - See OPERATIONS.md. Bicep and encrypted backup and restore CLI added. Live deployment, alert routing, recurring backup automation and UK West rehearsal remain unverified. Native Windows DPAPI CI passed on 129a5f0.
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

## Decided by the owner (15 December 2026)
- **Main:** after each step that passes `npm test`, main is fast-forwarded to the branch (by Claude and by Codex).
- **Local mode has one person:** on a local install, the person who asks for a change can approve it themselves. A reason is still required where the environment asks for one, and the audit log records it as self-approved. On the hosted console, someone else always approves.
- **MSRC vulnerability scanner:** later, once the original's features are all across.
- **New functions 49–54:** each is built with its area (Tenant, Business Central, SharePoint, Azure, Shared), after a short check with the owner on its design.

## Open questions for the owner
- **Plan split:** the split between Essentials and Professional (pack 1, part 11) is still a proposal to agree.
- **SLA targets:** to be set before phase 8.
- **Synapse Link and data export status (gap H):** implemented (`modules/dataverse/health/synapse.ts`, `GET /api/health/synapse`, `integrations.synapse-link-and-data-export` health check, Health › Synapse Link tab, and shared Alerts centre entries for failed, paused or stale syncs).
- **MSRC security advisories and authorised disclosures:** implemented (`connectors/msrc/index.ts`, `modules/shared/vulnerabilities/index.ts`, `apps/web/src/vulnerabilities.tsx` at `#/vulnerabilities`, `test/vulnerabilities.test.ts`; public GET-only CVRF v3.0 matched to client platforms with Alerts centre entries, plus console-only audited disclosure tracking).
- **Capacity table-level measurements, background job, MB/GB toggle & storage reduction suggestions:** implemented (`apps/web/src/tenantCapacity.tsx` MB/GB pills toggle, server-side background collection so hiding/navigating away never cancels a run, **Last sign-in** column and **Suggested storage reductions** table; `modules/dataverse/capacity/recommendations.ts` flags non-production environments with no sign-in in > 6 months plus high log storage, non-prod share, system job history, attachments and large tables; `modules/dataverse/capacity/tenant.ts` automatic BAP table storage capture where Microsoft exposes it plus direct PPAC table CSV import).
- **Assistant & MCP tool coverage:** expanded (`modules/shared/assistant/tools.ts`, `test/assistantChat.test.ts`) with permission- and entitlement-gated `client_alerts`, `security_advisories`, `capacity_summary` and `risk_register` read-only tools alongside the 12 legacy tools and `client_overview`.

## Done 15 December 2026 (later)
- Monthly service module (`modules/dataverse/monthly`): audit per Dataverse environment (live health, sign-ins, storage, page load) through legacy `monthlyAudit`; client service report (docx) and audit workbook (xlsx); monthly job. Page `#/monthly`.
- Modules page: a tile per module grouped by section (`moduleGroup` in server.ts), switch under each tile. The roles module is now named "Role builder" so it isn't confused with "Security roles".
- Clients: `PATCH /api/admin/clients` (client.manage) changes name, logo, contact and test flag of the chosen client; `api()` takes `client` to send for another client.
- Layout: card and tile depth (`--lift`), spacing fixes from the layout guard; Expiring page no longer crashes when an item has no `stops` or `fix`.

- Alerts centre (`modules/dataverse/alerts`): legacy `evaluateAlerts` through the bridge, hourly job, acknowledge (records under `client/<id>/alerts/ack`), Teams webhook (validated by legacy `validateWebhook`; address never returned by GET), overview tile.

- Risk register (`modules/dataverse/risks`): legacy `registerItems` over live `liveFullCheck`; items kept under `client/<id>/risks`; people-owned fields (status, owner, scoring, golive, approach, concerns, resolution) survive refresh; workbook via `renderMatrixBook`/`renderRiskBook`.

- Record investigation (`modules/dataverse/investigate`): legacy `recordRuns`, `runSteps` (Power Automate connector) and `recordPluginLogs`; POST (long read, changesClientSystem false), nothing stored, audited with the record id only.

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

## Top bar tidy-up
- The logo and product name sit first, on the far left. On a phone the menu button comes after the logo.
- The workspace drop-down ("Power Platform") is removed. Other workspaces stay in the side menu under "More".
- The Light/Dark buttons are removed. Theme is in your menu (click your name).
- The client switcher is now labelled "Switch tenant".
- With branding level Header, your name and the menu icon use the automatic text colour (`--on-brand`).
- The tenant switcher is now a compact button (⇄ client name, chevron) that opens an anchored drop-down with search, not a modal. Your menu uses the same chevron icon. On a brand header, hover and open states use a tint of the bar text colour so names stay readable.
- Microsoft sign-in moved from the top bar into your menu ("Microsoft account…"). The area switcher (Power Platform, Tenant, Business Central, SharePoint, Azure, Assistant & MCP) is back as a compact drop-down next to the tenant switcher.
- Clients: deleting a client (edit dialog, type its id to confirm) removes its environments, connection, access, entitlement and all kept data (`OrgStore.deleteUnder`), and forgets your own sign-in to its tenant (`forgetTenant`). The audit trail is kept. Found tenants with more than 4 environments are listed full width in columns.
- Errors from Business Central, SharePoint/Graph, Microsoft sign-in and network failures are explained in plain words with a fix (`readableFailure` in platform/http/server.ts) instead of "Something went wrong".
- Toasts (bottom-right, `Toasts` in progress.tsx): finished report runs, downloads and health checks, with Open to go back to the page. `watchUntilDone` keeps checking server-side work after you leave its page.

- Security roles › Access report (17 December 2026): `GET /api/security/access?environment=&roles=custom|all|<names, one per line>&format=json|html|xlsx` (security.read). `modules/dataverse/security/access.ts` builds it from the role builder's `readCatalogue`/`specFromRole` (same platform, so the import is allowed): levels per action, `n/a` where the table has no such privilege, `describeAccess` sentences, `privilegeWords` for other privileges, HIGH_RISK_MISC notes. HTML is self-contained with no scripts; Excel has Summary, Table access, Other privileges and Key sheets. Demo roles live in `rolesDemo` (platform/legacy/demo.ts). Tests: `test/roleaccess.test.ts`. Also listed on the Reports page as `security.access` ("Role access", custom roles); its page link `#/security?tab=access` opens the Access report tab (SecurityRoles reads `tab` from the hash query). Ctrl+K synonyms cover "access report". "Custom" means no role template (`builtInRoles`: `_roletemplateid_value ne null` marks Microsoft's), falling back to unmanaged if that read fails; `GET /api/security/access/roles` feeds the multi-select picker and the pill counts. The HTML folds each role in `<details>` (still no script). Cards now space their children by default (`:where(.card:not(.flush)) > * + *` in app.css).

- Data checks (17 December 2026): `modules/dataverse/datacheck` (page `#/datacheck`, `datacheck.read` to run, `datacheck.change` to save; essentials).
  - `process.ts` lists cloud flows, classic workflows, plug-in steps and custom APIs. `flowQueries` walks a flow's `clientdata` for Dataverse ListRecords steps (entity set name, `fetchXml`, `$filter`, `$select`) in any scope, branch or loop, and for the webhook trigger. Expressions are flagged `dynamic`.
  - `rules.ts` covers the check model (`checkFromJson`), `neededColumns` and `evaluateRules`.
  - `formula.ts` is a hand-written parser and evaluator, with no `eval`; function names are checked with `Object.hasOwn`.
  - `index.ts` reads each data set with our own FetchXML (filters kept by `fetchCriteria`, `count=5000`) or a plain OData filter. Parents and children are read in batches of 50 with `In()`.
  - Run summaries (counts only, last 50) are kept at `client/<id>/datacheck/runs/<checkId>`.
  - "Keep as before" stores record ids plus HMAC-SHA256 (random per-snapshot key) of the checked columns and predicted outputs, for 14 days. `/compare` re-reads by ids.
  - `report.ts` builds the HTML, which is self-contained with an inline filter/sort script and no outside URLs, and the Excel workbook.
  - The demo has a "Membership renewal" flow and 40 fictional memberships in `datacheckDemo`.
  - Tests: `test/datacheck.test.ts`.

## API call meter and Functions page (17 December 2026)
- `platform/connect/meter.ts`: `ConnectorHub` wraps its fetch so every request (reads, writer changes, retries) is counted as `host METHOD endpoint`; `endpointOf` drops ids, keys and the query.
- After each HTTP request (`server.ts`, `.finally(meterAfter)`), each scheduled job (`schedules.ts`, key `job <module>/<job>`) and each approved change (`change <kind>`), `recordCalls` adds the counts to `client/<id>/apicalls/<yyyy-mm-dd>` (runs, calls, max per run, by endpoint, by host). Kept 35 days; counts only, no record data or people.
- `GET /api/overview/apicalls?days=` (client.read) returns the function list (modules on the person's menu, with pages, routes, jobs), the daily summaries and the environments' hosts.
- Web: `apps/web/src/functions.tsx` at `#/functions` (bottom of the menu, Ctrl+K, help topic `functions-and-api-calls`). `helpSummaryOf` now prefers a sentence saying what a page does over "Open …"/"Under …" (All pages benefits too).
- `?format=xlsx[&environment=<id>]` on the same route returns a workbook from `platform/connect/meterreport.ts` (`callsWorkbook`, pure).
- Tests: `test/roleaccess.test.ts` checks the meter and the workbook end to end.

## SonarQube-style clean-up (17 December 2026)
- Ran eslint-plugin-sonarjs (recommended) over apps, platform, modules and connectors, following the original console's SonarCloud fixes. Bug, security and reliability findings are cleared; style smells (nested conditionals, read-only props, nested template literals, cognitive complexity) are left.
- Slow regexes replaced: `trimChar` in `platform/kernel/text.ts` and `apps/web/src/text.ts` (loop, no regex), bounded quantifiers, `sentencesOf` in help.tsx.
- Sorts have compare functions and copy first (`[...x].sort`); `Math.random` replaced by `crypto` (`getRandomValues`, `randomBytes`); `Number.parseInt/parseFloat/isNaN`; `.at()` where a value may be missing; braces on multi-line `if`s; nested assignments and unused code removed.
- Data check unique rule keys are now `JSON.stringify` of the values (no control character).
- `.sonarcloud.properties` added (sources, tests, exclusions), as in the original.
- Style clean-up, in four commits:
  1. Read-only component props (`Readonly<...>`), shorter regexes, and functions that always return the same type. Three deliberate exceptions are marked `// NOSONAR` with a reason: `evaluate` (formula.ts), `cellValue` (xlsx.ts) and `brandReport` (brand.ts).
  2. Nested template literals rewritten as string concatenation.
  3. Nested conditionals (`a ? b : c ? d : e`) rewritten as `if` / `else if`, named helpers or, where TypeScript narrowing needed it, small inline functions (IIFEs). The helper names are generic (`content`, `valueFor`), and a few spots now read worse than before. Tidy them if you touch the code.
  4. The most complex functions were split into named helpers: data check rules and formulas, the API server handler, capacity recommendations, tenant capacity (CSV import, collection, route), Synapse Link reader, data check reader, Ctrl+K search, module manifest checks, legacy import, forget collector, Word branding and the MSRC reader. No function is now over cognitive complexity 40; before this, 15 were. 70 functions are still over 15 (18 over 25), and 22 are flagged as nested too deeply (mostly React callbacks). These are accepted. To stop SonarCloud flagging them, raise the cognitive complexity threshold (for example to 25) in the SonarCloud quality profile. That setting is in the SonarCloud UI, not in this repo.
- The scripts used for steps 2 and 3 (TypeScript AST rewrites) were one-off and are not in the repo.
- Access report: **Select all** / **Select shown (N)** ticks every role matching the filter.
- `docs/admin-console-functions-and-api-calls.pptx`: one slide per function, saying what it does and how many API calls it makes when opened. The counts were measured in the demo (fictional data, three Dataverse environments) by opening each menu page and reading `/api/overview/apicalls`. Rebuild it after functions change. (Superseded on 18 December: the deck now also has per-button counts and every endpoint; see "Functions deck: every API call per function" below.)

## Word user guide (17 December 2026)
- `docs/admin-console-user-guide.docx`: docs/USER-GUIDE.md as a Word document, with a cover, contents (Word fills it in on opening), nine parts (Getting started, Reports and service, Dataverse health, Runs and monitoring, Solutions and change, Data and security, Tenant, other workspaces, Administration) and a demo screenshot for each page. About 66 pages.
- The demo user is not an administrator, so the Administration pages (except Approvals) have no screenshot.
- It was built with a one-off script (the `docx` npm package plus Playwright screenshots of `npm run demo`), which is not in the repo. Rebuild it when USER-GUIDE.md changes a lot. Markdown remains the source.

## Clients: remove environments, setup guidance, addresses (18 December 2026)
- `DELETE /api/admin/environments` (`client.manage`) and `Directory.removeEnvironment()`: removes the console's record, audits `environment.removed` and publishes the event. Results kept for it stay until the client is deleted.
- `platform/kernel/address.ts`: `normaliseAddress(kind, text)` keeps the Dataverse origin, the SharePoint site (`/sites/<name>` or `/teams/<name>`) and the Azure subscription ID (from a bare ID or a portal link). The add route returns a plain 400 otherwise. `azureSubscriptionId()` is also used when reading, so older entries holding a portal link still work (Azure module, service health probe).
- Azure handlers are wrapped so `AzureReadError` (for example a missing Reader role) shows as a 502 with the reason, not "Something went wrong".
- Clients page: a **Setting up a client** panel, hints for each kind in Add environment, and **Remove** on each card.
- Tests: `test/address.test.ts` and `test/client-edit.test.ts`.


## Functions deck: every API call per function (18 December 2026)
- `scripts/api-endpoints.mjs` reads the code with the TypeScript type checker and writes `docs/api-endpoints.json`: for each function (module) in `apps/modules.ts` plus admin, every Microsoft endpoint it can call, grouped by service, marked read or change, with the source line. It starts from each route handler, job, tile and change runner and follows the functions, methods and constants they reach (not `platform/connect`, which only joins a base to a path). It collects reader-call paths (`get`, `all`, `getAll`, `text`, `armGet`, `graphGet`, writer `send`/`request`) and strings shaped like Microsoft addresses, skips portal and documentation links and sign-in, fills `{param}` from literal arguments of local helpers, and names paths the way the call meter does (`endpointOf`). Run `npm run api-endpoints` after a function changes. It prints any function with no endpoints and no reason; admin and delivery have a stated reason.
- Service names come from the host or path shape first, then the reader the call goes through (`graphReader`, `azureReader`, `adminReader`, `siteReader`…), then the file. If a new connector or reader is added, add its name to `readerHint`.
- `docs/admin-console-functions-and-api-calls.pptx` now has, per function: what it does, a "Calls when you use it" table (opening the page and each read button, measured in the demo; scheduled jobs; approved changes) and every endpoint it can call. Short lists sit on the function slide; longer ones carry on over "API calls (n of m)" slides. Button counts were measured by pressing each read button (never Save, Apply, Remove and the like) and reading `/api/overview/apicalls` before and after. Tiles make no calls: they show kept results.

## Ready-to-run Windows build (18 December 2026)
- `npm run package-windows` (`scripts/package-windows.mjs`) builds, then makes `release/AdminConsole-win-x64/` and its zip: `node/node.exe` (portable Node, the same version the build ran on, from nodejs.org), `app/dist` without tests, `app/node_modules` installed `--omit=dev --os=win32 --cpu=x64` (so the Windows resvg binary is there), `app/launch.mjs` (from `scripts/windows/launch.mjs`), two launchers and a README. `release/` is git-ignored; the zip is about 42 MB.
- `Admin Console.cmd` starts local mode on 127.0.0.1:4850 and opens the browser; if a console already answers there it only opens the browser. Data defaults to `%LOCALAPPDATA%\Admin Console\data` (or `PCX_DATA`), so replacing the folder with a newer build keeps it. `Admin Console demo.cmd` starts the offline demo on 4851. `PCX_NO_BROWSER=1` skips opening the browser.
- Checked on Linux by starting both modes from the packaged `app` folder with Linux Node (pages and assets answer 200, the second launch detects the running one). `node.exe` itself was not run here.
- The zip is committed (`release/AdminConsole-win-x64.zip`; the rest of `release/` stays ignored) so it can be downloaded from GitHub. Rebuild and recommit it after app changes, or it goes stale. Each committed rebuild adds about 42 MB to history; a GitHub Release asset would avoid that if it's updated often.

## Customer Insights – Journeys monitoring (18 December 2026)
- `modules/dataverse/journeys`: page `#/journeys` (Apps & automation), `GET /api/journeys/latest`, `POST /api/journeys/check` (`journeys.run`, reads only), the daily job `journeys.daily` and an overview tile. The result is kept at `client/<id>/journeys/latest`; findings go to `client/<id>/alerts/external` as `journeys-<env>`, so they show in Alerts.
- It reads `EntityDefinitions` first and only reads the tables that are there (`PARTS` lists the names tried, first match wins; quotas are any `msdynmkt_*quota*` table). For journeys and quotas it reads the attribute list to find start/end and used/limit columns. Each table is read with its primary id and name, `statecode`, `statuscode` (formatted label) and `modifiedon`, at most 500 rows. Consent is counted only.
- **To check against a real environment:** the table names for text messages, triggers, domain authentication and quotas, and the status labels the rules match (`/error|fail/`, `/live|running|published|active/`, `/stop|paus|suspend/`, `/not|unverified|pending|progress/`). They are guesses from the product, made safe by the metadata-first read, but a wrong name means that part shows "Not in this environment's version".
- Demo: `legacy/src/demo/democij.ts` (UAT and production have it, dev doesn't). The demo allows `POST /api/journeys/check` (it only reads) and runs it once at start.
- Tests: `test/journeys.test.ts`.

## Quotas & limits (18 December 2026)
- `modules/dataverse/quotas`: page `#/quotas` (Health & monitoring), `GET /api/quotas/latest` (with a 30-day trend), `POST /api/quotas/check` (`quotas.run`, reads only), the daily job `quotas.daily` and an overview tile. Kept at `client/<id>/quotas/latest`, one record a day in `client/<id>/quotas/history`, and amber/red limits in `client/<id>/alerts/external` as `quotas`.
- It lives under `modules/dataverse` so it can read the journeys result (module boundaries). It reads licences itself (`subscribedSkus`) rather than importing the tenant licences module.
- Sources: `licensing/tenantCapacity` (every capacity type with a total; storage converted to GB), `subscribedSkus`, `bcStorage` (only with the Business Central add-on; the job tries when the client has a Business Central environment and skips quietly without the add-on), the kept journeys check, and throttling.
- Throttling: `ConnectorHub` now counts 429 answers (`throttles()`), and `recordCalls` keeps them per host as `throttled` in the day's call record. Nothing else changes in the meter.
- Licences are rated by what's spare, not by share: all assigned is amber, over-assigned is red.
- Demo: an extra Power Automate process capacity row, two weeks of seeded trend, and the check runs at start. Tests: `test/quotas.test.ts`.

## Versions & changelog (18 December 2026)
- `modules/dataverse/versions`: page `#/versions` (Change & release), `GET /api/versions/history?days=` and `GET /api/versions/workbook?days=` (Excel). Read live each time; nothing is kept.
- Reads `msdyn_solutionhistories` (latest 1,000, no `$select`, because it's a virtual table and its columns vary) and the visible `solutions` of each Dataverse environment. `toHistory()` uses the formatted labels for operation, sub-operation and status; `msdyn_result` plus any error decide OK or failed.
- `lastGood()` is pure: per environment and solution, imports only (not exports or uninstalls), Microsoft publishers left out. In place = latest successful import; previous = the successful import before it with a different version; `previousIn` = other environments where that version is installed now. The period filter applies to the history shown, not to last good versions (they use everything read).
- No rollback action, on purpose: going back is guidance on the page (export from an environment that has the version, import as an upgrade, and Dataverse blocks downgrades of managed solutions).
- Not done: merging the What changed daily records into this changelog. What changed still has its own page.
- Demo: `legacy/src/demo/demoversions.ts` (a failed core import and an Address lookup upgrade in production, whose previous version is still in dev and UAT). The demo solution list now gives production Address lookup 3.3.0. Tests: `test/versions.test.ts`.


## Unmanaged layers at solution level

Asked for by the user: the unmanaged layers check now works solution by solution.

- `legacy/src/core/unmanagedlayers.ts` (a behaviour change asked for, not only a fix): `listUnmanagedLayers(client, rules, { solution })` returns `solutions` (each managed, visible solution with `layers`, `open`, `checked`, `microsoft`, `error`). With the component summary it reads the Default solution as before, then the summary of each managed solution not published by Microsoft (four at a time) to link each layer to its solutions. With `solution` it reads only that solution (Microsoft's included). The fallback (Active against managed solution components) already linked layers and counts them the same way.
- `healthmore.ts` finding c59: evidence grouped by solution; the summary names the three solutions with most layers to review and any it couldn't check.
- `GET /api/health/layers?solution=<uniquename>`: 400 for a bad name, 404 when there's no such managed solution. Excel export follows the chosen solution.
- Web: Health › Unmanaged layers has a solution table and a Solution list above the layers table.
- Demo: `legacy/src/demo/demolayers.ts` (layers in UAT and production on the core and ERP solutions and on Sales); the Default solution is only added to the solution list the layers check asks for (it selects `isvisible`).
- Cost: one extra GET per managed non-Microsoft solution each time the check runs.

## Step 4: Updates & hotfixes

- `modules/dataverse/versions/updates.ts`: `readUpdates` (solution history per Dataverse environment through `readEnvironment`, `RetrieveVersion()`, Business Central `availableUpdates`, `updates` and `settings/upgrade` per environment from `bcEnvironmentsOrChosen`, and Message Center through `readMessageCenter`, last 120 days). Pure helpers: `microsoftUpdates`, `wantedMessage`, `markNew`, `updateAlerts`.
- Routes (under the versions module): `GET /api/versions/updates` (the kept check) and `POST /api/versions/updates/check` (permission `versions.run`, reads only). Kept at `client/<id>/updates/latest`; alerts under the external key `updates`.
- Job `updates.weekly`: runs daily and reads on Mondays only (manifests have no weekly schedule).
- Web: `apps/web/src/hotfixes.tsx` (`#/updates`); `apps/web/src/updates.tsx` is the older Digest and Wave pages, so the new page has its own file name.
- Demo: Dataverse version for dev is older than UAT and production, so the Behind marking shows.
- Not done from the plan: new updates aren't added to What changed; they're marked New on the page and passed to Alerts.

## Step 5: Known issues in service health

- `modules/tenant/servicehealth/index.ts`: advisories are kept as `knownIssues` beside `incidents`. Each issue and service has `relevant` (`relevantService`: Dynamics 365, Power Platform, Dataverse, Copilot Studio, Power Pages and Entra always; Business Central and SharePoint when the client has them, by environment kind or, on the page, the Business Central add-on). `isNew` marks an issue not seen at the check before; the IDs seen are kept for 120 days at `client/<id>/servicehealth/seen` (nothing is new at the first check).
- `checkHealth` writes external alerts under the key `servicehealth`: open incidents on the client's products as warnings, open known issues as information. The page's GET writes the console's own store only (the client's systems are read only).
- Job `servicehealth.daily` does the same check; it has no entitlement, so Business Central counts only when there's a Business Central environment.
- Web: `serviceHealth.tsx` has tiles, a toggle for every Microsoft service, and separate Incidents and Known issues tables; Support view's compact version shows open ones only.
- Demo: `platform/legacy/demo.ts` returns eight services, three incidents (one resolved, one Exchange) and three known issues (one Business Central).

## Step 6: Roadmap, on the AI at Work roadmap

The user pointed out that Microsoft retired the release planner (15 November 2026) and release waves; Dynamics 365, Power Platform and Dataverse items moved to the AI at Work roadmap (the former Microsoft 365 roadmap) from September 2026.

- `modules/dataverse/supportview/aiatwork.ts`: `fetchRoadmap` reads the public feed `https://www.microsoft.com/releasecommunications/api/v1/m365` (the Microsoft 365 roadmap's feed; GET, no client data) and `parseRoadmap` reads the site's CSV export (Feature ID, Description, Details, Status, Tags, Release, Preview), the feed's JSON, or an old planner download. Only business applications items (Dynamics 365, Power Apps/Automate/Pages/Platform, Dataverse, Copilot Studio, Business Central, Customer Insights, Power BI) are kept, as `ReleasePlanItem`s with ids `aiatwork-<id>`, status as `wave`, "December CY2026" as "December 2026". In development without a preview date counts as a preview. `POST /api/supportview/updates/plans` uses these now (the file name comes as `?name=`).
- **To check against the real service:** that the v1 feed still answers and carries Dynamics 365 and Power Platform items, and the exact CSV column names. Microsoft also offers a Release Communications MCP server for the roadmap; not used.
- `modules/dataverse/supportview/roadmap.ts`: `GET /api/supportview/updates/roadmap?months=1-24[&format=xlsx]`, page `#/roadmap` (`apps/web/src/roadmap.tsx`). Features from `releaseImpact` per environment's latest discovery, merged to one row each; retirements from Message Center (Retirement tag or wording) and retired products still installed (`retiredProducts`, now exported from `health/deprecated.ts`); changes from planForChange posts or posts with an act-by date. Message Center comes from the kept read plus the latest Updates & hotfixes check.
- Not done from the plan: the Word release wave report doesn't have the timeline; the Roadmap page has its own Excel download.
- Release wave impact keeps its name and route; its text and import now say AI at Work.
- Demo: six made-up roadmap items.

## XSLT removal (21 December 2026)
Edge 159 / Chrome 158 turned off browser XSLT (Microsoft MC1592704: legacy Advanced Find and report viewer online; Form Editor and Manage Roles on-premises). `modules/dataverse/health/deprecated.ts` gains probe `classic-reports` (`reports?$filter=reporttypecode eq 1 and iscustomreport eq true`, a count only), so the check's version is 3; probes after `deprecated-products` keep earlier finding positions. `workflow.ts` advice: classic background workflows → cloud flows; real-time workflows stay valid. Wording rule (owner, 21 December 2026): re-enabling XSLT is only ever a "temporary workaround" with a migration plan; alternatives are modern flows and PBIRS. Not checked against Microsoft's docs page itself (only the Message Center text through third-party mirrors): the "classic workflows no longer work" point isn't in MC1592704; background workflows still run, and only editing them in the classic designer is reported as affected.


## Staged work, starting Thursday 24 December 2026

Agreed on 21 December after an architecture review. The console is already API-first: the modules call Microsoft's REST APIs directly and don't run PAC CLI or PowerShell. No rewrite in C#; these smaller changes instead:

1. **First: Data model for the Data Model Explorer** (agreed 21 December; do this before everything else). Reads only.
   - **Done, 24 December** (both parts):
     - Part 1: `modules/dataverse/datamodel/explorer.ts` (`readAppModel`, `explorerJson`, `modelWorkbook`, `modelMermaid`, `appModelChanges`), the Data model page's "From apps" mode with Explorer JSON, Excel and Mermaid downloads, demo answers (`modelDemo` in `platform/legacy/demo.ts`), and `test/explorer.test.ts`.
     - Part 2: `modules/dataverse/supportview/model.ts`. Discovery and the daily job keep the apps' model beside each snapshot (`client/<client>/supportview-model/<env>`, keyed by snapshot ID, key columns only so a daily copy stays small). Routes: `GET /api/supportview/model` (any snapshot, changes against the one before or any other), `GET /api/supportview/model/download` (explorer, xlsx, mermaid), `PUT /api/supportview/model-scope` (client admins; a console setting). The Configuration discovery report gains "Data model (apps)" and "Data model changes" sheets, and its zip gains `data-model-explorer.json` and `data-model-changes.json`. Page: `apps/web/src/supportmodel.tsx`.
     - Differences from the plan above: app use is the last full month kept by Usage & performance (Application Insights), not 30/90 days; the demo has no seeded older model, so Changes shows after two Discover now runs.
     - **Still to do by hand:** import a downloaded JSON into the Explorer and confirm the ERD draws. The Explorer is the user's own standalone ERD and model designer (not in this repo); it imports its model JSON, whose shape is:
   - **Model JSON** (best fit: no Excel layout to match). Checked on import: an object with a `tables` array and a `publisher`.
     - Top level: `{ name, updatedAt, publisher: { prefix, uniqueName, displayName, optionValuePrefix }, tables: [...], globalChoices?: [{ name, displayName, options: [{ value, label }] }] }`.
     - Table: `id, logicalName, schemaName, displayName, pluralName, description, area, isCustom, ownershipType ("UserOwned"|"OrganizationOwned"), auditEnabled, primaryNameColumn, primaryKeyColumn, isActivity, hasNotes, hasActivities, objectTypeCode, showInErd, purpose, comments, staticData, extraColumns: string[], alternateKeys?: [{ name, displayName, columns }], fields: [...]`.
     - Field: `id, logicalName, schemaName, displayName, attributeType, description, isCustom, sourceType ("Simple"|"Calculated"|"Rollup"|"Formula"), requiredLevel, secured, additionalData (multi-line "Key: value", e.g. "Targets: contact", "Max Length: 100", "Options:\n1: A"), showInErd, addToForm, comment, relationshipType ("N:1"|"N:N"|""), relationshipName, cascadeDelete, extras: Record<string,string>`.
     - `extraColumns` on the table name extra **field-level** columns, with values in each field's `extras`; they aren't table values. Tables and fields also take `solutionHistory: string[]` ("Included in solutions"). So solutions with versions go in `solutionHistory`, and record count, apps and last modified go in the table's `comments` (checked against the Explorer's code on 24 December).
   - **Choose the scope:** one environment, then the apps to model.
     - Every model-driven app comes from `appmodules`, and the tables each app uses from `appmodulecomponents` (component type 1 = table).
     - App use (users and opens in the last 30/90 days) comes from the existing Usage & performance readings, so the client can pick the apps actually used.
     - Optionally add a solution's tables, or type extra tables.
   - **What's read for each table:**
     - Table metadata, columns and relationships. Reuse the Data model page's reader (`legacy/src/core/datamodel.ts` `checkDataModel` through `modules/dataverse/datamodel`), extended with column types, required level, max length, choices, lookup targets and alternate keys.
     - Record counts through `RetrieveTotalRecordCount`, in batches as `modules/dataverse/capacity/counts.ts` does.
     - Which solutions each table is in, with the solution versions.
     - Custom vs standard, and which of the chosen apps use the table.
   - **Part of Support view's discovery** (the user asked for this). The discovery snapshot already keeps a small `dataModel` (custom tables and columns), and `dataModelChanges` (`legacy/src/core/cmdb.ts`) already lists what changed between snapshots. Build on that rather than a separate store:
     - The daily discovery job adds the richer model to each snapshot: apps → tables, relationships, record counts, solution versions and app use.
     - Do this in `modules/dataverse/supportview`, keeping the `legacy/` file unchanged: store it as an extra snapshot part (for example `appModel`) beside the legacy snapshot.
     - Support view gets a "Data model" section: tables by app, counts, and what changed since the snapshot before.
     - Changes in record counts go in too: a table growing fast, or a new custom table.
     - The Configuration discovery report (Excel and zip) gains a Data model sheet, and the zip gains the Explorer JSON.
   - **Versioning:**
     - Every discovery snapshot is a version of the model, so the Explorer JSON can be downloaded from any snapshot, not just today's.
     - Changes between any two snapshots show on Support view.
     - The model name carries the environment, the snapshot date and the solution versions.
   - **Export:**
     - Explorer model JSON. Standard tables use `isCustom: false`. The publisher comes from the most common custom prefix, marked as inferred.
     - `area` is the app name, or "Shared" when several apps use a table.
     - `showInErd` is true for the chosen apps' tables and their lookup columns.
     - Relationships are written as N:1 lookup fields with `Targets:`, plus N:N rows.
     - Solutions (with versions) go in `solutionHistory`; record count, apps and last modified in the table's `comments`.
     - Also an Excel data dictionary (the existing workbook plus the new columns), and a Mermaid ERD, which the page already makes.
   - **Pages:**
     - The Data model page gets a "From apps" mode alongside today's typed list, for an on-demand model.
     - Support view shows the model from each discovery snapshot, with "Download for Data Model Explorer" on each.
     - Both use the same reader and the same JSON builder (a new `modules/dataverse/datamodel/explorer.ts`). Support view may import it, because both are dataverse modules.
   - **Tests:**
     - With `fakeMicrosoft`: app → tables, counts, the JSON shape (a fixture that passes the Explorer's own check: a `tables` array, a `publisher`, the field keys), snapshot diff, and GET only.
     - A manual check: import the JSON into the Explorer and confirm the ERD draws.
   - **Don't commit** the Explorer HTML (5.5 MB, the user's own tool). Record its JSON shape in HANDOFF instead, as above.

2. **Power Platform API.** Move the remaining calls to `api.bap.microsoft.com`, `api.powerapps.com` and `service.powerapps.com` to `api.powerplatform.com` where the Power Platform API covers them. Keep the old call as a fallback where it doesn't, and list which here.
   - **Done, 24 December.** Checked against Microsoft's own Power Platform Terraform provider (github.com/microsoft/terraform-provider-power-platform, main on 24 December), which calls these APIs; Microsoft Learn can't be reached from the build session.
     - Already on `api.powerplatform.com`: tenant licensing and capacity allowances (`licensing/tenantCapacity`, Capacity and Quotas & limits). Connection check now also probes it.
     - Stays on `api.bap.microsoft.com` (no Power Platform API equivalent; Microsoft's provider uses the same calls): list and read environments with `$expand=properties.capacity` (Capacity, Expiring, Health Advisor, connection check), per-table storage (`environments/{id}/storage/tables`), Advisor recommendations, and creating or changing environments (item 9).
     - Stays on `api.powerapps.com`: the admin list of every connection in an environment (Connection handover, Expiring). The Power Platform API's `connectivity/connections` on the environment host lists only the signed-in person's own connections.
     - `service.powerapps.com` is the token audience for the two hosts above, not a call; it stays.
     - Revisit when Microsoft adds environment and admin connection reads to the Power Platform API.
3. **Azure Resource Graph.** Find resources across subscriptions with one Resource Graph query in place of an ARM read per subscription (`platform/connect/discovery.ts` and the Azure modules). A Resource Graph query is sent by POST but only reads; record it as an exception to the GET-only rule.
   - **Done, 24 December.** `resourceGraph()` in `connectors/azure/index.ts` POSTs only to the fixed `providers/Microsoft.ResourceGraph/resources` address (api-version 2022-10-01), pages with `$skipToken` and caps at 5,000 rows. **Exception to the GET-only rule:** a Resource Graph query can't change anything; `test/connectors.test.ts` allows the POST in that file only, and only to that address (`QUERY_READS`). Used by the Azure inventory (falls back to Resource Manager when refused) and a new "Every subscription" view (`GET /api/azure/estate`). `platform/connect/discovery.ts` reads tenants and Dataverse environments, not Azure resources, so it needed no change. Key Vault and alert reads stay in `legacy/src/core/expiring.ts`, which is left unchanged.
4. **Token fallbacks.** Retire the `pwsh` and `az` token routes in `legacy/src/core/auth.ts` and `azureidentity.ts` once hosted Entra sign-in (task 62) is done; until then, leave them in place.
   - **Skipped on 24 December, as agreed with the user:** task 62 isn't done, so the fallbacks stay.

Then three gaps across the app (agreed 21 December):

5. **Accessibility checks.** Add axe-core (as a dev dependency) to the page-open run so every page is checked for missing labels, contrast and keyboard problems; fix what it finds, page by page.
   - **Done, 24 December.** `npm run a11y` (`scripts/a11y.mjs`) starts the demo, opens every page on the menu in light and dark, runs axe-core (WCAG 2.1 A and AA, plus best practice) and writes `scratch/a11y-report.json`; it fails on serious or critical problems (`--all` adds moderate ones; `npm run a11y -- "#/route"` checks one page). The first run found 308 serious or critical problems, all in shared parts: the menu's grey counts (contrast; `--text3` darkened to #636363), the Go to button's label, production dots (`role="img"`), sort buttons on columns with no heading, the What changed calendar's grid rows, unlabelled file inputs, the Reports page cards and a repeated Overview card title. All fixed; none left at any level. Fluent UI's focus guards (`data-tabster-dummy`) are excluded as a known false positive. It runs locally (Playwright and Chromium), not in `npm test`.
6. **Export on every table.** A "Download Excel" button in the shared `DataTable` (kit.tsx), exporting the rows as filtered and sorted, through `platform/documents/xlsx`. Pages with their own richer download keep it.
   - **Done, 24 December.** `DataTable` shows **Download Excel** (hide with `noExport`). The page sends the shown rows and visible columns to `POST /api/export/xlsx`, a platform route (`platform/documents/tableexport.ts`, built with `buildXlsx`, branded and named like every download). It's sent as `application/octet-stream` so the 10 MB file limit applies; at most 100,000 rows and 80 columns. Leading = + - @ are written as text. No module route, so it works in the read-only demo. Pages with their own download keep it beside this one.
7. **How old the data is.** A "Read 10:42 today" line with a Refresh button on every page that reads from Microsoft, through one shared component, so screenshots and reports show when the data was read.
   - **Done, 24 December.** The server adds `x-read-from-microsoft: <time>` to any answer whose request read from a client system (any connector call counted by the meter). `api()` notes the newest per page; `ReadAt` in `Head` (apps/web/src/pages.tsx) shows "Read from Microsoft 10:42 today" with **Refresh**, which fires `console:refresh` so every `useData` on the page reads again. Every page with `Head` gets it, and only once it has read from Microsoft.

8. **Client report pack** (agreed 21 December), in three parts:
   - **Every download on the Reports page.** Register the downloads that pages already have but the Reports page doesn't list (Licences, Flows & plug-ins, Quotas & limits, Updates & hotfixes, Vulnerabilities, Customer Insights – Journeys, Linked records, and any others found) as manifest reports.
   - **Executive summary.** A one- or two-page branded Word document: health score and its trend, top risks, what's expiring soon, and capacity.
   - **The pack.** On the Reports page: choose client, environments, month and audience (your team or the client), and download one zip. It starts with the executive summary as the contents page, holds every report that has data, and ends with a list of the reports left out and why. Add the pack as a report in Report delivery so it can be made monthly. Reads only; making it never changes client systems.
   - **Done, 24 December.**
     - Registered as manifest reports: Background jobs, Run history, Solutions, Apps & features, Environment compare, Solution compare, Connection handover, User settings, Data checks, Linked records. New workbook routes with reports: `GET /api/quotas/workbook`, `GET /api/journeys/workbook`, `GET /api/versions/updates/workbook` (each 404 until its check has run, with `run` set so the Reports page offers **Run and download**). Licences and Flows & plug-ins were already listed. Vulnerabilities has no download to register.
     - `platform/legacy/pack.ts` builds the pack (it uses the original Word builder, so it sits with the other bridges); `GET /api/reports/pack?month=YYYY-MM&audience=client|internal&environments=a,b` is a built-in route in `platform/http/server.ts`. Each report is made in process by `readRoute`, which runs the report's own GET handler with the same permission and feature checks as a request and brands the file. The executive summary (Word, through `releaseReportDocx`) is made from the overview tiles, so it reads nothing live. Reports with no route, no format a pack can hold, or an error are listed as left out with the reason; checks are never run. Reports asking for an environment use the chosen Dataverse environments.
     - The pack is listed in `/api/overview/reports` as `platform.pack`, so Report delivery offers it (monthly, for the month before; audience defaults to the client). The Reports page shows it as its own card at the top.
     - Demo fix: the demo's licence ids were padded with spaces, so the Tenant licences workbook failed in the demo.

9. **New functions** (agreed 21 December). Each follows the usual rules: reads only, or the change route with reason, permission, approval and an audit entry per item.
   - **Duplicate accounts and contacts.** Likely duplicates by name, email or phone, each pair linking to Linked records and Merge records. Reads only.
   - **Environment lifecycle.** Create an environment (the one function the original console had that Enterprise lacks), take a manual backup, list backups, restore, and copy to a sandbox, through the Power Platform API. All changes; restoring over production needs two approvers.
   - **Free up storage.** Carry out the Capacity page's clean-ups: delete audit logs before a date, and bulk deletes of old system jobs, email attachments and plug-in trace logs, each showing the expected saving first.
   - **Administration mode.** Turn it on (optionally stopping background jobs) and off for deployments, with an alert if an environment is left in it.
   - **Mailbox and email health.** Every mailbox's approval and test status, server-side sync errors and email server profiles. Reads only.
   - **Deployment pipelines.** Power Platform Pipelines and their run history, and starting an approved deployment (the console starts Microsoft's pipeline; it never imports solutions itself).
   - **Duplicates: done, 24 December.** `modules/dataverse/records/duplicates.ts`, `GET /api/records/duplicates?environment&table=account|contact[&format=xlsx]`, page `#/duplicates` (Data › Duplicate records), report `records.duplicates`. Reads active records only (id, name, emails, phones, modifiedon), up to 20,000; groups by email, then phone (last ten digits), then name (company endings dropped for accounts). Demo answers in `duplicatesDemo`.
   - **Free up storage: done, 24 December.** `modules/dataverse/storage/index.ts` (module id `storage`): `GET /api/storage/cleanup?environment&before` counts records before the date with FetchXML aggregates (over 50,000 reported as "over") and works out the saving as the counted share of the table's measured size (`storage/tables` on the admin API; no saving when the table isn't measured). `POST /api/storage/cleanup` goes through `c.change` (`storage.delete`, high risk, always reason and approval, date at least 30 days ago, checked again in the runner): `DeleteAuditData` with `EndDate` for audit logs; a `BulkDelete` job per table for finished system jobs (`statecode` 3), email attachments (`objecttypecode` email) and plug-in trace logs. Page `#/storage` (Tenant › Free up storage). **Check the BulkDelete body against a sandbox**; the QueryExpression shape follows the Web API action reference.
   - **Administration mode: done, 24 December.** `modules/dataverse/adminmode/index.ts`: `GET /api/adminmode/status` reads `properties.states.runtime.id` and `linkedEnvironmentMetadata.backgroundOperationsState` from the admin environments list (matched by Dataverse address) and keeps when each was first seen in administration mode (`client/{id}/adminmode/since`). `POST /api/adminmode/status` (`adminmode.on` medium risk with a reason; `adminmode.off` low) PATCHes `scopes/admin/environments/{id}?api-version=2021-04-01` with the body Microsoft's Terraform provider sends. Hourly job `adminmode.check` writes `client/{id}/alerts/external` record `adminmode` for environments in it for 4 hours or more (critical in production), which the Alerts centre shows. Page `#/adminmode`. Demo: UAT is in administration mode with background operations stopped.
   - **Mailbox health: done, 24 December.** `modules/dataverse/mailboxes/index.ts`: `GET /api/mailboxes/health?environment[&format=xlsx]` reads `mailboxes` (approval, incoming/outgoing/appointment test status, delivery method, server profile, last successful sync), `tracelogs` at warning level or above regarding mailboxes over 7 days, and `emailserverprofiles`. Problems: not approved or a failed test (error); no successful sync for a day, or never (warning). Page `#/mailboxes`, report `mailboxes.health`. Demo: `mailboxDemo`.
   - **Deployment pipelines: done, 24 December.** `modules/dataverse/pipelines/index.ts`: `GET /api/pipelines/list?environment` reads `deploymentpipelines`, `deploymentstages` (ordered by previous stage) and `deploymentstageruns` over 90 days in the host environment (a non-host answers `notHost`). `POST /api/pipelines/deploy` (`pipelines.deploy`, high risk, always reason and approval, one run) checks the run's formatted status says it's validated and waiting, then the writer POSTs `DeployPackageAsync` with `StageRunId`; the runner checks the status again before deploying. **Check against a sandbox:** the status wording that marks a run deployable (`isDeployable`) and the action name. Page `#/pipelines`. Demo: DEV is the host (`pipelinesDemo`).
   - **Environment lifecycle: done (except create), 24 December.** `modules/dataverse/lifecycle/index.ts`: `GET /api/lifecycle/backups?environment`, `POST /api/lifecycle/backup|restore|copy`, page `#/lifecycle` (Change & release › Backups & copies), runner `lifecycle.`. Writes go through `c.change` and `hub.writer` to `api.bap.microsoft.com/.../scopes/admin/environments/{id}/backups|restore|copyEnvironment?api-version=2021-04-01` (the Power Platform API doesn't cover these yet). Console environments are matched to Power Platform ids by Dataverse address. Restore and copy are high risk, always approved, always with a reason, one environment at a time; copy refuses a production target (also in the runner). **Two approvers:** `ChangeKind.approvers(target)` (restore: 2 in production); `Approval.approvalsNeeded`/`approvals`; `decideApproval` refuses the requester (even with self-approve) and a repeat approver, keeps the request pending until the last approval, and `/api/admin/approvals/decide` applies only once it's `approved`. The Approvals page shows progress. Not built: **create an environment** (needs region, currency, language and SKU choices plus a lifecycle-operation poll; left for a later step). **Check against a sandbox before production:** the request bodies follow Microsoft's admin API as used by the PowerShell admin module; confirm with a real tenant. Demo: backups in `platform/legacy/demo.ts`, and the demo admin environment list now uses the `crm11` addresses.
10. **More functions** (agreed 21 December):
   - **Managed Environments: done, 24 December. Item 10 is finished.** `modules/dataverse/managedenv/index.ts`: `GET /api/managedenv/settings[?format=xlsx]` reads the admin environment list (`governanceConfiguration.protectionLevel` Standard = managed, `settings.extendedSettings`: `limitSharingMode`, `maxLimitUserSharing`, `solutionCheckerMode`, `excludeEnvironmentFromAnalysis`) and, for managed environments only, `organizations?$select=orgdborgsettings` for `EnableIpBasedFirewallRule`, `EnableIpBasedFirewallRuleInAuditMode` and `AllowedIpRangeForFirewall`. `checksFor` rates each setting; production gaps are amber, others grey. Page `#/managedenv` (Tenant), report `managedenv.settings`. Demo: extended settings added in the admin list rewrite and an `orgdborgsettings` answer. **Check against a real tenant:** the extended setting names and values.
   - **Copilot Studio & AI: done, 24 December.** `modules/dataverse/aiusage/index.ts`: `GET /api/aiusage/report?environment[&format=xlsx]` reads `bots` (owner, status, `authenticationmode`, `publishedon`), a FetchXML count and latest `createdon` of `conversationtranscript` by `bot_conversationtranscriptid` over 30 days, `msdyn_aimodels`, and a FetchXML sum of `msdyn_aievent.msdyn_creditconsumed` by model over 30 days. Each read that fails (not installed) leaves its part empty. Included credits aren't readable, so the page says where to look. Page `#/aiusage`, report `aiusage.report`. Demo: `aiDemo`. **Check against a real environment:** `authenticationmode` 1 as "no authentication", and the transcript lookup name.
   - **Column security & sharing: done, 24 December.** `modules/dataverse/colsecurity/index.ts`: `GET /api/colsecurity/report?environment[&format=xlsx]` reads `fieldsecurityprofiles` with `systemuserprofiles_association` and `teamprofiles_association`, `fieldpermissions` (4 = allowed), secured attributes from `EntityDefinitions` (`IsSecured`), a FetchXML count of `principalobjectaccess` grouped by table and principal type, and `RetrieveTotalRecordCount` for both share tables (the total when the grouped count hits Dataverse's aggregate limit). Page `#/colsecurity`, report `colsecurity.report`. Demo: `colSecurityDemo`. **Check against a real environment:** the two association names and whether the nested `$filter` on `Attributes` is accepted (if not, the page still works from `fieldpermissions`).
   - **Deprecated client script: done, 24 December.** `modules/dataverse/clientscript/index.ts`: `GET /api/clientscript/scan?environment[&format=xlsx]` reads custom JavaScript web resources (type 3, not Microsoft's prefixes, up to 400) and main, quick create and quick view forms' `formxml` for their libraries. `DEPRECATED` holds 22 patterns from Microsoft's client API deprecation list, each with its replacement and whether it's removed; `blankComments` keeps line numbers. The health finding is the existing JS rules in `legacy/src/core/health.ts` (`xrm-page`, `server-url`, `odata2011`), left as they are. Page `#/clientscript`, report `clientscript.scan`. Demo: `clientScriptDemo`.
   - **Deprecated client script.** Scan JavaScript web resources for deprecated client API (`Xrm.Page`, `getServerUrl`, old `ClientGlobalContext` use and similar), listed by form and file, with the replacement for each. Reads only; a health finding as well as a page.
   - **Column security and sharing.** Field security profiles and who they cover, plus records shared directly with people or teams (principalobjectaccess counts by table) as an access and storage risk. Reads only.
   - **Copilot Studio and AI usage.** Agents in each environment, their owners and when they last ran, and AI Builder and Copilot credit use against what's included. Reads only.
   - **Managed Environments settings.** Which environments are Managed Environments, and their sharing limits, solution checker enforcement, usage insights and IP firewall settings, compared with good practice. Reads only.

11. **Client code review** (agreed 21 December): a review of the client's own code, not this repo. One "Code review" page per environment, optionally limited to one solution, listing findings by component and file with severity and the fix; Excel and Word downloads; findings feed the health score and the report pack. Reads only (GET); it never changes the client's code. It brings together what exists and adds:
   - **Plug-ins.** The existing assembly scan (framework, secrets, fixed web addresses, old libraries) and step checks, plus: synchronous steps on Retrieve and RetrieveMultiple, Update steps with no filtering columns, images that take every column, one assembly registered on many tables, and the plug-ins throwing most often in the trace log.
   - **JavaScript web resources.** Deprecated client API (item 10's scan), synchronous XMLHttpRequest, `eval` and `new Function`, fixed organisation addresses, GUIDs and secrets, old library versions (jQuery and similar), `console.log` left in, and web resources no form uses.
   - **Cloud flows** (from the flow definition). No error handling (no Scope with run-after on failure), loops without concurrency settings over large lists, fixed addresses, emails and GUIDs where an environment variable belongs, connections not through connection references, HTTP actions with secrets and no secure inputs, triggers with no filter, and Do until without limits.
   - **Classic workflows and business rules.** Counts, and which should move to flows (wording per the XSLT rule).
   - **Custom APIs and custom connectors.** Who can call them and how they authenticate.
   - **Microsoft Solution Checker** results from the existing tab, in the same list.
   - **Azure Functions behind integrations.** Runtime versions near end of support and settings that aren't Key Vault references (only through GET reads; app settings that need a POST "list" call are left out and the page says so).
   Business Central extension code and canvas app formulas can't be read through the APIs; say so on the page.

   - **Done, 24 December.** `modules/dataverse/codereview/` (`index.ts` reads and routes, `rules.ts` pure rules). `GET /api/codereview/report?environment[&solution][&format=xlsx|docx]`. Reuses 11 of the original health checks by name through the bridge (`LEGACY_CHECKS`: plug-in errors, filtering attributes, Retrieve, plug-in code, assemblies, step configuration, service endpoints, JavaScript, background and real-time workflows, dialogs), dropping the three script rules the line-by-line scan in `clientscript` covers. New rules: flow definitions (`flowFindings`), custom APIs, custom connectors (`connectorAuth` from `connectionparameters`), Solution Checker latest runs (`checkerRuns`/`checkerResults`), Azure function apps from `providers/Microsoft.Web/sites` and `config/web` per subscription (`RUNTIME_END` table, check it each release), and scripts no form loads (`scanEnvironment` now returns `unused`). The latest counts are kept at `client/{id}/codereview/{env}`. Report `codereview.report` (client audience, Word and Excel), so the report pack includes it. **Not done:** the health score doesn't read the stored counts yet (it already scores the same plug-in and script checks through the original health check); one place to add it is the score model's inputs. Demo: `codeReviewDemo` (two flows, three connectors, two function apps).

12. **Functions by area** (agreed 21 December). All read only.
   - **Tenant:** admin account security (Conditional Access and MFA coverage for admins and the service accounts that own flows and connections, for Cyber Essentials); Power Platform tenant settings (who can create environments and trials, tenant isolation, Copilot settings); the effect of a DLP change (which flows and apps a proposed policy would break).
   - **Business Central:** users with SUPER and permission sets that give wide access; extensions (per-tenant and AppSource, available updates, readiness for the next major version); database size by company and table against capacity.
   - **SharePoint:** Dataverse document locations pointing at deleted or moved sites and folders; site storage against quota, with large or old versions that could be cleared; sensitivity and retention label coverage.
   - **Azure:** monthly cost by resource group with integration resources (Functions, Logic Apps, Service Bus) shown separately (needs Cost Management Reader; the cost query is sent by POST but only reads, an exception like Resource Graph); Azure Advisor recommendations and the Defender for Cloud secure score; Function and Logic App failures over time, linked to the Dataverse runs they affect.

   - **Tenant security done, 24 December.** `modules/tenant/adminsecurity/`, `GET /api/adminsecurity/report[?format=xlsx]`. Admins from `directoryRoles?$expand=members` (the role template ids in `PRIVILEGED`), flow and connection reference owners per Dataverse environment mapped through `systemusers.azureactivedirectoryobjectid`, MFA from `reports/authenticationMethods/userRegistrationDetails`, Conditional Access from `identity/conditionalAccess/policies` (`caCoverage` is pure: enabled policies only, MFA or an authentication strength, users/roles/groups included minus excluded; group membership read only when a policy uses groups). Graph permissions Policy.Read.All and AuditLog.Read.All added to the connector manifest, so the client's consent needs renewing. Tenant isolation from `PowerPlatform.Governance/v1/tenants/{tenant}/tenantIsolationPolicy` (check against a real tenant). **Not built:** Power Platform tenant settings, because `listTenantSettings` is a POST and isn't an agreed read exception; the page says so. Demo: `tenantSecurityDemo`.

   - **DLP change effect done, 24 December.** On the Environments & DLP flow check: `GET /api/governance/flows?environment&move=connector:group…` adds `whatIf {moves, breaks, fixes}` and `inUse`. Pure `groupOf`, `parseMoves`, `whyBroken` (blocked, or business mixed with non-business), `dlpEffect` in `modules/tenant/governance/index.ts`; test/dlpwhatif.test.ts. Cloud flows only; canvas apps aren't checked (their connections need a per-app call). Item 12 Tenant part finished.

   - **Business Central done, 24 December.** Most of it was already in the BC review (SUPER, disabled users with SUPER, Dev and per-tenant extensions, app updates, version update, storage against capacity). Added `wideAccessFinding` and `WIDE_SETS` in `modules/business-central/index.ts`, appended to the report's findings so it's scored; test/bcwide.test.ts. **Not built:** database size per company and per table (no standard API; it would need a custom API page in the client's tenant), and next-major readiness of extensions (Microsoft doesn't expose it; app updates and the version update window are shown).

   - **SharePoint done, 24 December.** Site storage against quota and the sensitivity label were already on the site review (`legacy/src/core/sharepoint.ts`). Added `modules/dataverse/doclocations/`: `GET /api/doclocations/check?environment[&format=xlsx]` reads `sharepointsites` and active `sharepointdocumentlocations`, builds each folder address by walking up parents (`addresses`, pure), and checks up to `MAX_CHECKS` (300) record folders with a Graph GET to `shares/u!{base64url}/driveItem` (`shareId`, `encoded`): 404 is missing. Also records with more than one active location. Graph Sites.Read.All added to the connector manifest. Page `#/doclocations` in Data. Demo: `docLocationsDemo`. **Not built:** large or old file versions that could be cleared (needs a per-file versions call, too many requests for a page), and label coverage across all sites (the per-site review shows the site's label; a tenant-wide view needs the SharePoint admin API).

   - **Azure done, 24 December.** Advisor recommendations (legacy `azure.ts`) and Logic App runs, Function telemetry failures and Service Bus dead letters (`modules/azure/integrations.ts`) already existed. Added `costByResourceGroup` and `costQueryUrl` in `connectors/azure/index.ts`: a Cost Management query by POST to the one fixed address per subscription (`api-version=2023-11-01`), the second recorded exception to the GET-only rule, matched by `QUERY_READS` in test/connectors.test.ts. New module `modules/azure/spend/` (page `#/azurespend`, `GET /api/azurespend/report[?months][&format=xlsx]`): cost by month and resource group, integration types (`INTEGRATION`) split out, secure score from `Microsoft.Security/secureScores` and `secureScoreControls`. Demo: `costDemo`, `secureScoreDemo`. **Not built:** linking Function and Logic App failures to the Dataverse runs they affect (needs a correlation id both sides log; clients rarely have one), and telling function apps from web apps in cost (Cost Management has no kind; a Resource Graph lookup by resource id could do it later). Item 12 finished.

After these, carry on with: finishing Linked records (demo data, docs, screenshots, full suite) and Merge records.

- **Linked records finished, 24 December.** Demo answers in `recordsDemo` (Northwind Traders with a child account, two contacts, opportunities, a case, activities and two marketing lists; search "Northwind" or "Sam"). Find no longer says "Saved." after a search. The page is in the menu, so the accessibility run (`scripts/a11y.mjs`) opens it. Screenshots checked at 1280 light and 390 dark.
- **Merge records, 24 December.** `modules/dataverse/records/merge.ts` (registered with the records module; runner prefix `records.`), page `#/merge` (`apps/web/src/merge.tsx`), tests `test/merge.test.ts`. `GET /api/records/merge/check` reads both records, the merged record's one-to-many links (counts only) and returns blockers (inactive, same record), warnings (parent link, different owners), differences and what moves. `POST /api/records/merge` (permission `records.change`, so consultants and client admins have it through `*.change`) is change kind `records.merge`: always a reason and approval, one pair. The runner checks the pair again and re-reads the ticked values before calling Dataverse's `Merge` action with `PerformParentingChecks: false`. Only plain columns can be copied (`copyable`); lookups are listed but not copied. Duplicate records has a **Merge** button per row that keeps the group's first record. Demo: `#/merge?table=account&kept=…e001&merged=…e002`. Check against a sandbox: the Merge body for contacts, and whether a client wants parenting checks on.
- **Repo review, platform (item 13, part 1).** `/code-review` at high effort on `platform/changes`, `platform/http`, `platform/identity` and `platform/connect`. Fixed, with tests in `test/platformreview.test.ts`:
  - a batch now asks for as many approvers as its strictest environment needs (a production restore in a batch needed only one);
  - an item that was written but whose audit entry failed is reported once, as done with a note, and the change carries on (it was reported twice, or the rest of the change was skipped);
  - the environment lock is per client and environment (`env-lock/<client>/<env>`), so the same environment id in two clients no longer blocks;
  - if the lock is lost part-way, the items already changed are still returned and audited (they were thrown away);
  - an approved request always ends applied or failed: errors between claiming and running it (the asker's context, entitlement, environments) no longer leave it stuck as "used";
  - an approved request is refused if the module is now off for the client (`featureOn` was always true when carrying out approvals);
  - writers and readers refuse percent-encoded dot segments (`%2e%2e`), and check the resolved address stays under the base;
  - a successful write with a reply that isn't JSON (a 202 with text) is no longer reported as failed;
  - the token cache key includes the client's tenant, so correcting a client's tenant never reuses a token for the old one.
  Left for later: when carrying out an approval, the asker's groups come from the stored request, not their current groups (needs the hosted Entra sign-in, task 62, to refresh them); a change ticket isn't tied to one environment address (a runner bug could write to another environment of the same client under the first one's approval).
- **Repo review, modules that change client systems (item 13, part 2).** `/code-review` at high effort on every module with a write route. `npm audit --omit=dev`: no known vulnerabilities. Fixed, with tests in `test/modulereview.test.ts`, `test/sharepointArea.test.ts`, `test/handover.test.ts`, `test/storagecleanup.test.ts` and `test/sidebyside.test.ts`:
  - SharePoint guest removal matches the guest's email, login or UPN exactly (never part of a display name) and only removes external accounts (`#ext#`, `urn:spo:guest`); a refused group removal is now a failure, not a silent success;
  - SharePoint link and item removals check the library belongs to the environment's own site, and a link removal without the link's id refuses when two links look alike;
  - handover with "owner" changes the owner of the leaver's own flows only, never other people's flows that use a moved reference;
  - administration mode keeps each environment's "since" time when another environment is read or changed;
  - Right to be forgotten: date and time columns anonymised to 1900-01-01 count as done; a whole-table run says when the table has more rows than one run reads;
  - Flows & plug-ins: an approved bulk switch-off (or turn back on) skips items already in the wanted state, so "turn back on" can't turn on what someone had turned off by hand;
  - security roles: plans, imports, applies and undos are capped at 25 roles (`MAX_ROLES`), and a high-risk plan no longer limits the change to one role;
  - approved undos (role assignments, user settings, handovers) check again that the change wasn't already undone;
  - free up storage: the record count on the approval is counted by the server, not taken from the browser;
  - environment variables: Number, Yes/No and JSON values must fit their type;
  - environment copies refuse a target that Power Platform says is Production, whatever the console's own flag.
  Left for later: a handover undo of a flow that a team owned rebinds the owner as a user and fails (rare).
- **Repo review, security (item 13, part 3).** Security review of sign-in, the HTTP server, the admin routes and connection status. Fixed, with tests in `test/securityreview.test.ts`:
  - only an organisation admin can mark a production environment as not production (otherwise a client admin could skip approval);
  - only an organisation admin can point a client's connection at a tenant other than the one recorded on the client;
  - request bodies must be JSON (or one of the file types), so a form or text post from another site is refused with 415; a change whose `Sec-Fetch-Site` says another site is refused even without Origin;
  - an oversized body closes the connection once it passes twice the limit, instead of being read to the end; admin routes refuse a file body where they expect JSON;
  - audit months must be real (01 to 12), and one read covers at most 24 months;
  - the Excel export of a page table needs `client.read`;
  - a page address with broken percent-encoding gets 404, not a logged 500;
  - connection status shows only the console's own error messages; anything else shows a plain line.
  Left for later, because each changes how people start or sign in:
  - local mode trusts anything on the PC that can reach 127.0.0.1 (another Windows user on a shared or Remote Desktop host, for example). Fix: a random key per start, given to the browser in the launch address and kept in an HttpOnly, SameSite=Strict cookie. Until then, run local mode only on a PC with one user;
  - on macOS and Linux the key that seals saved Microsoft sign-ins sits in the same data folder; use the OS keychain (Keychain or libsecret). Windows uses DPAPI already. Signing out doesn't revoke the token with Microsoft;
  - the sign-in callback page can show an unexpected error's text; it should show a reference instead.
- **Repo review, read modules (item 13, part 4a).** `/code-review` at high effort on the tenant, Azure, Business Central and SharePoint modules. Fixed, with tests in `test/readreview.test.ts` and `test/adminsecurity.test.ts`:
  - Azure cost reads every page of the Cost Management query (the skip token is taken from Microsoft's next link; the address stays the fixed one), so totals are no longer cut short;
  - Tenant security reads each privileged role's members page by page (`$expand=members` stopped at 20), shows MFA as unknown, not missing, for accounts past the 20,000-row registration read, and reads group membership for every account checked, so a Conditional Access exclusion group is never missed. Accounts whose groups can't be read show no coverage rather than coverage they may not have;
  - SharePoint keeps one row per guest, by email or sign-in, with that guest's own identity, so two guests with the same display name can't be mixed up when removing one.
  Next: the web app review (part 4b).
- **Once a day (owner's request, 29 December).** Health checks: one complete run per environment per UK day (`sameDay` in `modules/dataverse/health/index.ts`). After that, a run of only the checks that weren't green is allowed (rerun after a fix); anything else gets 409 unless the body has `again: true` and a reason, which is audited as `health.run-again`. Multi-environment runs refuse the same way and name the environments already checked. The page asks for the reason in a dialog. Reports: the server keeps today's copy of any GET file answer that read Microsoft (`reportCopyKey`, kept with `putState` under `client/{id}/report-copies/…`); a second download that day gets the copy with an `x-report-copy` header, and `?refresh=1` reads again. The browser shows a note with **Refresh** behind a confirm. Files too large for one stored value aren't kept. Not limited, as agreed: hourly alert and administration mode jobs, live pages, and change previews. Tests: `test/dailyruns.test.ts`.
- **Repo review, web app (item 13, part 4b).** Fixed: (1) `useData` (`apps/web/src/pages.tsx`) kept the last client's answer on screen after a client switch, so a failed read for the new client showed the old client's data under the new name; the shown data is now cleared when the client changes. (2) `useEnvironment` (`apps/web/src/kit.tsx`) kept the environment chosen for the previous client after a switch; it now reads the one remembered for the new client. (3) Health check **Run again** (`apps/web/src/health.tsx`) hid any refusal of the second run (run limit, permission); it now runs through the page's action, so the message shows under the Run button. Checked and fine: no `dangerouslySetInnerHTML`; external links come from the console or are checked (`howToFix` only for learn/docs.microsoft.com, the agent address validated on save); report copies are per client, which is right because access is per client. Web fixes are checked with the typecheck and demo screenshots (there are no web unit tests). Item 13 is complete.
- **Final step (29 December).** `npm run api-endpoints` re-run. `docs/admin-console-functions-and-api-calls.pptx` rebuilt from a fresh demo measurement: 70 functions, 119 slides, including the 21 pages added since 18 December (Linked records, Duplicate records, Merge records, Free up storage, Administration mode, Code review, Backups & copies, Tenant security and the rest). The deck builder now allows for long endpoint paths that wrap over several lines, so endpoint columns no longer run into the footer. It passes `validate.py` and was checked rendered. `npm run package-windows` rebuilt `release/AdminConsole-win-x64.zip` (about 42 MB). `scripts/verify-windows.mjs` needs native Windows (it tests DPAPI), so run it on a Windows PC.

13. **Code review of this repo — last** (agreed 21 December), once everything above is done so all new code is covered:
   - `/code-review` at high effort, area by area: platform, then each group of modules, then the web app;
   - `/security-review` on sign-in, the HTTP server, the change route and every route that changes a client system;
   - `npm audit` on the production packages;
   - each confirmed bug fixed with a test, one commit per area; anything left listed here.

Then the final step: api-endpoints, deck, and the Windows zip (rebuilt after the review fixes).

## Staged for Thursday 31 December, 4am
A scheduled task in this session starts these at 4am UK time, in this order, one commit each:
1. The sign-in callback page shows a reference, not the error's own text (`apps/local/signin.ts`).
2. Signing out also ends the session with Microsoft.
3. The Word release wave report gets the Roadmap timeline.
4. The daily What changed records are merged into Versions & changelog.
5. New updates from Updates & hotfixes are added to What changed.
6. Dependency impact gets a diagram (the `ModelDiagram` approach in `apps/web/src/datamodel.tsx`).
7. `docs/admin-console-user-guide.docx` is rebuilt from USER-GUIDE.md with fresh Help screenshots.
8. The remaining BAP and PowerApps calls move to `api.powerplatform.com`, with the old call kept as a fallback.
9. Installable app, then hosted Entra sign-in (task 62). The `pwsh`/`az` token fallbacks are retired only once that is done.

Items 1 to 7 were built on 31 December (see "Thursday 31 December: staged items" below). Item 9a (installable app) is built, and item 8 has its groundwork built with nothing moved yet: see "Plan for items 8 and 9". Still left for later, on purpose: a key for each local install, the Mac/Linux keychain, undoing a handover to a team owner, refreshing groups at apply time, and tying a ticket to one environment address.
Checked on 29 December and already done (only not ticked off): the Reports page built from module manifests, the Data model diagram, the executive dashboard, custom health rules, branded reports and report delivery.

## Thursday 31 December: staged items
- **1. Sign-in callback error.** `apps/local/signin.ts`: an error that isn't a `SignInError` or `ConnectionError` gives a 500 page with a reference (`SI-` and 8 hex digits) and is logged as `[sign-in SI-…]`. Microsoft's own `error_description` is still shown. Test in `test/signin.test.ts`.
- **2. Sign-out ends the Microsoft session.** `POST /api/signin/sign-out` also returns `microsoftSignOut` (`MICROSOFT_SIGN_OUT`, the organisations `/oauth2/v2.0/logout` address, with no post-logout redirect because the Power Platform CLI app has none registered for us). The page opens it in a new tab (`signOutOfMicrosoft` in `apps/web/src/api.ts`, used by the person menu and Settings › Clients). Microsoft has no revoke endpoint for public clients; an admin can use "Revoke sessions" in Entra.
- **3. Timeline in the Word release wave report.** `timelineSection()` in `modules/dataverse/supportview/roadmap.ts` turns Roadmap items into a report section. `GET /api/supportview/updates/wave?format=docx` (`updates.ts`) puts it after the summary, using `featureItems` for this environment and `messageItems` over all kept Message Center posts in the period. The legacy `releasereport.ts` is unchanged. Test in `test/updatesArea.test.ts`.
- **4. What changed in Versions & changelog.** `dailyPictures()` in `modules/dataverse/versions/index.ts` reads the kept What changed days (legacy `monthDays`, through the bridge) for each Dataverse environment and month in the period, and leaves out days with no changes. `GET /api/versions/history` and the workbook add them as `daily` (the workbook's "Daily picture" sheet). The page shows a Daily picture table whose day links to `#/whatchanged?month=YYYY-MM`; What changed now reads `month` from the address. Test in `test/versions.test.ts`.
- **5. New Microsoft updates into What changed.** `checkUpdates` (`modules/dataverse/versions/updates.ts`) passes the Microsoft solution updates `markNew` marked new to `noteMicrosoftUpdates` (`modules/dataverse/whatchanged/index.ts`). That keeps each in `client/<id>/whatchanged/updates/<env>/<YYYY-MM>`, keyed by solution and version, so it's kept once. `readMonth` merges them in with `withUpdates`, making a day for one with no daily picture; the daily picture's own records aren't touched, so `ranToday` still lets the daily run happen. Message Center posts and Business Central updates aren't added: posts aren't tied to an environment, and What changed is Dataverse only. Tests in `test/updates.test.ts`.
- **6. Dependency impact diagram.** `SolutionMap` in `apps/web/src/dependencies.tsx` draws the solution's needs and removal blockers through `ModelDiagram` (`apps/web/src/datamodel.tsx`), which now takes `label`, `gap` (column spacing for longer line labels) and a `sub` line per node. Needed solutions are grouped from `needs`; blockers are `blocksRemoval` grouped by the outside component's solution. Checked by screenshot at 1280 light and 390 dark with sample answers (the demo has no dependency data); no sideways page scroll.
- **7. Word user guide.** `npm run user-guide-docx` (`scripts/user-guide-docx.mjs`) rebuilds `docs/admin-console-user-guide.docx` from `docs/USER-GUIDE.md` with the console's own Word writer, putting each Help screenshot (`apps/web/help/<section-id>.jpg`) under its section. Run `npm run help-shots` first to retake the screenshots from the demo. This build: 97 sections, 70 screenshots, 81 pages; it passed the Office schema check and was rendered to PDF to look at. The contents field fills in when Word updates fields.

## Plan for items 8 and 9 (plan only, agreed 31 December)
The owner chose to plan these and build nothing that changes how the console reaches Microsoft or how people sign in. Nothing below is built yet.

### Item 8: moving the remaining admin API calls to `api.powerplatform.com`
Where things stand. `connectors/power-automate/index.ts` was checked on 24 December against Microsoft's own Power Platform Terraform provider. Only tenant licensing and capacity allowances (`powerPlatformReader`) are on `api.powerplatform.com` today. The calls still on the old hosts:

| Old call (host, path) | Used by | Plan |
|---|---|---|
| `api.bap.microsoft.com` `…/scopes/admin/environments` (list, with capacity) | capacity, health, lifecycle, managedenv, adminmode, connectionreview, expiring, governance | Move when the Power Platform API lists environments with the same fields (capacity, states, the Dataverse address). Check the Terraform provider and Microsoft's API reference first. Keep the old call as the fallback. |
| `api.bap.microsoft.com` `…/environments/{id}/storage/tables` | capacity, storage | Stay on the old host. There's no Power Platform API equivalent known on 24 December. |
| `api.bap.microsoft.com` `…/environments/{name}/recommendations` (Advisor) | health | Stay on the old host until Microsoft publishes an equivalent. |
| `api.bap.microsoft.com` `PATCH …/environments/{id}` (administration mode) | adminmode (change route) | Stay on the old host. It's a change, so it only moves with its own change-route test and the owner's agreement. |
| `api.bap.microsoft.com` `{ppPath}/backups`, `restore`, `copyEnvironment` | lifecycle (change route for the POSTs) | Reads can move with the environment list. The POSTs stay until a tested equivalent exists, as above. |
| `api.bap.microsoft.com` `PowerPlatform.Governance/v1/tenants/{org}/tenantIsolationPolicy` | adminsecurity | Check for a Power Platform API tenant-isolation read. If there is one, move it with the fallback. |
| `api.bap.microsoft.com` `PowerPlatform.Governance/policies` (DLP) | governance | Check the Power Platform API policy reads. Move them with the fallback if the fields match. |
| `api.powerapps.com` `…/scopes/admin/environments/{id}/connections` | expiring, handover | Stay on the old host. The Power Platform API's connections call lists only the signed-in person's own connections, not every connection in an environment. |
| `api.flow.microsoft.com` `ProcessSimple/environments/{id}/flows…` | investigate (record runs) | Stay for now. Check whether the Power Platform API's Power Automate reads give the run history the console uses before moving. |
| `service.powerapps.com` (token audience) | sign-in | This is the token audience for `api.bap` and `api.powerapps`. It goes when the last of those calls goes. |

Every path and api-version above must be checked against Microsoft's current reference and the Terraform provider before it's built. They weren't re-checked on 31 December (this session's network doesn't reach learn.microsoft.com).

Fallback pattern (one helper, `platform/connect/fallback.ts`):
- `readEither(primary, fallback, path, map)`: try the Power Platform API read. On 404, 405 or 501, or a body that doesn't have the expected shape, use the old call and map both to the same type.
- 401 and 403 aren't a fallback reason. They show the usual permission message, so a missing role isn't hidden.
- Record which one answered, per call, in the API call meter (`platform/connect/meter`). The Functions page then shows when the old call is still in use, and it can be removed once the meter shows none for a month.
- GET only, as now. A move doesn't add a `QUERY_READS` exception.

Tests to add:
- In the connector test: the new host answers, the old one is not called; the new host returns 404, the old one is called and the result is the same; the new host returns 403, the old one isn't tried and the error says which role is missing.
- In `test/connectors.test.ts`: the hosts list still allows only the four hosts, and every call is GET outside the change route.
- Each moved module's existing test runs twice: once with only the new host faked, once with only the old.
- `npm run api-endpoints` re-run, so `docs/api-endpoints.json` and the Functions page show the new host.

Order: environment list (it's in eight modules), then tenant isolation and DLP policies, then backups reads. Each is one commit.

**Status on 1 January 2027: groundwork built, nothing moved.** The provider was checked again at commit `2f60a6e` (28 December 2026), with a local clone, since learn.microsoft.com still can't be reached from the build session. It still reads the environment list and each environment (api-version 2023-06-01), tenant isolation (`PowerPlatform.Governance/v1`) and DLP policies (`PowerPlatform.Governance/v2`) from `api.bap.microsoft.com`, and admin apps from `api.powerapps.com`. On `api.powerplatform.com` it uses only `licensing/tenantCapacity` and `licensing/billingPolicies`, `connectivity/connections` (the signed-in person's own), environment groups and rule sets, `appmanagement` application packages and analytics exports. The console already reads `licensing/tenantCapacity` there. So no read moves yet; the owner chose groundwork only rather than guessing at addresses Microsoft hasn't published.

What was built:
- `platform/connect/fallback.ts`: `readEither(primary, fallback, { noted })`. Each side is `{ reader, path, map }`, with `map` giving `undefined` for the wrong shape. It falls back on 404, 405, 410 or 501 or the wrong shape; 401, 403, 429, timeouts and other 5xx are thrown as they are. When the fallback answers, `noted` gets the new call's meter key.
- `ConnectorHub.noteFallback` and `fallbacks()`, and `FunctionCalls.fallbacks` in the meter (by endpoint of the new call). `legacyHostCalls(days)` sums each function's calls to `OLD_POWER_PLATFORM_HOSTS` and its fallbacks; `/api/overview/apicalls` sends it as `legacy`.
- The Functions page's **Older Power Platform APIs** section shows it per function for the chosen period.
- `npm run pp-api-check` (optionally `-- <provider clone>`): lists what the provider reads from `api.powerplatform.com` next to the console's Power Platform admin calls from `docs/api-endpoints.json`, by resource. Read only.
- Tests: `test/fallback.test.ts`.

Each later move: one commit per resource, using `readEither` with the old call as the fallback, with tests for the new host answering, a 404 falling back, and a 403 not falling back. A fallback is removed once the Functions page shows none for a month. Check again with `npm run pp-api-check` about every three months, or when Microsoft announces changes to the admin API. This is a manual check, not a scheduled task.

### Item 9a: installable app
**Done 1 January 2027 (owner agreed the browser app; no Electron).** Files: `apps/web/manifest.webmanifest`, `apps/web/sw.js` (network first for page files only; `/api/`, `/.auth/`, other sites and non-GET are never touched; the build stamps a cache version), `apps/web/icons/` (drawn by `scripts/pwa-icons.mjs`), `apps/web/src/install.ts` (registers the worker on https or this computer, keeps the install offer) and the "Install as an app" section in Your settings (`apps/web/src/installapp.tsx`). `platform/http/server.ts` serves `.webmanifest` as `application/manifest+json`, and `sw.js` with `service-worker-allowed: /`. Tests: `test/pwa.test.ts`. Checked in Chromium against the demo: no installability errors, the cache holds the 8 shell files and nothing under `/api/`, the app opens offline, and Your settings has no sideways scroll at 1280 light and 390 dark. The Mac/Linux keychain is still a separate item (through `security` and `secret-tool`).

Two ways, with a recommendation (as planned).

**Installable browser app (recommended first).**
- `apps/web/manifest.webmanifest`: name "Admin Console", `start_url` `/`, `display` `standalone`, theme colours from the Fluent theme, icons at 192 and 512 px plus a maskable one (from the existing AC mark; no brand guideline artwork).
- `apps/web/sw.js`: caches only the built shell (`index.html`, the JS and CSS bundles, icons and Help screenshots), by build hash. It **never caches `/api/*`** or any response with `Cache-Control: no-store`. Those go straight to the network, and offline they fail with the normal error. A new build replaces the cache on the next start.
- `index.html` links the manifest and registers the worker. The install button is under Your settings, shown when the browser offers `beforeinstallprompt` (Edge and Chrome). Elsewhere, there's a line on how to install from the browser menu.
- `127.0.0.1` counts as a secure context, so this works for `npm run local` with no certificate. On a hosted site it needs HTTPS, which App Service has already.
- Limits: it's still the browser, so nothing changes about sign-in, keys or files. It doesn't fix the two local-key leftovers. Test: the built shell includes the manifest and worker; the worker's fetch handler passes `/api/` requests through (a unit test on its route function).

**Desktop app with Electron (later, only if wanted).**
- Electron would start the existing Node server inside the app and open it in a window, so the pages don't change.
- `safeStorage` keeps the sign-in key in the Mac keychain, the Linux secret service, or Windows DPAPI. That closes "Keychain storage on Mac and Linux".
- A secret made at each start, passed only to the window, would replace the local key the browser uses to reach the server. That closes "A separate key for each local install".
- Costs: a download of roughly 100 to 150 MB, an Electron update to ship each month for security fixes, code signing for Windows (SmartScreen) and Mac (notarisation), and a second way to run the console to test.
- Recommendation: build the installable browser app now. Close the Mac/Linux keychain leftover without Electron, through the system tools from Node (`security` on Mac, `secret-tool` on Linux), the same way DPAPI is reached through PowerShell in `legacy/src/core/secure.ts`. Choose Electron only if the owner wants a packaged desktop app for other reasons, such as tray icons or starting with the computer.

### Item 9b: hosted Entra sign-in (task 62), and retiring the token fallbacks
What exists: `docs/HOSTED.md` (App Service Authentication, with the console verifying the token itself). Its staging checks haven't been done.

Order of work:
1. **App registration** in the partner's tenant: a web app with the App Service redirect address and ID tokens on. Delegated `openid`, `profile`, `offline_access`, and the client resources the console reads (Dataverse `user_impersonation`, Graph read scopes as in each connector's `tenantPermissions`, `https://api.powerplatform.com/.default`, and `https://service.powerapps.com/.default` while item 8 isn't finished). Group claims as group IDs (security groups only), with the overage claim handled.
2. **Session:** App Service's own cookie. The console reads `X-MS-CLIENT-PRINCIPAL` only after checking the token's issuer, audience, tenant and expiry itself (already the design in HOSTED.md). No second cookie of the console's own.
3. **Groups from tokens:** map Entra groups to console roles in Administration. Groups are read again from the token at **apply** time, not taken from the stored request. That closes "Groups that change between approval and apply" (needs a test: someone removed from the approvers group can't apply).
4. **Client tokens:** on-behalf-of for each client tenant the partner is a guest in, or GDAP where the partner has it. Tokens are kept per person in the token cache, never shared.
5. **Staging checks** from HOSTED.md: staff and guest sign-in, an unassigned person refused, role removal, session expiry, logout, client isolation, a second-person approval, and a restore in isolated staging.
6. **Retire `pwsh` and `az`.** Only after steps 1 to 5 pass in staging, and only for the hosted console. Remove the `pwsh`/`powershell` and `az` token routes in `legacy/src/core/auth.ts` and `legacy/src/core/azureidentity.ts`, with their settings and the guide's mentions. The local console keeps the browser sign-in it already uses (`apps/local/signin.ts`). Test: no code path starts `pwsh` or `az` for a token (a spawn guard in the test setup).

Still open, as before: undoing a handover to a team owner, and tying a ticket to one environment address. Neither is part of items 8 and 9.
