# Env Console Enterprise: user guide

Written page by page as each page is built. Examples use made-up names (Example Manufacturing Ltd, Sam Example).

## Home and Overview
**Home** opens all clients. **Overview** opens the selected client, or all clients if none is selected. Use **Your settings → Menu** to choose which work pages appear. Ctrl+K also finds authorised pages you have hidden. Administration and personal settings remain in the header.

Home lists the clients you can see. Choose a tile to filter the list, a client name to see its environments or a count to open the relevant page. **All clients** takes you back. **Refresh** reloads saved information without contacting client systems.

- **Approvals waiting** counts pending requests. The chart shows requests raised over seven days, including those already decided. Use the left and right arrow keys to read points.
- **New flow failures** counts failed cloud flows started since midnight UTC, up to the last reading. Open **Flows & plug-ins** to update it. The environment table shows seven days of failures.
- **Red findings** shows confirmed red findings. With no confirmed reds it shows **Not checked yet** while coverage is partial. The table includes red and amber findings from the latest completed Dataverse checks. Alerts have no data source yet.

Use **Arrange tiles** to change the order and choose **Wide** for a two-column tile where space allows. Save each layout separately for Home and the client view.

## Table views
On Overview and Licences, choose **Columns**, give the view a name, move columns with the arrows and adjust widths with the sliders. **Save view** applies it. Reopen **Columns** to switch views, update or delete the active view, or restore **Standard layout**. Layouts are personal to this browser. Saved views keep column order and widths only.

## Action dialogs
Review the target and details before submitting a change. Approvals, role changes, flow switches, environment edits and administration use dialogs. Search, navigation and personal display choices take effect directly.

## Flows & plug-ins
Menu: Dataverse & Power Platform › Flows & plug-ins.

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
Menu: Dataverse & Power Platform › Connections & variables.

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
Use **Show all licences** to include products outside Dynamics 365 and Power Platform. Enter extra people under **People needing it** to compare demand with spare seats. Demand and unit costs stay in this browser for this user and client. **Show** lists holders and marks accounts that are turned off.

**In each environment** uses Dataverse account data. Enabled people have read/write access and no application ID. Other accounts include application users and all remaining access modes. The licence breakdown uses Dataverse licence types. A dash means the count was unavailable. **Refresh** reads the figures again.

## Role builder
For an emergency change to a managed role, preview the change, type the exact role name and choose **Review managed changes**. Check the warning about the unmanaged layer, give a reason and ask for approval. Once the fix is in the solution, remove the active customisation from the role’s solution layers. Protected roles remain locked.

Approving a request runs it once as the requester. Check **Approvals** for the outcome. If privileges changed while waiting, review the role and plan again. Use **Changes made here** to download the record or undo a change. Undoing a managed role change also requires approval.

## Capacity
Choose the environment and **Download Excel** to get the latest capacity, growth projections when available, saved readings and largest tables. Storage figures are in MB.

## Background jobs
Choose the environment and the period (last day, 7 days or 30 days). Compare counts by problem across environments. Unavailable means the read failed. The table lists each problem job with its type, when it was created and Microsoft's message; the job name opens it in Dataverse. **Download CSV** saves the list. **Export all to Excel** includes every environment. With change access, choose **Cancel** on a stuck job or **Resume** on a suspended job. Check the environment, job and count, then give a reason. If approval is needed, another person must approve. Refresh after approval to check the updated totals. A job that has changed category needs a fresh review.

## Sign-in and environments
After a successful Microsoft sign-in the tab tries to close itself. If the browser keeps it open, close it manually. Errors stay visible.

In **Clients**, search discovered environments by tenant, name or address. Click the count to collapse or expand a tenant’s list. While searching, ticking a tenant changes only the matching environments. Clear the search to review all selections before adding them. Saved environments also have a collapsible list and a row filter. On Capacity and Role builder, search the environment picker or collapse it to leave just the current name.

## Appearance
Use **Light** and **Dark** in the header. Choose your name for personal settings, system appearance and the administrative shortcuts you have access to. Local sessions without a Microsoft account show **Local user**.

Under **Your settings**, choose a colour palette independently of System, Light or Dark. Choose **Organisation** to follow the shared branding again. Personal colours stay in this browser. Tables have alternating row backgrounds.

## Dataverse health check

Under **Dataverse & Power Platform**, open **Health check** and choose an environment. Choose **Run health check** to see the checks available for this build and plan. All are selected initially. Choose **None** to start over, tick an area or individual checks, or use **Find a check**. While searching, the area checkbox applies to matching checks only. Choose **Run** to read Dataverse without changing it.

Open **About this check** to see what the check reads and how it is rated. Search includes this text. **Check catalogue (Excel)** lists the checks in your plan, including checks still to be implemented. The connection check ignores Microsoft references and flags missing connections as red in production and amber elsewhere.

