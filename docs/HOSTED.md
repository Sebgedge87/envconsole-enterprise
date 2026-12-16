# Hosted Entra sign-in

This entry point is for a single partner's Azure App Service. It relies on App Service Authentication for the interactive sign-in, secure cookies, session renewal and logout. Do not expose the Node process directly. Keep the site in staging until the checks below have been completed.

## Provision the partner site

1. Use a dedicated single-tenant Entra web application. Configure the App Service HTTPS callback at `/.auth/login/aad/callback`. Require user assignment. Define the user app roles `Console.Staff` and `Console.Contact`. Assign exactly one to each person. Invite external contacts as guests in the partner tenant and assign only the contact role.
2. Require App Service Authentication on all paths with the tenant-specific Microsoft provider. Enable token storage and HTTPS only. Redirect unauthenticated browsers to Microsoft. Set the session lifetime to at most 12 hours without a rolling extension. Verify that the proxy strips incoming identity headers and provides the authenticated principal ID, provider and Entra v2 ID token. Block any alternate path to the application process. Keep provider secrets in Key Vault.
3. Give the site managed identity data access to the dedicated Azure Table and read access to the required connection secrets in its own vault. Create the table before startup. Use UK South and the agreed UK West recovery region. Use a separate partner application registration for reading customer systems, with customer consent.
4. Set the application settings below. Run `npm ci` and `npm run build` during deployment. Use Node 22 or later and `npm run hosted` as the startup command.

| Setting | Value |
|---|---|
| PCX_ORG | Stable organisation partition ID |
| PCX_HOSTNAME | Exact public host, without scheme or trailing slash |
| PCX_TENANT_ID | Partner tenant GUID |
| PCX_WEB_APP_ID | Entra web application client GUID |
| PCX_STORAGE_ACCOUNT | Storage account name |
| PCX_TABLE | Existing table name |
| PCX_KEYVAULT_URL | HTTPS vault origin |
| PCX_PARTNER_APP_ID | Customer access application ID |
| PCX_PARTNER_SECRET_NAME | Name of that application's secret in this vault |
| PCX_INITIAL_ADMIN | Partner staff member's Entra object ID for an empty directory |

The first empty-directory start records a bootstrap marker and gives the initial staff member the organisation admin role. Verify the assignment before removing the initial admin setting. The marker prevents automatic regrant after removal. An existing directory needs a working staff assignment before migration.

## Authorise and check access

In **Users & groups**, assign the user's object ID or `group-` followed by the group's lowercase object ID. Enable group claims in the web application's ID token to use group assignments. If Entra omits memberships because of group overage, those groups grant nothing. Assign contacts a client-only role for a specific client. The staff app role by itself grants no console permissions.

The API verifies the tenant, issuer, audience, signature, role, token age and object ID. The audit log records first use of a verified token on the profile endpoint. Token renewal may create another entry. Use Entra sign-in logs for failed sign-ins and provider session events. The hosted sign-out menu uses App Service logout. A hosted approval must come from someone else.

Before rollout, verify staff and guest sign-in, denial for an unassigned person, role removal, session expiry, logout and client isolation with separate accounts. Test a read-only connection, a second-person approval and a restore in an isolated staging environment. Do not enable production traffic until these checks pass. The hosted queue worker, deployment automation, monitoring and recovery rehearsal remain separate work.
