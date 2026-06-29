# apps/web

Next.js static-export SPA for the Week 2 trend chart slice.

## Local development

```bash
cd apps/web
corepack yarn install
NEXT_PUBLIC_API_BASE_URL=http://localhost:3000 corepack yarn dev
```

Run the API with:

```bash
WEB_ORIGIN=http://localhost:3002 COOKIE_SAMESITE=lax COOKIE_SECURE=false yarn start:dev
```

Localhost ports are same-site, so the development refresh cookie can remain `SameSite=Lax` and non-secure.

## Production contract

- Static output: `corepack yarn build` writes `out/`.
- Public build env only: `NEXT_PUBLIC_API_BASE_URL=https://<api-domain>`.
- No secrets may be injected into the static bundle.
- API must use the deployed web origin exactly: `WEB_ORIGIN=https://<web-domain>`.
- Cross-site refresh cookies require `COOKIE_SAMESITE=none` and `COOKIE_SECURE=true`.

## Manual cross-site check

1. Start API with `WEB_ORIGIN=http://localhost:3002 COOKIE_SAMESITE=lax COOKIE_SECURE=false`.
2. Start web with `NEXT_PUBLIC_API_BASE_URL=http://localhost:3000 corepack yarn dev`.
3. In the browser, log in and confirm `/v1/auth/login` sets the `rt` cookie.
4. Confirm `/v1/trends` responses include `Access-Control-Allow-Origin: http://localhost:3002` and `Access-Control-Allow-Credentials: true`.
5. Refresh the page and confirm silent refresh restores the in-memory access token.
