# Automatic website tests

Paste a public GitHub repository or branch URL into the empty field to start a run. If you type the URL, choose **Run tests**. AutoTest AI tests the imported copy locally and records the results in the report. No deployment URL, GitHub token, AI model or Docker setup is needed for supported frontend tests.

## What runs automatically

1. **Find the app.** AutoTest AI searches the repository for one main website, including nested folders such as `frontend` and `client`. It ranks candidates using file and folder names. See **Live tests → App setup and services** for the selected entry point. Other sites in a monorepo can remain untested.
2. **Prepare the site.** Static sites can load local assets and scripts directly. For compatible module apps, AutoTest AI bundles the frontend with its own esbuild configuration. It can read common aliases and some Tailwind styles. It does not execute project build scripts, install hooks or config plugins.
3. **Open the site.** Playwright runs the site's JavaScript in headless Chrome. Each visit gets a fresh browser context. The homepage is checked at 1366 × 768 and 390 × 844. The runner looks for visible content, error screens, uncaught script errors and horizontal overflow.
4. **Try interactions.** Depending on what it finds, the runner can follow local links, open extra pages, check empty forms, toggle an empty password field, switch tabs or open and close a menu, section or chat panel. It can also filter a visible list and check that clearing the field restores results. With a recognizable empty task or item field and an Add button, it tries a temporary value and checks for a new visible row. These checks do not confirm server storage. For a link, it looks for the expected address and changed content.
5. **Record evidence.** Open **Live tests** for individual page and interaction results. Expand a row for steps or screenshots when available. A successful build or health check alone counts as setup. Warnings and failures describe behavior in this test environment. Skips identify gaps and do not contribute to the score.

## Supported projects and common skips

### Replay evidence

Each browser run can save up to 18 additional interaction frames, each at most 145,000 JPEG bytes, with at most 36 attempts to capture the steps before actions. The final frame is also the result screenshot. A blue marker indicates the target's center. Playback uses fixed intervals. Reports retain at most eight earlier result images for comparison. Replays never execute the original app again.

Interaction matching uses the selected website, check ID, title and a hash of the first control's identifying attributes and form structure. Changed identifiers can prevent a match. Page and screen checks use the selected site and check ID. The runner uses the actual check outcome to verify a fix. Screenshot differences alone never earn a pass.

### Troubleshooting

| What the report shows | What to check |
| --- | --- |
| Website could not be prepared | Static sites need an `index.html`. Common Vite-style apps use a local module script such as `/src/main.tsx`. Compatible Create React App layouts use `public/index.html` with a `src/index` or `src/main` entry. A server-rendered app or custom build may require its own environment. |
| Missing packages or unsupported lockfile | Put the app's npm `package-lock.json` v2 or v3 alongside its `package.json`. Production dependencies need supported `registry.npmjs.org` tarball URLs and SHA-512 hashes. Keep `node_modules` out of the snapshot. Linked workspaces, private registries and dependencies that require install scripts can prevent a build. |
| Chrome could not complete the visit | Install Chrome with browser sandbox support. Set `AUTOTEST_CHROME` to the full executable path if it is outside the usual location, then restart AutoTest AI. |
| Missing data, assets or service connections | Remote APIs, CDN scripts, external fonts, WebSockets and service workers can be unavailable. The optional [backend runner](backend.md) supports selected local Node.js APIs. |
| Repository test suite skipped | The app's existing unit tests need the optional Docker runner. Read **Live tests** separately to see which browser actions ran. |

**Network and data.** The importer needs GitHub access. Preparing packages needs access to the public npm registry. During browser visits, intercepted requests use the synthetic origin `https://app.invalid`. Only local GET requests are served. Requests for `/api/*` and `/health` can reach the disposable backend when available. The runner blocks external HTTP requests and uses no real login credentials. Screenshots and evidence are stored with the local report.

**Limits.** Discovery searches up to 1,200 directories and six levels deep. Each dependency restore allows up to 900 non-development packages, 48 MiB per download, 192 MiB of downloads in total, 640 MiB expanded and 85,000 entries. Preparation allows four minutes for dependencies and 90 seconds for bundling.

The browser has a 45-second budget for the homepage, up to 12 extra pages, five links and two empty forms per page. Each visit allows up to 280 intercepted requests and 48 MiB of responses. Dynamic paths, redirects and pages requiring prior session state can be missed.

**Turning checks off.** Set `AUTOTEST_LIVE=off` in AutoTest AI's `.env` to disable the automatic frontend build, live Chrome visits and backend startup. With Docker disabled, a root `index.html` with readable text can still receive a script-free layout preview if no live desktop check completed. Set `AUTOTEST_LAYOUT=off` to disable this fallback. For source-only review, set both flags to `off` and leave `AUTOTEST_RUNNER` unset. Restart after changing settings.

## Optional Docker runner

