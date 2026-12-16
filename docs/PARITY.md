# Original console comparison

Compared 69 original use cases with enterprise module manifests. 5 have no declared owner. A manifest match alone does not prove functional parity.

Original logic and core tests are in `legacy/`. A missing owner means the Enterprise wiring remains to be reviewed. See [HANDOFF](HANDOFF.md).

See the [function review](design/06-function-review.md) for each decision. An unmapped use case may be merged, covered elsewhere, or deliberately dropped. Keep those decisions visible until reviewed. Additional functions 49–54 and gaps F–H are listed separately in the review.

Do not retire the original console until all gaps are closed and the owner signs off. The use-case inventory and the 54-function design review group features differently.

## Unmapped use cases

| Area | Original feature | ID | Agreed destination | Module or review note |
|---|---|---|---|---|
| Overview | Area overviews | `area` | Drop page · Page descriptions | Unmapped |
| Console | CLI | `cli` | Drop page · Local CLI only | Unmapped |
| Console | Settings | `settings` | Elsewhere · Your settings and Admin, schedules and scoring still needed | Unmapped |
| Reviews | Tech debt register (old address) | `register` | Drop page · Retire old address | Unmapped |
| Add-on | Demo mode | `demo` | Keep · #48 Demo mode (Add-on) | Unmapped · Standalone npm run demo with synthetic services across platforms. No production module is registered. |

## Declared in Enterprise

