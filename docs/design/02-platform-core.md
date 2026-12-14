# Design pack 1: Platform core

Status: **Approved, 13 December 2026**

Judged against: [01-design-direction.md](01-design-direction.md).

The platform core is everything every module relies on: who the organisation and its clients are, who is signed in and what they may do, which modules are switched on, where data is kept, the audit trail, background jobs, the web server, documents, and the shell. Modules add pages, checks and reports on top. The core adds no client-facing features of its own.

## 1. Today

What the current console does for these concerns, and where.

| Concern | Today | Files |
|---|---|---|
| Organisation | One per install. Not modelled: the install *is* the organisation. | (none) |
| Clients | Locally, one folder per client, each with its own tenant, sign-in, environments, logs and saved copies. Hosted: one tenant per site. | `src/core/clients.ts` |
| Environment groups | "Projects" in the config, up to 50, each a list of environment addresses. | `src/core/config.ts` |
| Roles | Three fixed roles (Viewer, Operator, Admin) from Entra app roles. Which role a request needs is worked out from its path with regular expressions and a list of read-only POSTs. | `src/core/consoleroles.ts` (`requiredRole`, `roleFromClaims`) |
| Which environments a person can see | Hosted: checked against the person's own Dataverse access, cached for an hour. | `src/core/sessionaccess.ts` |
| Storage | A `Store` interface with a file store (local) and an Azure Table store (hosted): actions, access, profiles, sessions, records and shared state. | `src/core/store.ts` |
| Secrets | DPAPI-encrypted files locally; Key Vault on hosted. | `src/core/secure.ts`, `src/core/keyvault.ts` |
| Audit | An access log, an action log (every change, with reason) and approvals for managed environments. | `src/core/accesslog.ts`, `src/core/actionLog.ts`, `src/core/approvals.ts` |
| Jobs | A worker loop on hosted; Windows scheduled tasks locally. Run limits per person; a lock per environment while a change runs. | `src/server/runlimit.ts`, `src/core/operationlock.ts` |
| Web server | Routes, CSP, HSTS, errors with a reference ID, hosted sign-in and sessions (12-hour limit). | `src/server/shared.ts`, `src/server/hosted.ts` |
| Documents | Word, Excel and charts, built in the console. A custom logo in light and dark versions. | `src/core/docx.ts`, `src/core/xlsx.ts`, `src/core/reportcharts.ts`, `src/core/branding.ts` |
| Shell | One menu of 59 pages, grouped pages with tabs, Ctrl K, pins, per-person menu hiding. | `public/shell.js`, `public/pagegroups.js` |

**Known problems** (from the estate review, the security review and WORK-STATUS):

1. One organisation per install, so a partner can't run one service for all its clients.
2. Three fixed roles. An account manager can't be limited to their own clients; a client's own staff can't be given read access.
3. Role checks live in one list of path patterns. A new route that misses the list falls back to a default, which is easy to get wrong.
4. Nothing decides which features a client has bought.
5. Records are keyed by environment host only. Nothing stops one organisation's data from being read with another's key, because there is only one organisation.
6. The one-use approval check works per instance; with more than one hosted instance it needs a conditional write.
7. The MCP connector sees every environment's findings, because its token is for the console, not for Dataverse.
8. Hosted and local differ (no saved files, no terminal, no page-open test on hosted), and the pages don't say so consistently.
9. Set-up is done by hand in Settings; there's no guided onboarding.

## 2. Who it's for

| Person | What they do in the core |
|---|---|
| **Organisation admin** (at the partner, for example Formus Pro) | Sets up the organisation: sign-in, users and groups, roles, clients, modules, branding, retention, data region, licences. |
| **Client admin** (at the partner, for one or more clients) | Manages a client's environments, connections and who works on it. |
| **Consultant / support engineer** | Uses the modules for the clients they are assigned. Runs checks, raises findings, makes logged changes where allowed. |
| **Account manager** | Sees their own clients only; reads reports and value figures. |
| **Viewer** | Reads. |
| **Client contact** (at the client) | Signs in with their own work account. Sees only their own client, and only what their role allows: **Client reader** (published reports) or **Client viewer** (reports, findings and dashboards, read-only). Invited by the partner's client admin. |

