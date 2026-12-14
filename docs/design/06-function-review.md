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
