# Design direction

Status: **Approved, 13 December 2026**

This is the outcome of stage one. Every module's design pack is judged against it. The reasoning is in [00-enterprise-review.md](00-enterprise-review.md). The shell concept with every frame is at https://claude.ai/artifact/56T9XrtBoB6CH4twHpMPy2.

## Decisions

| Question | Decision |
|---|---|
| How closely should it follow the Microsoft admin centres? | Close to Fluent 2. People who live in the Power Platform and Microsoft 365 admin centres feel at home. Our logo, name and colour keep it ours. |
| Whose brand is on it? | Configurable. Each organisation sets its logo, product name, brand colour and how much colour the shell uses. It also chooses whose brand goes on client reports. Formus Pro is the default. |
| Fluent components or our own? | Fluent UI React v9, plus a thin layer of our own repeated patterns (page header, data table, filter bar, status dot, empty state, report preview). Charts stay on ECharts. |
| What does the client switcher open on? | The last client used at the top, with other recent clients under it, then every client the person can see, A to Z. Ctrl K finds a client too. |
| Modules a client hasn't bought | Hidden from people working on that client. Only organisation admins see every module, in Admin › Modules. |
| Density | Fluent's standard size for controls, compact rows in tables and lists, and a per-person setting for more space. |

## The look

The first concept used a solid brand-colour header, a white menu with borders and boxed cards. The user found it too blocky. The approved look is softer:

- **One background for header and menu.** The header and menu sit on a light tint of the brand colour, with no lines between them.
- **One white panel for the page.** The page content sits on a single white panel with rounded corners (radius 12) and a very light shadow.
- **Sections in light cards** (changed 14 Dec 2026, see below). Key figures sit in tiles with a thin border and a line under the figure. The tinted "value" tile uses a light tint of the brand colour.
- **Tables:** no outer box, light lines between rows only, small grey column headers, and a status dot inside the first cell instead of a status column.
- **Controls:** pill-shaped filter chips and search, borderless minor buttons, and one Fluent-blue main button per page.
- **The selected menu item** is white, with a small shadow and a blue icon.
- **Status:** small dots (red, amber, green), always with the word next to them or in a tooltip, never colour alone.

## Carried over from the current console (14 December 2026)

The user compared the first enterprise Capacity page with the current console's and called it "a step back": the enterprise page had lost the environment buttons, the growth line under each figure, the charts, the saved readings and the table people can sort and filter, and it used plain browser drop-downs. The user asked for these to be **design principles that flow through every page**, not a fix to one page. They are built once in `apps/web/src/kit.tsx` and `apps/web/src/choice.tsx`, and every page uses them.

