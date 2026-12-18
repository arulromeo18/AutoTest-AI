# AutoTest AI user and developer guide

**Intelligent Automated Code Analysis and Testing Platform**

Paste a public GitHub repository URL to start testing automatically. AutoTest AI downloads a copy of the selected commit, reviews the code and opens supported websites in Chrome. The report shows what worked, what broke and what could not be verified. You do not need a deployed website or a separate test command.

## Start

On Windows with Node.js 24 or newer installed, double-click **Start AutoTest AI.cmd**. It installs missing dependencies on first use, builds the dashboard, starts the service and opens the browser. Keep the console open while using the app. Use Ctrl+C in that console to stop it.

Alternatively, from a clean checkout with Node 24 and npm installed, run `npm ci --include=dev --ignore-scripts` once, then `npm start`. Open [the dashboard](http://127.0.0.1:4317). A Node SQLite experimental warning is normal on Node 24.

**Install Chrome for live website tests.** AutoTest AI looks for the local Chrome installation and uses a fresh, restricted browser session. Source checks can still run without Chrome. To also run repository test suites and [supported Node.js backends](backend.md), enable the optional [Docker runner](runtime.md#optional-docker-runner).

## Test a repository

1. Paste a repository URL such as `https://github.com/octocat/Spoon-Knife` or a branch URL such as `https://github.com/owner/repo/tree/develop` into the empty field. Use the whole repository even when the app is in a subfolder. If you type or edit the URL, choose **Run tests**.
2. Follow progress through import, code review, app preparation and available tests. GitHub requests use no token and can hit rate limits.
3. Open **Live tests** when available. Expand a result to see the action, evidence, screenshots or reason it was skipped. Check **App setup and services** if the site did not open. A skipped repository test suite can appear alongside successful browser checks.
4. Push fixes and choose **Retest** to compare results on the same branch. **History** stores real runs. The optional sample report uses a fictional project.

For example, a passing empty sign-in form check means the page stopped or flagged missing input. Successful sign-in with a real account remains unverified. Only the behaviors listed in the report were assessed.

## Visual bug replay and fix verification

On the dashboard, choose **Watch replay demo** to see a recorded trip details panel that opens but fails to close. Select **Compare results** to see the corrected version. Both versions were captured in Chrome using a local example. Viewing them does not contact GitHub or add a run to History.

For a new repository scan, look for **Replay issue** under Findings or Live tests. The viewer highlights the action target and shows the expected and observed behavior. Use Play, Pause, the timeline or the left and right arrow keys. You can copy the fix prompt from the viewer. After pushing a change, select **Retest** on the report.

**Fix verification** uses the last completed run of the same repository and branch. A matching browser check passing on a different commit earns **Fix verified**. The result applies only to that behavior. A pass on unchanged code gets a separate label. A skipped, missing or unmatched check stays unverified. When both results have screenshots, use **Compare results** to see them side by side.

Replays are sequences of recorded screenshots. An older report, a skipped interaction or a capture outside the image budget may have no replay. Pages without interactions can still have comparison screenshots. The report and JSON export can include visible page content and a copy of the earlier result image. Review before sharing. Deleting an earlier scan does not remove a comparison already saved in a later one.

## Six parts of the application

1. **Import.** The local Node server validates the GitHub host, checks public visibility, resolves the branch and commit, then streams the matching source ZIP to temporary storage. It checks paths, sizes and checksums, skips links and removes the temporary copy after analysis. It never runs a repository installer. Git history, nested archives, submodule contents and external LFS objects are outside scope.
2. **Understand the project.** A bounded worker inventories languages and frameworks, parses JavaScript, TypeScript, JSX, Python and HTML, and checks likely unfinished work, broken references, labels, mobile viewport settings, image sizes and tests. React Router, Next.js and static page conventions can suggest routes. Unresolved dynamic behavior needs confirmation.
3. **Test.** The [automatic browser runner](runtime.md) selects one main site, including nested static sites and supported JavaScript or TypeScript apps. It builds compatible frontends, runs their JavaScript and checks desktop and phone layouts, selected pages, links, forms and controls. External requests are restricted. Docker can add Node built-in tests with coverage, Python unittest and a disposable Node.js backend. OpenAPI checks separately review saved API descriptions and examples.
4. **Explain.** Report generation prioritizes failures and warnings, creates reviewable fix prompts and suggests regression scenarios. The default assistant uses report lookup and templates. Optional Ollama adds model-generated summaries, scenarios and answers. Model output cannot change a test result or score. Review suggestions and any repository-derived text before using a prompt.
5. **Review and retest.** Switch between Simple and Developer views. Open findings for evidence and commit-specific GitHub links. Download PDF, JSON, test plans and prompts. Comparisons use check groups from the last completed scan on the same branch. A flagged check must pass to count as resolved. A skipped or removed check never counts as fixed.
6. **Operate and verify.** The React dashboard and local HTTP API share an origin. SQLite stores report history, including filenames, evidence, optional screenshots and model suggestions, in `.autotest/history.sqlite`. The folder may sync if the project lives under OneDrive. History supports deletion. Questions are not saved in the app database. One job runs at a time, with room for five waiting jobs. Interrupted scans are marked failed on restart. A hard termination can leave a temporary `autotest-` directory in the OS temp folder.

## Reading the score

Each completed check group receives 1 for pass, 0.5 for warning and 0 for failure. The percentage is rounded. Skips are excluded and a completely untested project has no score. A perfect score can still have skipped checks. File discovery, code coverage and functional correctness are separate concepts. No security or release certification is provided. The planned independent security service has a [proposed interface](security-integration.md). No repository or analysis is sent to it.

## Analysis boundaries

| Area | Current behavior |
| --- | --- |
| Import | GitHub source ZIP up to 1 GiB, up to 3 GiB extracted, 150,000 entries, 128 path components and a 30-minute import deadline. Reserve at least 4 GiB of free temporary space plus overhead. File count, filesystem rules and timeouts can stop smaller projects too. |
| Source analysis | Up to 4,000 selected files, 512 KiB per file, 32 MiB total, 120-second worker budget. Manifests, entry points and tests get priority. Generated and vendor trees are excluded from code checks. Developer view shows reviewed file counts. Other detected languages may be inventoried only. |
| API contracts | Up to six matching OpenAPI or Swagger JSON files of up to 2 MiB each within a bounded directory search. Checks basic response descriptions, duplicate action IDs, sample field types and required fields. Complex schemas may be skipped. |
| Website | Supports local static files, common Vite-style module entry points and compatible Create React App layouts. Apps with npm dependencies need a supported `package-lock.json` in the app folder. Custom build steps, server rendering, remote APIs, authentication and payment workflows can remain untested. |
| Live coverage | The browser samples up to 12 extra pages, five links and two empty forms per page within 45 seconds. Layout checks use simulated screen sizes. Production performance, full accessibility and business rules require separate verification. |
| Export | JSON preserves all stored fields and Unicode. PDF is a compact text report using standard Latin fonts. Unsupported glyphs become question marks. |

## Optional configuration

Copy [`.env.example`](../.env.example) to `.env`, set desired values and restart. Use `AUTOTEST_CHROME` for a custom Chrome executable. `AUTOTEST_LIVE=off` disables automatic frontend and backend testing. The script-free layout fallback and optional Docker test suite are independent. See [runner settings](runtime.md) for details.

Set `OLLAMA_MODEL` to an already installed local model served at `http://127.0.0.1:11434`. The model receives check descriptions, possible routes, project type and the question. If unavailable, the report uses built-in explanations and lookup. Model suggestions are unverified.

## Generated tests

The **Test plan** tab offers optional follow-up tests when relevant project files are detected. Automatic browser checks run during the scan without these downloads. Review generated code and run it only against an isolated development copy with disposable data.

- **pages.spec.mjs** uses `@playwright/test` to request up to 24 inferred paths from `127.0.0.1:3000` or `AUTOTEST_PORT`. Use `npx playwright test pages.spec.mjs` in a test environment with the package installed. It checks HTML responses, without following redirects or checking client-side rendering.
- **contracts.test.mjs** uses Node built-ins. Save it at the analyzed project root and run `node --test contracts.test.mjs` there to recheck the API description after edits.
- The plain-text regression plan is a set of proposed manual scenarios. Only completed checks contribute to the score.

## Development checks

- `node tests/record-demo.mjs` regenerates the packaged replay example from two local Chrome runs. The standard dashboard test exercises playback, a broken and repaired filter button, and comparison after a page reload.

- `node --test tests/large-import.mjs` runs two optional large disk tests with synthetic downloads. One expands to 1 GiB and one stores nearly 1 GiB without compression. Both exercise the importer with a large binary file and a small script.
- `npm run check` checks the frontend types. `npm test` runs local tests. Set `AUTOTEST_FIXTURE_CHROME` to a Chrome executable to include optional browser fixtures.
- `npm run test:browser` builds the UI and verifies the end-to-end flow against a generated fixture in a temporary database. For the optional real GitHub smoke test, build then run `node tests/browser.mjs --live`. These require Chrome. The browser test saves viewport snapshots in `.autotest`.
- `npm run serve` serves an existing build. The server binds to 127.0.0.1. Use one server instance per folder. This workspace is not a hosted multi-user service.
