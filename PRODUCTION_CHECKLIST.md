# Production checklist

- [ ] `NODE_ENV=production`, long random `JWT_SECRET`, and `DATABASE_URL` are configured through Key Vault/App Service settings.
- [ ] `STORAGE_DRIVER=azure`, `AZURE_STORAGE_ACCOUNT`, and a private Blob container are configured; managed identity has Blob Data Contributor.
- [ ] `DATABASE_SSL=true`, pool limits, CORS origin, and `COOKIE_SECURE=true` are set for HTTPS.
- [ ] `npm ci`, `npm run migrate`, `npm run build`, and `npm start` succeed in the deployment artifact.
- [ ] `/api/health` and `/api/health/ready` pass from the App Service health probe.
- [ ] Backup/restore, Blob soft delete/versioning, logging, alerting, and rollback have been tested by the infrastructure team.
- [ ] Staging smoke tests cover all roles, shared data, imports/exports, and restricted APIs before production traffic.

## Required application settings

Set these as App Service settings or Key Vault references (never in source):

`NODE_ENV=production`, `DATABASE_URL`, `DATABASE_SSL=true`, `JWT_SECRET`, `JWT_TTL`, `COOKIE_SECURE=true`, `CORS_ORIGIN` (only when the frontend is hosted on another origin), `STORAGE_DRIVER=azure`, `AZURE_STORAGE_ACCOUNT`, `AZURE_STORAGE_CONTAINER`, `DB_POOL_MAX`, `DB_CONNECT_RETRIES`, `MAX_UPLOAD_MB`, and `PORT` supplied by App Service. `AZURE_STORAGE_CONNECTION_STRING` may replace managed identity when approved; do not configure both unnecessarily.

## Staging smoke test

- [ ] Run `npm ci`, `npm run migrate`, `npm run build`, then `npm start` with staging settings.
- [ ] Verify `/api/health` and `/api/health/ready`.
- [ ] Log in separately as Admin, Manager, User, and Engineer; verify logout and secure-cookie behavior.
- [ ] Confirm shared Budget, SAM, and Hardware visibility follows role permissions; verify Engineer cannot access restricted APIs directly.
- [ ] Upload Budget, SAM, and Hardware workbooks and confirm module isolation.
- [ ] Edit and export records, including dynamic FY Budget values, from authorized sessions.
- [ ] Restart the App Service and confirm records and uploaded files remain available.
- [ ] Verify Blob download access is authenticated and unauthorized file access is rejected.
- [ ] Exercise backup/restore and rollback in staging before production cutover.

Live PostgreSQL, Blob, identity, networking, and deployment validation remain infrastructure-team responsibilities until credentials and resources are supplied.
