# Enterprise app review

Status: **Approved, 13 December 2026** (stage one of the Env Console Enterprise plan)

- Published review page: https://claude.ai/artifact/39sQe3Nf9Qf8zWq2c8Y54u
- Shell concept canvas: https://claude.ai/artifact/56T9XrtBoB6CH4twHpMPy2
- Decisions: see [01-design-direction.md](01-design-direction.md)

Seventeen enterprise apps were scored on ten areas, from public documentation, product pages and the vendors' own screenshots (not hands-on trials). Scores run from 1 (weak) to 5 (strong). Env Console is already strong on reports, tables and trust. It is weakest where enterprise buyers look first: switching between clients, switching modules on, and admin.

## Scores

Areas: 1. Shell & navigation; 2. Client switching; 3. Modules & licences; 4. Home & dashboards; 5. Tables; 6. Reports & delivery; 7. Admin & roles; 8. Onboarding & empty states; 9. Trust signals; 10. Accessibility, dark, phone.

| App | Group | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Power Platform admin center | Microsoft world | 4 | 3 | 3 | 3 | 3 | 2 | 4 | 3 | 3 | 4 |
| Microsoft 365 Lighthouse | Microsoft world | 3 | 5 | 2 | 4 | 3 | 3 | 3 | 4 | 3 | 3 |
| Azure portal | Microsoft world | 3 | 4 | 3 | 3 | 4 | 2 | 4 | 2 | 4 | 3 |
| Microsoft Defender portal | Microsoft world | 4 | 3 | 3 | 4 | 4 | 3 | 3 | 3 | 4 | 3 |
| CoE Starter Kit | Microsoft world | 1 | 2 | 1 | 3 | 2 | 3 | 1 | 1 | 2 | 2 |
| Rencore Governance | Direct competitors | 3 | 3 | 3 | 4 | 3 | 4 | 3 | 3 | 3 | 3 |
| CoreView | Direct competitors | 3 | 5 | 3 | 3 | 3 | 3 | 5 | 3 | 4 | 3 |
| AvePoint Confidence Platform | Direct competitors | 3 | 4 | 4 | 3 | 3 | 3 | 4 | 3 | 3 | 3 |
| ShareGate Protect | Direct competitors | 4 | 3 | 3 | 4 | 3 | 3 | 3 | 4 | 5 | 3 |
| Datadog | Design benchmarks | 5 | 3 | 4 | 5 | 5 | 3 | 4 | 4 | 4 | 4 |
| Grafana | Design benchmarks | 4 | 3 | 3 | 5 | 3 | 3 | 3 | 3 | 3 | 4 |
| ServiceNow (Horizon) | Design benchmarks | 4 | 3 | 4 | 4 | 4 | 4 | 4 | 3 | 4 | 4 |
| Atlassian administration | Design benchmarks | 4 | 4 | 5 | 3 | 4 | 2 | 5 | 4 | 4 | 4 |
| Okta admin console | Design benchmarks | 4 | 2 | 3 | 4 | 3 | 3 | 5 | 4 | 4 | 4 |
| Salesforce Setup | Design benchmarks | 3 | 3 | 5 | 3 | 3 | 4 | 5 | 3 | 4 | 3 |
| Linear | Design benchmarks | 5 | 4 | 2 | 4 | 5 | 2 | 3 | 5 | 3 | 5 |
| Vercel dashboard | Design benchmarks | 5 | 5 | 3 | 4 | 4 | 2 | 4 | 5 | 4 | 4 |
| **Env Console today** | Env Console | 3 | 2 | 1 | 4 | 4 | 4 | 2 | 2 | 4 | 4 |

## Six patterns the best ones share

