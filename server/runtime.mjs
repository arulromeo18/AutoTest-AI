import { randomUUID } from 'node:crypto'
import childProcess from 'node:child_process'
import { readFile, readdir, stat, realpath } from 'node:fs/promises'
import path from 'node:path'
import { browserProbe } from './runtime-browser.mjs'

const images = {
  node: 'node:24-bookworm-slim',
  python: 'python:3.13-slim-bookworm',
  browser: 'autotest-browser:local',
}

// Only select known commands. Never source the project's scripts or configuration on the host.
async function plan(root) {
  const files = new Set(await readdir(root))
  const tasks = []
  if (files.has('package.json') || [...files].some((f) => /\.(?:[cm]?js|ts)$/.test(f))) {
    let script = ''
    const manifest = path.join(root, 'package.json')
    try {
      const info = await stat(manifest)
      if (info.isFile() && info.size < 512 * 1024) {
        const candidate = JSON.parse(await readFile(manifest, 'utf8')).scripts?.test
        if (typeof candidate === 'string') script = candidate
      }
    } catch {
      /* A missing or invalid manifest does not prevent native discovery. */
    }
    const unsupported = /\b(?:jest|vitest|mocha|react-scripts|playwright|cypress|ava|jasmine)\b/.test(script)
    tasks.push({
      kind: 'node',
      title: 'JavaScript tests',
      cmd: [
        'node',
        '--test',
        '--test-concurrency=1',
        '--test-reporter=tap',
        '--experimental-test-coverage',
        '--test-coverage-exclude=**/{test,tests,__tests__,node_modules}/**',
        '--test-coverage-exclude=**/*.{test,spec}.*',
        '--test-coverage-exclude=**/test[-.]*',
        '--test-coverage-exclude=**/*-test.*',
      ],
      skip:
        unsupported && !/\bnode\s+--test\b/.test(script)
          ? 'The project uses a different test framework. This runner supports the built-in Node.js test command.'
          : null,
    })
  }
  if (
    ['pyproject.toml', 'requirements.txt', 'Pipfile', 'setup.cfg'].some((file) => files.has(file)) ||
    [...files].some((f) => f.endsWith('.py'))
  ) {
    const folder = ['tests', 'test'].find((f) => files.has(f)) || '.'
    tasks.push({
      kind: 'python',
      title: 'Python unit tests',
      cmd: ['python', '-B', '-m', 'unittest', 'discover', '-v', '-s', folder],
    })
  }
  if (files.has('index.html')) {
    tasks.push({
      kind: 'browser',
      title: 'Homepage in a browser',
      cmd: ['node', '--input-type=commonjs', '-'],
      input: `(${browserProbe.toString()})(require('/opt/probe/node_modules/playwright'), '/project')
        .then(data => process.stdout.write(JSON.stringify(data)))
        .catch(() => {process.exitCode=1})`,
    })
  }
  return tasks
}

function removeContainer(name) {
  return new Promise((resolve) => {
    const cleanup = childProcess.spawn('docker', ['rm', '--force', name], {
      shell: false,
      stdio: 'ignore',
      windowsHide: true,
      timeout: 5000,
    })
    cleanup.once('error', resolve)
    cleanup.once('close', resolve)
  })
}

async function execute(task, root, signal) {
  const name = 'autotest-' + randomUUID()
  const image = process.env[`AUTOTEST_${task.kind.toUpperCase()}_IMAGE`] || images[task.kind]
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_./:@-]*$/.test(image) || /[,"\n\r]/.test(root)) {
    return { skip: 'The local runner image or workspace path is not supported.' }
  }
  const args = [
    'run',
    '--name',
    name,
    '--rm',
    '--pull=never',
    '--network=none',
    '--read-only',
    '--cap-drop=ALL',
    '--security-opt=no-new-privileges',
    '--user=65534:65534',
    '--pids-limit=128',
    '--cpus=1',
    '--memory=768m',
    '--memory-swap=768m',
    '--log-driver=none',
    '--ulimit=nofile=1024:1024',
    '--tmpfs=/tmp:rw,nosuid,nodev,size=128m,mode=1777',
    '--mount',
    `type=bind,src=${root},dst=/project,readonly`,
    '--workdir=/project',
    '--env=HOME=/tmp',
    '--env=CI=1',
    '--env=NO_COLOR=1',
    ...(task.input ? ['--interactive'] : []),
    // An in-container limit also applies if the caller exits unexpectedly.
    '--entrypoint=/usr/bin/timeout',
    image,
    '--signal=KILL',
    '60s',
    ...task.cmd,
  ]
  signal?.throwIfAborted()
  const child = childProcess.spawn('docker', args, { windowsHide: true, shell: false })
  let skip,
    out = '',
    err = '',
    total = 0
  const stop = (message) => {
    if (skip) return
    skip = message
    child.kill('SIGKILL')
  }
  const cancel = () => stop('Test cancelled.')
  const timer = setTimeout(() => stop('The runner took too long. The test result is unknown.'), 75000)
  signal?.addEventListener('abort', cancel, { once: true })
  try {
    for (const stream of [child.stdout, child.stderr]) {
      stream.setEncoding('utf8')
      stream.on('data', (chunk) => {
        total += Buffer.byteLength(chunk)
        if (total > 2 * 1024 * 1024) return stop('Testing stopped because it produced too much output.')
        // TAP contains the test totals *before* its potentially long coverage table.
        if (stream === child.stdout) out += chunk
        else err = (err + chunk).slice(-12000)
      })
    }
    child.stdin.on('error', () => {}) // Docker may exit before it accepts the script.
    const code = await new Promise((resolve) => {
      child.once('error', () => resolve(null))
      child.once('close', resolve)
      child.stdin.end(task.input)
    })
    if (skip) {
      await removeContainer(name)
      signal?.throwIfAborted()
      return { skip }
    }
    if (code === null) return { skip: 'Docker could not be started on the analysis machine.' }
    if ([125, 126, 127].includes(code)) {
      return {
        skip: `Docker could not start the required environment (${image}). Check Docker and the local image.`,
      }
    }
    if (code === 137 || code === 124) {
      return { skip: 'Testing stopped at a time or resource limit. The result is unknown.' }
    }
    return { code, out, err }
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', cancel)
  }
}

