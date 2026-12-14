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
