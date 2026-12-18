<div align="center">

<img src="public/logo.svg" width="64" alt="AutoTest AI logo">

# AutoTest AI

**Intelligent Automated Code Analysis and Testing Platform**

[Quick start](#quick-start) · [Screenshots](#screenshots) · [How it works](#how-it-works) · [Developer guide](docs/guide.md)

</div>

Paste a public GitHub URL to review a project and test its website locally. AutoTest AI explains issues in plain English, shows what happened in Chrome, and checks whether a fix worked on the next commit.

![AutoTest AI dashboard with the GitHub URL field, Run tests button and automatic testing stages](docs/screenshots/dashboard.png)

## Quick start

Install **Node.js 24 or newer** and **Google Chrome** for live browser tests. The default workflow runs without a GitHub token, Docker or an AI API key.

**Windows** · [Download the project](https://github.com/arulromeo18/AutoTest-AI/archive/refs/heads/main.zip), extract the ZIP and double-click **Start AutoTest AI.cmd**. Keep the console open while testing.

**Terminal**

```sh
git clone https://github.com/arulromeo18/AutoTest-AI.git
cd AutoTest-AI
npm ci --include=dev --ignore-scripts
npm start
```

Open [the local dashboard](http://127.0.0.1:4317). Choose **Watch replay demo** to explore the example below, or paste a repository URL such as `https://github.com/octocat/Spoon-Knife` into the empty field. Pasting starts the scan automatically. If you type the URL, select **Run tests**.

## Screenshots

The screenshots follow two versions of **Wayfinder**, a small travel app created for the demo. Its trip details panel opens on the first click but stays open on the second.

### Visual bug replay

Choose **Replay issue** to step through the recorded screenshots. The marker highlights the control being tested. The viewer explains what should have happened and what the browser observed.

![Replay paused on the second click of the Trip details button, with expected behavior and a suggested fix](docs/screenshots/bug-replay.png)

### Fix verification

After pushing a fix to the same branch, select **Retest**. Here the second click now closes the panel. A matching check that passes on a different commit earns **Fix verified**. Skipped or missing checks stay unverified. Passing again on unchanged code is reported separately.

![Side-by-side results showing the panel stuck open in the original version and closed in the corrected version](docs/screenshots/fix-verification.png)

### Report and live browser tests

| Report overview | Live tests |
| --- | --- |
| [![Wayfinder report with the quality score and one warning](docs/screenshots/report.png)](docs/screenshots/report.png) | [![Desktop and mobile captures with an expanded panel interaction check](docs/screenshots/live-tests.png)](docs/screenshots/live-tests.png) |
| See the first issue to investigate, the score and skipped checks. | Inspect test steps, screenshots and evidence for each interaction. |

<details>
<summary><strong>Explore four more pages</strong> — Test plan, Fix prompts, Ask report and History</summary>

### Test plan

Download generated page checks and review suggested regression scenarios.

![Test plan with suggested regression tests and Playwright download](docs/screenshots/test-plan.png)

### Fix prompts

Copy a prompt with evidence and reproduction steps for a coding assistant. Review it before use.

![A suggested fix prompt for the broken trip details panel](docs/screenshots/fix-prompts.png)

### Ask report

Ask which problem to address first or which checks were skipped.

![Report assistant explaining the first issue to fix](docs/screenshots/ask-report.png)

### History

Find previous runs, reopen a report or retest a project.

![Local history showing the original and corrected Wayfinder reports](docs/screenshots/history.png)

</details>

## How it works

| Stage | What AutoTest AI does |
| --- | --- |
| Import | Resolves a public GitHub repository or branch to a commit and extracts a temporary snapshot. |
| Analyze | Reviews JavaScript, TypeScript, JSX, HTML, Python and OpenAPI JSON for supported issues. |
| Run | Prepares a supported website and opens it in a fresh Chrome session at desktop and phone widths. |
| Interact | Samples links, menus, forms, tabs, expandable panels, filters and list controls where detected. |
| Explain | Groups findings, records evidence and provides suggested fixes. Export a PDF summary or the full JSON report. |
| Verify | Compares the next completed run on the same branch with the previous one. |

**Reading the score.** A pass earns one point, a warning earns half and a failure earns zero. Skipped checks are excluded. The score summarizes the checks that ran. Even a score of 100 can leave workflows untested.

## Scope and privacy

- **Import limits** · Up to 1 GiB downloaded, 3 GiB extracted and 150,000 archive entries. Source review samples up to 4,000 files within a 32 MiB reading budget.
- **Website support** · Static sites, compatible Vite-style apps and common Create React App layouts. Dependency restoration needs a supported npm lockfile. The runner selects one main site and samples up to 12 additional pages within 45 seconds.
- **Coverage** · Login-dependent features, payments, external APIs and custom builds may need separate verification. Visual replay uses captured screenshots for supported interactions. Security testing is outside the current scope.
- **Local data** · SQLite history and screenshot evidence live in `.autotest/`. Review exports before sharing. GitHub and npm downloads require internet access. The browser restricts external requests and uses disposable sessions.

## Technology and configuration

The dashboard uses **React, TypeScript and Vite**. The server uses **Node.js and SQLite**. **Playwright** drives Chrome, **esbuild** bundles supported frontends and **pdf-lib** creates downloadable reports.

The standard installation uses built-in report explanations. An optional **Ollama** model can generate summaries, suggested scenarios and answers. Model output cannot change a test result or score. Docker can run supported project test suites and selected Node.js backends with disposable data.

- [Configuration template](.env.example)
- [User and developer guide](docs/guide.md)
- [Browser testing, replay limits and Docker setup](docs/runtime.md)
- [Backend and database runner](docs/backend.md)

## Development

| Command | Purpose |
| --- | --- |
| `npm run check` | Type-check the frontend |
| `npm test` | Run the local test suite |
| `npm run test:browser` | Build and verify the dashboard with Chrome and temporary data |
| `node tests/record-demo.mjs` | Regenerate the packaged replay from two local Chrome runs |

Set `AUTOTEST_FIXTURE_CHROME` to the Chrome executable path to include optional browser fixtures in the test suite. See the [development checks](docs/guide.md#development-checks) for large archive tests and real GitHub import testing.