function skipped(task, summary) {
  return {
    id: 'runtime-' + task.kind,
    category: task.kind === 'browser' ? 'experience' : 'testing',
    title: task.title,
    status: 'skip',
    summary,
    impact: 'This part of the project could not be verified.',
  }
}

function testResult(task, result) {
  const node = task.kind === 'node'
  const log = node ? result.out : result.err
  const count = (pattern) => Number(log.match(pattern)?.[1] || 0)
  const total = node ? count(/^# tests (\d+)\s*$/m) : count(/^Ran (\d+) tests? in /m)
  const passed = node ? count(/^# pass (\d+)\s*$/m) : undefined
  const skippedCount = node
    ? count(/^# skipped (\d+)/m) + count(/^# todo (\d+)/m)
    : count(/skipped=(\d+)/) + count(/expected failures=(\d+)/)
  const failed = node ? count(/^# fail (\d+)/m) : count(/failures=(\d+)/) + count(/errors=(\d+)/)
  const unavailable =
    /(?:Cannot find (?:module|package)|ERR_MODULE_NOT_FOUND|ModuleNotFoundError|ImportError:|ReferenceError: (?:it|describe|test|expect|jest) is not defined)/.test(
      log,
    )
  if (result.code !== 0 && unavailable && !passed && (node || total <= failed)) {
    return skipped(
      task,
      'Tests could not load. The offline environment may be missing packages or a test framework.',
    )
  }
  if (!total || skippedCount >= total) {
    return skipped(
      task,
      result.code
        ? 'The test command stopped before it could report results.'
        : 'No runnable tests were found by the built-in test command.',
    )
  }
  const success = result.code === 0 && !failed && (!node || passed === total - skippedCount)
  const evidence = log
    .split(/\r?\n/)
    .filter((line) =>
      /^(?:not ok |# (?:tests|fail|pass|skipped|cancelled|todo) |ERROR: |FAIL: |Ran \d+ tests? in |OK\b|FAILED \()/.test(
        line,
      ),
    )
    .slice(-10)
    .map((detail) => ({ file: task.cmd.join(' '), detail: detail.slice(0, 250) }))
  return {
    id: 'runtime-' + task.kind,
    category: 'testing',
    title: task.title,
    status: success ? 'pass' : 'fail',
    summary: success
      ? `${total - skippedCount} ${total - skippedCount === 1 ? 'test' : 'tests'} passed in the offline environment. ${skippedCount} skipped.`
      : `The test run did not finish cleanly. The runner reported ${total} tests, ${failed} failures or errors and ${skippedCount} skipped.`,
    ...(success
      ? {}
      : {
          impact: 'An expected behavior may be broken, or the test environment may need additional setup.',
          fix: 'Review the failing tests and their required packages, then rerun the same command in an isolated environment.',
        }),
    evidence,
    steps: [`Run ${task.cmd.join(' ')} in the isolated project copy.`],
  }
}

function nodeCoverage(log) {
  const check = { id: 'runtime-node-coverage', title: 'Measuring JavaScript coverage', category: 'testing' }
  const start = log.lastIndexOf('# start of coverage report')
  const end = log.lastIndexOf('# end of coverage report')
  const rows = start >= 0 && end > start ? log.slice(start, end).split(/\r?\n/) : []
  const parents = [],
    examples = []
  let files = 0,
    totals
  for (const row of rows) {
    if (!row.startsWith('# ') || !row.includes('|')) continue
    const columns = row.slice(2).split('|')
    if (columns.length !== 5) continue
    // Node's TAP reporter renders folders as indented rows with empty percentages.
    const depth = columns[0].length - columns[0].trimStart().length
    if (depth > 128) continue
    parents.length = depth
    const [file, ...values] = columns.map((value) => value.trim())
    if (!values[0]) {
      parents.push(file)
      continue
    }
    const metrics = values.slice(0, 3)
    if (!metrics.every((n) => /^\d{1,3}(?:\.\d{1,2})?$/.test(n) && +n <= 100)) continue
    if (!depth && file === 'all files') totals = metrics
    else {
      files++
      if (values[3] && examples.length < 5)
        examples.push({
          file: [...parents, file].join('/').slice(0, 180),
          detail: `${metrics[0]}% line coverage. Lines missed include ${values[3].slice(0, 160)}.`,
        })
    }
  }
  if (!files || !totals) {
    return {
      ...check,
      status: 'skip',
      summary: 'Node did not report usable coverage for any application files.',
    }
  }
  const [lines, branches, functions] = totals
  return {
    ...check,
    status: 'pass',
    summary: `Tests reached ${lines}% of lines in the files Node measured. Files the tests never loaded are excluded.`,
    impact: 'This measures which code ran. It cannot tell whether each behavior was checked correctly.',
    evidence: [
      {
        file: 'Node.js coverage',
        detail: `Lines ${lines}% · Branches ${branches}% · Functions ${functions}%`,
      },
      ...examples,
    ],
  }
}

function browserResults(task, result) {
  if (result.code !== 0) return [skipped(task, 'The offline browser could not complete its visit.')]
  let data
  try {
    data = JSON.parse(result.out)
  } catch {
    /* Treat missing evidence as untested. */
  }
  if (!data?.desktop || !data?.mobile) return [skipped(task, 'The browser did not return usable evidence.')]
  const checks = ['desktop', 'mobile'].map((device) => {
    const { visible, overflow, errors, blocked, screenshot, width } = data[device]
    const problem = !visible || errors > 0 || overflow > 2
    const detail = !visible
      ? 'No readable text or visible controls appeared.'
      : overflow > 2
        ? `The page was ${overflow} pixels wider than the screen.`
        : errors > 0
          ? 'The page opened but a script reported an error.'
          : 'Content appeared and fit the screen width.'
    return {
      id: 'runtime-browser-' + device,
      category: 'experience',
      title: device === 'desktop' ? 'Desktop homepage' : 'Phone-sized homepage',
      status: problem || blocked ? 'warn' : 'pass',
      summary: detail + (blocked ? ' Some resources were unavailable offline.' : ''),
      ...(problem || blocked
        ? { fix: 'Check the screenshot and verify the layout with a fully built copy of the site.' }
        : {}),
      evidence: [
        {
          file: 'index.html',
          detail: `Chromium at ${width}px wide. ${errors} page errors. ${blocked} blocked or missing requests.`,
        },
      ],
      ...(/^[A-Za-z0-9+/]+=*$/.test(screenshot || '') && screenshot.length <= 190000
        ? { screenshot: 'data:image/jpeg;base64,' + screenshot }
        : {}),
    }
  })
  const link = data.link
  checks.push({
    id: 'runtime-browser-link',
    category: 'features',
    title: 'Following a homepage link',
    status: !link ? 'skip' : link.ok ? 'pass' : 'warn',
    summary: !link
      ? 'No suitable local page link was available for a click test.'
      : link.ok
        ? 'The first local page link opened the expected page and displayed content.'
        : 'The first local link did not open the expected content during the offline visit.',
    ...(link
      ? { evidence: [{ file: 'index.html', detail: `Clicked a link to ${link.path.slice(0, 240)}` }] }
      : {}),
  })
  return checks
}

export async function runTests({ root, signal, live = false, visited = false, onProgress = () => {} }) {
  signal?.throwIfAborted()
  onProgress(0, 'Checking which tests can run')
  const checks = []
  if (process.env.AUTOTEST_RUNNER !== 'docker') {
    checks.push(
      skipped(
        { kind: live ? 'unit' : 'offline', title: live ? 'Repository test suite' : 'Running the project' },
        live
          ? 'Running repository-provided Node.js or Python tests requires the separate Docker runner. Browser results are listed independently.'
          : 'No supported live frontend ran. Repository test execution requires the isolated Docker runner.',
      ),
    )
  } else {
    const folder = await realpath(root)
    const tasks = (await plan(folder)).filter((t) => !(visited && t.kind === 'browser'))
    if (!tasks.length && !visited)
      checks.push(
        skipped(
          { kind: 'unsupported', title: 'Running the project' },
          'No supported root-level Node.js, Python or static homepage entry point was found.',
        ),
      )
    for (const [index, task] of tasks.entries()) {
      signal?.throwIfAborted()
      onProgress(Math.round((100 * index) / tasks.length), task.title)
      try {
        const result = task.skip ? task : await execute(task, folder, signal)
        if (result.skip) checks.push(skipped(task, result.skip))
        else if (task.kind === 'browser') checks.push(...browserResults(task, result))
        else {
          const test = testResult(task, result)
          checks.push(test)
          if (test.status !== 'skip' && task.kind === 'node') checks.push(nodeCoverage(result.out))
        }
      } catch {
        signal?.throwIfAborted()
        checks.push(skipped(task, 'The isolated test environment was unavailable.'))
      }
    }
  }
  onProgress(100, 'Finished checking the test environment')
  return { checks }
}
