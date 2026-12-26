# Client-facing outage contract

Status: accepted (ADR 0003 #23, portfolio #40). Applies to the apex portfolio
served via `Cloudflare Tunnel -> Caddy (127.0.0.1:8080) -> Node SSR (127.0.0.1:4321)`.

## Contract

- **No markdown or static fallback content.** Degraded states are explicit:
  a branded, self-contained 503 HTML page for blocking failures, or a branded
  advisory banner for non-blocking degradation. The 503 page uses inline CSS
  only so it remains legible even if static assets or site CSS fail.
- **Granular per-component messages** for `api`, `database`, and `ingestion`
  (see `src/lib/outage.ts` `COMPONENT_INFO`):
  - `api` / `database` with status `unavailable` => HTTP 503 page listing every
    affected component, `Cache-Control: no-store`, `Retry-After: 30`.
  - `api` / `database` with status `degraded`, or `ingestion` `degraded` /
    `unavailable` => HTTP 200 page with the advisory banner,
    `Cache-Control: no-store` (degraded responses are never cached).
- **Tight timeouts and circuit breaker:** health probes default to 1500 ms via
  `AbortSignal.timeout`, with a per-component `CircuitBreaker` (3 failures to
  open, 30 s cooldown, single half-open probe; ingestion uses 2 failures /
  60 s). No background timers: probes only run on requests, so a breaker adds
  no load when idle.
- **Asynchronous external ingestion only:** `assertInternalUrl()` rejects any
  non-loopback/private/`.internal` URL before a synchronous fetch, enforcing that
  external upstream data is ingested into Postgres asynchronously and never
  fetched on a user request. Future ingestion code must use a background worker.

## Runtime inputs (all optional)

| Variable | Purpose |
|----------|---------|
| `PORTFOLIO_OUTAGE_COMPONENTS` | Force component states for rehearsal/ops, e.g. `api`, `api,database`, `ingestion:degraded`. |
| `PORTFOLIO_API_HEALTH_URL` | Internal loopback/private health URL for `api`. |
| `PORTFOLIO_DB_HEALTH_URL` | Internal loopback/private health URL for `database`. |
| `PORTFOLIO_INGEST_HEALTH_URL` | Internal loopback/private health URL for `ingestion` (advisory). |
| `PORTFOLIO_HEALTH_TIMEOUT_MS` | Probe timeout override (default `1500`). |

`GET /api/health` returns live component statuses as JSON with the same HTTP
status (200/503) and `no-store`; it is never intercepted by the 503 HTML
middleware, so health checks and monitoring can read structured state.

## Local verification

```bash
npm ci
npm test          # unit tests: circuit breaker, timeouts, URL guard, messages
npm run build     # astro check + build
npm run rehearse  # boots built server per failure mode and checks HTTP responses
```

Rehearsal covers healthy, `api`, `database`, `api,database`, and
`ingestion:degraded` modes, asserting status codes, branded copy, `no-store`,
`Retry-After`, `/api/health`, and absence of markdown fallback. CI runs all
three in `.github/workflows/build.yml`.
