# Admin Console

Formerly Env Console Enterprise.

A new, modular build of Env Console: many organisations, clients and modules switched on per client, and enterprise controls. It reuses the current console's logic (github.com/Sebgedge87/EnvironmentConsole), which keeps running until this build reaches parity.

**Status** — Enterprise is under active development. See the [hand-off](docs/HANDOFF.md) and [parity report](docs/PARITY.md) for outstanding work. Keep the original console available until acceptance.

To explore the fictional client, run `npm run demo` after installing dependencies. Choose **Example Manufacturing · Demo** at http://127.0.0.1:4851. The demo runs separately in memory, without authentication, saved credentials or scheduled jobs. Stop it with Ctrl+C.

| Doc | Status |
|---|---|
| [Enterprise app review](docs/design/00-enterprise-review.md) | Approved, 13 December 2026 |
| [Design direction](docs/design/01-design-direction.md) | Approved, 13 December 2026 |
| [Design pack 1: Platform core](docs/design/02-platform-core.md) | Approved, 13 December 2026 |
| [Design pack 2: Connectors and core functions](docs/design/03-connectors-core-functions.md) | Approved, 13 December 2026 |
| [Design pack 3: Health check review](docs/design/04-health-check-review.md) | Approved, 14 December 2026 |
| Design pack 4: Monitoring & alerts | Next |

Order of packs: platform core, connectors and core functions (capacity, licences, role builder, environment variables, components), health check review, then Health & governance, Monitoring & alerts, Change & release, Usage & value, Reports & documents, Assistant & MCP.

Rules carried over from the current console:

- Read-only towards client systems; every change goes through one guarded route with a reason, a permission check and an audit entry.
- Plain, user-facing language; examples use example.com and "Sam Example".
- The internal brand guidelines PDF is never committed.

## Code layout

| Folder | What's in it | May import |
|---|---|---|
| `platform/` | Kernel (manifests, registry, events), tenancy, storage, identity, entitlements, audit, changes and approvals, jobs, directory, web server, admin APIs | `platform/` only |
| `connectors/` | One folder per client system: Dataverse, Graph, Power Automate and Power Platform admin, Azure, Application Insights, Business Central, SharePoint. Each is GET only, to its own hosts | `platform/` and its own folder |
| `modules/` | One folder per module. So far: capacity (read only, one reading a day), licences (Graph), components (flows and plug-ins on or off), variables (environment variables; secrets by name only) and roles (the role builder: plan, apply, undo). Every change goes through the change route: a reason, the item limit for its risk, approval in production for medium risk and always for high, and an audit entry per item | `platform/`, `connectors/` and its own folder |
| `apps/` | API, worker, CLI, web shell (`apps/web`, React and Fluent UI v9, bundled with esbuild into `dist/web`), local mode | anything |

`test/boundaries.test.ts` enforces the "may import" column. See [ADR 0001](docs/adr/0001-one-build-with-folder-boundaries.md).

```bash
npm ci
npm test
```

To run it on your own PC (local mode: one organisation, data in `.data/`, you are org admin), run this and open http://127.0.0.1:4850:

```bash
npm run local
```

A ready-to-run Windows copy (portable Node included, nothing to install) is committed as `release/AdminConsole-win-x64.zip`: download it from GitHub and unzip it on the PC. To refresh it after changes, run the command below and commit the new zip. Then double-click `Admin Console.cmd`. Its data lives in `%LOCALAPPDATA%\Admin Console\data`; copy an existing `.data` folder's contents there to keep your clients.

```bash
npm run package-windows
```

The hosted site keeps its data in Azure Table storage (`platform/storage/azuretable.ts`, one table, partitioned by organisation). To also run the store tests against Azurite, start it on port 10002 and set `PCX_TEST_TABLE_ENDPOINT=http://127.0.0.1:10002/devstoreaccount1` before `npm test`.

To move a current Env Console install in, export a bundle from it, then import the bundle (add `--dry-run` first to see what it would do):

```bash
node dist/apps/cli/migrate.js pcx-export.json --data .data --dry-run
```

For an existing Azure Table, use the storage account name, table name and organisation ID. The importer uses the managed identity on App Service or the current Azure CLI identity. Grant table data read access for previews and contributor access for imports.

```bash
node dist/apps/cli/migrate.js pcx-export.json --account examplestorage --table EnvConsole --org example --dry-run
```

Review client assignments, counts and skipped records. Back up the target, stop any local writer, then omit `--dry-run` to import. Existing records keep their values. The import is resumable but changes are written incrementally. Run the same preview again to check what remains. Treat the bundle as confidential. See the [migration notes](docs/USER-GUIDE.md#moving-an-existing-installation).

[Hosted Entra setup](docs/HOSTED.md) describes the Azure App Service entry point, managed identity and client role assignments. It requires a configured App Service authentication boundary.

[Deployment, monitoring and disaster recovery](docs/OPERATIONS.md) covers the UK infrastructure template and offline snapshot commands.
