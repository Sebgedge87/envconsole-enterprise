# Admin Console: user guide

Written page by page as each page is built. Examples use made-up names (Example Manufacturing Ltd, Sam Example).

## Local demo
Run `npm run demo` and open http://127.0.0.1:4851 on the same computer. Choose **Example Manufacturing · Demo**. Open the health checks (including Advisor and Synapse Link) for DEV, UAT or PROD, review Value delivered, Release wave impact, Tenant capacity and Security advisories (MSRC), then switch workspaces for Tenant, Business Central, SharePoint and Azure. All readings are fictional. The demo refuses changes to Microsoft systems and has no sign-in, live news collection or scheduled jobs. Console records disappear when the process stops. Downloaded files remain on the computer.

## Home and Overview
Choose a client, then use **Workspace** beside the client name to change the page, sidebar and search results together. **Power Platform** groups pages by task. Select a heading to collapse it. **Tenant** groups Capacity with Licences. Other workspaces depend on your permissions and the selected client’s add-ons.

Admins choose **Administration** from their profile to see permitted settings. Use **Modules** to enable the client’s add-ons and check the relevant modules are on. Everyone can open **Your settings** from their profile.

For daily failure charts, open **Run history** and **Background jobs** for seven days in the environments to compare. Overview uses saved counts only. Each chart covers seven UTC dates including the read day. Readings with different end dates appear separately. Missing, capped or unavailable sources are left out. A trace and a job can relate to the same incident. **Cycle** moves between failure types every eight seconds. Choose a type or **Pause** to stop. Hovering over the charts or focusing them holds the display. Reduced motion turns off automatic cycling and animation.

**Switch tenant** (the client name with the ⇄ icon) in the header opens a drop-down list. Next to it, the area drop-down moves between Power Platform, Tenant, Business Central, SharePoint, Azure and Assistant & MCP. Microsoft sign-in is under your name, top right (**Microsoft account…**). When a report, function or health check finishes, a notice appears in the bottom-right corner with **Open** to go back to it. To delete a client, open it under Clients, choose **Delete this client…** and type its id: this removes its environments and everything the console keeps for it, and forgets your sign-in to its tenant. Nothing changes in the client's own systems. The list with recent clients first. Search by name or, for client managers, tenant ID. Press Enter for a single match. In the local console choose **Sign in** or **Account** beside the switcher to sign in to this tenant or switch your default Microsoft account. Hosted sign-in is managed by Microsoft Entra.

**Home** opens all clients. **Overview** opens the selected client, or all clients if none is selected. Use **Your settings → Menu** to choose which work pages appear. Ctrl+K also finds authorised pages you have hidden. Administration and personal settings remain in the header.

Home lists the clients you can see. Choose a tile to filter the list, a client name to see its environments or a count to open the relevant page. **All clients** takes you back. **Refresh** reloads saved information without contacting client systems.

- **Approvals waiting** counts pending requests. The chart shows requests raised over seven days, including those already decided. Use the left and right arrow keys to read points.
- **New flow failures** counts failed cloud flows started since midnight UTC, up to the last reading. Open **Flows & plug-ins** to update it. The environment table shows seven days of failures.
- **Red findings** shows confirmed red findings. With no confirmed reds it shows **Not checked yet** while coverage is partial. The table includes red and amber findings from the latest completed Dataverse checks. Alerts have no data source yet.

With a client chosen, the Overview also shows a tile from each page that keeps results. Each tile reads only what the console has already kept, so opening the Overview never contacts the client's systems. A tile shows **Not run yet** until its page has been run once, and says so if it can't be read; the others still show.

- **Health score**: the lowest score from the latest complete check in each Dataverse environment, with its trend and the number of red findings.
- **Failed flow runs**: failed cloud flow runs over the last seven days, from the last read on Flows & plug-ins.
- **Database storage**: database storage across environments, with the trend and growth a month, from the daily capacity readings.
- **Changes this week**: customisation changes over the last seven days, from What changed.
- **Page load**: the time 95% of pages load in, for the slowest environment in the latest month read on Usage & performance.
- **Expiring & broken**: what has ended, stopped working or ends within 30 days, from the latest check.

Under the tiles, a chart for each breakdown: findings by environment (red and amber stacked), failed runs, storage and page load by environment, and what is expiring. **Open →** goes to the page.

Use **Arrange tiles** to change the order, choose **Wide** for a two-column tile where space allows, and choose **Shown** or **Hidden** for each tile. Save each layout separately for Home and the client view. You see only the tiles for pages you may open.

## Business Central
Choose **Business Central → Environments** to compare environment type, version, country and status. Refresh reads the client’s Business Central admin centre and needs permission to list environments.
Choose a source environment below the table. **Apps and updates** shows publishers, extension types, available versions, upgrade timing and storage where the admin centre permits it. If listing is refused, add an environment to this client with its exact Business Central name.

**Health** shows the score, evidence, recommendations and estimated effort. Save a monthly review to record a new reading for this month, replacing any earlier reading for the month. Progress compares with the previous saved month. The Excel review contains internal information.

As well as users with SUPER, **Health** has a **Wide permission sets** check: enabled users holding sets that give wide access without being SUPER (D365 FULL ACCESS, D365 BUS FULL ACCESS, D365 BUS PREMIUM, SUPER (DATA), the security sets, extension management and RapidStart). It's amber with more than 3 such users or more than 1 who can manage security, and red in production with more than 10, or more than 3 who can manage security. Database size per company or per table isn't shown: Business Central has no standard API for it (the admin centre's storage per environment is under **Apps and updates**).

**Users** lists all-company and company-specific permissions separately. The Entra match uses the sign-in name. Its date is the last successful sign-in across applications. Use **Compare** to review another environment’s versions, apps, extensions and permission sets. Check coverage warnings before interpreting missing items.

**Usage** reads monthly telemetry. A client manager can enter the Application ID from Application Insights. It needs read access to the resource. Page load times are in milliseconds. A missing sign-in count means telemetry was unavailable.

## Weekly digest

Open **Health and monitoring → Weekly digest**. With Support view run permission, choose **Collect this week** to read the original public feeds for the past seven days. A new collection replaces the edition for the same Monday. If every feed fails the saved edition is retained. Collection is manual. Nothing is emailed or scheduled.

**Read Message Center** checks recent posts on the selected client’s Graph connection. It needs ServiceMessage.Read.All. Review the last check date and act-by dates. Saved editions are rendered with the latest saved notices and release plans, so a later export can differ from an earlier one.

Select a week and an audience. The team, role and department views can include internal information. The client view uses the chosen environment’s latest Support view discovery. Check the audience and content before sharing. Download Word or Markdown for the selected view. Print includes the page’s Message Center section.

## Release wave impact

Microsoft replaced its release planner and the twice-yearly release waves with the **AI at Work roadmap** in late 2026: one roadmap, updated all the time, for Dynamics 365, Power Platform, Dataverse and Microsoft 365. Items move through In development, Rolling out and Launched, and give a month for rollout. The console now uses it.

Open **Change and release → Release wave impact** and select a Dataverse environment. Take a discovery snapshot in **Support view** first. With run permission, choose **Fetch from Microsoft** to read the roadmap's public feed, or export the roadmap from its site as CSV and import the file. Only Dynamics 365 and Power Platform items are kept. An old release planner download (Excel or CSV with Product name and Feature name) still imports. Importing replaces the list for this client.

Choose a look-ahead period. The results match Microsoft products and components in the snapshot. Check the snapshot date and any missing data. Related Message Center posts appear when the saved notice mentions the feature. The automatic-only filter affects the table. Word and Excel include all matches for the environment and period. The Word report also has a **Timeline** after the summary: the same month-by-month view as the Roadmap page, with this environment's features and Microsoft's planned changes and retirements from Message Center for the period. The combined Excel export requires complete discovery for every Dataverse environment.

## Roadmap

**Roadmap** (Change & release) shows month by month what Microsoft is changing that affects this client. It only uses what the console has kept, so load the roadmap on **Release wave impact**, read Message Center, and run discovery in **Support view** first.

- **Features**: items from the AI at Work roadmap that affect at least one environment, matched to the apps and components in its latest discovery snapshot. Each shows once, with the environments it affects, its status, and whether it turns on automatically. Most roadmap items give a month, not a day.
- **Retirements**: Message Center posts about something being retired or deprecated, at their act-by date. Retired Microsoft products still installed (such as Project Service Automation) are listed first, under **Now**.
- **Changes**: Message Center posts where Microsoft plans a change or gives a date to act by.

Choose the period (6 to 24 months) and what to show, and **Download Excel** for the list. A note names any environment with no discovery snapshot, where features can't be matched.

## Value delivered
Monthly comparisons use completed licence reviews from Licences & activity, finished months saved by Usage & performance, whole UTC days seen in uncapped Run history reads and monthly captures from Business Central. Open those pages regularly to build history. Flow success covers only recorded days. Business Central needs the add-on and two successful captures. Licence savings assume a drop in holders represents paid licences released. Check billing before using that figure.

Open **Health and monitoring → Value delivered** and choose the first and last months. For each Dataverse environment, the latest completed full review before the period is the baseline. If none exists, the first completed full review in the period is used. Compare it with the last completed full review in the period. The report looks back through the latest 100 saved runs per environment. A dash means there is no comparison.

Only red or amber checks that turned green count as fixed. Skipped checks do not earn savings. Administrators can edit the estimated weekly minutes per fix and hourly cost per client. A zero hourly rate omits the cash estimate. Review the assumptions before sharing Word or Excel files. The CSV contains the underlying improvement figures.

## Azure
Choose **Azure → Health and expiry**. Add the subscription as an Azure environment on the client first, using its subscription ID as the address. The connection needs Reader access. **Health** lists counts, subscription score, daily score history and findings, with at most 50 detailed checks per resource type; optionally pick a Dataverse environment to highlight resources linked from Dataverse service endpoints. **Resources** lists the subscription's resource-level inventory, read with one Azure Resource Graph query (or per subscription through Resource Manager when Resource Graph is refused). With more than one subscription, **Every subscription** lists all of the client's resources in one query, with counts by subscription and type. **Key Vault** lists enabled secret and certificate metadata for up to 50 vaults (never secret values). Export the subscription review to Excel (**Export to Excel**) or download a **Client Word summary**. Missing access or an unavailable check can leave gaps even when the table is empty.

## SharePoint
In Storage, select a folder to see its subfolders and direct file totals. Use the folder path to return. Health charts show up to 90 complete daily scores after two readings. **Client Word summary** refreshes the site and omits raw evidence. Review before sharing.
Select **Review site** to read storage, access and health. The inventory shows the owner and activity date when the Graph usage report identifies the site. Unknown activity is distinct from inactivity. Storage readings are kept once per UTC day for each reviewed site. A projection needs at least seven days of history, a known limit and positive growth.

**Access and sharing** shows site groups, guests, sharing links and items with unique permissions. Expand **View access** for the assigned roles and item creator/last-editor details. People with the SharePoint change permission can request removal of sharing links or guest access once the site is added as a SharePoint environment under **Admin → Clients**; removals always require a reason and wait for approval before Microsoft Graph or SharePoint is updated. Check sample limits and errors before interpreting gaps. **Health** includes the tenant sharing context separately from the site score. **Export to Excel** rereads the site and includes personal data. Keep the workbook internal.
Choose **SharePoint → Sites** to search visible sites by name or address, check dates and open a site. This uses Microsoft Graph site search and requires site read access. Personal OneDrive sites are excluded.

## Assistant
Choose **Assistant & MCP → Assistant**. Select a suggested question or type a topic to find saved Overview readings. The assistant matches keywords locally and links to the source pages. It does not send data to a model.

Under **Read client data**, start with **List environments**, then enter a returned name in the tool you need. Saved queries use the current client. Health queries use complete full runs. **Compare live** reads the selected Dataverse environments immediately. Open **Live record investigation** for flow runs, failed steps and plug-in logs where permitted.

## MCP connector
Choose **Assistant & MCP → MCP connector**. Use **Test connection** to check tool discovery. A trusted MCP client needs the displayed Streamable HTTP endpoint, the console’s authentication and the **x-client** header shown. **client_overview** takes no arguments and returns permitted overview readings for that client. Keep local mode on the local machine.
Test connection lists the permitted tools. Depending on your access these include environments, health summaries and findings, release waves, Message Center, weekly digests, expiry, configuration changes, live comparisons, improvements, monthly audits, page performance, open alerts (including Azure, Synapse Link and MSRC), security advisories and disclosures, saved capacity readings and the risk register. Only compare_environments contacts Dataverse. Review what your MCP client sends to its model provider before connecting.

## Health check rules
Health check › **Rules** sets this client's own rules. For any check you can turn it off (it isn't rated or scored), make it never better than amber or red, change the points it costs, or raise it to amber or red when the count it finds goes over a number you choose. Choose **Preview on the latest run** to see the score now and with your rules, and which findings change. A client admin saves the rules; they apply from the next run and never change what is read. A finding changed by a rule says so on the page and in reports.

