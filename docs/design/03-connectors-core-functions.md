# Design pack 2: Connectors and core functions

Status: **Approved, 13 December 2026**

Builds on: [02-platform-core.md](02-platform-core.md) (approved 13 December 2026). Editable copy: https://claude.ai/artifact/GTz4wKsuLrjuvFSS6b2Xkd

Connectors are the only code that talks to a client's systems: Dataverse, Business Central, SharePoint, Microsoft Graph, Azure, Application Insights and Power Automate. Modules never call those services themselves; they ask a connector. The core functions are the five existing features that every client gets in Essentials from the start: capacity, licences, role builder, environment variables and components. The health check is also core, but has its own review pack next.

## 1. Today

All file references are in the current console (`src/core/`).

| Connector | Files (lines) | What it does |
|---|---|---|
| Dataverse | `dataverse.ts` (233) | Web API client: paging, timeouts, cancel, OData escaping, GUID checks. A `readOnly` option refuses anything but GET |
| Business Central | `bcread.ts` (101) | GET only, only `api.businesscentral.dynamics.com`, admin and environment APIs |
| Microsoft Graph | `graphread.ts` (38) | GET only, only `graph.microsoft.com/v1.0` |
| SharePoint | `spread.ts` (+ `sharepoint.ts`, 681) | GET only, Graph plus the site's own `/_api/` |
| Azure | `azure.ts` (345), `azureidentity.ts` | `armGet` only sends GET to `management.azure.com` |
| Application Insights | in `usage.ts` (298) | Read-only KQL through `api.applicationinsights.io` |
| Power Automate | `runs.ts` (386), `recordruns.ts` (427) | Flow runs and plug-in trace logs |
| Sign-in | `auth.ts` (389), `signin.ts`, `secure.ts`, `keyvault.ts` | Built-in sign-in (device code or browser), Azure CLI, Azure PowerShell; tokens cached per resource |
| Role checks | `access.ts` (134) | Checks System Administrator or System Customizer before a change |

| Core function | Files | Page | Tests |
|---|---|---|---|
| Capacity | `capacity.ts` (190) | Capacity | yes |
| Licences | `licences.ts` (172) | Licences | yes |
| Role builder | `rolebuilder.ts` (634), `rolechanges.ts` (257) | Role builder | yes |
| Environment variables | `configdata.ts` (126) | Configuration data | no |
| Components | `components.ts` (224) | Flows & plugins | yes |

**Known problems:**

- **Read-only is opt-in for Dataverse.** BC, Graph, SharePoint and Azure readers can only send GET, but the Dataverse client can send anything unless it's made with `readOnly: true`. About 12 files send POST, PATCH, PUT or DELETE straight through it (`rolechanges.ts`, `roleassign.ts`, `configdata.ts`, `components.ts`, `audit.ts`, `checklist.ts`, `compare.ts`, `unmanagedlayers.ts` and others). Each one does its own reason check, role check and log entry, and they differ slightly.
- **Licences reads Graph with its own fetch,** not through `graphread.ts`, so it doesn't share the host check.
- **Sign-in assumes one person on one PC.** Azure CLI and PowerShell sign-in don't work hosted, and tokens are cached per process, not per organisation or client tenant.
- **Environment variables have no tests.**
- **Each connector words errors its own way** (`bcProblem`, `spProblem`, `signInProblem`, Graph status codes).

## 2. Who it's for

- **Consultants and client admins:** use the core functions every day; make the changes (roles, variables, components on or off).
- **Org admins:** connect a client's tenant once, and see which connections work.
- **Account managers and viewers:** read capacity and licences.
- **Module authors:** use connectors and never write their own HTTP calls.

## 3. Redesign

1. **One connector contract.** Each connector is a package in `connectors/` with a manifest: the hosts it may reach, the permissions it needs in the client's tenant (shown to the admin when connecting), and its readers. Same error shape everywhere.
2. **Read-only by construction, for every connector.** Readers can only send GET, to their own hosts. There's no way to get a writing client from a connector directly.
3. **Writes only through the guarded change route** (from pack 1). A module asks for a change; the route checks the permission and the reason, asks for approval where needed, takes the environment lock, hands over a short-lived writer for that one change, and writes the audit entry. The 12 files that write today each move onto it.
4. **Sign-in per client tenant.** Each client has a connection: its tenant ID and how the console signs in there. Tokens are cached per organisation, client and resource.
5. **The core functions move with only the changes they need:** tenant context, the shared store, the new shell page, and their writes moved onto the guarded route.

## 4. Approach detail

### Connector contract

```ts
interface ConnectorManifest {
  id: "dataverse" | "business-central" | "sharepoint" | "graph" | "azure" | "app-insights" | "power-automate";
  hosts: RegExp[];                 // the only hosts it may reach
  tenantPermissions: string[];     // shown when an admin connects a client
  addOn?: "business-central" | "sharepoint"; // off unless the client has the add-on
}

type Reader = { get<T>(path: string): Promise<T>; all<T>(path: string): Promise<T[]> };

interface ConnectorError { kind: "sign-in" | "permission" | "not-found" | "busy" | "unavailable" | "bad-request"; status?: number; message: string; fix?: string }
```

