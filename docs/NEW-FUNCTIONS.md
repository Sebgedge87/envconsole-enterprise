# Functions 49–54 for owner review

Proposed first release, awaiting agreement. Each page shows the selected client, last successful collection time, coverage and missing permissions. Use the existing organisation and client boundary, module switches and read permissions. Require the corresponding run permission for manual collection. Store summaries within the client. Never collect message bodies, run inputs, queue payloads or credentials.

| Function | Page and question | Proposed collection and acceptance check |
|---|---|---|
| 49 | Tenant and Support view · Is a Microsoft incident affecting this service? | Read Graph service health with ServiceHealth.Read.All. Link both views to one incident history, showing affected service, status and timestamps. Reopening a resolved incident updates its existing entry. |
| 50 | Admin → Clients · What can this connection read? | Client managers see configured scopes and results from small read requests for enabled connectors. Distinguish denied, disconnected, throttled and untested. Never change consent or infer write access from a read. |
| 51 | Azure · Which integrations need attention? | For a selected subscription show Logic App run outcomes, Function failure counts and Service Bus dead-letter counts. Use ARM and configured monitoring reads. Missing telemetry shows unknown. Never dequeue or retry. |
| 52 | Business Central · Which job queues have stopped? | Read each supported company's job queue status, last run and next due time through its authorised API. Deduplicate in-console warnings by company and job. Show unsupported endpoints separately. |
| 53 | Business Central · What changed after the update? | Compare two complete environment snapshots of versions and installed extensions. Show added, removed and updated extensions. An incomplete list cannot imply removal. |
| 54 | SharePoint · Who gained access? | Compare two complete snapshots of visible site permissions and sharing links. Group by site, principal and role. Distinguish inherited access where available. Exclude link URLs and flag partial coverage. |

The proposed defaults are manual checks plus existing scheduled reads where configured, in-console warnings only and existing retention settings. Before release test two clients with identical resource names, revoked access between captures, empty and partial responses, dark and light themes, phone layouts and keyboard navigation.