## 3. Redesign

- **Organisation → clients → environments.** An organisation (the partner) has clients; each client has one or more tenants and environments (Dataverse, Business Central, SharePoint sites, Power Pages sites). Today's "projects" become **environment groups** inside a client.
- **Each module declares what it needs.** A module has a manifest listing its permissions, routes (each with the permission it needs), pages, jobs, settings, reports, MCP tools and the use cases it covers. The core reads the manifests. There's no central list of path patterns.
- **Roles built from permissions.** Built-in roles (Organisation admin, Client admin, Consultant, Account manager, Viewer) are sets of permissions. An organisation can make its own. A role is given to a person or an Entra group, for all clients or for chosen ones.
- **Entitlements by feature, in one place.** Each module is split into features, and each feature belongs to a plan: Essentials, Professional, or an add-on. A plan per organisation says which features it may use; each client has the features switched on for it. One check is used by routes, the menu, jobs, MCP tools and reports, so a feature that's off is hidden and refused everywhere.
- **Priced per client, without blocking testing.** Each client uses one of the plan's client places. Non-production environments inside a client don't count, every organisation has one free **Test** client (demo data or a sandbox tenant), and a new organisation gets a 30-day trial of Professional.
- **People at the client can sign in**, controlled by role (see part 2).
- **One hosted site per partner**, each with its own Azure resources. Organisation keys are kept everywhere anyway, so a shared site stays possible later.
- **Data stays in the UK:** UK South is the main region and UK West the paired region for backups and failover.
- **Every record belongs to an organisation.** Storage keys always start with the organisation, so there is no way to ask for data without one.
- **One audit trail.** The access log, action log and approvals become one append-only audit log, with each entry linked to the one before it, so a changed or deleted entry is detected.
- **Branding is an organisation setting**, as approved in the design direction.
- **The shell builds itself** from the manifests of the modules switched on for the current client.
- **Local mode stays:** one organisation and one person on a PC, with the file store and DPAPI, so "run it on my PC" still works.

Dropped: the path-pattern role list, per-client folders as the way to separate clients, and the separate access and action logs.

## 4. Approach detail

### Data model

| Record | Key | Kept |
|---|---|---|
| Organisation | `org/<orgId>` | Until the organisation is deleted |
| Client | `org/<orgId>/client/<clientId>` | Until deleted, then 30 days |
| Tenant link and environments | `org/<orgId>/client/<clientId>/env/<envId>` | As client |
| Environment group | `org/<orgId>/client/<clientId>/group/<groupId>` | As client |
| Person and group membership | `org/<orgId>/principal/<entraObjectId>` | While the person has access, then 90 days |
| Role | `org/<orgId>/role/<roleId>` | Until deleted |
| Role assignment | `org/<orgId>/assign/<principal>/<roleId>/<scope>` | Until removed |
| Plan and entitlements | `org/<orgId>/plan`, `org/<orgId>/client/<clientId>/modules` | Current, with history in the audit log |
| Branding | `org/<orgId>/branding` | Current, with history in the audit log |
| Audit entry | `org/<orgId>/audit/<yyyymm>/<sequence>` | Per organisation, default 1 year, 90 days to 7 years |
| Module records | `org/<orgId>/client/<clientId>/<module>/<collection>/<id>` | Set by each module's pack |

The `Store` interface keeps its shape (`putRecord`, `getRecord`, `listRecords`, `getState`, `mutateState`). Every method gains a required tenancy context; the Azure Table store uses the organisation as the start of the partition key.

### Module manifest

```ts
interface ModuleManifest {
  id: string;                 // "health-governance"
  version: string;
  name: string;               // "Health & governance"
  dependsOn: string[];        // other modules, by id (through events only)
  permissions: { id: string; name: string; description: string }[]; // "health.run"
  routes: { method: string; path: string; permission: string; changesClientSystem?: boolean }[];
  pages: { route: string; title: string; group?: string; permission: string }[];
  jobs: { id: string; schedule: string; permission: string }[];
  settings?: JsonSchema;
  reports: { id: string; name: string; audience: "internal" | "client" | "both"; formats: string[] }[];
  mcpTools: { name: string; permission: string }[];
  features: { id: string; name: string; plan: "essentials" | "professional" | string /* add-on id */; useCases: string[] }[];
  useCases: string[];         // ids from USE_CASES
}
// Every route, page, job, report and MCP tool also names the feature it belongs to.
```

