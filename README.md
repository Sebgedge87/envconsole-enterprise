# Env Console Enterprise

A new, modular build of Env Console: many organisations, clients and modules switched on per client, and enterprise controls. It reuses the current console's logic (github.com/Sebgedge87/EnvironmentConsole), which keeps running until this build reaches parity.

**Status: design.** No code yet. Packs 1–3 (the initial phase: platform core, connectors and core functions, health check) are approved, so building phase 1 can start once the go-ahead is given. Each later module gets its own design pack, and its code starts only once that pack is approved.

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
