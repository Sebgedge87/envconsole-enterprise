# Staging, recovery and monitoring

## Deploy a partner site

Use a dedicated staging resource group in UK South. The template creates a billable Linux App Service plan, App Service, data and recovery storage accounts, table, job queue, Key Vault, Log Analytics, Application Insights and a metric alert. UK South geo-redundant storage uses UK West. A second running app is not provisioned. The queue needs a worker before scheduled work can run. Use a pre-existing, tested action group. Keep the vault dedicated to this organisation.

1. Prepare the registrations and roles in [Hosted setup](HOSTED.md). Select a lowercase alphanumeric prefix of 3–10 characters. Set shell variables below to identifiers only. Check the active subscription with `az account show`.
2. Run a preview and inspect deletions, charges, identity scopes and regions. The template manages the full App Service settings collection. Use a new resource group for the first rehearsal.

```bash
args=(--resource-group "$GROUP" --template-file infra/main.bicep --parameters "prefix=$PREFIX" "org=$ORG" "webAppId=$WEB_APP" "partnerAppId=$PARTNER_APP" "adminObjectId=$ADMIN" "actionGroupResourceId=$ACTION_GROUP")
az deployment group what-if "${args[@]}"
az deployment group create "${args[@]}" --query properties.outputs
```

3. Add the web authentication secret as `website-auth` and customer connector credential as `partner-credential` to the provisioned vault using the secure portal. Never include their values in parameters or CI logs. Configure the callback with the returned hostname. Confirm Key Vault reference resolution after role propagation.
4. Build on Linux with Node 22 using `npm ci` and `npm run build`. Package dist, package.json, package-lock.json and production dependencies at the zip root. Deploy with `az webapp deploy --resource-group "$GROUP" --name "$APP" --type zip --src-path "$PACKAGE"`. Verify the site denies unauthenticated requests before using real data.
5. Follow the staged account checks in HOSTED.md. Confirm HTTP telemetry reaches Application Insights and excludes token headers and client evidence. The default alert triggers on five server errors in five minutes. Validate delivery with Azure Monitor's action group test in staging. Agree thresholds, recipients and retention before production.

## Backup

Geo-replication also propagates accidental changes. Keep separate authenticated snapshots. The CLI uses a managed identity or Azure CLI sign-in and processes the partition in memory. Size the operator host for the entire data set. Stop **all** app instances and workers for the source during capture. Use a separate backup operator with Table Data Reader and Blob Data Contributor on the recovery container. The site identity has no recovery access.

Set PCX_BACKUP_KEY from an independently recoverable secret store, using a random 32-byte base64 value per organisation. Keep the secret version alongside the recovery log, never inside the snapshot. Use a new file name for every run and a private working directory.

```bash
umask 077
FILE="$ORG-$(date -u +%Y%m%dT%H%M%SZ).ece"
node dist/apps/cli/recovery.js backup "$ACCOUNT" "$TABLE" "$ORG" "$FILE" &&
az storage blob upload --auth-mode login --account-name "$BACKUP" --container-name recovery --file "$FILE" --name "$FILE" --overwrite false
```

Check the exit status and blob length before resuming writers. Record snapshot time, count, duration, key version and operator. Blob versioning and 30-day soft deletion are enabled. Agree snapshot cadence and expiry with the owner. This procedure is operator-triggered. It does not back up Entra configuration, vault secrets, app packages or unrelated organisations.

## Rehearse recovery

Use an isolated **empty** table in a recovery account with no active writers, application traffic or job processing. Use the same organisation ID. Grant the restore operator Blob Data Reader and Table Data Contributor on the recovery target only. Retrieve the matching secret version in a fresh private directory.

```bash
az storage blob download --auth-mode login --account-name "$BACKUP" --container-name recovery --name "$FILE" --file "$FILE" &&
node dist/apps/cli/recovery.js restore "$RECOVERY_ACCOUNT" "$RECOVERY_TABLE" "$ORG" "$FILE"
```

Authentication and organisation checks run before writes. The CLI verifies counts, every recovered value and the audit chain. A failed partial restore requires another empty target. Keep the original intact. Confirm client separation, role assignments, sampled saved reports and audit continuity in isolation. Review pending changes and outbound jobs before enabling anything. Record elapsed recovery time and the latest recoverable timestamp. Do not switch traffic until the owner accepts the rehearsal. For UK South loss, recover into UK West with a staged site, new identity bindings and updated callback, using a verified available copy of the snapshot. Validate this regional procedure separately.