## Health check reports
Select a finding's name to see it in earlier runs: the date, rating, change and what it found each time. This uses the saved summaries only.

The **Word** and **HTML** health reports are the original console's full report. When you download one, the console runs a full read-only check of the environment just for that file. The Word report has the executive summary, current state, both rule sets, suggestions, Appendix A (every finding) and Appendix B (the evidence for each). The HTML report is an interactive dashboard: score, areas and findings you can filter. The evidence goes into the file only; the console doesn't keep it. If the environment can't be read, you get the summary report from the last saved check instead.

**Power BI** (Health check › Power BI project) is a full health check report with the data inside: score, areas, every finding and its evidence, for each Dataverse environment. It doesn't connect or refresh; download a new one for newer results. Keep it with the client's other documents.

**Advisor** shows Managed Environments governance settings and Power Platform Advisor recommendations (read-only). When you select more than one environment in **Run health check**, the console queues them sequentially on the server so closing the browser tab does not stop remaining environments; use **Stop queue** to cancel pending environments.

**Synapse Link** shows Azure Synapse Link and Fabric data export profiles, per-table synchronisation state, failures, stale tables (no sync for over 24 hours) and the last synchronisation time (read-only). Failed profiles or tables and stale or paused tables also raise alerts in the **Alerts** centre.

## Browsers without XSLT (Edge 159, Chrome 158)
Edge 159 and Chrome 158 no longer run XSLT, and Edge 159 is now widely rolled out. Microsoft's message MC1592704 says these legacy screens degrade as a result: the old Advanced Find and the report viewer in Power Apps, and the Form Editor and Manage Roles in Dynamics 365 on-premises. Microsoft isn't updating them and points to modern advanced find, the modern form designer and Power Platform environment settings.

The health check's **Deprecated Microsoft products** check now counts the client's own classic (SSRS) reports. The **Classic background workflows** advice recommends moving them to Power Automate cloud flows. **Real-time workflows** remain a valid choice where logic must run inside the save.

What we recommend to clients:

- Move classic reports to Power BI or Power BI Report Server (PBIRS), or to documents made by Power Automate flows. Move classic background workflows to cloud flows.
- Don't recommend turning XSLT back on through browser flags or the browser policy, except as a **temporary workaround** together with a plan to move to the alternatives as soon as possible. Microsoft supports the policy for Power Platform only until August 2027.
- If a client asks why: XSLT in the browser is an insecure, often-targeted technology. Automated agents now probe systems daily, rather than an attacker having to pick a system out. Keeping it on works against Cyber Essentials and ISO 27001 obligations, for the client and for us. Firefox still runs XSLT for now, but Mozilla says this is to give people time to move, not because its version is secure.

## Reports
Use the client Word summaries for Business Central, Azure or SharePoint to share priorities and recommended actions. Check coverage first. Partial results omit the overall score.
Word and HTML reports carry your branding: your logo and product name in the page header on every page, and the client's logo with a "Prepared by … for …" line on page 1. Logos come from Settings › Branding and Settings › Clients.
Search by name, module or format and choose an audience. Tenant workbooks download here. Business Central and SharePoint link to the workspace so you can select an environment or site. Review personal information before sharing.
Menu: Shared › Reports.

Every report you can make for the chosen client, gathered from the pages you may open. Filter with **For your team** or **For the client**.

**Once a day.** A report that reads Microsoft is made once a day. Downloading it again the same day gives today's copy, and a note says when it was made. Choose **Refresh** on that note, then **Yes, read again**, to read Microsoft again and replace today's copy. Reports made from kept results (such as a saved health check) are always current. Live pages, alerts, administration mode checks and the checks before a change always read fresh.

**Client report pack.** The card at the top makes one zip for a month. Choose the month (last month to start with), who it's for (**The client**, which holds only reports marked for clients, or **Your team**, which holds every report) and the environments, then **Download the pack**. The zip holds:

1. **Executive summary and contents** (Word): the health score and its trend, the areas that need attention with their breakdown, an "at a glance" table of the overview figures, the list of files in the pack, and the reports left out and why.
2. Every report you may make that has something to report on, numbered in order. Reports made per environment are made once for each environment you chose.
3. **Left out and why**: reports made on their own page, reports with nothing to report on yet (run their check first), and any that couldn't be made, each with the reason.

The pack only uses what the reports already use: it never runs a check, and making it never changes a client's systems. It can take a few minutes. The pack is also in **Report delivery**, so it can be made monthly for the month before.

- Reports with a **Download** button are made on demand. Choose the environment, month, period or format where asked, then choose **Download**. If a report has nothing to be made from yet (for example **Expiring & broken**, the **Health check report**, the **Monthly service** reports or **Configuration discovery**), it says so and offers **Run and download**: choose the environments where asked, and the console runs the check (progress shows at the bottom of the screen and carries on if you change page), then downloads the report. Only people allowed to run the check see this.
- Reports that need choices made on their page (the **Data dictionary**, the **Delete & update check** and the role reports) open their page when you choose the card.

Reports so far: Health check report (Word or Excel), Health checks for Power BI, Capacity, What changed, Configuration discovery, Expiring & broken, Usage & performance, Data dictionary, Delete & update check, Role change record, Security roles workbook, Background jobs, Run history, Solutions, Apps & features, Quotas & limits, Customer Insights – Journeys, Updates & hotfixes, Versions & changelog, and the records made on Connection handover, User settings, Data checks, Linked records, Environment compare and Solution compare. Making a report reads the client's systems only where the report says so (Capacity, Usage & performance); it never changes them.

## Table views
On Overview and Licences, choose **Columns**, give the view a name, move columns with the arrows and adjust widths with the sliders. **Save view** applies it. Reopen **Columns** to switch views, update or delete the active view, or restore **Standard layout**. Layouts are personal to this browser. Saved views keep column order and widths only.

Pages that read from Microsoft show **Read from Microsoft 10:42 today** under the title, so screenshots and reports show how old the figures are. **Refresh** beside it reads everything on the page again. Pages that only show the console's own records don't show the line.

Every table has **Download Excel**: it saves the rows as they're shown, filtered and sorted, with the columns in their current order. The workbook is built by the console from what the page already holds; nothing is read again from Microsoft. Text that starts with = + - or @ is saved as text so Excel never runs it.

## Action dialogs
Review the target and details before submitting a change. Approvals, role changes, flow switches, environment edits and administration use dialogs. Search, navigation and personal display choices take effect directly.

## Flows & plug-ins
Menu: Power Platform › Apps & automation › Flows & plug-ins.

Every Dataverse environment of the chosen client, side by side. Pick what to show with the pills: Cloud flows, Classic workflows, Business rules or Plug-in steps. Only your own are shown; tick **Show Microsoft and system items** to see Microsoft's as well.

Each row is one item, and each environment has a column with a switch showing whether it's on there.
- **—** means the item isn't in that environment.
- **Differs** marks a row that is on in some environments and off in others. Tick **Only where environments differ** to see just those.
- The line under the name says who owns it, or for a plug-in step, whose account it runs as. It also says who changed it last and when.
- **Owner's account is off** means the owner's account has been turned off, so the flow may stop working.
- **N failures** counts the failed runs in the last 7 days. Cloud flows, classic workflows and asynchronous plug-in steps have counts. Synchronous plug-in steps and business rules leave no run history, so they have none. If an environment's run history can't be read, a note above the table says why.
- The column head says how many are on.
- If an environment can't be read, its error shows at the top and the other environments still show.

**Changing one environment.** Click a switch and review the item and environment in the dialog. In production, or for a riskier change, you need a reason and someone else's approval. Otherwise the change is made straight away.

**Changing several.** Tick rows (or **Select all shown**), then choose the environments with the pills and click **Turn on** or **Turn off**. Only the items that aren't already in that state are sent. A change in two or more environments always waits for someone else's approval, even when none of them is production.

**Whole environment.** **Turn everything off…** turns off all your own flows, workflows, business rules and plug-in steps in one environment. **Turn everything on…** turns them all on. **Turn back on…** turns on exactly what Turn everything off turned off, and nothing that was already off before. You see the list first. Each of these always needs a reason and someone else's approval.

Once a request is approved it's carried out straight away, as the person who asked, and the result shows on Approvals. Every change is in the audit log, with who asked and who approved.

## Connections & variables
Menu: Power Platform › Apps & automation › Connections & variables.

**Environment variables.** Each variable's value in each environment.
- A value marked **default** means no value is set in that environment, so the default is used.
- **No value** means there's no value and no default.
- **Not here** means the variable isn't in that environment.
- **Differs** marks a variable whose value isn't the same everywhere.
- The column head says how many have no value.
- A secret shows as **Secret (Key Vault)**: its value stays in Azure Key Vault and isn't read or set here.
- **Used by N flows** lists the cloud flows that name the variable. Up to 500 flows are checked per environment; a note says when there are more.

To set a value, click **Edit** in the **Actions** column. Choose the target environments in the dialog. The first selection fills the editor with its effective value. Check the full existing values, enter the new value and give a reason where required. Choose **Set the value** or **Ask for approval**. The new value applies to every selected environment. Cancel closes the dialog without sending the change. Setting a value in production needs approval. Setting it in two or more environments always waits for approval, and the button says **Ask for approval**.

**Connection references.** Whether each one has a connection in each environment, who owns it (and whether their account is off), and which flows use it. A reference with no connection stops its flows running. The column head says how many aren't connected.

Tick **Only problems** to see just missing values, references with no connection, and items missing from an environment.

## Approvals
Menu: Approvals, with a count of requests waiting for a decision.
Anyone who can see the client can open this page and see all its requests. Only approvers see **Approve** and **Turn down** on other people’s waiting requests.

**On a local install** (the console on your own PC) only you use it, so you approve your own changes: your waiting request shows **Approve and apply**. A reason is still needed where the environment asks for one, and the audit log records the change as self-approved. On the hosted console, someone else always approves.

**Two approvers.** Restoring a production environment from a backup needs two different people to approve it, neither of them the person who asked. The first approval leaves it waiting, and Status shows who has approved so far; it's carried out when the second person approves. This applies on a local install too, so a single-person install can't restore over production: do that in the Power Platform admin centre.

A request is needed for:
- managed role changes and undo, and high-risk privileges in any environment;
- medium-risk changes in production;
- high-risk changes anywhere;
- every change in two or more environments (a batch);
- every whole-environment change.

- **To approve or turn down:** add a note if you like, then click **Approve** or **Turn down**. You can't decide your own request.
- **Approved changes** are carried out as soon as they're approved. Each environment shows **Applied**, or **Failed** with what went wrong. After a failure, the person can ask again.
- **The person who asked** can click **Cancel my request** while it's still waiting.

## Licences
In **Licences & activity**, choose **Activity and reclaim** to compare Graph licence holders with monthly Dataverse sign-ins. Select 4, 6, 12 or 24 months including the current month. Finished months are cached for this client. The review uses the last three complete months for average days and checks 90 days of inactivity. Missing reads can hide usage. Confirm actual work and use outside tracked environments before taking action. The Excel export contains personal data. No licences are reassigned.
Use **Show all licences** to include products outside Dynamics 365 and Power Platform. Enter extra people under **People needing it** to compare demand with spare seats. Demand and unit costs stay in this browser for this user and client. **Show** lists holders and marks accounts that are turned off.

**In each environment** uses Dataverse account data. Enabled people have read/write access and no application ID. Other accounts include application users and all remaining access modes. The licence breakdown uses Dataverse licence types. A dash means the count was unavailable. **Refresh** reads the figures again.

## Role builder
For an emergency change to a managed role, preview the change, type the exact role name and choose **Review managed changes**. Check the warning about the unmanaged layer, give a reason and ask for approval. Once the fix is in the solution, remove the active customisation from the role’s solution layers. Protected roles remain locked.

Approving a request runs it once as the requester. Check **Approvals** for the outcome. If privileges changed while waiting, review the role and plan again. Use **Changes made here** to download the record or undo a change. Undoing a managed role change also requires approval.

## Capacity