0. **What works in the current console carries over** (user, 14 Dec 2026): if something works in the original and fits the enterprise approach (organisations, clients, permissions, modules), it comes across as it is. A change from the original needs a reason and is agreed with the user first, with its impact, before it's built.
1. **A page carries everything the current console's page shows, or more.** Before a page is ported, list what the current console's version shows (figures, sub-lines, charts, history, notes on where the numbers come from, export) and keep every item. A port that shows less is not done.
2. **Environments are buttons, named as Microsoft names them** (`useEnvironment`): a row of buttons for up to eight environments, a drop-down beyond that. Production carries a small amber dot. Environment names come from Microsoft's display name, and can be renamed in Settings › Clients.
3. **Pills for short choices** (up to six, as the current console does); a styled drop-down only for long or grouped lists (the client switcher, more than eight environments, a cell in a grid). **No native browser drop-downs.** Every choice list is `Choice` (Fluent's Dropdown: a styled list under the field, type to find, groups with headings). A test fails if `<Select` comes back.
4. **Every list of records is a `DataTable`:** a filter box, a row count, sortable column headers (numbers sort largest first), the record's name as the row heading, numbers right-aligned, technical names in their own monospace column. A test fails if a page uses Fluent's bare `<Table`, except the role builder's level grid.
5. **Sections sit in light cards** (`Section`): a thin border, a title, and a line under the title saying where the figures come from or what to do with them.
6. **Key figures are tiles with a sub-line:** the figure, then what it means (growth a month, "needs a week of readings", "bought but not assigned").
7. **Anything kept over time gets a small chart and the readings behind it** (`LineChart` with a hover readout and arrow keys, and an "Every saved reading" table under a disclosure). With one reading, the chart says when it will appear rather than disappearing.
8. **Say where the numbers come from** in a fine-print line under the figures (read now or last saved, when Microsoft last updated them, what to compare them with).

Charts are drawn in SVG by `LineChart` for now; ECharts comes in when a page needs more than a line.

9. **Each person's own settings live on Your settings** (your initial, top right), as the current console's Settings did: System / Light / Dark pills, pinned pages, and which pages show in the menu. Ctrl+K (or /) goes to any page, client or environment, pins the page, or changes the theme.

## Branding

Set in Admin › Branding by an organisation admin. The preview of the console and the report cover updates as you choose.

- **Palette:** Navy (default), Ocean, Berry, Forest, Plum or Charcoal, or the organisation's own colour. A colour is accepted only if white text on it passes WCAG AA contrast (4.5:1).
- **How much colour:**
  - **Tinted menu** (default): the header and menu on a light tint of the brand colour.
  - **Brand colour header:** a solid brand-colour header bar, with the menu tinted below it.
  - **Neutral:** grey header and menu, with the brand colour only on the logo. This is the closest to the Microsoft admin centres.
- **Always the same, whatever the brand:** buttons, links, focus rings and selected states stay Fluent blue (#0f6cbd light, #479ef5 dark), so they always look clickable. Status colours never change.
- Logo (SVG or PNG, square, at least 128 px), organisation name, product name, support link.
- **Client reports:** our brand; the client's brand where they have one; or both (the client's logo with "Prepared by …").

## Tokens

The values used on the canvas. In the build they become Fluent theme overrides plus a few of our own tokens.

| Token | Light | Dark |
|---|---|---|
| Shell background, tinted | 10% brand colour on white | 22% brand colour on #141414 |
| Shell background, neutral | #f3f3f3 | #141414 |
| Page panel | #ffffff | #232323 |
| Tile | #f7f7f7 | #2b2b2b |
| Chip and minor button | #f3f3f3 | #303030 |
| Row line | #f0f0f0 | #2e2e2e |
| Header line under column titles | #e6e6e6 | #3a3a3a |
| Text | #242424 | #f5f5f5 |
| Secondary text | #616161 | #b3b3b3 |
| Tertiary text (column titles, group labels) | #707070 | #8f8f8f |
| Main button, links | #0f6cbd | #479ef5 |
| Good | #107c10 | #6ccb5f |
| Red (dot) | #c50f1f | #e5484d |
| Red (text) | #c50f1f | #f1707b |
| Amber (dot) | #e8862b | #f0a04b |
| Panel shadow | 0 0 2px rgba(0,0,0,.08), 0 2px 6px rgba(0,0,0,.04) | 0 0 0 1px rgba(255,255,255,.04) |

Radii: page panel 12, tiles and palette cards 10, menu items and buttons 6, chips and search fully rounded.

Type: Segoe UI Variable (falling back to Segoe UI, then Inter). Page titles 26–28 px semibold, section headings 16 px semibold, body 14 px, tables 13 px, column titles 12 px.

## The shell

- **Header:** logo and product name, then the client switcher, search (Ctrl K) in the middle, then alerts, the assistant, help and the person.
- **Menu:** Home, then the client's modules, then Admin and Settings at the foot. Admin has its own menu with "Back to the console".
- **Page:** breadcrumb, title with a one-line summary, tabs where the module has several views, then the content.
- **Phone:** the header keeps the logo, client switcher and search; the page sits on a white panel; a bottom bar holds Home, Findings, Alerts and More. Tables become lists of rows.
- **Dark:** the same layout and the same tokens, at night values.

## Frames on the canvas

Home (light and dark), client switcher, Findings list, finding detail, Admin › Modules, Admin › Branding (interactive) and phone home. The admin pages for organisation, users, roles, audit, data and sign-in are drawn with the platform core design pack.
