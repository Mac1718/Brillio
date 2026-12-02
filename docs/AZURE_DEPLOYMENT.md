# Azure deployment and operations guide

brillo runs as one Node.js service that serves the built React app and the API
from the same origin. Production uses:

| Concern | Azure service |
| --- | --- |
| App + API hosting | Azure App Service (Linux, Node.js 22) |
| Relational data | Azure Database for PostgreSQL Flexible Server 16 |
| Uploaded files | Azure Blob Storage (private container) |
| Secrets | Azure Key Vault (App Service Key Vault references) |
| Monitoring | Application Insights + App Service logs |

Nothing in production depends on the machine's local disk. SQLite remains the
zero-setup option for local development only.

> All commands below use placeholders such as `<resource-group>` and
> `<app-name>`. No real credential belongs in this repository.

---

## 1. Create the resource group and PostgreSQL server

```bash
az group create --name <resource-group> --location centralindia

az postgres flexible-server create \
  --resource-group <resource-group> \
  --name <pg-server> \
  --location centralindia \
  --admin-user brillo_admin \
  --admin-password '<strong-password-from-key-vault>' \
  --version 16 \
  --tier Burstable \
  --sku-name Standard_B1ms \
  --storage-size 32 \
  --public-access 0.0.0.0-255.255.255.255 \
  --yes

az postgres flexible-server db create \
  --resource-group <resource-group> \
  --server-name <pg-server> \
  --database-name brillo
```

Production should use **Private access (VNet integration)** instead of
`--public-access`, with the App Service VNet-integrated into the same subnet.
If you keep public access, restrict the firewall to the App Service outbound
IPs (`az webapp show --query outboundIpAddresses`).

SSL is enabled by default on Flexible Server. The connection string is:

```
postgresql://brillo_admin:<password>@<pg-server>.postgres.database.azure.com:5432/brillo?sslmode=require
```

## 2. Create the storage account

```bash
az storage account create \
  --resource-group <resource-group> \
  --name <storage-account> \
  --location centralindia \
  --sku Standard_LRS \
  --kind StorageV2 \
  --min-tls-version TLS1_2 \
  --allow-blob-public-access false

az storage container create \
  --account-name <storage-account> \
  --name brillo-files \
  --auth-mode login
```

The application creates the container if it is missing, but doing it once here
proves the account and RBAC work. Blob names are `module/record/uuid-filename`,
so two uploads with the same original name never collide.

## 3. Create the App Service

```bash
az appservice plan create \
  --resource-group <resource-group> \
  --name <plan-name> \
  --is-linux \
  --sku B1

az webapp create \
  --resource-group <resource-group> \
  --plan <plan-name> \
  --name <app-name> \
  --runtime "NODE:22-lts"

az webapp config set \
  --resource-group <resource-group> \
  --name <app-name> \
  --startup-file "npm start" \
  --always-on true \
  --health-check-path "/api/health" \
  --ftps-state Disabled \
  --min-tls-version 1.2

az webapp update \
  --resource-group <resource-group> \
  --name <app-name> \
  --https-only true
```

The server binds to `process.env.PORT`, which App Service provides, so do not
hardcode a port. `WEBSITES_PORT` is only needed for container deployments.

## 4. Managed identity and permissions

```bash
az webapp identity assign --resource-group <resource-group> --name <app-name>
PRINCIPAL_ID=$(az webapp identity show -g <resource-group> -n <app-name> --query principalId -o tsv)

STORAGE_ID=$(az storage account show -g <resource-group> -n <storage-account> --query id -o tsv)
az role assignment create \
  --assignee "$PRINCIPAL_ID" \
  --role "Storage Blob Data Contributor" \
  --scope "$STORAGE_ID"
```

With that assignment the app authenticates to Blob Storage with
`DefaultAzureCredential` — no account key anywhere. Keep
`AZURE_STORAGE_CONNECTION_STRING` unset in Azure.

## 5. Key Vault

```bash
az keyvault create \
  --resource-group <resource-group> \
  --name <key-vault> \
  --enable-rbac-authorization true

VAULT_ID=$(az keyvault show -n <key-vault> --query id -o tsv)
az role assignment create --assignee "$PRINCIPAL_ID" --role "Key Vault Secrets User" --scope "$VAULT_ID"
```

Store the three secrets (you will be prompted, so they never land in shell
history):

```bash
az keyvault secret set --vault-name <key-vault> --name database-url --value "<postgres connection string>"
az keyvault secret set --vault-name <key-vault> --name jwt-secret --value "$(openssl rand -hex 32)"
az keyvault secret set --vault-name <key-vault> --name bootstrap-admin-password --value "<initial admin password>"
```

An App Service setting can reference a secret like this:

```
@Microsoft.KeyVault(SecretUri=https://<key-vault>.vault.azure.net/secrets/database-url/)
```

The App Service identity must hold **Key Vault Secrets User** for these to
resolve. Rotating a secret in Key Vault is enough — no redeploy is needed.

## 6. Application settings

