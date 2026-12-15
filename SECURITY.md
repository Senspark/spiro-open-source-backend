# Security Policy

## Reporting a Vulnerability

Please **do not** report security vulnerabilities through public GitHub issues.

Instead, report them privately to the repository maintainers with:
- A description of the vulnerability and its potential impact
- Steps to reproduce or a minimal proof of concept
- Affected endpoints or files

## Production Deployment Checklist

Before deploying this server to any public or staging environment:
1. Generate fresh, cryptographically random values for `REGISTER_SECRET` (64 hex chars). Never use placeholder values from `.env.example`.
2. Ensure `ALLOW_DEV_JWT=false` and set `IS_PROD=true` / `IS_CLOUD=true` appropriately.
3. Configure `ALLOWED_DOMAINS` explicitly rather than leaving wildcard CORS open.
4. Keep `GOOGLE_APPLICATION_CREDENTIALS` and Apple `.p8` keys outside version control.
5. Change default PostgreSQL credentials (`POSTGRES_PASSWORD`) before exposing any database port outside localhost.