Under **Recent runs**, choose **Show**. Check the environment and date in **Selected review** before downloading. Each download uses saved results without querying Dataverse. Open **Top recommendations** for up to ten actions in the selected area, starting with red findings. Use rating filters to narrow the findings table. **How this was rated** shows the rules saved at run time. Older runs may lack rules and separate recommendations.

- **Interactive HTML** works offline. Search and filter the findings by rating. Printing includes all findings, including those hidden by filters.
- **Word report** groups findings by area with a summary of recommendations and the scoring model.
- **Excel findings** includes a review summary, rating rules, recommendations and scoring exclusions.

Choose a feature name in **Health findings** to see the recommendation, rating rule and history across the last 30 reviews in this environment. The history labels stopped and partial reviews. Only reviews containing the finding appear.

For new runs, staff with health read access can inspect up to 100 saved items for disconnected references, custom table sizes, missing primary names, large cascading deletes and very wide tables. The custom table list starts with the ten largest populated tables, followed by empty tables. The internal evidence table is separate from report downloads.

Treat these files as internal review material. Downloading does not publish a report to client contacts.

**Environments** starts with the current environment. Select several or choose **All environments** to run the same checks in each, one at a time. Search narrows the buttons and preserves your selection. Review the names before choosing **Run**. Keep this page open until the last environment finishes. Each review counts towards the hourly run limit.

**Stop** lets you stop the active review and skip the rest. Before progress is available you can skip the remaining environments while the current one finishes. A failed request is shown separately and the next environment can still run.

**Environment comparison** shows the completed results side by side. Select a rating to see the details or choose **Only different ratings**. This comparison lasts until you run again or leave the current view. Each saved review remains in its own environment’s history.

Filter results by area above the findings table. The count above the run button shows how much of the plan is available. Each saved run shows how many of its selected checks could run. A targeted run appears in **Recent runs** and leaves the last full review on Overview.

The retired features check covers customer dialog definitions (including inactive ones), cases using Responsible Contact and visible solutions for six retired or deprecated products. These are Fundraising and Engagement, Voice of the Customer, Project Service Automation, outbound marketing, Social Engagement and Unified Service Desk. It checks for visible matches only. A green result is limited to what the signed-in account can read.

The two workflow checks count active customer workflows, excluding Microsoft solutions. Background workflows turn red at 25 and real-time workflows at 10. Lower positive counts are amber. Review the migration advice before changing any workflow.

**Information** counts towards coverage without contributing points or appearing as a pass in charts. Inventories summarise visible model-driven apps, custom root roles and non-Microsoft solutions. The review flags ten or more empty custom tables and knowledge articles with none published as amber.

Auditing off is red in production and amber elsewhere. Unmanaged solutions are red in production and informational elsewhere. These rules use the Enterprise production flag. There is no separate test-environment flag.

**Cascade deletes** reviews custom relationships between different tables. A child table with at least one million rows is amber, rising to red at five million. Missing counts or more than 200 affected child tables give **Not run**. The review does not delete records.

**Plug-in step configuration** flags disabled run-as users in red. Named accounts, inactive or duplicate steps, retained successful jobs, synchronous changes on busy tables and images taking every column are amber. The review does not retrieve configuration text.

**Custom role checks** compare the privilege count with System Administrator. A role is red if it has at least 80% of that count and at least half its privileges apply across the organisation. The separate high-risk check rates impersonation red and flags role management, bulk deletion, customisation and organisation-wide deletion on core tables as amber. Both checks show **Not run** above 60 custom root roles. Missing administrator access can prevent comparison without blocking the high-risk check.

**Plug-ins and integrations** includes service endpoints and webhooks. Retired ACS authentication or unencrypted addresses are red. Keys in addresses are amber. Under **Security and access**, review public custom APIs without an execute privilege and check SQL access, attachment blocking and production inactivity timeouts. Reports contain summary counts and recommendations without endpoint addresses or role names.

**Microsoft health rule sets** reads existing Solution Health Hub results. The latest result for each rule counts. A failure is amber, warnings alone are informational and all passes are green. Missing, unrecognised or incomplete results show as **Not run**. Run the rules in Solution Health Hub first. The review reads up to 2,000 results and saves counts without rule messages.

The results show red findings first, then amber findings, checks that could not run, green results and information. The table includes these groups.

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

Anyone with health read access can see history. Running and stopping require health run access. The three retired feature results count as one check. Up to 51 checks can currently run. No platform score appears until at least half the checks in the plan have run.

### Health trends
Choose an environment and open **Trend** inside **Health check**. Switch between red findings, amber findings and scores. The table shows coverage and the worst measured rating in each area. A dash means no reading. Check coverage when comparing reviews, particularly after an upgrade.

**What changed** compares the two latest eligible reviews by finding ID. A red or amber finding without a previous reading says **Not checked before**. A missing current reading cannot count as an improvement. The trend uses the last 100 saved runs and excludes stopped, targeted and wholly unreadable reviews. Opening Trend reads saved data only.