| Setting | Value | Notes |
| --- | --- | --- |
| `NODE_ENV` | `production` | Required; enables secure cookies and JSON logs |
| `DATABASE_URL` | Key Vault reference | PostgreSQL connection string |
| `DATABASE_SSL` | `true` | Managed PostgreSQL requires TLS |
| `DB_POOL_MAX` | `10` | Per instance |
| `DB_CONNECT_RETRIES` | `10` | Startup retry budget with backoff |
| `AZURE_STORAGE_ACCOUNT` | `<storage-account>` | Chooses Blob storage automatically |
| `AZURE_STORAGE_CONTAINER` | `brillo-files` | Created on first use |
| `JWT_SECRET` | Key Vault reference | Long random value; server refuses the dev default |
| `JWT_TTL` | `12h` | Session length |
| `COOKIE_SECURE` | `true` | Behind HTTPS |
| `CORS_ORIGIN` | *(empty)* | Only for a separate frontend origin |
| `PORT` | *(unset)* | App Service provides it |
| `MAX_UPLOAD_MB` | `25` | Must match the multer limit |
| `STORAGE_DRIVER` | *(unset)* | Chosen automatically: `azure` when storage is configured, otherwise `local` |
| `SCM_DO_BUILD_DURING_DEPLOYMENT` | `false` | The zip already carries the build; see `.deployment` |
| `APPLICATIONINSIGHTS_CONNECTION_STRING` | App Insights value | Optional telemetry |
| `BOOTSTRAP_ADMIN_EMAIL` | `admin@yourcompany.com` | Used only while `users` is empty |
| `BOOTSTRAP_ADMIN_PASSWORD` | Key Vault reference | Remove after first sign-in if you prefer |
| `BOOTSTRAP_ADMIN_NAME` | `Administrator` | Display name |

Set them in bulk:

```bash
az webapp config appsettings set --resource-group <resource-group> --name <app-name> --settings \
  NODE_ENV=production \
  DATABASE_SSL=true \
  DB_POOL_MAX=10 \
  DB_CONNECT_RETRIES=10 \
  AZURE_STORAGE_ACCOUNT=<storage-account> \
  AZURE_STORAGE_CONTAINER=brillo-files \
  COOKIE_SECURE=true \
  MAX_UPLOAD_MB=25 \
  JWT_SECRET='@Microsoft.KeyVault(SecretUri=https://<key-vault>.vault.azure.net/secrets/jwt-secret/)' \
  DATABASE_URL='@Microsoft.KeyVault(SecretUri=https://<key-vault>.vault.azure.net/secrets/database-url/)' \
  BOOTSTRAP_ADMIN_EMAIL=admin@yourcompany.com \
  BOOTSTRAP_ADMIN_PASSWORD='@Microsoft.KeyVault(SecretUri=https://<key-vault>.vault.azure.net/secrets/bootstrap-admin-password/)'
```

## 7. Database migrations

Migrations run automatically at startup and only ever add objects — they never
drop or truncate a table, so records survive every deployment. To apply them as
a separate step (recommended when more than one instance is running):

```bash
# from a machine that can reach PostgreSQL
DATABASE_URL='postgresql://...' DATABASE_SSL=true npm run migrate
```

The command is idempotent and safe to repeat. With multiple App Service
instances, run it once before scaling out so two instances cannot race the same
migration.

## 8. First administrator

Set `BOOTSTRAP_ADMIN_EMAIL` and `BOOTSTRAP_ADMIN_PASSWORD`, start the app once,
and sign in. The bootstrap runs only while the `users` table is empty; later
accounts are created from the **Users** page. There is no public signup.

## 9. Deploy the application

The repository includes `.github/workflows/azure-app-service.yml`. It installs,
tests, builds, prunes to production dependencies and deploys the folder.

1. In App Service: **Download publish profile**.
2. Add it to the repository as the secret `AZURE_WEBAPP_PUBLISH_PROFILE`.
3. Add the app name as the repository variable `AZURE_WEBAPP_NAME`.
4. Push to `main`.

OIDC (`azure/login` with a federated credential) is the stronger alternative:
add an `azure/login@v2` step with `client-id`, `tenant-id` and
`subscription-id`, drop the publish-profile input, and keep `AZURE_WEBAPP_NAME`.
The zip already contains `dist/` and the pruned production `node_modules`, and
the repository's `.deployment` file disables a remote rebuild so what CI tested
is exactly what runs.

Manual deployment works too:

```bash
npm ci && npm run build && npm prune --omit=dev
zip -r deploy.zip . -x '.git/*' 'data/*' 'backups/*' 'qa/*'
az webapp deploy --resource-group <resource-group> --name <app-name> --src-path deploy.zip
```

The API serves `dist/` itself, so no production proxy is involved. All
frontend calls are relative (`/api/...`), so no localhost URL ships to users.

## 10. Custom domain and HTTPS

```bash
az webapp config hostname add --resource-group <resource-group> --webapp-name <app-name> --hostname app.example.com
az webapp config ssl create --resource-group <resource-group> --name <app-name> --hostname app.example.com
az webapp config ssl bind --resource-group <resource-group> --name <app-name> --certificate-thumbprint <thumbprint> --ssl-type SNI
```

