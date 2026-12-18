# Optional Node.js backend tests

AutoTest AI can start a supported API server, check its availability and let the browser read local API responses. This is optional. Frontend tests can run with the backend skipped. The separate OpenAPI checks read saved files and examples.

## Set up once

Use a dedicated testing machine as described in the [Docker runner guide](runtime.md#optional-docker-runner). Enabling Docker also allows repository-provided unit tests to run. The server and tests can execute arbitrary code inside their containers.

1. Prepare the local Node image with `docker pull node:24-bookworm-slim`. For projects using MongoDB, also run `docker pull mongo:8.0`. Jobs never pull missing images.
2. Set `AUTOTEST_RUNNER=docker` in AutoTest AI's `.env`. Leave live testing enabled and restart the service.
3. Submit the public GitHub URL as usual. Open **Live tests → App setup and services → Backend startup and health** when a supported server is detected.

Custom images can be selected with `AUTOTEST_NODE_IMAGE` and `AUTOTEST_MONGO_IMAGE`. Both need `/usr/bin/timeout` and must support user 65534. The Node image needs `/usr/local/bin/node`, and the database image needs `mongod` on its path.

## Which servers can run

The runner searches up to six levels deep and 8,000 directory entries. It selects one package declaring Express, Fastify, Koa, Hapi, NestJS or Hono in `dependencies`. The package needs a supported npm [lockfile](runtime.md#supported-projects-and-common-skips) and a JavaScript entry point. A simple `node server.js` start command, the package's `main` field and common filenames such as `server.js` and `src/index.js` can identify the entry point.

AutoTest AI prepares locked production packages, then launches the selected file directly with Node in Docker. It supplies `NODE_ENV=test`, `HOST=127.0.0.1`, `PORT=5000`, `FRONTEND_URL=https://app.invalid` and temporary signing and encryption values. Apps requiring TypeScript compilation, custom commands, production secrets or external services may fail to start.

For packages declaring `mongodb` or `mongoose`, the runner starts an empty temporary MongoDB instance. It sets `MONGODB_URI`, `MONGO_URI` and `MONGO_URL` to `mongodb://127.0.0.1:27017/autotest`. No existing accounts or production data are provided.

## Reading the result

The first request is `GET /api/health`. If it returns HTTP 404 or 405, the runner tries `GET /health`. A 2xx response passes the availability check. A 5xx response fails it. Other responses, missing prerequisites and startup problems leave the check unverified. The report shows the reason when available.

During browser visits, only same-origin GET requests to `/api/*` and `/health` are forwarded to the test server. With no backend available these requests receive HTTP 503. A successful health response does not verify authentication, payments, database writes or every API endpoint.

## Isolation and verification

The server listens inside the container network with no published ports. When MongoDB is used, both containers share an offline loopback network. The server sees a read-only project mount. Each container has one CPU, 768 MiB of memory and a 128-process limit. The server has a 210-second lifetime and MongoDB has 240 seconds. The runner requests cleanup on completion or cancellation.

Run `node --test tests/backend.test.mjs` for simulated Docker checks. On a prepared Linux runner, `AUTOTEST_TEST_DOCKER=1 node --test tests/backend.test.mjs` also exercises a small local Node server in Docker. This fixture does not test MongoDB or the npm registry.