## Roles and permissions
Open **Settings** and choose **Roles & permissions** to see which console permissions each role grants. Choose **New role** to define a role. Assign it in **Users & groups**. For Dataverse security roles, use **Role builder** instead.

## Users and groups
Open **Settings** and choose **Users & groups**. Check the scope of each assignment. An organisation role applies across clients. Choose one client when someone needs access only to that client.

## Modules
Choose a client, then open **Settings** and choose **Modules**. Review its add-ons and enabled modules before saving. A disabled module is unavailable across that client’s menu, pages, jobs, tools and reports. To hide a page only for yourself, use **Your settings**.

## Branding
Open **Settings** and choose **Branding**. Review the product name, colour and layout in the preview before saving for the organisation. A personal palette in **Your settings** can override the colour you see.

## Audit log
Choose a month to review changes and refusals. **Check the chain** verifies the links between saved entries. Choose **Export CSV** for a copy of that month’s log. Keep the download somewhere appropriate for client information.

## Licences and billing
Use **Settings** and **Licences & billing** to review the console plan and client places in use. Test clients and clients with only non-production environments use no places. To review Microsoft subscriptions for a client, open **Licences** in the work menu.

## Help
Choose **Help** on a page to open its guide section. Use **Search the guide** to find matching sections or choose a topic from the contents. Use your browser’s Back button to return to the previous page.

## Health score

Open **Admin › Health score** with organisation-wide permission to manage health scores. Changes apply to future Dataverse checks across all clients. Each review keeps the rules used at the time.

Set weights, red and amber deductions and the maximum score allowed with a red security finding. Leave the cap blank for no limit. Enter a deduction against a check to override the usual cost. Clear it to inherit the default. Excluded checks and zero-weight areas still appear in findings and coverage but do not affect the score or security cap.

Choose an environment and **Preview score** to compare the latest complete review in recent history against your proposed settings. You need health read access. If fewer than half the checks ran or no weighted areas were measured, the score is unavailable. Preview makes no changes. **Restore defaults** changes the form only. Choose **Save scoring rules** and confirm to apply your changes.

## Run history

Under **Dataverse & Power Platform**, choose **Run history**. Pick 1, 7, 14 or 30 days or choose **Custom**. Both dates are included in UTC. The hourly failure chart uses your local time. Expand **Read hourly counts** for the exact figures. Older ranges may be incomplete when the read limits are reached. The environment comparison counts recorded activity. Choose an environment for daily readings, recurring errors and details. Errors are grouped by component and the first line of the error message. **Latest** is the last observed result for that component. Exceptions-only tracing may hide later successes. The review reads up to 2,000 flow runs and 1,000 plug-in traces per environment.

With change permission, select **Off**, **Exceptions** or **All** under **Plug-in traces**. Every tracing change applies across the selected environment and needs a reason and another person’s approval. Full tracing may record sensitive data and increase storage costs.

Clear **Failures only** to see other activity. Expand a flow to open the run in Power Automate where a link is available. Expand a plug-in result to see the exception and trace. **Export all to Excel** reads the period again across environments. Treat the resulting file as internal.

Choose **For a record** and paste a Dynamics record link from the selected environment or enter its GUID. A logical table name narrows the search. Match results depend on Power Automate access and retained trigger outputs. Expand a matched flow to see its steps. Review the flows checked and any access warnings before concluding that no flow ran. System jobs match the regarding record. Trace matches use correlation or a mention of the record ID.

## Solutions

Compare visible solutions across the selected client’s Dataverse environments. Search by solution, logical name or publisher. Microsoft solutions are hidden until you include them or choose their publisher. **Only differences** shows missing installations, version differences and changes in managed status. An unreadable environment is excluded from that comparison. Modified and installed dates are shown when available. The workbook includes all publishers.

## Apps & features

Switch between **Products**, **Model-driven apps** and **Features**. Products are recognised from installed solutions. Review app publication dates and managed status, or choose a feature group to compare settings across environments. Use **Only differences** to narrow the comparison. Read warnings indicate incomplete results. Export all three inventories to Excel. Installation and publication do not confirm active use or licence coverage.

## Environment compare

Choose a source and a different target under the same client. In **Overview**, tick the sections to read and choose **Compare**. Check unavailable sections separately. A failed read gives no evidence that the two environments match. Select a solution difference to open its components, or enter a unique name under **Solution components**. Both present means the content was not compared. Expand **Compare definitions** on supported components to see removed (−) and added (+) lines.

Use **Data model drift** for your own publisher prefixes, one prefix or all publishers. Display name changes are shown separately. Other differences need review. **Release readiness** checks the target for missing connections, variables and unmanaged customisations. Add a solution unique name to compare with the source. Review blockers and warnings and confirm dependencies in Microsoft’s import checks. The comparison never deploys anything.

**Export all to Excel** rereads the selected sections and includes every impact level. Keep the file internal because it can include environment configuration.
