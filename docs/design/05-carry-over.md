# Carry-over list: the current console against the enterprise build

Status: **Answered**, 14 December 2026.

## Answers (user, 14 Dec 2026)
- **A.** A Your settings page everyone sees, with System / Light / Dark pills. The header button goes.
- **B.** Unsure, so it carries over as in the original: kept in your browser. Can move to per client later.
- **C.** A batch across several environments is allowed, with one reason, and **always** needs approval, production or not.
- **D.** Break-glass carries over, and always needs approval.
- **E.** Once approved, the change is applied, once, exactly as it was asked for.
- **F.** The user guide is written page by page as each page comes across.

Rule (agreed 14 Dec 2026): what works in the current console carries over as it is. A change from the original needs a reason and is agreed first. This list covers the pages the enterprise build already has, plus the shell around them. Each item is either **Carry over** (it comes across as it is, nothing to decide) or **Question** (it doesn't fit the enterprise approach as it is, so you decide).

Pages the enterprise build doesn't have yet (health check, changes, monthly audit, release wave, usage and so on) aren't listed here. They come with packs 3 onwards and follow the same rule.

## 1. Shell

| # | In the current console | Enterprise today | |
|---|---|---|---|
| 1.1 | Theme pills in Settings: System, Light, Dark | Follows Windows only (a header button, not yet agreed, is in work in progress) | **Question A** |
| 1.2 | Ctrl+K "Go to a page or environment…": pages, environments and actions such as "Theme: Dark" | None | Carry over |
| 1.3 | Pinned pages at the top of the menu | None | Carry over |
| 1.4 | Settings › Menu: hide sections or single pages | None | Carry over, kept per person |
| 1.5 | Page groups: overlapping pages share one menu entry, with tabs | None | Carry over as pages arrive |
| 1.6 | Area pages: a tile per page, arrangeable | None | Carry over as pages arrive |
| 1.7 | A help link on every page, into the user guide | None | Carry over (needs the user guide, see Question F) |
| 1.8 | Refresh button on pages that read live | Capacity only | Carry over to every live page |
| 1.9 | Each environment's own theme colour on its badge | None | Carry over |
| 1.10 | Arranging tiles: move and resize, kept per person | None | Carry over |
| 1.11 | Pills for short choices, drop-downs only for long lists | Pills in work in progress | Carry over |

## 2. Capacity

Matches the original since today's work in progress: tiles with growth, "At this rate", "Over time", every saved reading, the biggest tables. **Carry over**, done once you've seen it.

| # | In the current console | Enterprise today | |
|---|---|---|---|
| 2.1 | Excel download | None | Carry over |

## 3. Licences

| # | In the current console | Enterprise today | |
|---|---|---|---|
| 3.1 | "People needing it" box per licence, with Enough / Short by N | None | Carry over. **Question B** on where the numbers are kept |
| 3.2 | Shows Dynamics 365 and Power Platform licences, with "Show all licences (N more)" | Shows every licence | Carry over |
| 3.3 | Licences in grace period or suspended, under the name | Partly | Carry over |
| 3.4 | "In each environment": enabled people, using a licence by type, other accounts, every environment side by side | None | Carry over |
| 3.5 | "Who has it": accounts turned off are marked, so their licence can go to someone else | Holders table without that mark | Carry over |
| 3.6 | Link to "Licences to reclaim" | Page not built yet | Carry over when User activity is ported |

## 4. Flows & plug-ins on/off

The biggest difference. The original shows **every environment side by side** (a column per environment). The enterprise page shows one environment at a time.

| # | In the current console | Enterprise today | |
|---|---|---|---|
| 4.1 | Every environment side by side, a switch per cell | One environment at a time | Carry over |
| 4.2 | "Only where environments differ" | None | Carry over |
| 4.3 | Search by name, table or solution | Filter box | Carry over (same thing) |
| 4.4 | Kinds: cloud flow, classic workflow, business rule, plug-in step (table · message · stage) | Has the kinds | Carry over |
| 4.5 | "Show Microsoft and system items" (off by default) | None | Carry over |
| 4.6 | Tick rows, "Select all shown", "Change selected" in the environments you choose | Tick rows in one environment | Carry over. **Question C** on approvals |
| 4.7 | "Turn everything off / on" for a whole environment, and "Turn back on" exactly what was turned off | None | Carry over. **Question C** |

## 5. Connections & variables

The original is also **every environment side by side**.

| # | In the current console | Enterprise today | |
|---|---|---|---|
| 5.1 | Variables and connection references in every environment side by side; cells that differ are marked | One environment at a time | Carry over |
| 5.2 | Count in each column head: "2 without a value", "1 not connected" | None | Carry over |
| 5.3 | "Only problems" | None | Carry over |
| 5.4 | "default" tag where the default value is used | Partly | Carry over |
| 5.5 | Edit a value in place, in the cell | Separate edit panel | Carry over |
| 5.6 | "Not here" where an environment doesn't have it | None | Carry over |
| 5.7 | Link to the handover page | Page not built yet | Carry over with that page |
| 5.8 | Page name "Connections & variables" | "Environment variables" | Carry over the name |

## 6. Role builder

Most of it is there: start from a role or the custom tables, levels per action, check what would change, Excel export and import, apply, record, undo.

| # | In the current console | Enterprise today | |
|---|---|---|---|
| 6.1 | "Find tables to add" and "Add the first 500", with levels for added tables | None | Carry over |
| 6.2 | "Add to solution" (or don't) | None | Carry over |
| 6.3 | Break-glass: change a managed role, typing its name exactly, this time only | Refused | **Question D** |
| 6.4 | "Change only the tables listed" or "Exact: remove anything not listed" | Has it | Done |
| 6.5 | Any environment from the page | Environment buttons | Done |

## 7. Approvals

| # | In the current console | Enterprise today | |
|---|---|---|---|
| 7.1 | A note from the approver to the person who asked | None | Carry over |
| 7.2 | The asker can cancel their request | None | Carry over |
| 7.3 | "Approved: ready to run": runs once, exactly as approved, with the asker's own sign-in | Approve unlocks the change for 24 hours | **Question E** |
| 7.4 | Waiting count on the menu entry | None | Carry over |

## 8. Settings pages

These are new to the enterprise build (organisations, clients, roles, modules, branding, audit log, plan), so there's nothing in the original to carry over. They keep the agreed look: section cards, tables people can sort and filter, pills.

## Questions

**A. Theme switch.** The original puts System / Light / Dark pills in Settings, and Ctrl+K offers them too. In the enterprise build, Settings is the admin area, which ordinary users don't see.
- Option 1 (closest to the original): a **Your settings** page everyone sees, reached from your initial at the top right. It holds the theme pills now, and the menu choices and pinned pages later.
- Option 2: keep the header button.

**B. Licence numbers ("people needing it").** The original keeps them in your browser only.
- Option 1 (as the original): keep them in the browser, per person.
- Option 2: keep them per client, so everyone working on that client sees the same numbers.

**C. Changes across several environments at once** (4.6, 4.7). The original changes them one after another with one reason. In the enterprise build each change goes through the change route: reason, permission, approval in production.
- Option 1: one reason covers them all; production environments in the batch wait for approval, and the others go ahead.
- Option 2: the whole batch waits until production is approved.

**D. Break-glass for managed roles** (6.3). The enterprise risk levels treat a change to a managed role as high risk.
- Option 1: carry it over, and it always needs approval.
- Option 2: leave it out of the enterprise build.

**E. How an approval is used** (7.3).
- Option 1 (as the original): approval runs the exact change once, as it was asked for.
- Option 2 (enterprise today): approval lets the person make that change within 24 hours.

**F. User guide.** The original's help links go to USER-GUIDE sections.
- Option 1: write the enterprise user guide page by page as each page is carried over.
- Option 2: write it once the pages settle.

## Order of work (once answered)

1. Shell: theme (A), pills, Ctrl+K, pinned pages, menu choices, Refresh.
2. Flows & plug-ins and Connections & variables: every environment side by side (C).
3. Licences (B), then Role builder (D), then Approvals (E).
4. Capacity Excel download.

Each step goes to the working branch first. Main moves on only after you've seen it.