### Services the core offers

- **Tenancy:** every request and job carries `{ orgId, clientId?, principal, permissions }`.
- **Identity:** Entra sign-in for the partner's staff; client contacts sign in from their own tenant (invited as guests, or by multi-tenant sign-in) and get a role scoped to their client only. Local mode uses the person's own sign-in. Reuses `roleFromClaims` for Entra groups, and the "environments I can reach" filter from `sessionaccess.ts`.
- **Permissions:** `can(context, permission, clientId?)`.
- **Entitlements:** `isOn(orgId, clientId, featureId)`, plus client places used and left.
- **Storage:** the tenant-aware `Store`.
- **Secrets:** one encryption key per organisation in Key Vault (hosted) or DPAPI (local), reusing `secure.ts` and `keyvault.ts`.
- **Audit:** `audit.write({ who, what, client, environment, reason, result })`.
- **Guarded changes to client systems:** one route for every write to a client system. It checks permission and reason, asks for approval where needed, takes the environment lock (`operationlock.ts`), and writes the audit entry. The current approval rules (`approvals.ts`) carry over, with a conditional write so an approval can't be used twice across instances.
- **Jobs:** a scheduler and Azure Storage Queues on hosted, a timer locally. Run limits per person and per organisation (reusing `runlimit.ts`).
- **Web:** routes from manifests, CSP, HSTS and reference-ID errors (reusing `shared.ts` and `hosted.ts`).
- **Documents:** Word, Excel and charts (reusing `docx.ts`, `xlsx.ts`, `reportcharts.ts`), with the organisation's branding.

### Events the core publishes

`organisation.updated`, `client.created`, `client.removed`, `environment.added`, `environment.removed`, `entitlement.changed`, `role.assigned`, `role.removed`, `branding.changed`. Modules listen to these. They never call each other directly.

### Connector reads and changes

None of its own. The core only provides the guarded change route that connectors and modules use.

### Permissions the core defines

`org.manage`, `org.users.manage`, `client.contacts.manage`, `org.roles.manage`, `org.branding.manage`, `org.billing.read`, `org.audit.read`, `org.audit.export`, `client.create`, `client.manage`, `client.read`, `modules.manage`.

### Hosting and regions

- One hosted site per partner: its own App Service, storage, Key Vault and queues.
- Data and backups stay in the UK: UK South holds the live data; geo-redundant storage copies it to UK West, which is also the failover region. The region is set when a site is created and can't be changed afterwards.

### Jobs

- Audit export to Log Analytics, hourly where set.
- Retention clean-up, nightly.
- Refresh of the "environments I can reach" cache, hourly.

## 5. Screens

Drawn as new frames on the shell canvas, light and phone, in the approved style:

