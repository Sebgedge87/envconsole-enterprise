# Function review: the current console, function by function

Started 14 December 2026. The user is going through the current console's 69 functions (from `src/core/usecases.ts` in the current console), area by area. For each function the questions are:
- Is it done elsewhere?
- Is it needed?
- Does it need more detail before it's built?

Nothing is built for a function until its line here is decided.

Decisions: **Keep** (its own page), **Merge into X** (its job moves into another function), **Fold into the health check** (it becomes checks in pack 3), **Drop**.

## Area 1: Data & automation, plus Connections & variables (decided 14 Dec 2026)

| # | Function | Decision | Notes for the spec |
|---|---|---|---|
| 1 | Flows & plug-ins on/off | **Keep** | The one place that changes them. Environment snapshots and Environment compare stay read-only and link here. Spec: how turning a whole environment off, and Turn back on, fit approvals; batch limits. |
| 2 | Connections & variables | **Keep** | Add the connection reference's owner ("owned by a person", "owner's account turned off"), so it's all in one place, not only in the health check. |
| 3 | Plug-in & integration checks | **Fold into the health check** | List which checks exist only here, so none are lost in pack 3. |
| 4 | Connection handover | **Keep** | A change page next to Connections & variables. Needs a full spec: bulk change in production, approval per flow, what's checked first. |
| 5 | Power Pages sites | **Fold into the health check** | Its security checks are already a health check area. The "changes to a site" view goes with What changed. |
| 6 | Data model | **Keep** (low priority) | No relationship picture in the console. Later: hand the relationships off as a draw.io file. |
| 7 | Data model drift | **Merge into Environment compare** | Environment compare already has a data model section. |
| 8 | Delete & update check | **Keep** | Read only. The health check's "cascade delete into very large tables" stays as a check too. |

## Area 2: Solutions (decided 14 Dec 2026)

