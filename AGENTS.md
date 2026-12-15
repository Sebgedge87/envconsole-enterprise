# Working on Env Console Enterprise

Read `docs/HANDOFF.md` first: it says what's done, how the code fits together, and the next steps in order.

## Commands
- Node 22. `npm install`, then:
  - `npm test`: builds everything, then runs `dist/test/**/*.test.js`. It must pass before every commit.
  - `npm run local`: local mode at http://127.0.0.1:4850.

## Branch and commits
- Work on `claude/phase1-skeleton`.
- After each step that passes `npm test`, push the branch, then fast-forward `main` to it (`git push origin HEAD:main`) and check both match with `git ls-remote origin main claude/phase1-skeleton`. Never force-push.
- No pull requests unless asked.
- One commit per finished step, with a plain message saying what changed.

## Rules that are never broken
- **Client systems are read only.** Connectors send GET only. The only way anything changes a client system is the change route:
  - `runChange` / `runBatch` in `platform/changes/changes.ts`, reached from a handler through `c.change` / `c.batch`;
  - each change kind (`ChangeKind`) has a permission, a risk level and a reason rule;
  - writes go only through `hub.writer(ticket, …)` (`platform/changes/writer.ts`);
  - each item gets an audit entry.
- **Batches and whole-environment changes always need approval.** Approved changes are carried out once, by a runner (`platform/changes/runners.ts`).
- **Module boundaries.** A module imports `platform/*` and `connectors/*`, never another platform's module (`test/boundaries.test.ts`). Modules sit under their platform folder: `modules/dataverse`, `modules/tenant`, later `modules/business-central`, `modules/sharepoint`, `modules/azure`, `modules/shared`. Each module is a manifest, handlers and optional runners, registered in `apps/modules.ts`.
- **Every exported function has a doc comment.**
- **The web shell follows the design principles** in `docs/design/01-design-direction.md`, checked by `test/webkit.test.ts`:
  - environment buttons (`useEnvironment`) or `EnvMatrix` for side-by-side views;
  - `Section` cards; `DataTable` for lists (filter, sort, logical names in a mono column, numbers right-aligned);
  - pills for short choices, `Choice` for long lists, never a native `<select>`;
  - charts with readings;
  - it works in light, dark and phone layouts, with no sideways page scroll.
- **Wording.** Plain UK English in the UI and docs. Examples use example.com and made-up people ("Sam Example").
- **Never commit** the internal brand guidelines PDF, secrets, or real client data.

## How to work
- **Carry over what works.** The current console is the repo Sebgedge87/EnvironmentConsole (`src/core`, `public/pages`). Port its logic rather than rewriting it. You need read access to that repo; never push to it. If you can't open it, ask the owner.
- **Wire, don't rewrite.** The original console's code is already in `legacy/` (unchanged, with its tests). For each area, add a module that calls it through `platform/legacy/bridge.ts`, rebuild the page in Fluent UI v9 with the kit and the support libraries, and put any change on the change route. Worked example: `modules/dataverse/jobs`. Anything decided in `docs/design/06-function-review.md` is built without asking. Only things that are new, or different from both the original and the review, are agreed with the owner first. `legacy/` imports only itself; only the bridge and modules may import it.
- **Keep the docs up to date.** After each step, update `docs/USER-GUIDE.md` (page by page) and the status in `docs/HANDOFF.md`.
- **Don't:**
  - ask for a SonarCloud secret;
  - create a scheduled task for the weekly digest;
  - change EnvironmentConsole's main branch.
