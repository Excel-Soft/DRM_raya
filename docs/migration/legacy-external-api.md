# Legacy external JSON APIs (PHP → Node)

External apps historically called:

| Old file | New handler |
|----------|-------------|
| `index.php` (via `/api/{endpoint}`) | `backend/src/server/routes/legacy-external-api/` |
| `company.php` | `GET /company.php` |
| `insert_api_data.php` | `POST /insert_api_data.php` |
| `Serviceapis.php?endpoint=service-private-pool-customer` | Same query string + `/api/service-private-pool-customer` |

## Behaviour

- **No JWT** — same public CORS as old PHP (`Access-Control-Allow-Origin: *`).
- **`GET /api/customers`** — legacy shape (`status`, `data`, `result`) only when the caller has **no** auth token and **no** `pageSize` / `search` / `sortBy` query params (SPA CRM keeps the modern route).
- **Data** — reads `legacy_archive.*`; writes from `insert_api_data.php` upsert into `legacy_archive.webxl_project_data` and insert into `legacy_archive.webxl_complaints`.

## Nginx cutover (safe)

1. Point `/api/customers`, `/api/cname/*`, … and the PHP filenames above to the Node backend (port 5001).
2. Keep old PHP files on disk as fallback until external partners confirm.
3. Smoke-test: `GET /api/service-team`, `GET /api/companies-with-details?page=1`, `POST /insert_api_data.php` with `action=save_project_data`.

## Not yet ported 1:1

Endpoints listed in `segments.ts` but returning `{ status: "false", result: "not found" }` still need handler bodies copied from `index.php` (products, portfolio, in-service-* month windows, `update_project`, etc.). Add cases in `handlers.ts` as partners report usage.