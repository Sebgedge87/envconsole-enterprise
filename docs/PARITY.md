# Original console comparison

Compared 69 original use cases with enterprise module manifests. 48 have no declared owner. A manifest match alone does not prove functional parity.

The original logic and core tests are in `legacy/`. No declared owner means the feature is awaiting Enterprise wiring. See the [hand-off](HANDOFF.md).

See the [function review](design/06-function-review.md) for each decision. An unmapped use case may be merged, covered elsewhere, or deliberately dropped. Keep those decisions visible until reviewed. Additional functions 49–54 and gaps F–H are listed separately in the review.

Do not retire the original console until all gaps are closed and the owner signs off. The use-case inventory and the 54-function design review group features differently.

## Unmapped use cases

| Area | Original feature | ID | Agreed destination | Module or review note |
|---|---|---|---|---|
| Overview | Alerts | `alerts` | Keep · #36 Alerts (with everything expiring) (Shared) | Unmapped |
| Overview | Area overviews | `area` | Drop page · Page descriptions | Unmapped |
| Monitoring | Usage & performance | `usage` | Keep · #15 Usage & performance (with Power Pages and the page-open test) (Dataverse & Power Platform), #26 BC usage & performance (Business Central) | Unmapped |
| Monitoring | Improvements | `improvements` | Merged · #39 Value delivered (Shared) | Unmapped |
| Monitoring | Value delivered | `value` | Keep · #39 Value delivered (Shared) | Unmapped |
| Monitoring | Expiring & broken | `expiring` | Keep · #21 Expiring & broken (connections, trials) (Dataverse & Power Platform), #31 Expiring (Key Vault) (Azure), #34 App registrations and guests (expiring secrets and certificates) (Tenant) | Unmapped |
| Monitoring | Scheduled monitoring | `monitoring` | Drop page · Schedules under Settings | Unmapped |
| Monitoring | Azure | `azure` | Merged · #30 Azure health check (with resource inventory) (Azure) | Unmapped |
| Reviews | Risk & tech debt register | `risks` | Keep · #41 Risk & tech debt register (Shared) | Unmapped |
| Reviews | Build checklist | `checklist` | Folded · #12 Dataverse health check (Dataverse & Power Platform) | Unmapped |
| Reviews | Monthly audits | `monthly` | Keep · #40 Monthly record (behind the reports, not a page) (Shared) | Unmapped |
| Reviews | Service report (client) | `service` | Keep · #38 Client report and technical report (Shared) | Unmapped |
| Reviews | Weekly digest | `digest` | Keep · #42 Weekly digest (with Message Center) (Shared) | Unmapped |
| Reviews | Release wave impact | `releasewave` | Keep · #43 Release wave impact (Shared) | Unmapped |
| Add-on | Message Center | `messagecenter` | Merged · #42 Weekly digest (with Message Center) (Shared) | Unmapped |
| Solutions | Solution checker | `checker` | Folded · #12 Dataverse health check (Dataverse & Power Platform) | Unmapped |
| Solutions | Dependency impact | `dependencies` | Keep · #9 Dependency impact (Dataverse & Power Platform) | Unmapped |
| Solutions | Environment snapshots | `baselines` | Merged · #10 What changed (Dataverse & Power Platform) | Unmapped |
| Solutions | Unmanaged layers | `layers` | Merged · #12 Dataverse health check (Dataverse & Power Platform) | Unmapped |
| Solutions | Configuration discovery | `discovery` | Merged · #11 Support view (Dataverse & Power Platform) | Unmapped |
| Solutions | What changed | `changes` | Keep · #10 What changed (Dataverse & Power Platform) | Unmapped |
| Data & automation | Plugin & integration checks | `plugins` | Folded · #12 Dataverse health check (Dataverse & Power Platform) | Unmapped |
| Data & automation | Power Pages sites | `powerpages` | Folded · #12 Dataverse health check (Dataverse & Power Platform) | Unmapped |
| Data & automation | Connection handover | `handover` | Keep · #3 Connection handover (Dataverse & Power Platform) | Unmapped |
| Data & automation | Data model | `datamodel` | Keep · #4 Data model (Dataverse & Power Platform) | Unmapped |
| Data & automation | Delete & update check | `cascade` | Keep · #5 Delete & update check (Dataverse & Power Platform) | Unmapped |
| Security & users | Security roles | `security` | Keep · #16 Security roles (Dataverse & Power Platform) | Unmapped |
| Security & users | User settings | `usersettings` | Keep · #18 User settings (Dataverse & Power Platform) | Unmapped |
| Security & users | Audit | `audit` | Folded · #12 Dataverse health check (Dataverse & Power Platform) | Unmapped |
| Security & users | Audit explorer | `auditexplorer` | Keep · #19 Audit explorer (Dataverse & Power Platform) | Unmapped |
| Security & users | User activity | `useractivity` | Merged · #33 Licences & activity (Tenant) | Unmapped |
| Tenant | Tenant environments & DLP | `governance` | Keep · #32 Tenant environments & DLP (Tenant) | Unmapped |
| Business Central | Business Central environments & apps | `bc` | Keep · #22 BC environments & apps (Business Central) | Unmapped |
| Business Central | BC health check | `bchealth` | Keep · #23 Business Central health check (Business Central) | Unmapped |
| Business Central | BC users & permissions | `bcusers` | Keep · #24 BC users & permissions (Business Central) | Unmapped |
| Business Central | Compare BC environments | `bccompare` | Keep · #25 Compare BC environments (Business Central) | Unmapped |
| SharePoint | SharePoint sites & storage | `sp` | Keep · #27 Sites & storage (SharePoint) | Unmapped |
| SharePoint | SharePoint access & sharing | `spaccess` | Keep · #28 Access & sharing (SharePoint) | Unmapped |
| SharePoint | SharePoint health check | `sphealth` | Keep · #29 SharePoint health check (SharePoint) | Unmapped |
| Console | Reports | `reports` | Keep · #37 Reports (Shared) | Unmapped |
| Console | Console access | `access` | Elsewhere · Audit log, sign-ins filter still needed | Unmapped |
| Console | CLI | `cli` | Drop page · Local CLI only | Unmapped |
| Console | Settings | `settings` | Elsewhere · Your settings and Admin, schedules and scoring still needed | Unmapped |
| Reviews | Tech debt register (old address) | `register` | Drop page · Retire old address | Unmapped |
| Add-on | Assistant panel | `assistant` | Keep · #46 Assistant panel (Add-on) | Unmapped |
| Add-on | MCP connector (Claude, Copilot Studio) | `mcp` | Keep · #47 MCP connector (Add-on) | Unmapped |
| Add-on | Demo mode | `demo` | Keep · #48 Demo mode (Add-on) | Unmapped |
| Add-on | Page-open test | `pagetest` | Keep · #15 Usage & performance (with Power Pages and the page-open test) (Dataverse & Power Platform) | Unmapped |