- **Organisation, then client, then page.** Lighthouse, CoreView, Atlassian and Vercel all put the 'who am I working for' choice at the top left, with an 'all' view that adds everything up. Env Console's project picker is the start of this, but there's one organisation per install.
- **A shell shared by every module.** ServiceNow and Carbon both use a global header (search, alerts, help, person), a navigation per product, then the page. The switcher sits in the header because it spans products.
- **Licences decide, roles grant.** Salesforce and Atlassian separate what an organisation has bought from what a person may do. People only see what they can use.
- **Home is the work, not a poster.** Okta and Datadog open on what needs attention now and what changed. ShareGate shows facts rather than a single grade.
- **Find anything from the keyboard.** Datadog, Linear and Vercel make Ctrl+K reach pages, things and actions. It's already in Env Console; it should reach every module and client.
- **Group by the job, not by the feature.** The new Power Platform admin center groups by deploy, manage, secure and monitor; Datadog groups by product area. Our use-case audit gives us the same lens.

## App by app

### Power Platform admin center

Microsoft's own admin center for environments, capacity, policies and monitoring. Its new layout groups pages by the admin's job.

- **Copy:** Left navigation grouped by job (deploy, manage, secure, monitor). Our users already know this layout. The Monitor area shows health for a tenant or one environment, with alerts on thresholds.
- **Avoid:** A 'switch to classic' toggle while the new version is missing features: two versions of every page. The metrics update once a day, so it isn't live.
- Sources: [New admin center](https://learn.microsoft.com/en-us/power-platform/admin/new-admin-center), [Monitoring overview](https://learn.microsoft.com/power-platform/admin/monitoring/monitoring-overview)

### Microsoft 365 Lighthouse

Microsoft's portal for partners managing many customer tenants, with baselines and deployment insights.

- **Copy:** The closest match to our business. One view across all customers, a baseline each customer is measured against, regressions flagged (such as MFA turned off), and an executive summary report for each customer.
- **Avoid:** Baselines can be exported, but tenant values have to be stripped out by hand before reuse.
- Sources: [Lighthouse overview](https://learn.microsoft.com/microsoft-365/lighthouse/m365-lighthouse-overview), [Baselines](https://learn.microsoft.com/en-us/microsoft-365/lighthouse/m365-lighthouse-deploy-standard-tenant-configurations-overview)

### Azure portal

The Azure management portal: a global header with search across every subscription, a service menu per resource, and breadcrumbs.

- **Copy:** One search box that finds resources, services and documentation. The same essentials block at the top of every resource page. Breadcrumbs that step back one level.
- **Avoid:** Deep 'blade' chains that open sideways and lose your place. A huge menu where everything sits at the same level.
- Sources: [Azure portal overview](https://learn.microsoft.com/en-us/azure/azure-portal/azure-portal-overview), [Designing for scale](https://microsoft.design/articles/designing-for-scale-and-complexity/)

### Microsoft Defender portal

Microsoft's security portal, which merged several earlier portals into one place to detect, investigate and respond.

- **Copy:** Merging overlapping portals into one, which is the same move as our page groups. Incidents bring related alerts together, with a clear owner and status.
- **Avoid:** Sending people to a second portal (Purview) for related compliance tasks.
- Sources: [Defender portal](https://learn.microsoft.com/en-us/defender-xdr/microsoft-365-defender-portal), [Unified security operations](https://learn.microsoft.com/unified-secops-platform/overview-unified-security)

### CoE Starter Kit

Microsoft's free governance kit: Dataverse tables filled by sync flows, read through a Power BI dashboard.

- **Copy:** The Monitor, Govern and Nurture split. Acting from a report through an embedded app, for example giving an orphaned app a new owner.
- **Avoid:** Set-up heavy: nothing shows until the sync flows finish. It can only find problems after the event. Microsoft says Managed Environments will replace parts of it.
- Sources: [CoE overview](https://learn.microsoft.com/en-us/power-platform/guidance/coe/overview), [CoE Power BI](https://learn.microsoft.com/en-in/power-platform/guidance/coe/power-bi)

### Rencore Governance

Governance for Microsoft 365 and Power Platform, with policies, reports and dashboards.

- **Copy:** A library of dashboard templates (blank, connected services, security, costs, operations). More than 100 policy templates that track violations over time.
- **Avoid:** Templates people have to assemble themselves before the product shows its value.
- Sources: [Rencore reporting](https://rencore.com/en/platform/capabilities/microsoft-365-reporting), [G2 reviews](https://www.g2.com/products/rencore-governance/reviews)

### CoreView

Microsoft 365 administration with 'virtual tenants', where each admin sees only their slice.

- **Copy:** Many tenants managed from one interface, with combined reports. Admin scopes limited to a segment: the pattern for an account manager who looks after a few clients.
- **Avoid:** Evidence on its screens is thin; most of what's public is marketing.
- Sources: [Virtual tenants](https://www.coreview.com/resources/glossary/virtual-tenants), [Technology](https://coreview.com/technology)

### AvePoint Confidence Platform

A suite of products for security, governance and resilience, including Fly for Power Platform governance.

- **Copy:** Separate products under one platform and one sign-in: the licensing model we're planning.
- **Avoid:** So many product names that it's hard to tell what a buyer gets. Evidence is thin; scores are low-confidence.
- Sources: [AvePoint Power Apps](https://www.avepoint.com/blog/tag/powerapps)

### ShareGate Protect

Microsoft 365 governance with a Copilot readiness dashboard.

- **Copy:** Facts, not a grade: it shows risky links and inactive sites instead of a single score. It runs read-only, says so, and shows where its data is stored.
- **Avoid:** Labels are managed in another product, so some fixes send you elsewhere.
- Sources: [Copilot security](https://sharegate.com/solutions/copilot-security), [Readiness security overview](https://help.sharegate.com/en/articles/10562011-copilot-readiness-assessment-security-overview)

### Datadog

Monitoring and observability across infrastructure, applications and security.

- **Copy:** Navigation grouped by product area, with room for favourites. Ctrl+K searches pages and things (dashboards, monitors). The layout changes with window width.
- **Avoid:** A very large surface area: hard for an occasional user.
- Sources: [Navigation redesign](https://datadoghq.com/blog/datadog-navigation-redesign), [Getting started](https://docs.datadoghq.com/getting_started/application/)

### Grafana

Dashboards and observability, open source and cloud.

- **Copy:** Dashboards with tabs, rows and an outline to jump between sections. Dashboard controls folded into one menu so the toolbar stays calm.
- **Avoid:** The editing power can make dashboards inconsistent from team to team.
- Sources: [Dynamic dashboards](https://grafana.com/blog/dynamic-dashboards-grafana-12/), [Dashboard controls](https://grafana.com/whats-new/2025-12-11-reduce-crowded-dashboard-toolbars-with-the-new-dashboard-controls-menu/)

### ServiceNow (Horizon)

Enterprise service management. Its Horizon design system sets out the shell rules.

- **Copy:** Three layers: a global header shared by all products, an app shell per workspace, then the page. Move between workspaces without new tabs. Each workspace picks tabs or breadcrumbs.
- **Avoid:** Customised headers and icons that break the shared look.
- Sources: [Unified navigation](https://horizon.servicenow.com/guidelines/unified-navigation), [App shells](https://horizon.servicenow.com/workspace/basics/structure)

### Atlassian administration

admin.atlassian.com: one place to manage an organisation's products, users and access.

- **Copy:** Organisation first: one user directory across every product, and simple admin roles (organisation admin, user access admin). Products are added to an organisation and managed from one hub.
- **Avoid:** A long migration with two user models side by side.
- Sources: [Centralised administration](https://www.atlassian.com/trust/centralized-administration), [Organisations](https://confluence.atlassian.com/cloud/atlassian-organizations-964957873.html)

### Okta admin console

Identity administration, redesigned with a left navigation and a dashboard of tasks.

- **Copy:** A dashboard that lists the work that needs doing, with security events and changes since last time. An app switcher between the admin console and the person's own view.
- **Avoid:** Widgets that repeat what's already in the menu.
- Sources: [Admin dashboard](https://help.okta.com/en/prod/Content/Topics/Dashboard/Dashboard.htm), [Redesign](https://www.okta.com/blog/product-innovation/oktas-redesigned-admin-console-and-dashboard-now-in-ga/)

### Salesforce Setup

Salesforce's app launcher, plus licences and permission sets in Setup.

- **Copy:** Licences decide what can be switched on; permission sets grant it per person. People see only the apps they're allowed to: a clean model for modules per client and permissions per role.
- **Avoid:** A Setup area so large it needs its own search.
- Sources: [App launcher](https://developer.salesforce.com/docs/atlas.en-us.identityImplGuide.meta/%20identityImplGuide/identity_app_launcher_intro.htm), [How licences work](https://trailhead.salesforce.com/es/content/learn/modules/salesforce-licensing/understand-how-licenses-work)

### Linear

Issue tracking known for speed, keyboard use and a calm, dense interface.

- **Copy:** A command menu that can run any action in a few keys, ordered by the current view. Dense, but kept calm by hierarchy rather than white space. Refreshed without losing density.
- **Avoid:** Not much for admin or licensing to borrow.
- Sources: [UI refresh 2026](https://linear.app/changelog/2026-03-12-ui-refresh), [Behind the refresh](https://linear.app/now/behind-the-latest-design-refresh)

### Vercel dashboard

Developer platform dashboard with teams and projects.

- **Copy:** A team switcher at the top left, with favourites. One click switches between the team and project version of the same page. A sidebar you can resize or hide, and a bottom bar on phones.
- **Avoid:** Layout changes that come back again soon after.
- Sources: [Navigation rollout](https://vercel.com/changelog/dashboard-navigation-redesign-rollout), [Team and project switching](https://vercel.com/changelog/improved-experience-for-moving-between-your-teams-and-projects)

### Env Console today

Our console: a sidebar with page groups, Ctrl+K, a project and environment picker, 59 pages and many reports.

- **Keep:** Keep: the reports and how they're made, sortable tables everywhere, read-only by default with every change logged, demo mode, light, dark and phone layouts.
- **Fix:** Fix: one organisation per install, no modules or licences, three fixed roles, a menu that's grown long, and set-up done by hand in Settings.
- Sources: [Use cases](https://claude.ai/artifact/FxXZU4KrF738CLKBAZiowM)

## Principles

These were proposed with the review, then adjusted by the decisions of 13 December 2026: modules a client hasn't bought are **hidden** (not shown as locked), the switcher opens on the last client used, and density is a per-person setting.

- **Belong next to the Microsoft admin centers.** Fluent 2 tokens, spacing and controls, so it feels familiar to people who live in Power Platform and Microsoft 365. Our own accent colour and logo keep it ours.
- **One shell, three layers.** A global header (organisation, client switcher, search, alerts, assistant, person), a module rail on the left, then the page with a breadcrumb and tabs. Every module uses it unchanged.
- **The client is the main context.** A client switcher that opens on the last client used, then every client A to Z, with an 'All clients' view that adds everything up, as Lighthouse does. Account managers see only their clients.
- **Modules switched on in one place.** Admin › Modules shows each client's modules. A module a client hasn't bought is hidden from people working on that client; only organisation admins see every module, in Admin › Modules.
- **Home is what needs doing.** Open on red checks, failures, expiring items and act-by dates across your clients, then the trend. Facts first; the score sits beside them.
- **One table, one report pattern.** Every list has saved views, column choice, filters and export. Every report has the same 'how this was worked out' section and an estimate label.
- **Admin like Atlassian.** Organisation-level directory, roles built from module permissions, audit log, licences, and data region, all under one Admin area.
- **Show you can be trusted.** Read-only badge, who changed what and why, where the data is stored, and a status page for the hosted service.
- **Fast from the keyboard.** Ctrl+K reaches pages, clients, environments and actions. Standard Fluent controls, compact table rows, and a per-person setting for more space.
- **Accessible everywhere.** WCAG 2.2 AA, light, dark and high contrast, and a phone layout with a bottom bar for the main actions.

## Avoid

- Two versions of a page side by side (new and classic)
- Sideways chains of panels that lose your place
- Set-up that must finish before anything shows
- A single grade with no facts behind it