Choose **Tenant capacity report** for all environments returned to the current connection plus registered Dataverse environments. The report deduplicates Power Platform IDs. Database, file and log totals use reported MB. Where the connection can read the Power Platform licensing API (`api.powerplatform.com/licensing/tenantCapacity`), each storage tile shows how much is used, a bar of the allowance used (amber from 80%, red when over), how much is **remaining** with the percentage remaining (or how much and what percentage **over**), and the **Total** allowance. For example: log 2.4 GB used, 1.3 GB remaining · 35% remaining, total 3.7 GB. The Word report's allowance table and the Excel **Tenant** sheet show the same, and the Power BI project has a **PercentRemaining** column (negative when over) (and flags any overage at the top of **Suggested storage reductions**). Use the **MB** and **GB** pills beside **Refresh tenant** to show sizes in megabytes or gigabytes (1 GB = 1,024 MB) in the tiles and both tables; the console remembers your choice, and downloads stay in MB. The report also checks the latest user sign-in across each readable Dataverse environment and lists **Suggested storage reductions** — flagging non-production environments (Dev, UAT, Sandbox, Trial) with no sign-in for more than 6 months for backup and removal review, alongside high log storage, non-production share, system job history, attachments and large measured tables. Missing readings are excluded. Select an environment name to filter the table list. A zero is a measured zero. A dash means unknown. Daily counts exclude private and intersect tables.

**Add measured table sizes** populates per-table database, file and log sizes automatically where Microsoft exposes them. Where Microsoft only provides them in the Power Platform Admin Center, download the CSV template keyed by Power Platform environment ID and table logical name, or select an environment and import a table storage CSV downloaded directly from Power Platform Admin Center. Leave unknown sizes blank. Measurements are temporary, do not replace environment totals and are never inferred from record counts.

Download **Word (with charts)** for embedded storage and allowance graphs, recommendations and top 25 tables per environment, **Excel (with chart)** for all rows, allowance summary and a native stacked bar chart, **Power BI (offline)** for a self-contained `.pbip` project (`Capacity.pbip`) with GB/MB measures, allowances and recommendations, or **HTML BI report (offline)** for an interactive single-file dashboard with live MB/GB switching, charts, search and print-to-PDF. Completed tenant snapshots are saved automatically per client in the console's own storage for 30 days (older snapshots are pruned automatically) with no extra storage setup needed; use **Saved snapshot (30-day history)** to open an earlier day, or choose **Refresh tenant** for a new reading.
Choose the environment and **Download Excel** to get the latest capacity, growth projections when available, saved readings and largest tables. Storage figures are in MB.

## Background jobs
Choose the environment and the period (last day, 7 days or 30 days). The tiles count failed jobs, jobs waiting, jobs waiting over an hour and jobs running over two hours. The table lists each problem job with its type, when it was created and Microsoft's message; the job name opens it in Dataverse. **Download CSV** saves the list. The page only reads: cancelling or resuming a job is not offered yet.

## Run history
Choose **Custom** for an inclusive range of UTC dates up to two years. Recurring errors group failures by component and first error line, with the owner when available and the latest recorded outcome.
Use the chart selector for daily volumes, failures or 95th-percentile duration. The heatmap groups failures by weekday and UTC hour. Choose a populated cell to filter the detailed run and trace tables. Clear the hour to return to the period. The CSV covers all failures for the period. **All environments Excel** exports recurring errors, flow runs, plug-in logs and read status for every Dataverse environment in this client.

Choose the environment and period. The tiles show flow runs and how many succeeded, failed flow runs, plug-in errors, and whether the plug-in trace log is on (if it's off, plug-in errors aren't logged). **Failures per day** charts failed flow runs and plug-in errors together. **Failing most** ranks flows and plug-ins by failures, with the last error. The two tables list each flow run and plug-in log with the error behind it; untick **Failures only** to see everything. **Download CSV** saves the failures. Authorised operators can request a change to plug-in tracing with a reason and approval.

## Solutions
Every solution in every Dataverse environment of the client, side by side: the version, **M** (managed) or **U** (unmanaged), and when it was installed or last updated. Rows marked as differing aren't the same everywhere. Microsoft's solutions are hidden until you tick **Show Microsoft solutions**; pick publishers to narrow the list. **Download CSV** saves the table. Read only.

## Apps & features
Which Microsoft apps (Sales, Customer Service, Field Service and so on) each environment has and at what version, its model-driven apps, and which product features and settings are on. Use **Show** to switch between them. Tick **Only where environments differ** to find what's set up differently. **Download CSV** saves everything for every environment. Read only.

## Environment compare
Pick two environments and the sections to compare, then **Compare**. Each section is read from both: settings, Microsoft and model-driven apps, solutions, processes on or off, the data model column by column, security roles and their privileges, environment variables, connection references and Power Pages sites. The tiles show how many differences each section has; click one to jump to it. **Show** narrows to what's only in one environment or set differently. A section that couldn't be read says why; the others still show. **Download CSV** saves every difference. Read only.

## Solution compare
Pick the two environments (**From** and **To**) and a solution, then **Compare**. Every component of the solution is matched between the two: forms, views, scripts, flows and the rest are compared line by line where they can be. The tiles count what is different, what was changed directly in a managed environment (an unmanaged change, which hides what the next import brings), what is only in one environment, and what is the same. **Show** narrows the table; **View diff** opens one component's definition, with lines only in **From** in red and lines only in **To** in green. **Download CSV** saves the list. Microsoft's own solutions are left out of the list unless you tick the box. Environment compare links here with both environments chosen. Read only: removing an unmanaged change will be offered through Approvals.

## Deployment readiness
Pick the environment you're deploying to and **Check**. The console looks for connection references with no connection (blocked), environment variables with no value, unmanaged changes that could override the deployment, and unmanaged solutions in a managed environment. To check a particular deployment, also pick the source environment and one of its solutions: the check then compares the solution's version, the other solutions it needs, and any new environment variables and connection references. A check that couldn't be completed says so, and the result isn't a full go-ahead. Microsoft still checks everything again during import. Read only.

## Versions & changelog
In **Change & release → Versions & changelog**, see every solution import, upgrade, update and uninstall in each Dataverse environment, from Dataverse's own solution history. It only reads.

Choose how far back the history goes (30 days, 90 days or a year). **Download Excel** saves all four tables.

- **Last good versions**: for each of your solutions in each environment:
  - the latest import and whether it worked;
  - the version in place (the latest import that worked);
  - the version before it, to go back to;
  - which other environments have that version installed now.

  Solutions whose latest import failed come first. Microsoft's own solutions are left out (they're updates; see **Updates & hotfixes**).
- **Versions by environment**: your solutions as rows and environments as columns, with the ones that differ marked.
- **History**: every operation, newest first, with its result and any error. Filter by solution.
- **Daily picture**: each day **What changed** found changes in an environment, with how many were added, changed and removed, and in which areas. Select the day to open that month in What changed. Days with no changes aren't listed. These come from the console's own records, so nothing extra is read from Microsoft.