## Declared in Enterprise

| Area | Original feature | ID | Agreed destination | Module or review note |
|---|---|---|---|---|
| Overview | Overview | `overview` | Keep · #35 Overview (all clients, then one client) (Shared) | admin · Missing alerts, reachability, changes, release and usage tiles, and failure history charts. |
| Overview | Manage environments | `environments` | Elsewhere · Admin → Clients | admin |
| Monitoring | Run history | `runs` | Keep · #13 Run history (with "for a record") (Dataverse & Power Platform) | runs · Custom periods, daily trends, hourly heatmap, recurring errors and guarded tracing available. Verify history limits on a test tenant. |
| Monitoring | Flow runs for a record | `recordruns` | Keep · #13 Run history (with "for a record") (Dataverse & Power Platform) | runs · Record links, flow steps, jobs and traces available. Verify retained outputs and permissions with a test tenant. |
| Monitoring | Background jobs | `jobs` | Keep · #14 Background jobs (Dataverse & Power Platform) | jobs · Environment counts, Excel and single-job actions available. Verify live state transitions and post-change counts. |
| Monitoring | Health trends | `healthtrend` | Merged · #12 Dataverse health check (Dataverse & Power Platform) | health · Trend tab uses saved runs. Historical imports and real-tenant verification remain. |
| Reviews | Health check | `health` | Keep · #12 Dataverse health check (Dataverse & Power Platform) | health · 51 of 67 checks implemented. Saved reviews support Word and Excel. Complete evidence and remaining checks are outstanding. |
| Solutions | Installed solutions | `solutions` | Merged · #6 Solutions (Dataverse & Power Platform) | solutions · Version and managed status comparison available. Verify metadata visibility with a test tenant. |
| Solutions | Apps & features | `appsfeatures` | Keep · #7 Apps & features (Dataverse & Power Platform) | appsfeatures · Product, app and feature inventories available. Usage and licensing analysis outstanding. |
| Solutions | Environment compare | `envcompare` | Keep · #8 Environment compare (Dataverse & Power Platform) | envcompare · Overview, selected sections and Excel available. Verify impact classifications against a real deployment. |
| Solutions | Solution compare | `compare` | Merged · #8 Environment compare (Dataverse & Power Platform) | envcompare · Component status and definition differences available. Verify large solutions and custom types. |
| Solutions | Deployment readiness | `readiness` | Merged · #8 Environment compare (Dataverse & Power Platform) | envcompare · Target and source checks available. Permitted layer configuration and live verification outstanding. |
| Solutions | Connections & variables | `config` | Keep · #2 Connections & variables (Dataverse & Power Platform) | variables |
| Data & automation | Flows & plugins on/off | `components` | Keep · #1 Flows & plug-ins (Dataverse & Power Platform) | components |
| Data & automation | Data model drift | `drift` | Merged · #8 Environment compare (Dataverse & Power Platform) | envcompare · Prefix and all-publisher comparisons available. Verify large models. |
| Security & users | Role builder | `rolebuilder` | Keep · #17 Role builder (Dataverse & Power Platform) | roles |
| Tenant | Licences & activity (licences to reclaim) | `licences` | Keep · #33 Licences & activity (Tenant) | licences · Counts and planning available. Reclaim and downgrade analysis still outstanding. |
| Tenant | Capacity | `capacity` | Keep · #20 Capacity (Dataverse & Power Platform) | capacity |
| Console | Console activity | `activity` | Elsewhere · Admin → Audit log | admin |
| Console | Approvals | `approvals` | Keep · #44 Approvals (Shared) | admin |
| Console | Help | `help` | Keep · #45 Help (Shared) | admin |
