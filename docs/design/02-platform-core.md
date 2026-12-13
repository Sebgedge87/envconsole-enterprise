# Design pack 1: Platform core

Status: **Draft, awaiting approval**

Judged against: [01-design-direction.md](01-design-direction.md). No code moves until this pack is approved.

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
| **Client contact** (at the client, optional, see question 3) | Reads their own client's reports and findings. |

## 3. Redesign

- **Organisation → clients → environments.** An organisation (the partner) has clients; each client has one or more tenants and environments (Dataverse, Business Central, SharePoint sites, Power Pages sites). Today's "projects" become **environment groups** inside a client.
- **Each module declares what it needs.** A module has a manifest listing its permissions, routes (each with the permission it needs), pages, jobs, settings, reports, MCP tools and the use cases it covers. The core reads the manifests. There's no central list of path patterns.
- **Roles built from permissions.** Built-in roles (Organisation admin, Client admin, Consultant, Account manager, Viewer) are sets of permissions. An organisation can make its own. A role is given to a person or an Entra group, for all clients or for chosen ones.
- **Entitlements in one place.** A plan per organisation says which modules it may use; each client has the modules switched on for it. One check is used by routes, the menu, jobs, MCP tools and reports, so a module that's off is off everywhere.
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
  useCases: string[];         // ids from USE_CASES
}
```

### Services the core offers

- **Tenancy:** every request and job carries `{ orgId, clientId?, principal, permissions }`.
- **Identity:** Entra multi-tenant sign-in (the partner's tenant); local mode uses the person's own sign-in. Reuses `roleFromClaims` for Entra groups, and the "environments I can reach" filter from `sessionaccess.ts`.
- **Permissions:** `can(context, permission, clientId?)`.
- **Entitlements:** `isOn(orgId, clientId, moduleId)`.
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

`org.manage`, `org.users.manage`, `org.roles.manage`, `org.branding.manage`, `org.billing.read`, `org.audit.read`, `org.audit.export`, `client.create`, `client.manage`, `client.read`, `modules.manage`.

### Jobs

- Audit export to Log Analytics, hourly where set.
- Retention clean-up, nightly.
- Refresh of the "environments I can reach" cache, hourly.

## 5. Screens

Drawn as new frames on the shell canvas, light and phone, in the approved style:

- Admin › Organisation: name, data region (shown, not changeable after set-up), sign-in tenant.
- Admin › Clients: list with environments and modules; add a client (name, tenant, environments) as a short guided set-up.
- Admin › Users & groups: people and Entra groups, their roles and scope.
- Admin › Roles & permissions: built-in and custom roles; a role shows its permissions grouped by module.
- Admin › Modules (drawn), Admin › Branding (drawn).
- Admin › Audit log: filter by person, client, module and date; export.
- Admin › Data & retention: retention per kind of record; export or delete a client's data.
- Admin › Sign-in & SSO: Entra set-up status and test.
- Admin › Licences & billing: plan, client places used, add-ons.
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

**Questions for you:**

1. **Plans:** what plan names, and which modules go in each? (For example: Essentials = Health & governance, Monitoring & alerts, Reports; Professional = all but Assistant; Assistant & MCP as an add-on.)
2. **Regions:** which data regions to offer at first? (Suggested: UK South only, with EU later.)
3. **Client contacts:** should people at the client be able to sign in and read their own reports? If yes, they sign in with their own tenant and get a read-only role for their client only. This adds a second sign-in path.
4. **One organisation or many on one hosted site:** a shared service run by us for several partners, or one hosted site per partner? (Suggested: one site per partner first, with the code ready for more.)
5. **SLA targets** for the hosted service, needed before phase 8.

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
| Identity, roles, permissions, assignments | 5 days |
| Entitlements and plans | 3 days |
| Audit with hash chain, export | 3 days |
| Guarded change route and approvals | 3 days |
| Jobs: scheduler, queues, local timer | 3 days |
| Web server and the React shell (header, switcher, menu, admin pages) | 8 days |
| Branding and documents | 3 days |
| Local mode | 2 days |
| Migration (core part) | 3 days |
| Tests: isolation, entitlements, read-only, contract | 4 days |