- Admin › Organisation: name, data region (shown, not changeable after set-up), sign-in tenant.
- Admin › Clients: list with environments, features and whether the client uses a place (Test client and non-production environments don't); add a client (name, tenant, environments) as a short guided set-up.
- Admin › Users & groups: people and Entra groups, their roles and scope.
- Admin › Roles & permissions: built-in and custom roles; a role shows its permissions grouped by module.
- Admin › Modules (drawn), Admin › Branding (drawn).
- Admin › Audit log: filter by person, client, module and date; export.
- Admin › Data & retention: retention per kind of record; export or delete a client's data.
- Admin › Sign-in & SSO: Entra set-up status and test.
- Admin › Licences & billing: plan, client places used, add-ons, trial days left.
- Admin › Clients › People at the client: invite a client contact, choose Client reader or Client viewer.
- The client contact's view: their client's published reports and, for Client viewer, findings and dashboards. No switcher, no admin.
- Empty states: a new organisation with no clients ("Add your first client"); a client with no modules on; a person with no role.
- Errors: no access (names who can grant it), module off, sign-in failed, service unavailable (with a reference ID).

## 6. Expected outputs

| Output | Format | Audience | Sections |
|---|---|---|---|
| Audit log export | CSV, and a Log Analytics table | Internal, and a client's auditor on request | When, who, client, environment, module, action, reason, result, entry hash |
| Roles and permissions | Excel | Internal (for access reviews) | Roles with their permissions; people and groups with their roles and scope |
| Entitlement summary | Excel | Internal (account and billing) | Clients by module, with dates switched on and off |
| Branded report cover | Word and PDF | Client | Logo, title, client name, "Prepared by", in the chosen colour |

A sample of each is made from demo data before approval of the build.

## 7. Acceptance criteria

1. Organisation A can't read or change organisation B's records through any route, job, MCP tool, export or report.
2. Every route a module adds declares a permission; the server refuses to start if one doesn't.
3. A person without the permission for a route gets 403, and the attempt is in the audit log.
4. A module that's off for a client has no menu entry for that client, its routes return 403 for that client, its jobs don't run for it, and its MCP tools aren't listed.
5. An account manager given two clients sees only those two, in the switcher, in search and in every list.
6. Every change to a client system goes through the guarded change route, with a reason, and has an audit entry. A non-GET request to a client system from anywhere else fails a test.
7. An audit entry can't be changed or removed without the check reporting the break.
8. An approval can be used only once, even with two hosted instances.
9. A brand colour that fails 4.5:1 contrast with white text is refused, with the reason.
10. Branding changes show on the next page load for everyone in the organisation, and on the next report.
11. Local mode starts with one organisation and no sign-up, and keeps working without Azure.
12. The parity report lists, for the core, every use case it takes over, and none is missing.
13. A feature that's off for a client is hidden and refused everywhere, exactly like a module that's off.
14. Non-production environments and the Test client don't use a client place; a trial organisation has Professional for 30 days, then its plan.
15. A client contact sees only their own client, only what their role allows, and never items marked internal (internal notes, internal value figures, admin).
16. Stored data and backups stay in UK South and UK West.

## 8. Moving the data

`pcx migrate` reads a current install and creates one organisation:

- Each local client folder becomes a client; the hosted site's tenant becomes one client.
- Environments, Business Central environments and SharePoint sites come across; projects become environment groups.
- The access log, action log and approvals become audit entries, marked as imported, in a separate chain.
- Kept records (health trend, changes, monthly audits, usage, improvements and so on) are rewritten with the new keys by each module's own migration step.
- The custom logo becomes the organisation's logo; header colour defaults to Navy, Tinted menu.
- Secrets aren't copied: the migration lists which connections need signing in again.
- Nothing is deleted from the old install.

## 9. Risks and open questions

**Decided, 13 December 2026:**

1. **Plans:** priced per client, two plans (Essentials and Professional) plus add-ons. Essentials is a core selection from each module, with all of Monitoring & alerts. Business Central, SharePoint and Assistant & MCP are add-ons. *The split is still to be worked through: see the proposal in part 11.*
2. **Regions:** UK South, with UK West as the paired region.
3. **Client contacts:** yes, controlled by role (Client reader or Client viewer).
4. **Hosting:** one hosted site per partner.
5. **SLA targets:** to be set before phase 8.

**Risks:**

- Tenant isolation is the most serious risk; it's covered by acceptance criteria 1 and 5, and by tests that run every route as the wrong organisation.
- Fluent UI React means moving the web pages to React. That is planned page by page per module, not in the core, but the shell is built in React from the start.
- Moving to queues adds Azure set-up; the local timer stays so local mode doesn't depend on it.

## 10. Size estimate

Phase 1, the walking skeleton, about 6 to 8 weeks:

| Piece | Estimate |
|---|---|
| Repo, workspaces, CI, import-boundary lint | 3 days |
| Kernel: manifests, registry, events | 4 days |
| Tenancy and tenant-aware store (file and Azure Table) | 5 days |
| Identity, roles, permissions, assignments, client-contact sign-in | 6 days |
| Feature-level entitlements, plans, client places and trial | 4 days |
| Audit with hash chain, export | 3 days |
| Guarded change route and approvals | 3 days |
| Jobs: scheduler, queues, local timer | 3 days |
| Web server and the React shell (header, switcher, menu, admin pages) | 8 days |
| Branding and documents | 3 days |
| Local mode | 2 days |
| Migration (core part) | 3 days |
| Tests: isolation, entitlements, read-only, contract | 4 days |

## 11. Proposed plan split (to work through)

Status: **Proposal, to agree.** Each line is a feature with its own entitlement. Essentials is the core of every module; Professional adds the rest.

| Module | Essentials | Professional |
|---|---|---|
| Monitoring & alerts | All of it: expiring secrets and certificates, failed flows and jobs, Azure alerts, Teams posts, scheduled monitoring | (nothing extra) |
| Health & governance | Health check, findings, health score and trend | Risk register, Solution Checker, security and access reviews, Power Pages checks, checklists |
| Change & release | Daily changes, release wave impact | Monthly audit, environment compare, data model drift, baselines, deployment readiness |
| Usage & value | Sign-ins per month, licence summary | Licences to reclaim, page performance, improvements, Value delivered |
| Reports & documents | Health report, monthly client summary | Service report, client branding on reports, scheduled delivery, client digest |

**Add-ons**, bought per client on top of either plan:

| Add-on | What it adds |
|---|---|
| Business Central | BC environments, health checks, job queue and update monitoring, BC page performance and sign-ins, BC sections in the monthly audit and reports |
| SharePoint | SharePoint sites, storage, sharing links and guests, permissions checks, site usage, SharePoint sections in reports |
| Assistant & MCP | The assistant panel and the MCP connector for Claude and Copilot Studio |

Without the Business Central or SharePoint add-on, a client is Dataverse and Power Platform only. Azure checks are not an add-on: they're in both plans whenever the client has Azure resources connected, as their own health check section and score (decided in design pack 3, 14 December 2026). Each add-on has an Essentials version and a Professional version, and follows the client's plan: with Essentials it adds the Essentials features for BC or SharePoint, with Professional it adds the Professional ones.

## 12. Initial phase: core functions

Some existing functions are core to every client and come across in the initial phase with only minor changes, alongside the platform core. All are in Essentials.

| Function | Today | What changes |
|---|---|---|
| Capacity | `src/core/capacity.ts`, Capacity page | Tenant-aware reads and storage; new page in the shell |
| Licences | `src/core/licences.ts`, Licences page | Same; licence summary in Essentials, licences to reclaim stays Professional |
| Role builder | `src/core/rolebuilder.ts`, Role builder page | Adding privileges to a role becomes a guarded change (reason, permission, audit) |
| Environment variables | `src/core/configdata.ts` | Secret values are never shown or stored; changes go through the guarded route |
| Components (flows, workflows, business rules, plug-in steps) | `src/core/components.ts`, Flows & plugins page | Turning a component on or off becomes a guarded change |
| Health check | `src/core/health*.ts` (about 3,300 lines) | Core, in the initial phase, but **reviewed first in its own design pack**: checks, scoring and the report |

These functions need the Dataverse connector, so the connectors pack comes next and covers it first.

**Order of packs from here:** 2. Connectors and core functions · 3. Health check review · then Monitoring & alerts, Change & release, Usage & value, Reports & documents, Assistant & MCP.

**Amended 14 December 2026 (function review, `06-function-review.md`): modules by platform.** Each platform has its own functions: Dataverse & Power Platform, Business Central, SharePoint and Azure, plus a small Tenant (Microsoft 365 / Entra) group for tenant environments and DLP, licences, app registration secrets and guests. Functions that read across platforms (Overview, Alerts, Reports and the client service report, Value delivered, the weekly digest, Approvals) are shared: they read every platform the client has, and each item shows its platform, with a platform filter. The menu is grouped the same way. Packs after pack 3 are written per platform rather than per job; the plan split in part 11 is redrawn per platform when it's worked through. The functions already built (capacity, licences, roles, variables, components) move under Dataverse & Power Platform or Tenant, with no change in behaviour.

**Phase 1 estimate**, updated: platform core about 7–9 weeks, plus about 2 weeks for the Dataverse connector and the core functions. The health check is sized in its own pack.