"HTTPS Only" is already on. With `COOKIE_SECURE=true` the session cookie is only
ever sent over HTTPS.

## 11. Backups and recovery

**PostgreSQL** — Flexible Server takes automated backups (7–35 days) with
point-in-time restore. Set the retention explicitly:

```bash
az postgres flexible-server update -g <resource-group> -n <pg-server> --backup-retention 14
```

Restore to a new server, then point `DATABASE_URL` at it:

```bash
az postgres flexible-server restore -g <resource-group> -n <pg-server>-restored \
  --source-server <pg-server> --restore-time "2026-01-31T10:00:00Z"
```

For off-Azure copies, dump regularly:

```bash
pg_dump "$DATABASE_URL" --no-owner --format=custom --file brillo-$(date +%F).dump
pg_restore --no-owner --clean --if-exists --dbname "$DATABASE_URL" brillo-2026-01-31.dump
```

**Blob Storage** — enable soft delete and versioning so accidental file
deletion or overwrite is recoverable:

```bash
az storage account blob-service-properties update \
  --account-name <storage-account> \
  --enable-versioning true \
  --enable-delete-retention true \
  --delete-retention-days 30
```

The application's Recycle Bin covers database records for 72 hours; Blob soft
delete covers the files. Application deployments never delete either.

## 12. Monitoring and troubleshooting

```bash
az webapp log tail --resource-group <resource-group> --name <app-name>
az webapp log config --resource-group <resource-group> --name <app-name> \
  --application-logging filesystem --level information --docker-container-logging filesystem
```

- `GET /api/health` — database reachable (App Service health check).
- `GET /api/health/ready` — database plus the configured storage backend.
- With `APPLICATIONINSIGHTS_CONNECTION_STRING` set, warnings and exceptions
  flow to Application Insights; production log lines are JSON.
- HTTP auto-instrumentation is deliberately disabled in the Application Insights
  SDK (see `server/index.js`): request telemetry already comes from the
  structured log line, and disabling it keeps headers and cookies out of
  telemetry.

### Dependency notes

`npm audit --omit=dev` reports one high advisory in `xlsx` with no fixed release
on npm (prototype pollution / ReDoS). Workbooks are only ever parsed after an
authenticated admin or manager uploads them; no user-supplied formula is
evaluated. Three moderate advisories remain in the Azure Monitor OpenTelemetry
chain that `applicationinsights` depends on; their affected component (HTTP
instrumentation) is disabled, and `npm audit fix` only offers a downgrade to an
older, more vulnerable release. Re-check both when SheetJS publishes a fixed
package and when the monitor SDK updates its OpenTelemetry dependency.

| Symptom | Check |
| --- | --- |
| App restarts at startup | `JWT_SECRET` missing (server refuses the development secret), or `DATABASE_URL` unreachable — logs show retry attempts |
| Logins do not persist | HTTPS Only is off, or `COOKIE_SECURE=true` without TLS |
| Uploads fail with 500 | Storage account name, container name, or the managed identity's **Storage Blob Data Contributor** role |
| `relation ... does not exist` | Migrations were not applied — run `npm run migrate` |
| Files gone after redeploy | `STORAGE_DRIVER=local` instead of Blob storage (a startup warning says so) |

---

## Moving existing SQLite data to PostgreSQL

1. Create an empty PostgreSQL database and apply the schema:

   ```bash
   DATABASE_URL='postgresql://...' DATABASE_SSL=true npm run migrate
   ```

2. Copy the rows (additive and idempotent; existing rows are never changed):

   ```bash
   node scripts/sqlite-to-postgres.mjs \
     --sqlite ./data/brillo.db \
     --database-url 'postgresql://...'
   ```

   The script orders tables by their foreign keys, copies only columns that
   exist in both schemas, and skips `schema_migrations` so the target keeps its
   own history. Verify the per-table counts it prints.

3. Copy uploaded workbooks to Blob Storage if you want them retained. Files
   recorded before migration are registered as `provider = local`; the Files API
   reads them from `UPLOAD_DIR`, so either keep that directory mounted for the
   first deployment or re-upload the workbooks after the cut-over.

4. Sign in with the same credentials (password hashes are copied as-is).

## Verified locally versus pending in Azure

Verified against a real PostgreSQL 16 instance and the local storage driver:
migrations 001–017, bootstrap admin, login/session, asset import (records +
source file), SAM import (records + source file), file metadata/download/delete,
duplicate-column guard, PDF and Excel exports, vendor CRUD, recycle bin, clear
data, restart persistence, and PostgreSQL restart persistence.

Pending, because no Azure subscription is available in this environment:

- Blob Storage against a live storage account (the SDK driver is implemented and
  configured, but has not been executed against Azure).
- Managed identity, Key Vault references, App Insights ingestion, Front Door,
  custom domains and the GitHub Actions deployment.

Run the checklist in `README.md` → *Azure acceptance checklist* in a staging
slot before switching traffic to production.