| Area | Original feature | ID | Agreed destination | Module or review note |
|---|---|---|---|---|
| Overview | Overview | `overview` | Keep · #35 Overview (all clients, then one client) (Shared) | admin · Module tiles available. Verify coverage for each workspace. |
| Overview | Alerts | `alerts` | Keep · #36 Alerts (with everything expiring) (Shared) | alerts |
| Overview | Manage environments | `environments` | Elsewhere · Admin → Clients | admin |
| Monitoring | Run history | `runs` | Keep · #13 Run history (with "for a record") (Dataverse & Power Platform) | runs |
| Monitoring | Flow runs for a record | `recordruns` | Keep · #13 Run history (with "for a record") (Dataverse & Power Platform) | investigate |
| Monitoring | Background jobs | `jobs` | Keep · #14 Background jobs (Dataverse & Power Platform) | jobs |
| Monitoring | Health trends | `healthtrend` | Merged · #12 Dataverse health check (Dataverse & Power Platform) | health · Trend tab uses saved runs. Historical imports and real-tenant verification remain. |
| Monitoring | Usage & performance | `usage` | Keep · #15 Usage & performance (with Power Pages and the page-open test) (Dataverse & Power Platform), #26 BC usage & performance (Business Central) | business-central, usage |
| Monitoring | Improvements | `improvements` | Merged · #39 Value delivered (Shared) | health · Recorded days only. Historical imports remain. |
| Monitoring | Value delivered | `value` | Keep · #39 Value delivered (Shared) | health · Health, licence, BC, flow and performance comparisons. Validate estimates with client billing. |
| Monitoring | Expiring & broken | `expiring` | Keep · #21 Expiring & broken (connections, trials) (Dataverse & Power Platform), #31 Expiring (Key Vault) (Azure), #34 App registrations and guests (expiring secrets and certificates) (Tenant) | azure, expiring, registrations |
| Monitoring | Scheduled monitoring | `monitoring` | Drop page · Schedules under Settings | alerts |
| Monitoring | Azure | `azure` | Merged · #30 Azure health check (with resource inventory) (Azure) | azure · Live subscription checks and resource counts. Client Word summary available. Full inventory, history and score remain. |
| Reviews | Health check | `health` | Keep · #12 Dataverse health check (Dataverse & Power Platform) | health · All 67 checks run: 35 rewritten, 32 through the original code (read-only bridge). Multi-environment runs, comparisons, score model editor, Word, Excel and Power BI exports. |
| Reviews | Risk & tech debt register | `risks` | Keep · #41 Risk & tech debt register (Shared) | risks |
| Reviews | Build checklist | `checklist` | Folded · #12 Dataverse health check (Dataverse & Power Platform) | health · Standard build checklist, custom JSON/CSV templates, HTML/CSV exports, scoped manual answers and approval-gated automatic fixes through the change route. |
| Reviews | Monthly audits | `monthly` | Keep · #40 Monthly record (behind the reports, not a page) (Shared) | monthly |
| Reviews | Service report (client) | `service` | Keep · #38 Client report and technical report (Shared) | monthly |
| Reviews | Weekly digest | `digest` | Keep · #42 Weekly digest (with Message Center) (Shared) | supportview · Manual collection and audience exports. Custom feed settings remain. |
| Reviews | Release wave impact | `releasewave` | Keep · #43 Release wave impact (Shared) | supportview · Snapshot matching and combined Excel export. Verify against the live planner. |
| Add-on | Message Center | `messagecenter` | Merged · #42 Weekly digest (with Message Center) (Shared) | supportview |
| Solutions | Installed solutions | `solutions` | Merged · #6 Solutions (Dataverse & Power Platform) | solutions |
| Solutions | Apps & features | `appsfeatures` | Keep · #7 Apps & features (Dataverse & Power Platform) | appsfeatures |
| Solutions | Environment compare | `envcompare` | Keep · #8 Environment compare (Dataverse & Power Platform) | envcompare |
| Solutions | Solution compare | `compare` | Merged · #8 Environment compare (Dataverse & Power Platform) | solutioncompare |
| Solutions | Solution checker | `checker` | Folded · #12 Dataverse health check (Dataverse & Power Platform) | health · Existing jobs grouped by solution, severity counts and rule guidance. Read only. |
| Solutions | Dependency impact | `dependencies` | Keep · #9 Dependency impact (Dataverse & Power Platform) | dependencies |
| Solutions | Deployment readiness | `readiness` | Merged · #8 Environment compare (Dataverse & Power Platform) | readiness |
| Solutions | Environment snapshots | `baselines` | Merged · #10 What changed (Dataverse & Power Platform) | whatchanged |
| Solutions | Unmanaged layers | `layers` | Merged · #12 Dataverse health check (Dataverse & Power Platform) | health · Live unmanaged layers, component solution stack, Excel export and guarded layer removal through the change route and approval runner. |
| Solutions | Configuration discovery | `discovery` | Merged · #11 Support view (Dataverse & Power Platform) | supportview |
| Solutions | What changed | `changes` | Keep · #10 What changed (Dataverse & Power Platform) | whatchanged |
| Solutions | Connections & variables | `config` | Keep · #2 Connections & variables (Dataverse & Power Platform) | variables |
| Data & automation | Flows & plugins on/off | `components` | Keep · #1 Flows & plug-ins (Dataverse & Power Platform) | components |
| Data & automation | Plugin & integration checks | `plugins` | Folded · #12 Dataverse health check (Dataverse & Power Platform) | health · All seven review checks selectable together in the Health check picker. |
| Data & automation | Power Pages sites | `powerpages` | Folded · #12 Dataverse health check (Dataverse & Power Platform) | usage |
| Data & automation | Connection handover | `handover` | Keep · #3 Connection handover (Dataverse & Power Platform) | handover |
| Data & automation | Data model | `datamodel` | Keep · #4 Data model (Dataverse & Power Platform) | datamodel |
| Data & automation | Data model drift | `drift` | Merged · #8 Environment compare (Dataverse & Power Platform) | envcompare |
| Data & automation | Delete & update check | `cascade` | Keep · #5 Delete & update check (Dataverse & Power Platform) | cascade |
| Security & users | Security roles | `security` | Keep · #16 Security roles (Dataverse & Power Platform) | security |
| Security & users | Role builder | `rolebuilder` | Keep · #17 Role builder (Dataverse & Power Platform) | roles |
| Security & users | User settings | `usersettings` | Keep · #18 User settings (Dataverse & Power Platform) | usersettings |
| Security & users | Audit | `audit` | Folded · #12 Dataverse health check (Dataverse & Power Platform) | health · Live environment, table and column settings, plus guarded environment, table and column auditing changes through the change route and approval runner. |
| Security & users | Audit explorer | `auditexplorer` | Keep · #19 Audit explorer (Dataverse & Power Platform) | auditexplorer |
| Security & users | User activity | `useractivity` | Merged · #33 Licences & activity (Tenant) | licences |
| Tenant | Tenant environments & DLP | `governance` | Keep · #32 Tenant environments & DLP (Tenant) | governance · Environment inventory, policy scope, blocked flow references and Excel. Validate optional owner and activity metadata with a test tenant. |
| Tenant | Licences & activity (licences to reclaim) | `licences` | Keep · #33 Licences & activity (Tenant) | licences · Counts, planning, activity and reclaim review available. Validate real audit coverage. |
| Tenant | Capacity | `capacity` | Keep · #20 Capacity (Dataverse & Power Platform) | capacity · Tenant discovery, environment storage, table counts and optional measured-size CSV. Word, Excel and static Power BI exports. Verify against a live tenant. |
| Business Central | Business Central environments & apps | `bc` | Keep · #22 BC environments & apps (Business Central) | business-central · App inventory and update window available. Verify update blockers and support dates. |
| Business Central | BC health check | `bchealth` | Keep · #23 Business Central health check (Business Central) | business-central · Live score, evidence, monthly progress and internal workbook. Client Word summary available. |
| Business Central | BC users & permissions | `bcusers` | Keep · #24 BC users & permissions (Business Central) | business-central · Permissions by company, Entra status and tenant sign-in. Per-user BC usage remains. |
| Business Central | Compare BC environments | `bccompare` | Keep · #25 Compare BC environments (Business Central) | business-central · Differences by area. Confirm deployment blockers separately. |
| SharePoint | SharePoint sites & storage | `sp` | Keep · #27 Sites & storage (SharePoint) | sharepoint · Site and library storage, growth and nested folder navigation. |
| SharePoint | SharePoint access & sharing | `spaccess` | Keep · #28 Access & sharing (SharePoint) | sharepoint · Sampled links, guests and permission reads. Creator attribution and guarded removals outstanding. |
| SharePoint | SharePoint health check | `sphealth` | Keep · #29 SharePoint health check (SharePoint) | sharepoint · Live checks and internal workbook. Daily score history and client Word summary available. |
| Console | Reports | `reports` | Keep · #37 Reports (Shared) | admin · Module catalogue and downloads. Check remaining client-facing packs. |
| Console | Console activity | `activity` | Elsewhere · Admin → Audit log | admin |
| Console | Approvals | `approvals` | Keep · #44 Approvals (Shared) | admin |
| Console | Console access | `access` | Elsewhere · Audit log, connection sign-ins and sign-outs | admin · Delegated events and first hosted token use. Verify live Entra sessions. |
| Console | Help | `help` | Keep · #45 Help (Shared) | admin |
| Add-on | Assistant panel | `assistant` | Keep · #46 Assistant panel (Add-on) | assistant · Local topics, structured queries and a link to record investigation. Model-backed conversation remains. |
| Add-on | MCP connector (Claude, Copilot Studio) | `mcp` | Keep · #47 MCP connector (Add-on) | assistant · All twelve original tools plus client overview. External client interoperability still needs live verification. |
| Add-on | Page-open test | `pagetest` | Keep · #15 Usage & performance (with Power Pages and the page-open test) (Dataverse & Power Platform) | usage · Local Edge only. Automated timings verified with a stand-in browser. Signed-in Microsoft pages still need a Windows trial. |