Use an isolated, disposable Linux VM dedicated to testing, with Docker and AutoTest AI inside the VM. Keep credentials, personal files, production data and other services off this worker. Use a local Docker daemon with normal Linux container isolation and default system call filtering. Docker containers share a kernel, and privileged access to a Docker daemon is powerful. This option is intended for controlled local evaluations. For an internet-facing service, separate the API and the runner, add a dedicated sandbox or disposable VM per job, and manage quotas at the infrastructure level.

### One-time setup

Provision only the images you need. Jobs use local images with `--pull=never`. The container test commands do not run package installers. For the two standard library test environments, use these image names.

```sh
docker pull node:24-bookworm-slim
docker pull python:3.13-slim-bookworm
```

For an optional fallback check of a root static homepage when the live desktop check did not complete, build this Dockerfile in an empty directory on the runner. The normal live Chrome runner uses the locally installed browser.

```dockerfile
FROM node:24-bookworm-slim
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
WORKDIR /opt/probe
RUN npm install --no-audit --no-fund playwright@1.66.1 \
    && ./node_modules/.bin/playwright install --with-deps chromium \
    && chmod -R a+rX /ms-playwright /opt/probe
```

```sh
docker build -t autotest-browser:local .
```

Set `AUTOTEST_RUNNER=docker` in AutoTest AI's local `.env` and restart. This enables repository tests, the fallback browser check and, when live testing is enabled, [supported backend checks](backend.md). Missing images produce skipped checks. Removing the setting disables Docker jobs. Automatic local Chrome testing remains enabled by default.

Operator-provided images can be selected with `AUTOTEST_NODE_IMAGE`, `AUTOTEST_PYTHON_IMAGE` or `AUTOTEST_BROWSER_IMAGE`. Prefer reviewed images pinned by digest. Include `/usr/bin/timeout` and the appropriate runtime on PATH. Preinstall approved dependencies in Python's system site-packages or `/node_modules` for Node. Ensure binaries, libraries and source files are readable by user 65534. Avoid image-defined volumes, secrets and extra writable paths.

### What Docker tests

| Project detected at the root | Checks and limits |
|---|---|
| Node.js 24 | Runs `node --test --test-concurrency=1 --test-reporter=tap --experimental-test-coverage` with exclusion patterns. Native discovery determines which files run. Known Jest, Vitest and other unsupported test scripts are skipped. No package scripts or installers are launched by AutoTest AI. |
| Python | Runs `python -B -m unittest discover -v -s tests`, falling back to `test` or the repository root. Default unittest naming and discovery apply. Pytest-specific tests can be missed. |
| Static website with `index.html` | Opens the local file tree at a synthetic origin with Playwright in headless Chromium. Checks for visible content, page errors and horizontal overflow at 1280 × 800 and 390 × 844. Tries one visible local HTML link. Attaches a small JPEG for each viewport when available. |

The fallback container browser serves files through request interception. External URLs, missing files, writes, paths outside the project and resources over 8 MiB are blocked. Each viewport has a 64 MiB and 500-request limit. This fallback uses the original static files and has no build step or API connection.

### Understanding coverage

After a Node test run, a separate check reports line, branch and function coverage from Node's TAP output. Its success means the measurement completed. No minimum coverage threshold is imposed. The test outcome remains a separate result. The evidence highlights up to five files with missed lines. Only files loaded during this run contribute to the percentages. Node excludes common test file names, test directories and `node_modules` via glob patterns. Other naming conventions can still include test helpers or exclude similarly named source. Missing, incomplete and empty coverage tables are treated as unmeasured. The Python runner currently reports unittest outcomes only.

These checks do not establish full application coverage. Empty test suites and unavailable dependencies should be treated as unverified. Test counts and failure details come from the repository's own test output, which can be misleading. Only the commands selected by the runner are fixed. Tests themselves can execute arbitrary logic inside their container. Review evidence before acting on results.

### Container limits and cancellation

Each unit test or fallback browser task gets a separate container, an offline network namespace, a read-only project mount and filesystem, a 128 MiB temporary directory, one CPU, 768 MiB of memory and a 128-process limit. The container runs as an unprivileged user with capabilities dropped. Each command has a 60-second internal limit. A 75-second client timeout, cancellation or more than 2 MiB of output stops the client and requests removal of the named container. Normal runs use Docker's automatic removal. If Docker itself fails, inspect leftover containers on the dedicated worker before reuse.

### Verify the runners

Run `node --test tests/live.test.mjs tests/journeys.test.mjs tests/runtime.test.mjs` for automated checks. Set `AUTOTEST_FIXTURE_CHROME` to a local Chrome executable for optional browser fixtures. The default Docker tests use a simulated daemon.

With all three images provisioned, run this additional smoke test on the dedicated Linux runner. It uses the real Docker daemon with synthetic JavaScript, Python and HTML fixtures.

```sh
AUTOTEST_RUNNER=docker AUTOTEST_TEST_DOCKER=1 node --test tests/runtime.test.mjs
```
