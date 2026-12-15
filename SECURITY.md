# Security notes

Authentication uses individual accounts and hashed passwords. Authorization is enforced on protected API routes; frontend navigation is not the security boundary. User IDs are retained for audit attribution, not record ownership filtering.

Production must provide a non-default `JWT_SECRET`, HTTPS-only secure cookies, restricted `CORS_ORIGIN`, PostgreSQL TLS, private Azure Blob storage, and managed identity or Key Vault references. Do not commit `.env` files, credentials, tokens, or connection strings.

Uploads are authenticated, module-scoped, size-limited and parsed server-side. Review `npm audit` advisories before each release, keep dependencies current, and monitor `/api/health/ready` plus application logs without recording secrets.
