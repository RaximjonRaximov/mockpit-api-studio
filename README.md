# 🛩 Mockpit API Studio

**Mock REST APIs in seconds.** You can build and test your frontend before the backend exists. Mockpit is a self-hosted mock server with a visual studio. You design endpoints with templated fake data and get instant CRUD collections. You can also simulate latency and failures, watch every request arrive live, and export everything as OpenAPI 3.

![frontend](https://img.shields.io/badge/frontend-vanilla%20JS-7c5cff) ![backend](https://img.shields.io/badge/backend-Node.js%20%2B%20Express-22c55e) ![tests](https://img.shields.io/badge/tests-node%3Atest-blue) ![docker](https://img.shields.io/badge/docker-ready-2496ed)

## ✨ Features

- **🧩 Response templates:** fake data and request echoing inside any body:
  `{{name}} {{email}} {{uuid}} {{int 1 100}} {{float 0 5 2}} {{bool}} {{pick a|b|c}} {{city}} {{company}} {{lorem 8}} {{date}} {{now}} {{seq}} {{index}}`,
  request values `{{params.id}} {{query.page 1}} {{body.user.name}} {{headers.user-agent}}` (the last word is used as a default if the value is missing),
  and arrays with `{{#repeat 10}}…{{/repeat}}` or `{{#repeat 3 8}}` (random count). Repeat blocks can be nested.
- **👀 Live preview:** the template renders as you type, and the preview tells you right away if the JSON is invalid.
- **🗂 CRUD resources:** create `products` from a seed template to get `GET/POST/PUT/PATCH/DELETE /products[/:id]` with field filters, `?q=` full-text search, `_sort/_order`, `_page/_limit` and an `X-Total-Count` header. **Reset to seed** restores the original data at any time.
- **🧭 Smart routing:** `:params` and trailing `*` wildcards are supported. Specific routes win, so `/users/me` beats `/users/:id`, and custom endpoints win over resources. Each method can be set separately, or set to `ANY`.
- **🐢💥 Chaos testing:** each endpoint can have a delay of 0–10 s and a failure rate of 0–100% with a custom 4xx/5xx status. Use it to test spinners, timeouts and retry logic.
- **📡 Live request inspector:** the last 200 requests stream to the studio over SSE, including method, path, query, status, timing, matched route and request/response bodies.
- **▶ Try it:** a request runner built into the studio, plus ready-to-copy `fetch` and `curl` snippets.
- **📄 OpenAPI 3 export:** download a spec with examples, path params and generated CRUD operations.
- **🔐 Shareable and safe:** each workspace has a secret edit key, stored in your browser. Share links open a **read-only** studio, and the mock URLs themselves are public with CORS `*`.
- **💾 Export / import:** move a workspace between machines as a single JSON file.

## 🧱 Tech stack

| Layer | Tech |
|---|---|
| Frontend | Vanilla JS single-page studio, CSS grid, EventSource. No build step. |
| Backend | Node.js 20+, Express 4, Server-Sent Events |
| Core | `src/template.js` (template engine with seedable RNG and output limits), `src/router.js` (pattern matching and specificity), `src/openapi.js` |
| Storage | JSON file with debounced, atomic writes. No database needed. |
| Quality | `node:test` unit and HTTP/SSE integration tests, GitHub Actions (Node 20/22 and Docker build) |

## 🚀 Run locally

```bash
git clone https://github.com/RaximjonRaximov/mockpit-api-studio.git
cd mockpit-api-studio
npm install
npm start          # → http://localhost:3000
npm test
```

Create a workspace. It starts with sample mocks (`/users`, `/users/:id`, `POST /login`, a flaky endpoint and a `todos` CRUD resource), so this works immediately:

```bash
curl http://localhost:3000/m/<workspace-slug>/users?page=2
curl -X POST http://localhost:3000/m/<workspace-slug>/todos -H 'Content-Type: application/json' -d '{"title":"Ship it"}'
```

### Docker

```bash
docker build -t mockpit-api-studio .
docker run -p 3000:3000 -v mockpit-data:/app/data mockpit-api-studio
```

Environment variables: `PORT` (default `3000`), `DATA_FILE` (default `./data/db.json`).

## 🔌 Management API

Routes marked 🔑 require the `x-edit-key` header returned when the workspace is created.

| Method | Endpoint | Description |
|---|---|---|
| `GET` | `/api/health` | Health check |
| `POST` | `/api/workspaces` | Create `{ name, sample? }`, which returns `slug` and `editKey` |
| `GET` / `PATCH` 🔑 / `DELETE` 🔑 | `/api/workspaces/:slug` | Read, rename or delete a workspace |
| `POST` 🔑 | `/api/workspaces/:slug/endpoints` | Add `{ method, path, status, body, contentType, headers, delayMs, errorRate, errorStatus, enabled, description }` |
| `PUT` 🔑 / `DELETE` 🔑 | `/api/workspaces/:slug/endpoints/:id` | Update or remove an endpoint |
| `POST` 🔑 | `/api/workspaces/:slug/resources` | Add a CRUD resource `{ name, seed }` |
| `POST` 🔑 | `/api/workspaces/:slug/resources/:name/reset` | Re-seed a resource |
| `DELETE` 🔑 | `/api/workspaces/:slug/resources/:name` | Remove a resource |
| `POST` | `/api/preview` | Render `{ template, context, seed? }` |
| `GET` / `DELETE` 🔑 | `/api/workspaces/:slug/logs` | Request log |
| `GET` | `/api/workspaces/:slug/logs/stream` | Live log (SSE) |
| `GET` | `/api/workspaces/:slug/openapi.json` | OpenAPI 3.0 spec |
| `GET` | `/api/workspaces/:slug/export` | Portable JSON |
| `POST` | `/api/workspaces/import` | Import an export into a new workspace |
| `ANY` | `/m/:slug/*` | **The mock API itself** |

## 📁 Structure

```
server.js           Express app: management API + mock router
src/template.js     Template engine
src/router.js       Path patterns & specificity
src/openapi.js      OpenAPI generator
src/store.js        Atomic JSON persistence
public/             Studio UI (index.html, app.js, style.css)
test/               node:test suites
```

## License

MIT © Raximjon Raximov
