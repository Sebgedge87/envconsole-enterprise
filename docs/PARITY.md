# Original console comparison

Compared 69 original use cases with enterprise module manifests. 59 have no declared owner. A manifest match alone does not prove functional parity.

Do not retire the original console until all gaps are closed and the owner signs off. The use-case inventory and the 54-function design review group features differently.

## Unmapped use cases

| Area | Original feature | ID | Module or review note |
|---|---|---|---|
| Overview | Alerts | `alerts` | Unmapped  |
| Overview | Area overviews | `area` | Unmapped  |
| Monitoring | Run history | `runs` | Unmapped  |
| Monitoring | Flow runs for a record | `recordruns` | Unmapped  |
| Monitoring | Background jobs | `jobs` | Unmapped  |
| Monitoring | Health trends | `healthtrend` | Unmapped  |
| Monitoring | Usage & performance | `usage` | Unmapped  |
| Monitoring | Improvements | `improvements` | Unmapped  |
| Monitoring | Value delivered | `value` | Unmapped  |
| Monitoring | Expiring & broken | `expiring` | Unmapped  |
| Monitoring | Scheduled monitoring | `monitoring` | Unmapped  |
| Monitoring | Azure | `azure` | Unmapped  |
| Reviews | Risk & tech debt register | `risks` | Unmapped  |
| Reviews | Build checklist | `checklist` | Unmapped  |
| Reviews | Monthly audits | `monthly` | Unmapped  |
| Reviews | Service report (client) | `service` | Unmapped  |
| Reviews | Weekly digest | `digest` | Unmapped  |
| Reviews | Release wave impact | `releasewave` | Unmapped  |
| Add-on | Message Center | `messagecenter` | Unmapped  |
| Solutions | Installed solutions | `solutions` | Unmapped  |
| Solutions | Apps & features | `appsfeatures` | Unmapped  |
| Solutions | Environment compare | `envcompare` | Unmapped  |
| Solutions | Solution compare | `compare` | Unmapped  |
| Solutions | Solution checker | `checker` | Unmapped  |
| Solutions | Dependency impact | `dependencies` | Unmapped  |
| Solutions | Deployment readiness | `readiness` | Unmapped  |
| Solutions | Environment snapshots | `baselines` | Unmapped  |
| Solutions | Unmanaged layers | `layers` | Unmapped  |
| Solutions | Configuration discovery | `discovery` | Unmapped  |
| Solutions | What changed | `changes` | Unmapped  |
| Data & automation | Plugin & integration checks | `plugins` | Unmapped  |
| Data & automation | Power Pages sites | `powerpages` | Unmapped  |
| Data & automation | Connection handover | `handover` | Unmapped  |
| Data & automation | Data model | `datamodel` | Unmapped  |
| Data & automation | Data model drift | `drift` | Unmapped  |
| Data & automation | Delete & update check | `cascade` | Unmapped  |
| Security & users | Security roles | `security` | Unmapped  |
| Security & users | User settings | `usersettings` | Unmapped  |
| Security & users | Audit | `audit` | Unmapped  |
| Security & users | Audit explorer | `auditexplorer` | Unmapped  |
| Security & users | User activity | `useractivity` | Unmapped  |
| Tenant | Tenant environments & DLP | `governance` | Unmapped  |
| Business Central | Business Central environments & apps | `bc` | Unmapped  |
| Business Central | BC health check | `bchealth` | Unmapped  |
| Business Central | BC users & permissions | `bcusers` | Unmapped  |
| Business Central | Compare BC environments | `bccompare` | Unmapped  |
| SharePoint | SharePoint sites & storage | `sp` | Unmapped  |
| SharePoint | SharePoint access & sharing | `spaccess` | Unmapped  |
| SharePoint | SharePoint health check | `sphealth` | Unmapped  |
| Console | Reports | `reports` | Unmapped  |
| Console | Console access | `access` | Unmapped  |
| Console | CLI | `cli` | Unmapped  |
| Console | Help | `help` | Unmapped  |
| Console | Settings | `settings` | Unmapped  |
| Reviews | Tech debt register (old address) | `register` | Unmapped  |
| Add-on | Assistant panel | `assistant` | Unmapped  |
| Add-on | MCP connector (Claude, Copilot Studio) | `mcp` | Unmapped  |
| Add-on | Demo mode | `demo` | Unmapped  |
| Add-on | Page-open test | `pagetest` | Unmapped  |

## Declared in Enterprise

| Area | Original feature | ID | Module or review note |
|---|---|---|---|
| Overview | Overview | `overview` | admin Missing alerts, reachability, changes, release and usage tiles, and failure history charts. |
| Overview | Manage environments | `environments` | admin  |
| Reviews | Health check | `health` | health 24 of 67 checks implemented. Multi-environment runs, full evidence, scores and report exports remain. |
| Solutions | Connections & variables | `config` | variables  |
| Data & automation | Flows & plugins on/off | `components` | components  |
| Security & users | Role builder | `rolebuilder` | roles  |
| Tenant | Licences & activity (licences to reclaim) | `licences` | licences Counts and planning available. Reclaim and downgrade analysis still outstanding. |
| Tenant | Capacity | `capacity` | capacity  |
| Console | Console activity | `activity` | admin  |
| Console | Approvals | `approvals` | admin  |