**Going back** isn't done by the console. Export the last good version from an environment that has it and import it in Power Platform. Dataverse won't import a lower version of a managed solution over a higher one, so raise the version number when exporting, or uninstall and reinstall (which deletes the solution's data). Take a backup of production first.

## Updates & hotfixes

**Updates & hotfixes** (Change & release) shows what Microsoft has changed, or will change, in the client's environments. It only reads.

- **Dataverse version by environment**: each environment's version. Microsoft updates environments on its own schedule, so one can be behind for a while; those are marked **Behind**.
- **Business Central** (with the Business Central add-on): each environment's version now, the update selected or available, its scheduled date, the date it must be taken by, the update window and any app updates waiting. Reading these needs the Dynamics 365 or Business Central administrator role.
- **Message Center**: posts for the tenant that plan a change, need something fixed, are major changes or have a date to act by, closest date first. Needs ServiceMessage.Read.All in Microsoft Graph.
- **Microsoft updates applied**: Microsoft's own solutions updated in each Dataverse environment, from the solution history, with the latest update of each and whether it worked.

Dates within 14 days, or passed, show red; within 30 days, amber. **New** marks what wasn't there at the check before.

Choose **Check now** to read everything (it needs the check permission, which consultants have), or wait for the check every Monday. Each check passes failed Microsoft updates, Business Central updates to take within 14 days and Message Center actions due within 30 days to **Alerts**.

## What changed
The console takes a picture of a Dataverse environment and compares it with the one before: solutions, components, the data model, settings and apps, and processes turned on or off. Pick an environment; the month shows as a calendar, with the number of changes on each day. Click a day to see its changes: what was added, changed or removed, which solution or publisher it belongs to, and who changed it, where known. Under the calendar, the month is rolled up, with who and which solutions changed most. **Take today's picture now** records today, and **Download Excel** saves the month. A picture is also taken every day by the schedule (see [Schedules](#schedules)); the line at the top of the page says when it last ran and when it runs next. The first picture is only a starting point, so changes show from the second one on.

**Microsoft's updates** show here too. When a check on **Updates & hotfixes** (or the weekly one) finds a Microsoft solution update that wasn't there at the check before, it is added to What changed on the day Microsoft applied it, as a changed solution by "Microsoft", with the new version and whether it worked. Each update is added once. The first check only sets the starting point, so updates show from the second check on.

**Snapshots** are a lighter capture of the solutions and custom processes (on or off), kept as a timeline of the last 30. Take one before and after a release, then click a snapshot to see what changed since the one before. Both only read the environment; the pictures are kept by the console.


## Support view
Support view keeps an inventory of one Dataverse environment for the people who support it. **Discover now** takes a snapshot: the solutions, which components came in which solution, who last changed each one and when (where Dataverse records it), the custom tables and columns, and the failures of each component over the last day (flow runs, plug-in errors and failed background jobs). A snapshot is also taken every day by the schedule (see [Schedules](#schedules)). Discovery only reads the environment; snapshots are kept by the console.

The page shows the latest snapshot's figures and three views:
- **Needs attention:** solutions that aren't on the approved list, changes made directly in a managed environment, and differences from the expected configuration.
- **Changes:** what was added, removed or changed since the snapshot before, with who and when.
- **Incident patterns:** failures per component over the last month, and whether they happen every time, keep coming back or happened once.

The **Approved list** says which solutions and publishers are allowed in the environment (Microsoft's always are), and which snapshot is the expected configuration. A client admin can change it, and each change is kept in the audit log. **Reports** download the last day, week or month, or chosen dates, as Excel, or as a zip that adds the same data as JSON for other tools. Both include the apps' data model and what changed in it over the period, and the zip adds `data-model-explorer.json` for the Data Model Explorer.

### Data model
Each snapshot also keeps the data model of the environment's model-driven apps: which tables each app uses, their record counts, the solutions they're in (with versions), the relationships between them, and the key columns (custom ones, lookups, the primary name and required ones). For every column, use **Data model › From apps**.
- **Tables by app** lists the tables with their records, apps and solutions.
- **Changes** lists what changed since the snapshot before: tables, columns and relationships added or removed, a column's type or required level changed, apps added or removed, tables joining or leaving an app, new solution versions, and tables growing fast (at least a fifth more rows and at least 1,000 more).
- Pick any **Snapshot**, and what it's **compared with**, to see an older version or the changes between any two.
- **Download for Data Model Explorer**, **Excel** and **Diagram** download the snapshot shown.

A client admin can choose which apps are modelled (**Choose apps**); the next snapshot uses the choice. Every app is modelled until then.

## Dependency impact
Pick an environment and a solution. The page checks each of the solution's components with Dataverse's own dependency checks and shows:
- **What it needs from your other solutions:** components that must already be in an environment before this solution can be imported there, grouped by the solution they come from. Import those first.
- **What it uses from Microsoft apps:** the Dynamics 365 apps and features the target environment must have.
- **What would stop it being removed:** components outside the solution that use something in it. Change or remove those first.

The **Impact diagram** draws this: the solutions it needs on the left, each line saying how many of their components it uses; the solution in the middle; and on the right the solutions whose components use it, which stop it being removed. Select a solution to pick out its line. On a phone, the diagram scrolls sideways inside its box.

Under **One component**, choose any component of the solution to see what uses it and what it uses, drawn as three columns with the same links in tables underneath. Use it before deleting or changing a column, form or flow. A large solution takes a minute, as each component is checked in turn. It only reads the environment.

## Linked records
See everything linked to one account or contact. Choose the environment, **Account** or **Contact**, then search by name, email or phone, or paste the record's GUID or its link from Dataverse, and choose **Find**. Choose **Show links** on a result.

For the record you see:
- a summary (owner, status, created and modified) with **Open in Dataverse** and **Download Excel**;
- **Points to:** the records its lookups point at, such as its parent account or primary contact;
- the records that point at it, grouped by table and relationship, with how many there are and the latest 50 of each. For an account or contact among them, choose **Its links** to move to that record;
- activities regarding it and activities it takes part in, and many-to-many links such as marketing lists;
- **Relationships with nothing linked**, hidden unless you tick the box.

Tables you have no permission to read show "Couldn't read" rather than stopping the page. System tables are left out. It only reads the environment.


## Duplicate records
Menu: Data › Duplicate records.

Active accounts or contacts in one Dataverse environment that share an email address, a phone number or a name. Choose the environment and **Accounts** or **Contacts**; filter by **Same email**, **Same phone** or **Same name**.

- Email addresses are compared without capitals or spaces. Phone numbers are compared by their last ten digits, so 01632 960001 and +44 1632 960001 match. Names are compared without capitals or punctuation; for accounts, endings such as Ltd, Limited and plc are ignored.
- Each group is one shared value. A group already found by email isn't listed again for phone or name, so the strongest match shows.
- **Its links** opens the record in Linked records, so you can see what each copy holds before deciding which to keep. The link icon opens it in Dataverse.
- Up to 20,000 active records are compared, the most recently changed first; the page says when there were more.
- **Download Excel** saves every group. The report is also on the Reports page and in the client report pack.

Reads only. Nothing is merged here.


## Merge records
Menu: Data › Merge records.

Merge one account or contact into another. Choose the environment and **Accounts** or **Contacts**, paste the id or Dataverse link of the record to **Keep** and of the one to **Merge into it**, and choose **Check**. **Merge** on Duplicate records fills both in, keeping the first record of the group; the swap button changes which one is kept.

The check reads only. It shows:
- anything that stops the merge, such as an inactive record or the same record twice, and warnings, such as the merged record being the kept record's parent or the two having different owners;
- **What differs**: each column with a different value. Empty columns on the kept record are ticked, so their values are copied from the merged record; untick any you don't want. Lookups can't be copied here;
- **What Dataverse moves**: how many records link to the merged record, by relationship. Merge points them at the kept record.

**Ask to merge** needs the Merge records permission and a reason, and always waits for approval on Approvals. Once approved, the console checks both records again, takes the ticked values as they are then, and calls Dataverse's Merge action once. The merged record is deactivated, not deleted; the audit log records both names and the values copied. A merge can't be undone from the console.

## Tenant security
Menu: Tenant › Tenant security.

The accounts that matter most if they're taken over, checked the way Cyber Essentials and similar schemes ask. Reads only.

- **Accounts** lists everyone in a privileged directory role (Global, Privileged Role, Power Platform, Dynamics 365, Exchange, SharePoint, User, Security, Application and Conditional Access administrators, and others), plus the accounts that own cloud flows or connection references in the client's environments, with how many flows each owns.
- For each account: whether MFA is registered and with which methods, which enabled Conditional Access policies require MFA of it (report-only policies don't count), and whether a policy covers all cloud apps. Red means neither; amber means one but not the other, or only some apps. Accounts whose names look like service accounts are marked, because a flow owned by a person stops when they leave.
- **Power Platform** says whether tenant isolation is on, and how many other tenants are allowed.
- **Download Excel** saves the list with the advice for each account.
- Needs the Graph permissions Policy.Read.All and AuditLog.Read.All (MFA registration also needs Entra ID P1). Where one is missing the page says so and shows what it can.
- Power Platform tenant settings (who can create environments and trials) aren't shown: Microsoft only offers them through a POST call that isn't one of the agreed read exceptions.

## Managed Environments
Menu: Tenant › Managed Environments.

Every Dataverse environment for the client, with its Managed Environments settings compared with good practice. Production is held to the full standard: a gap there is amber. In other environments a gap is grey, for information.

- **Managed**: whether it's a Managed Environment. The other settings only apply when it is.
- **Sharing limits**: whether canvas apps can be shared with security groups, and the most people an app can be shared with. No limit is a gap.
- **Solution checker**: Off, Warn or Block when solutions are imported. Block is good practice for production.
- **Usage insights**: whether the environment is in the weekly usage insights email.
- **IP firewall**: whether Dataverse only accepts requests from allowed IP ranges, in audit mode or enforced, and how many ranges. Run it in audit mode first, then enforce it.
- **Advice** lists each gap with what to change. Change these in the Power Platform admin centre.
- **Download Excel** saves every setting with its rating and advice. The report is also on the Reports page.

Reads only.

## Free up storage
Menu: Tenant › Free up storage.

Shows how much deleting old records would free in one Dataverse environment, then asks for it through approval. Choose the environment and a date at least 30 days ago; everything created before the date is counted.

| Clean-up | What goes | Storage |
|---|---|---|
| Audit logs | Every audit log entry before the date | Log |
| Finished system jobs | System jobs that succeeded, failed or were cancelled; waiting and running jobs stay | Database |
| Email attachments | Attachments on emails; the emails stay | File |
| Plug-in trace logs | Trace logs before the date | Database |

- **Records before the date** is counted live. Above 50,000 Dataverse won't count, so the page says "over 50,000".
- **Expected saving** is that share of the table's size as Microsoft last measured it, so it's an estimate. The Capacity page shows the real change a day or two after the delete.
- Tick what to delete and choose **Delete chosen**. A reason is always needed and it always waits for approval. Audit logs are deleted at once; the others run as Dataverse bulk delete jobs, which show on Background jobs.

Deleted records can't be brought back. Export audit logs that auditors need first (Audit explorer), and try this on a sandbox before production.

## Copilot Studio & AI
Menu: Apps & automation › Copilot Studio & AI.

Copilot Studio agents and AI Builder in one Dataverse environment.

- **Agents** lists each agent with its owner and status, how it signs people in, when it was published, and how many conversations it had in the last 30 days (with the last one). An agent with no sign-in is red: anyone with the link can use it. Agents never published, or published with no conversations in 30 days, are listed under Needs attention.
- **AI Builder** lists each model with its type, owner, and the credits and runs it used in the last 30 days, largest first, with the total.
- The tenant's included Copilot and AI Builder credits aren't available through an API the console can read; see Licensing in the Power Platform admin centre.
- **Download Excel** saves both lists. The report is also on the Reports page.

Reads only.

## Column security & sharing
Menu: Access & security › Column security & sharing.

Who can see secured columns, and how much is shared record by record, in one Dataverse environment.

- **Field security profiles** lists each profile with the people (and how many disabled people are still in it), the teams, and how many columns it opens. System Administrator opens every secured column to everyone with that role.
- **Secured columns** lists every column with column security turned on and what each profile allows (read, create, update). A column no profile opens is amber: only system administrators can see it, which is usually a set-up that was never finished.
- **Sharing** counts records shared directly with people or teams, by table. Over 100,000 on one table is amber and over 1,000,000 red: heavy sharing slows every access check and uses storage, and access through teams or business units usually works better. Dataverse can only count up to 50,000 at a time by table; above that the page shows the total instead.
- **Download Excel** saves all three. The report is also on the Reports page.

Reads only. Change profiles and sharing in Dataverse.

## Document locations
Menu: Data › Document locations.

The SharePoint folders Dataverse records point at (the Documents tab), checked in one environment. Reads only.

- **Folders** checks each record's folder through Microsoft Graph and lists the ones with a problem: **Missing** (deleted, moved or renamed in SharePoint, so the Documents tab shows an error), **No address** (its parent site or location record is gone), **No access** (the console needs the Graph permission Sites.Read.All) and **Couldn't check**. Up to 300 record folders are checked in one run.
- **Records with more than one location** lists records with two or more active folders. Files saved in the second folder are easy to miss; move them into one folder and deactivate the other location.
- **Sites** lists the SharePoint sites set up for document management, and which are inactive.
- **Download Excel** saves all three lists.
- Site storage, versions and sensitivity labels are on **SharePoint › Sites** (Review site).

## Code review
Menu: Apps & automation › Code review.

A review of the client's own code in one Dataverse environment, or in one solution. It reads the code and its settings only; nothing is changed.

- **Solution**: the whole environment, or one solution. With a solution, plug-in findings are matched by assembly name and Azure Functions are left out.
- **Summary** counts high, medium and low findings in each area, and says how much was read.
- **Findings** lists each finding with its severity, the component (and file, line or step where known), what was found and the fix. Choose an area to narrow it; information-only findings are hidden unless you show them.
- The areas:
  - **Plug-ins**: the assembly scan (framework, secrets, fixed addresses, old libraries), step set-up (run-as user, images with every column, duplicates), Update steps with no filtering columns, synchronous steps on Retrieve and RetrieveMultiple, the plug-ins failing most, and service endpoints and webhooks.
  - **JavaScript**: deprecated and removed client API with line numbers (as on Deprecated client script), synchronous requests, `eval`, secrets, fixed addresses and IDs, old jQuery, debug logging, and scripts no form loads.
  - **Cloud flows**, from each flow's definition: no error handling, loops with no concurrency setting, Do until with no limits, HTTP actions with a secret typed in and inputs not secured, fixed addresses, email addresses and IDs that belong in environment variables, connections not through connection references, and Dataverse triggers with no filter.
  - **Classic workflows**: real-time and background workflows, dialogs, and how many business rules are active.
  - **Custom APIs & connectors**: custom APIs anyone can call, and how custom connectors sign in (none, API key, user name and password, OAuth).
  - **Solution Checker**: the issues from each solution's latest Solution Checker run.
  - **Azure Functions**: function apps in the client's Azure subscriptions whose language version is out of support or soon will be, plain FTP and old TLS.
- **Excel** saves every finding; **Word** gives a client-ready review by area. The review is also in the report pack.
- **Not covered** says what the APIs can't show: Business Central extension code, canvas app formulas, and function app settings (which need a call the console doesn't make).

## Deprecated client script
Menu: Apps & automation › Deprecated client script.

Every custom JavaScript web resource in one Dataverse environment (Microsoft's own are left out), scanned for client API that Microsoft has deprecated or removed. Comments are ignored, so code that's been commented out isn't flagged.

- **Scripts** lists each file with deprecated calls, how many, how many are already removed (red, they fail today), and the forms that load it. A file no form loads is used from the ribbon, a web resource page, or not at all.
- **Calls** lists every call with its line, what to use instead, and the line of code.
- It looks for `Xrm.Page`, `parent.Xrm`, `getServerUrl`, the old `Xrm.Utility` dialogs and form openers, the old user and organisation context calls, `ClientGlobalContext.js.aspx`, the 2011 OData and SOAP endpoints, `crmForm` and `showModalDialog`.
- **Download Excel** saves both lists. The report is also on the Reports page.

Up to 400 scripts are read. The health check reports the main ones (Xrm.Page, getServerUrl, the 2011 endpoints) as findings; this page has the detail. Reads only.

## Mailbox health
Menu: Health & monitoring › Mailbox health.

Every mailbox in one Dataverse environment, for users and queues, with what needs attention listed first.

- **Approval**, **Incoming**, **Outgoing** and **Appointments** are the mailbox's own status in Dataverse: whether its email address is approved, and how the last test of each went.
- A mailbox needs attention (red) when its address isn't approved or a test failed; a warning (amber) when server-side synchronisation hasn't completed for over a day, or never has.
- **Synchronisation errors** lists warnings and errors that Dataverse logged for mailboxes in the last 7 days, newest first.
- **Email server profiles** lists each profile, its type and servers.
- **Download Excel** saves all three as sheets. The report is also on the Reports page.

Reads only. Approve or test mailboxes in Dataverse.

## Administration mode
Menu: Change & release › Administration mode.

Each Dataverse environment, whether it's in administration mode, whether background operations run, and when the console first saw it in administration mode.

- **Turn on** puts the environment in administration mode: only System Administrators and System Customizers can sign in. Tick **Also stop background operations** to hold flows, asynchronous plug-in steps and system jobs too. A reason is always needed; in production it waits for approval.
- **Turn off** lets everyone back in and starts background operations again. It's low risk, so it's carried out straight away (production still asks for a reason).
- Every hour the console checks, and an environment left in administration mode for 4 hours or more shows in the **Alerts centre**: a warning, or critical in production.

Every change is in the audit log.

## Deployment pipelines
Menu: Change & release › Deployment pipelines.

Power Platform Pipelines, read from the environment where Pipelines is installed (the pipelines host). Choose that environment; any other says it isn't a host.

- **Pipelines** lists each pipeline with its stages in the order a solution moves through them, and the environment each stage deploys to.
- **Runs** lists deployments asked for in the last 90 days, newest first, with status, who asked, when it started and finished, and any error.
- **Deploy** shows on a run that Microsoft has validated and is waiting to be deployed. It always needs a reason and waits for approval; once approved, the console asks Microsoft's pipeline to carry out that run. The console never imports solutions itself, and only validated runs can be deployed.

Every request, approval and result is in the audit log. Try it with a test stage before production.

## Backups & copies
Menu: Change & release › Backups & copies.

An environment's backups, and three changes: take a manual backup, restore from a backup, and copy an environment into a sandbox. Choose the environment first.

- **Backups** lists system backups (taken by Microsoft) and manual ones (with a label, who took it and any notes), newest first, with the date each is kept until.
- **Take a manual backup** asks for a label, for example "Before the December release". Nothing in the environment changes. In production it waits for approval; elsewhere it starts straight away.
- **Restore** on a backup overwrites the environment with that backup. Everything changed since then is lost. It always needs a reason and always waits for approval; in production it needs two approvers other than you (see [Approvals](#approvals)).
- **Copy into a sandbox** overwrites another non-production environment with either the settings and customisations, or everything including data. It always needs a reason and approval. Copies never go into production; restore production from a backup instead.

The console asks Microsoft to start the restore or copy; Microsoft carries it out, and the Power Platform admin centre shows its progress. Every request, approval and result is in the audit log. Try these against a sandbox before using them on production. Creating environments isn't offered yet.

## Data model
Check a list of tables against an environment. Type or paste one table per line (logical name, schema name or display name), or choose **Import Excel or CSV…** and pick the sheet and the column that holds the table names. The console reads the file and keeps nothing; only the table names are checked.

**Check tables** shows:
- which tables are there, with their plural name for the Web API, whether they're custom, activity or unmanaged, their ownership and how many relationships each has; for any that aren't found, the closest names in the environment;
- **How your tables connect:** a diagram with parents on the left and the tables that look them up to the right. Arrows point to the many side and carry the lookup column; many-to-many is dashed. Click a table to pick out its relationships;
- **Relationships:** each with its cardinality, lookup column and what happens to the children when the parent is deleted, assigned, shared or re-parented.

**Download Excel** saves a data dictionary (summary, tables, relationships and a matrix). **Download diagram** saves a Mermaid diagram that draw.io, Azure DevOps and GitHub wikis can import. It only reads the environment.

### From apps
Choose **From apps** to model the tables an environment's apps use, rather than typing a list:
1. Tick the model-driven apps to model. Each shows how many tables it uses.
2. Optionally add a solution's tables (**Add a solution's tables**) or extra tables by logical name.
3. Choose **Build model**.

The page shows the apps, tables, records and relationships, then each table with its record count, the apps that use it, the solutions it's in (with versions) and how many columns it has, followed by the diagram and the relationships between the tables.

Downloads:
- **Download for Data Model Explorer** saves the model JSON that the Data Model Explorer imports. Lookups are fields of type N:1 with their target tables, many-to-many relationships are N:N rows, and each table's solutions are in its solution history. Each table's comments hold its record count, the apps that use it and when it was last changed. The publisher prefix is the one most custom tables use, and the area is the app's name, or "Shared" when several of the chosen apps use the table.
- **Download Excel** saves a data dictionary with apps, tables, columns (type, required level, maximum length, lookup targets and choices) and relationships.
- **Download diagram** saves the Mermaid diagram.

App use (users and page views) comes from the Application Insights months the Usage & performance page keeps, when Application Insights is connected. It only reads the environment.

## Delete & update check
Before a bulk delete, owner change, share or re-parent, see what else it would do. Pick an environment, a table, what your job will do, and how many levels of relationships to follow. The page shows, table by table, what would be deleted too, which lookups would be cleared, what would block the delete, and what would change with it, as a tree you can fold. Under **Count the records your job would touch**, choose every row, the FetchXML your job uses, or a list of record IDs, and **Count** shows how many records each step would touch. If any related records would block the delete, a warning says so.

**What else runs** lists the plug-in steps, cloud flows and classic workflows that start for those tables; they run once for every record, including ones changed by the cascade. **Before you run your job** gives advice for the action you chose. **Download Excel** saves the check. The page only reads: it never deletes or changes anything.
## Right to be forgotten
Replace personal data in Dataverse with made-up values, for one person or for whole tables. Pick an environment, then choose **One person** or **Whole tables**.

- **One person:** choose the person's table (usually Contact, Lead or Account) and find them by email address, **Record GUID** (the GUID, with or without braces, or the record's link copied from the app) or **FetchXML**. With FetchXML every record it returns is a starting record and the related tables follow from each one. Its filters choose the records; its columns and sorting are ignored. For example, contacts that are inactive and haven't changed for seven years: `<fetch><entity name="contact"><filter><condition attribute="statecode" operator="eq" value="1"/><condition attribute="modifiedon" operator="olderthan-x-years" value="7"/></filter></entity></fetch>`. One run takes up to 1,000 starting records; run it again for more, as records already anonymised are skipped. Under each table, **Add a related table** lists the tables whose records point at it, such as their cases, and under those their notes or emails. You can go two levels down.
- **Whole tables:** add each table. Every row is changed; rows already anonymised are skipped, so a second run carries on where the first stopped.

For each table, the columns that look like personal data (names, email addresses, phone numbers, addresses, birth dates, descriptions and notes) are ticked for you. Untick any you want to keep, or **Show every column** to tick others. **Made-up values** sets the style: **Marked** values are plainly fake (`anon-…`), **Realistic** values look like real names, phone numbers and addresses but are fictional (emails end `@example.invalid`, phones use the `+44 7700 900` drama range), and **Blank** empties the columns. The **Seed** decides the values: the same seed and style always give the same values, so keep it if you may need to repeat a run. **Generate** makes a new one, and **Earlier seeds** lists the seeds used here before, with their style. **Examples** beside the seed shows what sample columns would become.

**Preview** reads the records and shows how many would change and the made-up values they would get. It never shows or keeps the current values. **Anonymise…** asks for a reason, then goes through the change route: it needs the **Anonymise personal data** permission, is logged record by record in the audit log by column name only (never the old values), and in production you type the environment's name and someone else approves it before anything changes. One run covers up to 5,000 records, and up to 500 related records per record; run it again for more.

Email addresses become `anon-…@example.invalid`, phone numbers `+00 0000 …`, names `Anon …`, other text `Removed …`; notes and descriptions are cleared, dates become 1 January 1900 and numbers are emptied. Attached files still hold the old values: delete those separately.

**Audit history.** Anonymising changes current values only. If a table has Dataverse auditing turned on, its audit history still holds the old values, and the update itself adds an audit row with the values being replaced. The **Audit history** section says whether auditing is on in the environment, how long the log is kept, and which tables are audited (they also show **Audited** in the preview). Choose what happens to it:

- **Delete after anonymising** (the default): each record on an audited table has its audit history deleted straight after its columns are replaced.
- **Keep**: leaves it alone, for example under a legal hold. The page warns that the request isn't complete while the history remains.
- **Audit history only**: changes no columns and deletes the audit history of every record found on audited tables. Use it for people anonymised before this option existed, or when a deletion failed.

Deleting audit history needs the **Delete Audit Record Change History** privilege in Dataverse (System Administrator has it). If a deletion fails, the record is still anonymised and the result says so; run again with **Audit history only**. Older history can also be deleted in bulk by date in the Power Platform admin centre (Settings › Audit and logs › Audit log management), and the retention period set there decides how long new history is kept. Copies outside Dataverse (exports, backups, a data lake) still need handling separately. Emails show the anonymised contact through their lookups, but each email also keeps a text copy of the addresses it was sent from and to; those copies aren't changed.
## Data checks
Check the records a process will work on before it runs, for example a membership renewal flow. It only reads.

**Records to check.** Under **Add a process**, choose a cloud flow, classic workflow, plug-in step or custom API.
- For a **cloud flow**, the console reads its Dataverse **List rows** steps and its trigger, and fills in the table and FetchXML (or filter). If the flow has several, choose which under **Query**.
- If the flow fills in parts of the query as it runs (`@{…}`), replace those with real values.
- **Classic workflows**, **plug-ins** and **custom APIs** have no query to read. The table is filled in, and you give the FetchXML for the records they will work on. For a plug-in, the columns it watches are shown.
- **Add records without a process** checks any table. **Which records** can be FetchXML (its filters and links choose the records), an OData filter, or every record.
- Each set of records is checked up to 5,000 records.

**Related records.**
- **Add a record it points at** brings in a lookup's record, such as the member's contact. Rules can then use its columns as `contact.emailaddress1`.
- **Add records that point at it** counts related records, such as open renewals. You can narrow them with a filter.

**Rules.** Each rule is an **Error** or a **Warning** if broken.
- **Filled in.**
- **Format:** email, phone, UK postcode or a pattern.
- **Allowed values:** the value or its label.
- **Number range.**
- **Date from today:** for example, ends 0 to 60 days from today.
- **Date order:** one date after another.
- **No duplicates:** on one or more columns.
- **Related record exists:** and is active.
- **Related records count:** for example, at most 0 open renewals.
- **Formula:** must be true.

**Expected output** works out what the run should produce for each record, with a formula. For example, `addYears(ex_enddate, 1)` for the new end date, or `round(ex_amount * 1.05, 2)` for the fee.
- **Check** tests the result using `value`, such as `value > today()`.
- **After the run, it should be in** names the column that should then hold it.
- Formulas use columns, numbers, "text", + − × ÷, comparisons, and, or, not, and the functions today, addDays, addMonths, addYears, daysBetween, if, isBlank, round, len, lower, coalesce, min and max.

**Check now** shows:
- records passed, with warnings only, and with errors;
- a chart of exceptions per rule;
- every exception (filter by rule and severity);
- the expected output for the first 200 records.

**HTML report** downloads the same as one interactive page: choose a rule in the chart, filter, search, sort, and print. **Excel** has a summary, every exception, the expected output and the check's set-up.

**Save check** keeps it for this client, so it can be run again before each run of the process (needs the **Save data checks** permission). A saved check keeps each run's counts, never the records, and charts them over time.

**Before and after.** Tick **Keep as before** when you run a saved check before the process.
- This keeps each record's id and a keyed hash of its checked columns and expected outputs, never the values, for 14 days.
- After the process has run, choose **Check after the run**. It shows which records changed, which didn't, which are gone, and how many the query would still pick up.
- For each expected output with **After the run, it should be in**, it shows how many records hold the value it predicted.
- **HTML** and **Excel** download the comparison.

## Connection handover
When someone leaves or hands their work over, move their cloud flows onto another account's connections, usually a service account. Pick an environment, type the sign-in names of the person handing over and the account taking over, and choose **Check what would move**. Nothing changes yet.

The page lists each connector the person made a connection for, and the other account's connection that will be used. If the other account has more than one, choose which. Connections can't be made for someone else: the account taking over makes its own first (Power Automate › Connections), then checks again. Connectors with no connection to move to are skipped. Reading every connection needs the Power Platform administrator role, or Environment Admin for the environment.

**Solution flows** move through their connection references: one change moves every flow that uses the reference. **Flows outside solutions** are turned off, given the other account's connections and turned back on. Tick whether to turn solution flows off and on again so they pick up the new connection, and whether the other account should also own the flows. Give a reason and choose **Hand over**. It goes through the change route: it needs the **Hand flows over** permission, waits for approval in production, and logs every step in the audit log.

**To a service principal:** in **Account taking over**, type the app (client) id or the application user's name instead of a sign-in name. The check marks it as a service principal. Most connectors can't use a connection made by an app, so those connectors are skipped; tick **Also make … the owner** to move the flows to the app, and they keep running on the connections they use now. If two application users share a name, give the app id.

**Also make … the owner** changes the owner of every flow the person handing over owns, as well as the flows that use their connections. The **Owned by** tile shows how many.

**Handovers made here** lists earlier handovers. **Download** saves a handover's record as an Excel file. **Undo** puts the connection references, and the flows' definitions, owners and on/off state, back as they were; it needs a reason too.

## Security roles
See who has which security role in every Dataverse environment side by side. **People** lists each person's roles, given directly and through teams; tick **Only where roles differ** or **Only people with no role**. **Roles** lists each role with how many people and teams hold it; choose a role to compare its privileges (User, BU, Parent or Org) across environments. **Teams** lists owner teams and teams linked to Entra groups with the roles they give; choose a team to see its members, and **Show everyone in the Entra group** to read the whole group from Microsoft Graph.

**Access report** shows, for one environment, what each role can do in each table: the level for Create, Read, Write, Delete, Append, Append To, Assign and Share (**User**: their own records and ones shared with them; **BU**: their business unit; **Parent**: their business unit and the ones below it; **Org**: every record; **n/a**: the table has no such privilege), and a sentence saying what that allows, such as "Can see every record. Can create and change their own records and ones shared with them. Can't delete or share." Choose **Custom roles** (roles your organisation made, including copies of Microsoft's; Microsoft's built-in roles are left out), **Every role**, or **Choose roles** to tick up to 100 roles in a list you can filter by typing (**All custom** picks every custom role; **Select all**, or **Select shown** after you type a filter, ticks every role in the list). The counts on the pills come from the environment. Then **Show** to see it here, **HTML report** for a page to share or print (a key, then each role folded: click a role to see its tables), or **Excel** for a summary sheet, one filterable row per role and table, other privileges such as Export to Excel (high-risk ones flagged) and the key. It only reads. The same report is on the **Reports** page as **Role access** (custom roles, for the environment you pick), and searching for "access report" finds it.

**Change roles** gives or takes away roles from a person (by sign-in name) or a team. Type the roles, one per line, tick the environments, and choose **Check what would change**: nothing changes yet, and the plan shows what each environment would do, with any role that doesn't exist there. Then give a reason and choose **Apply** in one environment at a time. It goes through the change route: it needs the **Change role assignments** permission, waits for approval in production, and logs every role. **Role changes made here** lists earlier changes; **Download** saves one as Excel and **Undo** reverses it (with a reason).

## User settings
**Current settings** shows every enabled person's date and time formats, time zone, interface language and records per page in each Dataverse environment side by side. The tiles say how many people chose their own formats and what new people start with. Tick **Only people with their own formats** or **Only where environments differ**.

**Apply settings** sets one standard for many people at once. Choose the region, date and time formats, time zone, language, records per page and whether others can send email on a person's behalf; leave anything as **Don't change**. **How it will look** shows a sample date, number and amount. Choose who gets the settings (everyone, people with a role, a team's members or a business unit) and the environments, then **Check who would change**: nothing changes yet, and each environment lists who would change and from what. People who set their own formats keep them unless you tick **Also change formats people set themselves**. **Make these the defaults for new people** also sets the organisation's formats.

Give a reason and choose **Apply** in one environment at a time. It goes through the change route: it needs the **Change user settings** permission, waits for approval in production, and logs every person. **Changes made here** keeps what each person had before: **Download** saves it as Excel and **Undo** puts it back (with a reason).

## Audit explorer
Answers "who changed this?" from Dataverse's audit log. It only reads.

**A record**: open the record in the app, copy the address and paste it in **Record link** (a Web API address or `table:id` works too), then **Show history**. The link picks the environment. Each audit entry shows who made it (and **through** which account, when a plug-in or integration acted for them), and each changed column's value before and after, with what it is now. **What made this?** looks for the background jobs, cloud flows, plug-in steps and workflows that ran, or were set up to run, at that moment. **Download Excel** saves the history.

**A person**: find someone by name or sign-in (application users and built-in accounts too), choose a period (or **Dates**), optionally a table, and the environments, then **Show what … did**. The tiles count what they created, updated, deleted, assigned and shared, their sign-ins and security changes; choose one to show only that kind. **Bulk delete and import jobs** lists jobs in the period, marking the person's own. **Everyone** does the same for the whole environment, up to 5,000 entries each.

If nothing shows, auditing may be off for the environment or the table. **Purview exports** lists existing Microsoft Purview audit log queries and downloads completed results as CSV (read-only). Starting a new Purview audit search goes through the change route and always requires a reason and approval.

## Power Pages
Menu: Power Platform › Apps & automation › Power Pages. Each environment's Power Pages sites, with their status, visits and page load, and a site compared between two environments. It's the same view as the **Power Pages** tab on **Usage & performance**. It only reads.

## Usage & performance
On a local installation, **Tested from this PC** opens pages in Microsoft Edge. Enter a table logical name to time its view, add a record ID to include the form, or enter an app ID to open its home page. You can also enter an address on the environment, Power Pages or Business Central. Use only trusted pages without secrets. Choose how many times to open each page and select **Run page-open test**. Sign in to Edge when prompted. Each client has a separate browser profile. The history shows the first open, average, median, time waiting for data and individual results. Failed opens are excluded from averages. The console shows up to 50 tests per month for the last three months with results.

Shows how many people sign in each month and how fast pages load. It only reads.

**Usage**: choose an environment and a period (6, 12 or 24 months). Sign-ins come from Dataverse's audit log, so **Log access** must be on in the environment's audit settings. Page loads come from Application Insights. A note at the top names any source that is missing or couldn't be read. The tiles show the latest month; the charts show people signing in and the time within which 95% of pages loaded. Below are the slowest and busiest pages, use by app and by table (forms and views apart). **Download Excel** saves it all. Finished months are kept in the console, so the history stays when Application Insights drops old data.

To connect Application Insights, someone who can manage the client pastes its **Application ID** (Application Insights > API Access) at the bottom of the page. Saving it is recorded in the audit log. Leave the field empty and choose **Disconnect** to stop reading it.

**Power Pages**: each environment's sites, with security checks (anonymous access, global-scope table permissions, sign-up settings, security headers and more), table permissions, web roles and changes in the last 30 days. Checks that need a look come first; passing ones are folded away. **Compare a site between two environments** lists what differs. Code isn't shown, as it can hold secrets.

## Expiring & broken
Lists trial environments that are ending and connections that have stopped working, so they can be fixed before something stops. It only reads.

Choose **Check now** (anyone who can run checks), or let the daily check do it. Each item shows when it ends, who made it, **what stops** if nothing is done (the cloud flows that use a broken connection, on ones first, and the connection references pointing at it) and a **Fix** link to the right place in Power Platform. Filter by **Trials** or **Connections** and by how soon. **Download Excel** saves the latest check. A source that couldn't be read, such as an environment where the account isn't an admin, is named at the top; the rest still shows.

**Reminders due** lists the reminders the checks have worked out: 60, 30, 14, 7 and 1 days before a trial ends, once it has ended, and once when a connection stops working. Each is given once. They'll be posted to Teams and email when Alerts is set up.

Trials need the Power Platform administrator or Dynamics 365 administrator role; connections need that role or Environment Admin in each environment. App registration secrets are on the Tenant pages, and Key Vault and Azure alerts on the Azure pages.

## Quotas & limits
In **Health & monitoring → Quotas & limits**, see every limit the console can read for the client in one list. It only reads.

Choose **Check now**, or let the daily check do it. Each row shows what is used, the limit, the share used and a 30-day trend, fullest first:

- **Dataverse storage**: database, file and log against the tenant's allowance;
- **Power Platform capacity**: any other capacity the tenant has, such as Power Automate process licences;
- **Licences**: bought against assigned. Red when more are assigned than bought, amber when none are spare;
- **Business Central**: database storage across environments (with the Business Central add-on);
- **Customer Insights – Journeys**: quotas from its last check;
- **Throttling**: the times Microsoft asked the console to slow down in the last 7 days, by service. The console waits and tries again, so checks are slower, not wrong.

Other limits are amber from 80% used and red from 95%. The daily check passes amber and red limits to **Alerts**. A source that couldn't be read is named at the top. Capacity needs the Power Platform administrator role; licences need Organization.Read.All in Microsoft Graph.

## Customer Insights – Journeys
In **Apps & automation → Customer Insights – Journeys**, see each environment where Customer Insights – Journeys is installed. It only reads.

Choose **Check now**, or let the daily check do it. Pick an environment with the pills. The tiles show what needs attention and how many journeys, emails and segments there are by status. **What needs attention** lists, red first:

- journeys, messages, segments and triggers with an error or failed status;
- live journeys that end within 7 days, or whose end date has passed;
- journeys stopped in the last 14 days;
- sending domains not yet authenticated;
- quotas 80% used (amber) or 95% used (red);
- no compliance profile.

Below are journeys (with start and end dates), emails, text and push messages, segments, triggers, compliance profiles, the number of consent records, sending domains and quotas. A part that isn't in the environment's version says so. The daily check also adds its findings to **Alerts**.

The account needs read access to the marketing tables in each environment. Environments without Customer Insights – Journeys are named under the tiles.

## Sign-in and environments
After a successful Microsoft sign-in the tab tries to close itself. If the browser keeps it open, close it manually. Errors stay visible.

In **Clients**, discovered tenants, saved clients and saved environments appear as responsive tiles with search filters. Click the count to collapse or expand a tenant’s or environment’s list. While searching discovered tenants, ticking a tenant changes only the matching environments. Clear the search to review all selections before adding them. On Capacity and Role builder, search the environment picker or collapse it to leave just the current name.

## Appearance
Use **Light** or **Dark** directly in the header. Your name is at the top right. Click it to switch between **System**, **Light** and **Dark** from any page, open **Your settings** or **Help**, sign out of Microsoft, or see which version is running. Before you sign in to Microsoft it shows "Local user".

**Signing out** forgets your Microsoft sign-in on this PC, then opens Microsoft's sign-out page in a new tab to end your Microsoft session in this browser too. Microsoft doesn't let an app like this cancel a sign-in it has handed out, so a copy of the sign-in taken from this PC before you signed out would keep working until it expires (normally within 90 days of last use). To cut it off at once, an administrator can revoke your sessions in the Microsoft Entra admin centre.

If a sign-in fails for a reason the console doesn't recognise, the page shows a reference such as SI-1A2B3C4D instead of the technical detail. The detail is in the console's log under the same reference.

Under **Your settings**, choose a colour palette independently of System, Light or Dark. It changes buttons, links and highlights straight away. Choose **Organisation** to follow the shared branding again. Personal colours stay in this browser. Tables have alternating row backgrounds.

**Install as an app.** In Edge or Chrome, the console can be installed as an app: it opens in a window of its own, with its own icon in the Start menu and taskbar. Open **Your settings** and choose **Install** under **Install as an app**. If the button isn't there, use the browser's menu instead (Edge: … › **Apps** › **Install this site as an app**). It's the same console: sign-in, clients and settings don't change, and the console must be running (`npm run local`, or the hosted site) for the app to show anything. The app keeps only its own page files on your computer, so it can open when the console can't be reached. It never keeps client data. To remove it, use the … menu at the top of the app's window, then **Uninstall**.

## Dataverse health check

**Solution Checker** reads existing Microsoft jobs. Switch between the latest run per solution or rule set and all runs. Select a name for severity totals and individual findings. Where Microsoft provided a Learn or Docs link, the rule opens its guidance. No new job starts.

**Auditing** reads the environment settings and retention period. Choose a table to see column settings. People with the health change permission can request environment-wide auditing changes (which always wait for approval) and turn table or column auditing on or off with a reason (waiting for approval in production). Every change goes through the change route and is audited.

**Unmanaged layers** works solution by solution. The first table lists each managed solution with how many of its components have an unmanaged layer, how many of those aren't on the permitted list, and a status (to review, permitted only, none, not checked, or couldn't check). Solutions from other publishers are checked every time; Microsoft's own are only checked when you choose one in the **Solution** list, as there are many and layers on them are usually settings. Choose a solution (in the list or the table) to see only its layers, and **All solutions** to go back. A note says how many layers aren't on any solution that was checked. The health check finding works the same way: its evidence is grouped by solution and the summary names the solutions with most layers.

The layers table lists direct customisations sitting on top of managed solutions, with the managed solution each sits on, and exports the list (all solutions, or the one chosen) to Excel. Select a component to view its layer stack (top layer first) and see which managed solution sits beneath the active unmanaged layer. You can also open this view directly from the unmanaged-layers finding. People with the health change permission can remove an active unmanaged layer through the change route (requiring a reason, and approval in production) so the managed solution underneath takes effect again.

**Build checklist** runs the standard environment build checklist or a custom JSON/CSV template against the selected environment, and exports the results as HTML or CSV. Automatic checks read Dataverse without changing it. Anyone with health read access can review the results; people with health run access can add or delete custom templates and record manual confirmations (**Done**, **Not applicable** or **To confirm**) with an optional note, stored per client, environment and checklist version. People with the health change permission can request automatic fixes for supported failed items (organisation settings, table auditing and flows/workflows/plug-in steps); fixes always wait for approval before Dataverse is updated.

For a focused health run, open **Run health check** and select only plug-ins and integrations, auditing or unmanaged layers. Each shortcut replaces the current selection. Review the checks before choosing **Run**.

Under **Power Platform → Health & monitoring**, open **Health check** and choose an environment. Choose **Run health check** to see the checks available for this build and plan. Expand an area to read its checks or use the separate checkbox to select the group. Searching expands matches and limits group selection to matching checks. **Select all** and **Clear all** apply to the whole list. All are selected initially. Choose **None** to start over, tick an area or individual checks, or use **Find a check**. While searching, the area checkbox applies to matching checks only. Choose **Run** to read Dataverse without changing it.

**Once a day.** Each environment gets one full health check a day (UK time). Running it again the same day shows a message with the time it last ran; you can open today's results, run only the checks that weren't green (to confirm a fix), or choose **Run again** and give a reason, which goes in the audit log. A stopped run doesn't count.

**Environments** starts with the current environment. Select several or choose **All environments** to run the same checks in each, one at a time. Search narrows the buttons and preserves your selection. Review the names before choosing **Run**. After the server accepts a multi-environment run you can close this tab. The server must stay running. Each review counts towards the hourly run limit.

The progress dialog shows the sources read for one environment or the number of environments finished and the current environment for a batch. Choose **Hide progress** to inspect the page, then **Show progress** to return. Use **Stop** for the current review or **Stop queue** to skip remaining work. The queue shows results and failures separately. Open an environment’s history to read its saved report.

Filter results by area above the findings table. The count above the run button shows how much of the plan is available. Each saved run shows how many of its selected checks could run. A targeted run appears in **Recent runs** and leaves the last full review on Overview.

The retired features check covers customer dialog definitions (including inactive ones), cases using Responsible Contact and visible solutions for six retired or deprecated products. These are Fundraising and Engagement, Voice of the Customer, Project Service Automation, outbound marketing, Social Engagement and Unified Service Desk. It checks for visible matches only. A green result is limited to what the signed-in account can read.

The two workflow checks count active customer workflows, excluding Microsoft solutions. Background workflows turn red at 25 and real-time workflows at 10. Lower positive counts are amber. Review the migration advice before changing any workflow.

The results show red findings first, then amber findings, checks that could not run and green results. The table includes these groups.

| Group | What to look for |
|---|---|
| Access | Administrator roles held by people, applications and teams, people with five or more roles, sharing volume, mail delegation and disabled accounts with licences |
| System jobs | Failures and suspended, waiting or long-running jobs created in the last 30 days. Each turns red at 20. The separate job history count covers all retained jobs. |
| Cloud flows | Active flows with disabled or personal owners. For matching customer runs over seven days, a failure rate above 2% is amber and above 10% is red. Volume reaches amber at 500 runs per flow. Duration reaches amber at a five-minute average or a single 30-minute run. |
| Plug-ins | Update steps without filters, synchronous reads, trace settings, recorded errors and slow synchronous runs over seven days |
| Mail and imports | Server-side synchronisation failures and approvals, plus completed solution imports below 100% in the last 30 days |
| Storage and performance | Large tables, failed or pending alternate key indexes, duplicate detection rules, recurring bulk deletion failures, Quick Find settings and slow view patterns |
| Configuration | Default publisher prefixes and missing non-secret variable values, excluding Microsoft items. Personal connection reference owners are amber and disabled owners are red. |
| Forms | Up to 150 active main forms. Over 10 tabs, 8 sub-grids, 300 controls or 10 on-load scripts is amber. Over 20 sub-grids or 20 on-load scripts is red. |
| Table design | Up to 150 custom tables plus Account, Contact, Lead, Opportunity and Case. 400 columns or 40 lookups is amber and 800 columns is red. Missing names in the first 40 populated custom tables are amber. |

**Not run** can mean permissions are missing, a list exceeded the read limit, tracing is off or no relevant history exists. Read the reason in the row. Counts reflect the signed-in account’s visibility. The console saves summaries without account names, IDs or raw trace messages.

- **Stop** takes effect between reads. A stopped run is saved as incomplete and excluded from comparisons.
- **Recent runs** lets you reopen the last 30 runs. A previous red or amber finding becomes **Fixed** only after a successful read finds no matches. A failed read leaves its previous state unresolved.

Anyone with health read access can see history. Running and stopping require health run access. The three retired feature results count as one check. Up to 35 checks can currently run. No platform score appears until at least half the checks in the plan have run.

### Health trends
Choose an environment and open **Trend** inside **Health check**. Switch between red findings, amber findings and scores. The table shows coverage and the worst measured rating in each area. A dash means no reading. Check coverage when comparing reviews, particularly after an upgrade.

**What changed** compares the two latest eligible reviews by finding ID. A red or amber finding without a previous reading says **Not checked before**. A missing current reading cannot count as an improvement. The trend uses the last 100 saved runs and excludes stopped, targeted and wholly unreadable reviews. Opening Trend reads saved data only.


Select a rating card to filter findings. Select it again to clear it. One check can produce several findings.

Choose **Word**, **Excel**, **HTML** or **Download pack** on a saved run. Confirm the client name and who prepared the report. Edits apply only to this export. The pack includes a Word review, an Excel workbook with priorities and supporting detail, and an offline, read-only HTML page. Search and filter in HTML, expand supporting detail or print the filtered findings to PDF. The file contains all findings even when filters hide some. Share it only with authorised recipients. New runs include sources, rules, observations and evidence counts where supplied. Individual client records are excluded.

**More downloads** offers separate live reads where permitted. Tenant licences includes SKU totals and Dynamics 365 and Power Platform holders. Sign-ins and audit covers sign-in history and 30 days of changes. Background jobs covers seven days. These can include personal data. The licences and audit reports are also available from Reports.

**Power BI Excel** exports saved full runs. **Power BI project (offline)** downloads a self-contained ZIP for this client (in both local and hosted mode). Extract the whole folder and open **Health.pbip** in Power BI Desktop (with Power BI projects enabled). All data — runs, areas, findings, evidence and score history — is embedded inside the project, so it works fully offline with no live connection or refresh. Download a fresh ZIP whenever you want newer results, and keep the project and its data private.

## Health score
Organisation admins open the profile menu and choose **Administration → Health score**. Set area weights, default deductions and the security cap. Expand an area and choose **Customise** to set different red and amber deductions for a specific check. **Use defaults** removes an individual override. **Save** applies the draft to future checks across the organisation. Historical scores retain their saved model.


## Roles and permissions
Open **Settings** and choose **Roles & permissions** to see which console permissions each role grants. Choose **New role** to define a role. Assign it in **Users & groups**. For Dataverse security roles, use **Role builder** instead.

## Users and groups
Open **Settings** and choose **Users & groups**. Check the scope of each assignment. An organisation role applies across clients. Choose one client when someone needs access only to that client.

## Clients
Open **Settings** and choose **Clients**. Choose the pencil beside a client to change its name, its contact, whether it's a test client, or its logo (**Upload logo**: PNG, JPEG or SVG, 150 KB at most; **Remove logo** to go back to its initials). This changes the console's own record only, is kept in the audit log, and the client's id stays the same.

**Setting up a client** at the top of the page lists the steps in order: add the client (**Sign in with Microsoft** in the local console, or **Add client**), choose it in the switcher, set the connection, add each environment, mark production, and check read access.

**Add environment** asks for the kind first, then says what to enter and where to find it:

- **Dataverse**: the environment URL, such as https://example.crm11.dynamics.com (Power Platform admin centre → Environments → Environment URL). A link to an app in it works too; only the address is kept.
- **Business Central**: the exact environment name, such as Production. The console reads the environment by this name.
- **SharePoint site**: the site address, such as https://example.sharepoint.com/sites/Projects. A link to a page or library inside the site works too.
- **Azure subscription**: the subscription ID (Azure portal → Subscriptions). You can paste the subscription's page link instead; only the ID is kept. Your account, or the console's app, needs the Reader role on the subscription. If it can't read the subscription, the Azure page says why.

Each environment card has **Rename**, **Remove** and a **Production** switch. **Remove** takes the environment off the client's list after you confirm. Nothing changes at Microsoft, results already saved for it stay until the client is deleted, and you can add it again. Removals are kept in the audit log.

## Alerts
Open **Alerts** (Health & monitoring). It lists what needs attention now in each Dataverse environment, worst first: an environment that can't be reached, failed flows and plug-ins, failed or stuck background jobs, environment variables without a value, connection references without a connection, and tracing or auditing turned off. Microsoft's own flows, plug-ins and jobs are left out. The check runs every hour; choose **Check now** to run it at once, with how far back to look. It only reads.

Choose **Acknowledge** when you've seen an alert: it moves to **Acknowledged** and isn't posted to Teams. **Put back** returns it. To have new alerts posted to a Teams channel, paste the channel's incoming webhook or Teams Workflows webhook address under **Post new alerts to Teams**. Only Microsoft webhook addresses are accepted. Each alert is posted once (again after 14 days if it's still there). Acknowledging and the Teams setting are kept in the audit log.

## Risk register
Open **Risk register** (Health & monitoring). **Refresh from health check** reads every Dataverse environment and turns each technical risk and each red or amber finding into a register item (ids like HC-TR-01 or HC-TD-05, so a refresh updates the same item). It only reads. Items the check no longer finds stay, marked **No longer found**, until you close them. **Add item** adds your own risk or issue (ids MAN-001 and on).

The matrix shows open items by impact (up) and likelihood (across); choose a square to list its items. A score of 15 or more is red, 6 or more amber. Choose the pencil on an item to set its status (Open, In progress, Accepted, Mitigated, Closed), owner, impact, likelihood, whether it blocks go-live, approach, concerns and resolution. A refresh never overwrites what you set. Every change is kept in the audit log.

**Register (Excel)** downloads the register scored on the 5 × 5 matrix; **With loss ranges (FAIR)** adds money ranges per risk. Both are made from a live read and not kept.

## Record investigation
Open **Record investigation** (Apps & automation). Choose the environment, paste the record's id (the GUID after `?id=` in its address), optionally its table's logical name (such as `account`, which makes it faster), and how far back to look. Choose **Investigate** to see:
- every cloud flow run that touched the record, with its status and error; choose **Steps** on a run to see each step in order and where a failed run stopped, or **Open →** to open it in Power Automate;
- plug-in trace logs for the record, with the error text (tracing must be on, at least for exceptions);
- system jobs about the record;
- which flows were checked and what starts them.

It only reads, and nothing about the record is kept. The audit log notes that you looked, and at which record id. Reading flow runs needs the Power Automate permission Flows.Read.All.

## Monthly service
Open **Monthly service** (Shared). Pick a month and choose **Audit this month** to read every Dataverse environment of the client: health score, red and amber findings, changes, active users, storage, page load and what was fixed. It only reads. The audit also runs by itself on the 1st for the month just finished. Then download the **Client service report** (Word, for the client) or the **Technical audit** (Excel, for your team). Anything that couldn't be read shows as a dash, with the reason under **Notes**.

## Modules
Choose a client, then open **Settings** and choose **Modules**. Each module is a tile, grouped by the menu section its pages sit in, showing how many pages, jobs and reports it brings. Turn a module on or off with the switch under its tile, review the add-ons, then choose **Save**. A disabled module is unavailable across that client’s menu, pages, jobs, tools and reports. To hide a page only for yourself, use **Your settings**.

## Branding
Open your profile menu to choose **Sepia** for warm paper tones or **Slate** for a muted blue-grey background. Both sit between Light and Dark. Your choice stays in this browser and keeps the selected brand colour.

Open **Settings** and choose **Branding**. Review the product name, colour and layout in the preview before saving for the organisation. The colour is used for buttons, selected choices, links, highlights and charts; in dark mode a lighter shade of it is used for text and links so they stay readable. **Tinted menu** also tints the background, **Brand colour header** colours the top bar, and **Neutral** keeps the background grey while buttons and links still use the colour. Any colour works. Pick one with the colour picker or type it (like #3399ff): text on the top bar turns dark when the colour is light, and buttons, links and report headings use a darker shade of it when needed so they stay readable on white. The note under the box says which. If a personal palette overrides the shared colour, choose **Use organisation colour** in the warning. This resets only this browser’s palette and leaves any unsaved branding edits in place.

## Executive dashboard
Shared › Executive dashboard shows every client you can see side by side, using the readings the console already keeps (the same figures as each client's Overview tiles). Nothing is read from client systems on this page. Across the top: how many clients, the average health score, how many need attention (a red reading) and how many are worth watching (an amber reading). Below are health scores by client, lowest first, and a table with each client's figures and recent trend. Select a figure to open that client's page. **Excel** downloads the same figures, with a chart, and the notes behind each figure on a second sheet.

## Report delivery
Shared › Report delivery makes reports on a schedule and saves them to a folder on your PC. Choose **Add a delivery**, then pick the report, its format, the environment (for reports that need one), how often (daily, weekly on a day, or monthly on a day from 1 to 28) and the hour it is made from. Files go to Documents › Admin Console reports › the client's name unless you give another folder (a full path, like C:\Reports\Example). Each file is named with the date it was made. Monthly reports are made for the month before.

Turn on **Post a note in Teams** to put a short note in a Teams channel when a report is made; set the channel's webhook address at the bottom of the page first. **Send now** makes a delivery at once. A weekly or monthly delivery missed while the console was closed is made when it next runs in the same week or month.

The delivery log shows the last 50 deliveries: when, which report, the file name and whether it worked. The console never keeps the report itself. Deliveries run in the console on your PC, while it is running, and only read the client's systems. Changes to deliveries are kept in the audit log.

## Schedules
Settings › Schedules (for client admins) lists the jobs that run by themselves for the client you've chosen: a daily picture of each Dataverse environment for **What changed**, a daily reading for **Capacity**, and a daily discovery snapshot for **Support view**. More are added as pages need them. For each job you see how often it runs, whether it's on, the hour it runs from, how the last run went (with what it found, or why it failed) and when it runs next. Jobs you haven't set run from 4 am. You can turn a job off or on, change its hour, or **Run now**. Each change is kept in the audit log. Jobs only read the client's systems. Everyone else sees the same line on the page each job feeds.

On your own PC, jobs run while the console is running: it checks every five minutes. A job missed while the console was closed runs when it next starts, once for that day. The page each job feeds shows a line with its last and next run, and a link here.

## Audit log
Choose **Sign-ins and sign-outs** for recorded delegated connection events and first use of hosted sign-in tokens. Export CSV follows the filter. Chain verification always covers the whole month.
Choose a month to review changes and refusals. **Check the chain** verifies the links between saved entries. Choose **Export CSV** for a copy of that month’s log. Keep the download somewhere appropriate for client information.

## Licences and billing
Use **Settings** and **Licences & billing** to review the console plan and client places in use. Test clients and clients with only non-production environments use no places. To review Microsoft subscriptions for a client, open **Licences** in the work menu.

## Overview charts
The Overview shows, from what the console has already kept (it never reads live to draw them): findings by environment, health score over time per environment, database storage over time per environment, page load by month per environment, changes by environment, open risks by rating, and expiring items. Each chart links to its page. A line chart appears once there are two readings.

## Help
Choose **Help** on a page to open the help page for that part of the console. **Help** lists every topic as a card, grouped the way the menu is. Use **Search the guide** to narrow the list. Each topic page shows a picture of the page where there is one, explains how it works, and links to related topics and to the page itself (**Open this page →**).

## All pages
Choose **All pages** at the bottom of the menu to see every page you can open, grouped by workspace and section, with one line about each and a link to its help. The bottom of the menu also links to your other workspaces and, for administrators, to Settings. Ctrl+K (or the search box at the top) searches pages in every workspace. It finds a page by its name, by other words people use for it (for example "GDPR" finds Right to be forgotten, "DLP" finds Environments & DLP) and by what its help says, and it also lists matching help topics. It also finds tabs inside a page, such as **Build checklist**, **Unmanaged layers** and **Auditing settings** on Health check, and opens the page on that tab. A grey note says why a result matched when it isn't by name. Every word you type must match.

Menu groups start folded, showing how many pages each holds, so the whole menu fits on one screen. Choose a group's name to open or close it; the console remembers which you left open in this browser. The group holding the page you're on is always open. Choosing a menu item always takes you to the top of the page.

## Functions and API calls
Choose **Functions and API calls** at the bottom of the menu, next to All pages. It lists every function you can use for the chosen client: what it does (the first line of its help), whether it only reads or can also change things, and how many calls it made to the client's Microsoft systems. For each function it shows the runs, the API calls in total, the calls per run, the most in one run, which environments it reached, and its main endpoints. Choose a **Period** (today, 7 days or 30 days) and an **Environment** to see the load on one environment. **Calls by endpoint** lists the Microsoft API endpoints behind each function, such as `GET roles` or `GET RetrieveRolePrivilegesRole()`. **Excel** downloads the same figures for the period and environment you chose, with Summary, Functions, By endpoint (per day), By environment and By day sheets.

**Older Power Platform APIs** lists, for each function, how many calls in the period went to Microsoft's older admin APIs (`api.bap.microsoft.com`, `api.powerapps.com` and `api.flow.microsoft.com`). The console moves each read to the newer Power Platform API (`api.powerplatform.com`) once Microsoft offers the same data there. **Fallbacks** counts the reads the older API answered because the newer one didn't; a missing permission or an outage is never hidden this way, and shows as the usual error.

Every request counts: reads, approved changes, scheduled jobs and retries after Microsoft says "busy". Use the figures to judge the load before you run a function at scale, and compare them with Microsoft's limits: about 6,000 Dataverse requests per user in any 5 minutes, and a daily Power Platform request allowance that depends on the signed-in account's licence. Only the host, method, endpoint name and counts are kept, for 35 days. No record data, ids or names are kept. Counting started with this version, so earlier runs aren't included.

## Environments and DLP

In **Tenant**, open **Environments & DLP**. A Power Platform or Dynamics 365 administrator can read the environment inventory and data loss prevention policies. Check the read warnings before interpreting gaps in coverage. **Outside console only** lists environments whose Dataverse address is absent from this client. Client managers can review the address and production classification and choose **Add environment**. This saves a console record and leaves Microsoft unchanged.

Choose **Check flows** on a tracked environment to compare solution flow connection references with blocked connectors in applicable policies. Direct connections are checked when their connector API is identifiable. Unresolved references require manual review. Owner and last use show Unknown when Microsoft omits them. The results cover connector blocks, not all policy rules. **Export to Excel** rereads environments, policies and findings.

**What a DLP change would break.** Under the flow check, choose a connector the environment's flows use and the group to move it to (Blocked, Non-business or Business), then **Add**. Add as many moves as you like. The console works out, for each policy that covers the environment, which flows would newly stop (a blocked connector, or business and non-business connectors in one flow) and which flows blocked today would work again. Nothing is changed in the policy; make the change in the Power Platform admin centre once you're happy. Connectors no policy lists fall in the policy's default group. An environment no policy covers says so.

## App registrations and guests

Under **Tenant**, review application secrets and certificates with expiry dates. The page relates application IDs to application users in tracked Dataverse environments. A match shows where the app has an account. It does not prove a specific credential is in use. Choose an application to review its credentials in Microsoft’s portal.

Guest activity uses the last successful sign-in returned by Microsoft Graph. An unknown date is insufficient evidence of inactivity. If audit access is denied, the console tries to read the guest list without sign-in history. Neither list changes directory objects.

## Local sign-in key

On Windows, start the console under the same Windows account each time. The first start protects an existing sign-in key with Windows DPAPI after verifying it can be recovered. A copied key file alone cannot restore sign-in on a different machine or account. Older console versions cannot read the protected file. On Linux and macOS the key remains a user-only file. Protect the data folder and its backups.

## Moving an existing installation

Use a version 1 pcx-export JSON bundle and the commands in the README. The importer groups environments by project and places unassigned environments under **Not in a project**. If two project names would merge into a single client ID, rename one in a working copy of the bundle. Review notices for environments in more than one project. The first assignment wins.

The preview checks existing records and does not write client data. Supported monthly, daily change, flow and page-load histories go to the matching client’s storage. Other records remain archived or are listed as skipped. Old archive copies are retained when a new import populates the active collections. Check historical reports, permissions and connections before switching. Keep the previous installation available.

## Microsoft service health

In **Tenant → Microsoft service health**, check the status Microsoft reports for each service, its incidents and its known issues.

- The page starts with the client's products: Dynamics 365 and Power Platform (Power Apps, Power Automate, Dataverse, Copilot Studio, Power Pages), Microsoft Entra, and Business Central or SharePoint when the client has them. Tick **Every Microsoft service** to see the rest.
- **Incidents** are things broken or degraded now. **Known issues** are Microsoft's advisories: problems it knows about that affect some people or features, usually with a workaround.
- Select a service to see only its incidents and known issues, and tick **Include resolved** to see finished ones.
- **New** marks anything that wasn't there at the check before. The console keeps the IDs it has seen for 120 days.
- Opening the page, and a daily check, pass open incidents (as warnings) and open known issues (as information) on the client's products to **Alerts**.

**Support view** shows the open ones alongside environment findings. Microsoft Graph needs **ServiceHealth.Read.All**. A permission error leaves status unknown.

## Connection read access

In **Administration → Clients**, select a client and choose **Check read access**. Client managers can check the connection with small, read-only requests. Granted applies only to the listed read. Denied means the connection needs sign-in or permissions. Throttled means try again later. Untested covers missing configuration, disabled add-ons and unavailable resources. The console does not request consent or save the returned client data.

## Cost and secure score
Menu: Azure › Cost and secure score.

For each Azure subscription added to the client (up to 10). Reads only.

- **Cost** shows actual cost for the last three whole months and this month so far, split into integration resources (Functions and other App Service sites, Logic Apps, Service Bus, API Management, Data Factory, Event Grid, Event Hubs, Relay) and everything else. Cost Management doesn't say whether an App Service site is a function app or a web app, so both count as integration. The table lists each resource group's cost last whole month, the change from the month before, how much of it is integration, and its largest resource types.
- **Secure score** is the Defender for Cloud score, with the controls that would gain the most points when fixed and how many resources each affects. A subscription without Defender for Cloud says so.
- **Download Excel** saves cost by month, cost by resource group and the secure score controls.
- Cost needs the Cost Management Reader role (or Reader) on the subscription. The cost query is sent by POST but only reads; it's one of the two agreed exceptions to the read-only rule, with Resource Graph.
- Azure Advisor recommendations are in the Azure health check, and Logic App runs, function failures and Service Bus dead letters are under **Integrations** below.

## Azure integrations

Choose a subscription and open **Integrations**. Review Consumption Logic App run outcomes and Azure Functions telemetry from the last day, plus current dead-letter counts for Service Bus queues and topic subscriptions. **Needs attention** includes failed function calls, unexpected workflow outcomes and nonzero or unknown dead-letter counts. Missing telemetry is inconclusive. The console never reads queue messages or workflow inputs and cannot retry a job.


## Tracking longer requests

For longer page loads and actions the console opens a progress dialog after a short delay. It shows the task and elapsed time. A moving bar means the service has no completion count yet. **Hide progress** or Escape dismisses the dialog and leaves the request running. Tenant capacity runs in the background on the server and keeps collecting if you hide progress or move to another area; returning to **Capacity** reconnects to the live progress or shows the finished report.

## Business Central job queues and updates

In **Business Central → Environments**, choose an environment and **Job queues**. Select **Stopped or blocked** to narrow the list. A company with an unavailable API is listed separately. Unknown run times mean the API supplied no usable timestamp.

Choose **What changed** and **Save snapshot** before an update. Repeat after the update and choose the earlier and later captures. Review version changes, extension additions and removals. The application version and a complete installed extension inventory are required. Platform versions are compared when present in both captures.

## SharePoint access changes

In **SharePoint → Sites**, choose **Review site → Who gained access**. Save two snapshots at different times. Check additions and changed roles for visible site grants, group memberships, uniquely secured items and sharing links. A grant alone cannot establish effective access through nested groups. The console omits link URLs and refuses sampled or incomplete reviews. Users with read access can compare saved snapshots. Saving requires run permission.

## Security advisories (MSRC)

Open **Shared → Security advisories (MSRC)** to review public Microsoft Security Update Guide (CVRF v3.0) advisories matched to the client's configured platforms (Dataverse, Business Central, SharePoint, Azure and Tenant / Microsoft 365). Reads use public GET requests to `api.msrc.microsoft.com` with no client credentials. Critical or actively exploited advisories matching the client's platforms also appear in **Alerts**.

Switch to **Authorised disclosures** to track private, embargoed or client-specific security disclosures and remediation progress inside the console. Record who authorised holding the disclosure (for example, Sam Example) and never paste secrets or exploit payloads. Saving or removing disclosures is audited and never changes any client system.