| # | Function | Decision | Notes for the spec |
|---|---|---|---|
| 9 | Installed solutions | **Merge** into a single Solutions page (the all-environments view) | Environment compare, discovery inventory and the health check list also show solutions. |
| 10 | Apps & features | **Keep** | The sales and upsell view. Define what counts as unused capability. |
| 11 | Environment compare | **Keep**, the one compare page | Takes in Data model drift (#7), Solution compare (#12) and Deployment readiness (#15). |
| 12 | Solution compare | **Merge into Environment compare** | Opened by clicking a solution. |
| 13 | Solution checker | **Fold into the health check** as its own area, read only | Reads existing results. Starting a run would be a change. |
| 14 | Dependency impact | **Keep** | |
| 15 | Deployment readiness | **Merge into Environment compare** as the release view | Needs a ready / not ready verdict, and what it's made of. |
| 16 | Environment snapshots | **Merge into What changed** | Daily snapshots, plus "keep as a baseline" and compare with it. |
| 17 | Unmanaged layers | **Keep as a drill-down** from the health check finding | Not a menu page. |
| 18 | Configuration discovery | **Merge**, but **keep a support view** (user) | Inventory goes to Solutions, changes to What changed, failures to Run history; the approved list becomes a governance setting. The support view is one screen for an incident: what changed recently and who changed it, what keeps failing, and what isn't on the approved list. |
| 19 | What changed | **Keep**, the one "what changed" page | Daily, baselines, discovery and Power Pages changes all land here. |

## Second question for every function: does it make sense, and does it give the right information? (user, 14 Dec 2026)
Each function is also checked for what it shows, whether that is the right information for the people who use it, and what's missing or is noise. Areas 1 and 2 are checked below; later areas are checked as they're reviewed.

### Information check, areas 1 and 2: agreed changes (14 Dec 2026)
Each line becomes part of that function's spec.

| # | Function | What it must also show |
|---|---|---|
| 1 | Flows & plug-ins | The owner, and whether the owner's account is turned off. Who last changed it, and when. Failures in the last 7 days, linked to Run history. |
| 2 | Connections & variables | The owner. Which flows use each connection reference or variable. |
| 3 | Plug-in & integration checks | All 7 checks carried into the health check by name: plug-in errors, slow synchronous plug-ins, steps with no filtering attributes, plug-ins on Retrieve, secrets in step settings, secrets in variables, custom APIs anyone can call. |
| 4 | Connection handover | Start from the person leaving, and show everything they own: connections, flows outside solutions, shared apps. Show whether their account is already turned off. |
| 6 | Data model | An Excel data dictionary: columns, type, required, maximum length. The draw.io hand-off comes later. |
| 9 | Solutions | Last updated, and managed or unmanaged, per environment. |
| 10 | Apps & features | Whether each is used (sign-ins), and whether licences cover it. |
| 11 | Environment compare | Differences that would break a deployment marked apart from cosmetic ones. Excel export. |
| 13 | Solution checker | A fix link for each rule. Results grouped by solution. |
| 15 | Deployment readiness | A ready / not ready verdict. |
| 17 | Unmanaged layers | Who changed it directly, and what changed (before and after). |
| 18, 19 | Support view, What changed | One incident timeline that links a change to the failures that started after it. |
| 5, 8, 14 | Power Pages, Delete & update check, Dependency impact | No change. |

## Area 3: Reviews (decided 14 Dec 2026)

| # | Function | Decision | Notes for the spec |
|---|---|---|---|
| 20 | Health check | **Keep, separate per platform** (user, 14 Dec 2026) | Dataverse / Power Platform, Business Central, SharePoint and Azure each have their own health check, score and report, because they are distinct platforms (pack 3 amended). Missing today: effort to fix each finding (for quoting); whether each finding is new, still open or fixed since the last run; client wording kept apart from internal notes. |
| 21 | Risk & tech debt register | **Keep**, linked to health check findings | Add an owner, a due date and a status (open, in hand, closed). Show the FAIR inputs, labelled as estimates and editable. |
| 22 | Build checklist | the practice's **own rule set inside the health check** | Fixes go through the change route (reason, approval). |
| 23 | Monthly audits | **Keep as the monthly record** behind the reports | Add the change from last month on each figure, and what we did for the client this month. |
| 24 | Service report (client) | **one client report and one technical report** | Drops the separate client summary and customer success messages. Add "What we did this month" and "What we recommend". |
| 25 | Weekly digest | **Keep**; Message Center merges into it | Show which of your clients each item affects. |
| 26 | Release wave impact | **Keep** | Add a rough effort to test each feature that turns on by itself. |

## Area 4: Monitoring (decided 14 Dec 2026)

| # | Function | Decision | Notes for the spec, with the information check |
|---|---|---|---|
| 27 | Run history | **Keep** | The "what keeps failing" page the support view uses. Group failures by error (the same error across many runs is one problem); first and last seen; the flow's owner; whether it's still failing. |
| 28 | Flow runs for a record | **Keep, as a tab of Run history** ("for a record") | Plug-in trace logs and system jobs on the page, not only in the assistant. A pasted record link works. |
| 29 | Background jobs | **Keep** | Clearing jobs is a change: reason, approval rule, log entry, through the change route. Counts before and after. |
| 30 | Health trends | **Merge into each platform's health check**, as its Trend tab | Pack 3 already has the Trend screen per platform. |
| 31 | Usage & performance | **Keep**, one source picker as in the original | Say plainly what's missing for each source (for example Application Insights not connected). |
| 32 | Improvements | **Merge into Value delivered (#33)** | The internal view shows the working and inputs; the client report hides them. |
| 33 | Value delivered | **Keep**, the one value page, and a section of the client report (#24) | Every figure shows its inputs and is labelled "estimate". Includes the work we did, from the monthly record (#23). |
| 34 | Expiring & broken | **Keep** | The list with dates and reminders; the health checks only rate expiry. Add the owner of each item and which flows or integrations stop if it expires. |
| 35 | Scheduled monitoring | **Drop as a page** | Becomes a Schedules section in Settings: what runs when, last run, next run. The phase 1 job scheduler runs them. |
| 36 | Azure | **Merge** | The resource list becomes the Azure health check's inventory; Key Vault expiry goes to Expiring & broken; firing alerts go to Alerts. |

## Area 5: Overview (decided 14 Dec 2026)

| # | Function | Decision | Notes for the spec, with the information check |
|---|---|---|---|
| 37 | Overview | **Keep, at two levels** (new design choice, agreed) | First screen: all my clients, showing which need me today (red findings, new failures, alerts, approvals waiting). Then one client's overview. Every tile links to the page behind it. Arranging tiles carries over. |
| 38 | Alerts | **Keep**; the page carries over now, full detail in pack 4 | Add who has acknowledged an alert, rules per client, and where it posts (Teams or email) per client. |
| 39 | Manage environments | **Done elsewhere** | Admin › Clients (environments, production switch, rename) and Sign in with Microsoft. |
| 40 | Area overviews | **Drop as pages** | Each page's one-line description goes into Ctrl+K and the menu tooltips. |

## Area 6: Security & users (decided 14 Dec 2026)

| # | Function | Decision | Notes for the spec, with the information check |
|---|---|---|---|
| 41 | Security roles | **Keep** | Who has System Administrator and since when; people whose account is turned off but still hold roles; roles given straight to users rather than through teams. Role differences link to Environment compare. |
| 42 | Role builder | **Keep, as built** | Add a "what will change" preview (privileges added or removed, per role) before approval. Break-glass in carry-over step 3. |
| 43 | User settings | **Keep**, as a batch through the change route | Show users' current settings first. Reason, item limits, approval in production. |
| 44 | Audit | **Fold into the Dataverse health check, and open any time** (user) | The auditing view can be opened whenever it's needed, reading live, without running a full health check (it runs just the auditing checks). Turning auditing on stays a change, from the finding. |
| 45 | Audit explorer | **Keep** | Search by record (paste a link); before and after values side by side. Feeds the support view's "who changed it". |
| 46 | User activity | **Merge with Licences (#48)** into one Licences & activity page | As the original's page group already does. |

## Rule for every function folded into a health check (agreed 14 Dec 2026)
Each health check area can be opened and run on its own at any time, reading live, without a full run. The full run stays for the report. This applies to #3 Plug-in & integration checks, #5 Power Pages, #13 Solution checker and #44 Audit, and to any later function folded in. Pack 3's run engine already works area by area.

## Area 7: Tenant (decided 14 Dec 2026)

| # | Function | Decision | Notes for the spec, with the information check |
|---|---|---|---|
| 47 | Tenant environments & DLP | **Keep** | Environments the console isn't watching (shadow or trial), with "add this environment"; each environment's owner and when it was last used; connectors a DLP policy blocks against those flows actually use. |
| 48 | Licences | **Keep, as Licences & activity** (already ported) | User activity (#46) merged in: licences against real use by month. Licence costs stay in the browser (answer B). |
| 49 | Capacity | **Keep** (already ported) | Optional price per GB, so the storage that could be cleaned up shows in money; a "runs out in about N months" estimate at the current growth. Both labelled as estimates. |

## Rule: each platform has its own functions (user, 14 Dec 2026)
"All applications should be separate functions": Dataverse and Power Platform as one, Business Central, SharePoint and Azure each have their own functions. Where two platforms have the same kind of function (a health check, a compare, users and permissions), each platform still gets its own. Agreed the same day:
- **Shared functions:** Overview, Alerts, the client service report, Value delivered, the weekly digest and Approvals read every platform the client has; each item shows its platform, with a platform filter.
- **Tenant (Microsoft 365 / Entra) group:** Tenant environments & DLP, Licences & activity, app registration secrets and certificates, guest users.
- **Modules and menu by platform** (pack 1 amended, part 12). The built functions move under Dataverse & Power Platform or Tenant, with no change in behaviour (about half a day).
- **Earlier decisions changed:** #31 Usage & performance becomes two pages (Dataverse & Power Platform, with Power Pages; Business Central under BC). #34 Expiring & broken splits by platform (connections and trials under Dataverse & Power Platform, Key Vault under Azure, app registration secrets under Tenant), with a shared "everything expiring" view in Alerts. #52 BC keeps its own unused-users view; Licences & activity covers Microsoft 365 and Dataverse licences.

## Area 8: Business Central (decided 14 Dec 2026)

| # | Function | Decision | Notes for the spec, with the information check |
|---|---|---|---|
| 50 | BC environments & apps | **Keep**, as the BC overview | Update window set or not and when the update lands; apps that block the next update or are out of support; who published each app. |
| 51 | BC health check | **Keep**, the Business Central health check | As #20: effort to fix; new, still open or fixed; client wording apart from internal notes. |
| 52 | BC users & permissions | **Keep** | Last sign-in per user (unused users cost licences); users whose Entra account is turned off; permission sets per company side by side. |
| 53 | Compare BC environments | **Keep, as a Business Central function** (user: platforms stay separate) | Not merged into Environment compare. Differences that would break a move to production marked apart from cosmetic ones, as for #11. |

## Area 9: SharePoint (decided 14 Dec 2026)

| # | Function | Decision | Notes for the spec, with the information check |
|---|---|---|---|
| 54 | Sites & storage | **Keep**, as the SharePoint overview | Growth per month and when storage runs out; sites nobody has opened in 6 months; each site's owner. |
| 55 | Access & sharing | **Keep** | Who created each link and when it expires; guests with no sign-in for 90 days; sharing settings per site against the tenant's. Removing a link or guest goes through the change route. |
| 56 | SharePoint health check | **Keep**, the SharePoint health check | As #20: effort to fix; new, still open or fixed; client wording apart from internal notes. |

## Area 10: Console (decided 14 Dec 2026)

| # | Function | Decision | Notes for the spec, with the information check |
|---|---|---|---|
| 57 | Reports | **Keep**, shared | Grouped by platform plus the shared reports; scheduled delivery (plan split). |
| 58 | Console activity | **Done elsewhere**: Admin › Audit log | A client-facing "what we changed" goes into the client report. |
| 59 | Approvals | **Keep** | Apply on approval, approver's note, cancel and waiting count (carry-over step 3). |
| 60 | Console access | **Done elsewhere**: the audit log | A saved "sign-ins only" filter. |
| 61 | CLI page | **Drop as a page** | `pcx` stays for local mode and automation; commands never run from the hosted site's browser. |
| 62 | Help | **Keep** | The user guide written page by page (answer F); each page links to its section. |
| 63 | Settings | **Done elsewhere**: Your settings and Admin | Schedules (#35) and Admin › Health score (pack 3) go here. |
| 64 | Old register address | **Drop** | No old links in a new product. |

## Area 11: Add-ons (decided 14 Dec 2026)

| # | Function | Decision | Notes for the spec, with the information check |
|---|---|---|---|
| 65 | Assistant panel | **Keep**, the paid add-on | Answers only from the platforms and clients the person can see. |
| 66 | Message Center | **Merged into the weekly digest** (#25) | |
| 67 | MCP connector | **Keep**, with the assistant add-on | Same permission and client limits as the console. |
| 68 | Demo mode | **Keep** | Demo data covers every platform, built alongside each platform's functions. |
| 69 | Page-open test | **Keep, local mode only** | Under Dataverse & Power Platform usage. |

## Summary (review complete, 14 Dec 2026)

| Outcome | Count | Functions |
|---|---|---|
| Keep (some reshaped) | 44 | 1, 2, 4, 6, 8, 10, 11, 14, 19, 20, 21, 23, 24, 25, 26, 27, 28, 29, 31, 33, 34, 37, 38, 41, 42, 43, 45, 47, 48, 49, 50, 51, 52, 53, 54, 55, 56, 57, 59, 62, 65, 67, 68, 69 |
| Merged into another function | 12 | 7, 9, 12, 15, 16, 17, 18, 30, 32, 36, 46, 66 |
| Folded into a health check (open any time) | 5 | 3, 5, 13, 22, 44 |
| Done elsewhere already | 4 | 39, 58, 60, 63 |
| Dropped as a page | 4 | 35, 40, 61, 64 |

Rules agreed along the way: carry over what works; every function also gets the information check; each platform (Dataverse & Power Platform, Business Central, SharePoint, Azure) has its own functions, with a Tenant group and shared cross-platform pages; folded health check areas can be opened any time; changes to client systems go through the change route.

## Resulting function list: 48 functions (14 Dec 2026)
The original numbers (1–69) stay as the review's reference. After merges, drops and the split by platform, the enterprise console has these 48 functions. Platform admin pages (Clients, Roles & permissions, Users & groups, Modules, Branding, Audit log, Licences & billing, Your settings, Schedules) are not counted.

| New # | Function | Platform | From original # |
|---|---|---|---|
| 1 | Flows & plug-ins | Dataverse & Power Platform | 1 |
| 2 | Connections & variables | Dataverse & Power Platform | 2 |
| 3 | Connection handover | Dataverse & Power Platform | 4 |
| 4 | Data model | Dataverse & Power Platform | 6 |
| 5 | Delete & update check | Dataverse & Power Platform | 8 |
| 6 | Solutions | Dataverse & Power Platform | 9 |
| 7 | Apps & features | Dataverse & Power Platform | 10 |
| 8 | Environment compare | Dataverse & Power Platform | 11, 7, 12, 15 |
| 9 | Dependency impact | Dataverse & Power Platform | 14 |
| 10 | What changed | Dataverse & Power Platform | 19, 16 |
| 11 | Support view | Dataverse & Power Platform | 18 |
| 12 | Dataverse health check | Dataverse & Power Platform | 20, 3, 5, 13, 17, 22, 30, 44 |
| 13 | Run history (with "for a record") | Dataverse & Power Platform | 27, 28 |
| 14 | Background jobs | Dataverse & Power Platform | 29 |
| 15 | Usage & performance (with Power Pages and the page-open test) | Dataverse & Power Platform | 31, 69 |
| 16 | Security roles | Dataverse & Power Platform | 41 |
| 17 | Role builder | Dataverse & Power Platform | 42 |
| 18 | User settings | Dataverse & Power Platform | 43 |
| 19 | Audit explorer | Dataverse & Power Platform | 45 |
| 20 | Capacity | Dataverse & Power Platform | 49 |
| 21 | Expiring & broken (connections, trials) | Dataverse & Power Platform | 34 |
| 22 | BC environments & apps | Business Central | 50 |
| 23 | Business Central health check | Business Central | 51 |
| 24 | BC users & permissions | Business Central | 52 |
| 25 | Compare BC environments | Business Central | 53 |
| 26 | BC usage & performance | Business Central | 31 |
| 27 | Sites & storage | SharePoint | 54 |
| 28 | Access & sharing | SharePoint | 55 |
| 29 | SharePoint health check | SharePoint | 56 |
| 30 | Azure health check (with resource inventory) | Azure | 36 |
| 31 | Expiring (Key Vault) | Azure | 34 |
| 32 | Tenant environments & DLP | Tenant | 47 |
| 33 | Licences & activity | Tenant | 48, 46 |
| 34 | App registrations and guests (expiring secrets and certificates) | Tenant | 34 |
| 35 | Overview (all clients, then one client) | Shared | 37 |
| 36 | Alerts (with everything expiring) | Shared | 38 |
| 37 | Reports | Shared | 57 |
| 38 | Client report and technical report | Shared | 24 |
| 39 | Value delivered | Shared | 33, 32 |
| 40 | Monthly record (behind the reports, not a page) | Shared | 23 |
| 41 | Risk & tech debt register | Shared | 21 |
| 42 | Weekly digest (with Message Center) | Shared | 25, 66 |
| 43 | Release wave impact | Shared | 26 |
| 44 | Approvals | Shared | 59 |
| 45 | Help | Shared | 62 |
| 46 | Assistant panel | Add-on | 65 |
| 47 | MCP connector | Add-on | 67 |
| 48 | Demo mode | Add-on | 68 |

By platform: Dataverse & Power Platform 21, Business Central 5, SharePoint 3, Azure 2, Tenant 3, shared 11, add-ons 3.

## Gaps found after the review (agreed 14 Dec 2026)
After the review, the user asked whether anything was missing. These gaps were proposed and agreed ("all make sense"). Each new function is designed in its platform's pack before it is built.

| Gap | What it becomes | Platform |
|---|---|---|
| A. Microsoft service health | New function 49, also shown in the Support view (11) | Tenant |
| B. What the console can read for this client: missing permissions per platform, and the checks that can't run because of them | New function 50, under Admin › Clients; the start of client onboarding | Shared |
| C. Azure integrations run history: Logic Apps runs, Function failures, Service Bus dead letters | New function 51 | Azure |
| D. BC job queue monitoring, with alerts | New function 52 | Business Central |
| E. What changed for Business Central (extensions, updates) and SharePoint (permissions, sharing) | New functions 53 and 54 | Business Central, SharePoint |
| F. Environment backups and restore points | Part of Environment compare (8) and the Support view (11); not a new function | Dataverse & Power Platform |
| G. Power Platform Advisor and Managed Environments recommendations | An area of the Dataverse health check (12) | Dataverse & Power Platform |
| H. Synapse Link and data export status | Later | Dataverse & Power Platform |

| New # | Function | Platform | From |
|---|---|---|---|
| 49 | Microsoft service health | Tenant | Gap A |
| 50 | What the console can read | Shared | Gap B |
| 51 | Azure integrations run history | Azure | Gap C |
| 52 | BC job queue | Business Central | Gap D |
| 53 | What changed in Business Central | Business Central | Gap E |
| 54 | What changed in SharePoint | SharePoint | Gap E |

With the gaps: 54 functions. By platform: Dataverse & Power Platform 21, Business Central 7, SharePoint 4, Azure 3, Tenant 4, shared 12, add-ons 3.
