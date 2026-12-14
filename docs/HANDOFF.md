# Hand-off: where the build is and what comes next

Updated 14 December 2026. Branch `claude/phase1-skeleton` (main moved to de44aaf at the owner’s request).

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

- **Carry-over step 3:** Licences planning and environment comparison, managed role confirmation, automatic role changes and undo on approval, Capacity Excel export. Original console access was unavailable during the port. Verify licence grouping against its source when available.

- **Console usability:** successful local sign-in closes its tab where allowed. Environment lists support search and collapse. Personal palettes, organisation tint and alternating table rows work in both themes.

- **Pack 3, first Dataverse check:** `modules/dataverse/health` reads active dialogs and cases with Responsible Contact as two parts of the deprecated products check. The page supports on-demand runs, Stop between reads, saved history and comparisons. `platform/health/score.ts` implements weighted areas, coverage and the security cap. Each run saves the default model. Coverage uses the planned 67 checks on Professional or 58 on Essentials. No overall score is available yet.

- **Action dialogs:** variable editing now opens from Actions, scoped to editable environments and the selected client. Changes, approval decisions and administration use dialogs.

Tests: 138 pass.

## Next steps, in order
Each step: plan it, agree anything new with the owner, build it, add tests, update `docs/USER-GUIDE.md` and this file, then commit.

1. **Overview** (function #37, agreed in `06-function-review.md`).
   - **First screen:** all my clients, with what needs me today: red findings, new failures, alerts and approvals waiting. Then one client's overview. Every tile links to the page behind it.
   - **Tile arranging** (carry-over 1.10) comes with it: move and resize, kept per person.
   - **ECharts first:** move ECharts in the same step (see Libraries below).
   - **Data:** it reads only what is already stored or read by existing modules. Until the health check has more checks, its tiles say "Not checked yet".
2. **Pack 3, a health check per platform** (`04-health-check-review.md`).
   - Obtain the original console’s `src/core/health*.ts`, tests and fixtures. Verify the retired-feature queries and area against that source before mapping c0–c68 to stable IDs. Do not infer legacy positions from the design table.
   - Continue porting the other checks, including other deprecated products. The first run currently runs within a request, with progress and cancellation held in the server process. Add the shared queue, events, organisation model editor, full trends and reports as described in pack 3.
   - Run it as a job, keep findings records, and give each platform its own score.
   - Gap G (Advisor and Managed Environments recommendations) is one of its areas.
   - Areas folded into the health check can still be opened and run on their own at any time.
3. **Hosted sign-in with Entra** (pack 1).
4. **The remaining functions from the list of 54**, platform by platform. That includes gaps A–F (functions 49–54). Plan each one with the owner first.

## Libraries (decided 14 Dec 2026)
The rule: move a library from the current console only if it is worth it, and use a better option where there is one. Each library goes in only with the page or report that first needs it, pinned to an exact version.

| In the current console | Decision | Why |
|---|---|---|
| ECharts 6.1.0 (charts) | **Move.** Add `apps/web/src/charts.tsx`, loading only the chart types used (`echarts/core`). `LineChart` in `kit.tsx` becomes a wrapper round it. | It is already agreed in the design direction. It gives tooltips, zoom, dark mode and readings, and it can make SVG for reports. |
| Tabulator 6.3.1 (tables) | **Don't move.** Keep `DataTable`. When a table needs column resizing, moving or saved views, build them with **TanStack Table** (headless, React) under `DataTable`. | Tabulator draws its own HTML outside React and Fluent. TanStack fits the stack and keeps the Fluent look. |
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