- `connector.reader(ctx, target)` returns a reader for one environment, BC environment, site or subscription. It refuses any non-GET request and any host not in the manifest.
- `ctx` carries organisation, client and person, so tokens, limits and the access log follow the client.
- Every read is counted per client and connector, for the run limits and for support.

### Guarded change route

```ts
change(ctx, {
  connector: "dataverse", environment, kind: "role.privileges" | "envvar.set" | "component.state" | ...,
  reason, items, preview
}): Promise<ChangeResult>
```

1. Checks the person's permission for that kind of change, and the client's entitlement.
2. Requires a reason (always for roles and organisation settings; for others, as the environment's policy says).
3. Checks the person's role in the client environment (`access.ts`, unchanged).
4. Asks for approval where the environment needs it (`approvals.ts`).
5. Takes the environment lock, gets a writer that lives for this change only, runs it, and writes one audit entry per item with before and after.
6. Publishes `change.applied` or `change.failed`.

A test fails the build if any package other than the change route sends a non-GET request.

### Risk levels for changes

Each kind of change has a risk level in its manifest. The level sets how many items one change may cover and when approval is needed. An organisation can make the levels stricter, never looser. A change in a production environment needs approval at Medium and High.

| Level | Examples | Items per change | Approval |
|---|---|---|---|
| Low | Add or remove people from a security role; turn a cloud flow or business rule on | Up to 200 | No |
| Medium | Turn a plug-in step or classic workflow off; set a non-secret environment variable; change a custom role's privileges | Up to 25 | In production |
| High | Grant high-risk privileges; change a secret | One at a time | Always |

In this phase the console doesn't change secret values at all; if it ever does, that change is High.

### Sign-in to each client tenant

- **Hosted:** either the partner's multi-tenant app, consented once in each client tenant by the client's admin, or the client's own app registration, with its certificate or secret in the organisation's Key Vault. The Connection page offers both. Either way, the permissions come from the connector manifests. Delegated reads use the signed-in person's own token (on-behalf-of), so people only see what their own account can see. Scheduled jobs use the app's own permissions, read-only.
- **Local:** the built-in sign-in from `signin.ts` (device code or browser). Azure CLI and PowerShell remain as local options only.
- Client secrets and certificates live in the organisation's Key Vault (pack 1). The console never shows them back.
- Admin › Clients › Connection shows each connector's state: connected, needs consent, missing permission, with the exact permission to grant.

### Connectors, in build order

| Connector | Copied from | Changes |
|---|---|---|
| Dataverse | `dataverse.ts` | Reader only; the write methods move to the change route's writer; tenant-aware tokens |
| Microsoft Graph | `graphread.ts` | Adds `all()` paging; licences moves onto it |
| Power Automate | `runs.ts`, `recordruns.ts` (read parts) | Reader for flows and runs; trace log setting change moves to the change route |
| Azure | `azure.ts`, `azureidentity.ts` | `armGet` becomes the Azure reader; subscription chosen per client |
| Application Insights | the KQL part of `usage.ts` | Its own reader; App IDs stored per client |
| Business Central (add-on) | `bcread.ts` | Unchanged rules; off unless the client has the add-on |
| SharePoint (add-on) | `spread.ts` | Unchanged rules; off unless the client has the add-on |

### Core functions

| Function | Reads | Changes (guarded) | Permissions | Plan |
|---|---|---|---|---|
| Capacity | Power Platform admin API, Dataverse record counts | none | `capacity.read` | Essentials |
| Licences | Graph `subscribedSkus`, `users`; Dataverse users | none | `licences.read` | Essentials (reclaim stays Professional, in Usage & value) |
| Role builder | Dataverse roles and privileges | create or update a role, undo from a snapshot | `roles.read`, `roles.change` | Essentials |
| Environment variables | definitions, values, connection references | set a value (never a secret) | `config.read`, `config.change` | Essentials |
| Components | flows, classic workflows, business rules, plug-in steps | turn on or off | `components.read`, `components.change` | Essentials |

- **Capacity:** one reading per environment per day, as now, in the client's store partition. Daily job. Read-only regardless of the role: the reader only sends GET to the capacity endpoints.
- **Role builder:** roles described in Excel or JSON, compared with an environment, then built. Snapshots before every change (from `rolechanges.ts`) stay, so undo still works. Granting high-risk miscellaneous privileges (`HIGH_RISK_MISC`) needs approval. Protected roles (System Administrator, System Customizer) can't be changed.
- **Environment variables:** secret-type variables (type 100000005) are listed by name only; the value is never read, shown or stored. Setting a value is a guarded change.
- **Components:** turning a flow, workflow, business rule or plug-in step on or off is a guarded change; bulk changes show a preview first.

### Events

`connection.changed` (connected, consent needed, permission missing), `change.applied`, `change.failed`, `capacity.read`.

### Jobs

- Capacity reading, daily.
- Connection check per client, daily (reports missing consent or permissions before a module fails).

## 5. Screens

New boards on the shell canvas, in the approved soft style:

- **Admin › Clients › Connection:** each connector with its state, the permission list, and "Send consent link to the client's admin".
- **Capacity:** database, file and log tiles with growth, the projection, and the largest tables.
- **Licences:** bought, assigned and spare per licence; who uses a licence in each environment.
- **Role builder:** roles list, the compare result (added, changed, removed per table), the preview of a change, the reason box, and snapshots with Undo.
- **Environment variables:** list with type, current and default value, missing values flagged; secrets show "Kept in Key Vault".
- **Components:** filter by kind, solution and state; tick several, preview, reason, apply.
- **Change preview dialog**, shared by every guarded change: what will change, the reason, approval needed or not.
- Each with empty and error states (not connected, missing permission with the exact fix), in light and phone.

## 6. Expected outputs

| Output | Format | Internal or client |
|---|---|---|
| Capacity report | Excel; capacity section in the health and service reports | Both |
| Licence summary | Excel | Both |
| Role definitions and compare | Excel (the existing workbook layout) and JSON | Internal |
| Role change record | CSV from the snapshot (`changeRecordCsv`) | Both (for the client's change board) |
| Environment variables | Excel, secrets by name only | Internal |
| Components | Excel | Internal |
| Connection check | On screen and Excel | Internal |

Each one has a sample made from demo data before sign-off.

## 7. Acceptance criteria

1. No connector reader can send anything other than GET, or reach a host outside its manifest. Tested for every connector.
2. A build-time test fails if any package other than the change route sends POST, PATCH, PUT or DELETE.
3. Every change to a client system goes through the change route and leaves one audit entry per item, with who, what, reason, before, after and result.
4. A change without the permission, the entitlement, the reason (where required) or the approval (where required) is refused before anything is sent.
5. Two changes to the same environment can't run at once.
6. Tokens are cached per organisation, client and resource; one client's token is never used for another client.
7. A connector the client hasn't consented to shows "needs consent" with the exact permissions, and modules that need it say so instead of failing.
8. Business Central and SharePoint readers are refused for a client without the add-on.
9. Errors from every connector use the shared shape, and the page shows the plain message and the fix.
10. Secret environment variable values are never read, shown, logged or stored.
11. Role builder refuses changes to protected roles; high-risk privileges need approval; every change has a snapshot and can be undone.
12. Capacity keeps one reading per environment per day, in the client's partition only.
13. Licences reads Graph only through the Graph connector.
14. The existing tests for capacity, licences, role builder, components, Dataverse, BC, SharePoint and Azure pass after the move; environment variables gets new tests.
15. Demo mode answers every connector, and no request leaves for a real host.
16. Each change is held to its risk level's item limit and approval rule, and a production environment raises the approval as set out above.
17. The capacity reader sends only GET requests to the capacity endpoints, whatever role the signed-in account holds; a test with an admin-role stand-in shows no other request is sent. A person without the role sees which role to ask for.

## 8. Moving the data

- Capacity readings (`capacity|<host>`) move into the client that owns the environment.
- Role snapshots (`roles|<host>`) move with their environment, so Undo still works after the move.
- Application Insights IDs move into the client's connection settings.
- Sign-in: a local install keeps its sign-in. A hosted install needs each client tenant's admin to consent to the new app once; the connection check lists who still needs to.

## 9. Risks and open questions

1. **Client sign-in. Decided 13 Dec 2026:** both. A client can consent to the partner's app, or use its own app registration with a certificate or secret in the organisation's Key Vault.
2. **Approvals for role changes. Decided 13 Dec 2026:** high-risk privileges and any role change in production need approval.
3. **Bulk changes. Decided 13 Dec 2026:** limits follow the risk of the change, not one fixed number (see Risk levels for changes). Low risk, such as adding people to a role, allows large batches; high risk, such as a secret change, is one at a time with approval.
4. **Capacity access. Decided 14 Dec 2026:** the capacity reading needs the role Microsoft requires (Power Platform or Dynamics 365 administrator, held by the person or the app). The console only reads with it: the capacity reader sends GET requests only, to the capacity endpoints only, so nothing can be changed even though the role would allow it. Without the role, the Capacity page names the role needed.
5. **Risk:** moving 12 writing files onto one route touches every change feature. Mitigated by moving the five core functions first, and the rest with their modules.

## 10. Size estimate

About 2.5 weeks (13 days) for the connectors and core functions, after the platform core: half a week more than pack 1 planned, for the second sign-in route and the risk levels.

| Piece | Estimate |
|---|---|
| Connector contract, shared errors, host and method guard tests | 1 day |
| Dataverse, Graph, Power Automate, Azure, Application Insights readers | 2 days |
| Business Central and SharePoint readers (add-on gated) | 1 day |
| Sign-in per client tenant (both routes), token cache, connection check and page | 3 days |
| Change route wiring, risk levels and preview dialog | 2 days |
| Capacity and licences | 1 day |
| Role builder (with snapshots and undo) | 1.5 days |
| Environment variables (with new tests) and components | 1 day |
| Demo data for each connector, moving the data | 0.5 days |
