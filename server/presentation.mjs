// Read-only presentation shared by saved scans, new scans and the PDF export.
const count = (n, noun) => n + ' ' + noun + (n === 1 ? '' : 's')
const flagged = (c) => c.status === 'fail' || c.status === 'warn'
export function groupEvidence(check) {
  const files = new Map()
  for (const { file, line, detail } of check.evidence || []) {
    if (!files.has(file)) files.set(file, { file, lines: new Set(), details: new Set() })
    const row = files.get(file)
    if (line) row.lines.add(line)
    if (detail) row.details.add(detail)
  }
  return [...files.values()]
    .map((row) => ({
      file: row.file,
      lines: [...row.lines].sort((a, b) => a - b),
      details: [...row.details],
    }))
    .sort((a, b) => b.lines.length - a.lines.length)
}

const verifySteps = {
  'local-links':
    'Follow each affected link. Confirm the intended page or section opens, then use Back to return.',
  'inactive-actions':
    'Try each control with a mouse and keyboard. Check that it performs the intended action exactly once.',
  'empty-catches':
    'In a test copy, make the operation fail. Check that the user sees a useful message and can retry without losing data.',
  'local-assets':
    'Reload the built page and check that each intended resource appears without a missing file error.',
  'test-files':
    'Run the suite in a clean test environment. Confirm it discovers the new tests and catches a deliberately broken example.',
  'field-labels':
    'Navigate through the form with a screen reader. Each input should announce what the user needs to enter.',
  'image-alt': 'Check that a screen reader describes informative images and skips decorative ones.',
  viewport:
    'Open the page at phone and tablet widths. Text and controls should fit without zooming or scrolling sideways.',
  'js-syntax':
    'Build the project again. Confirm that the affected script loads and the parser error is gone.',
  'python-syntax': 'Parse the affected module in the intended Python version and rerun the relevant tests.',
  'disabled-tests': 'Run the affected suite and confirm the intended tests appear in the execution log.',
  'image-size':
    'Compare the actual image transfer size before and after compression on a phone-sized screen.',
}
export function describeCheck(c, r) {
  const base = {
    title: c.title,
    summary: c.summary,
    impact: c.impact,
    fix: c.fix,
    verify: flagged(c) ? verifySteps[c.id] : undefined,
  }
  if (!flagged(c)) return base
  if (c.id === 'empty-catches' && c.findings) {
    const top = groupEvidence(c)[0]
    const common =
      top?.lines.length > 1 ? ` ${top.lines.length} of them are in ${top.file.split('/').pop()}.` : ''
    return {
      ...base,
      title: 'Errors can go unnoticed',
      summary:
        `${c.findings} of ${c.checked} error handlers have no instructions for what to do next.` + common,
      impact: 'If a request fails, a user may think their changes were saved.',
      fix: 'Review each empty handler. Explain failures that affect the user, offer a retry, and document any errors that are safe to ignore.',
    }
  }
  if (c.id === 'local-assets' && c.findings) {
    const asset = c.evidence?.[0]?.detail?.match(/^Resource not found at (.+)/)?.[1]
    const icon = asset === '/vite.svg'
    return {
      ...base,
      title: icon
        ? 'Check the Vite icon reference'
        : count(c.findings, 'page resource') + ' missing from source',
      summary:
        asset && c.findings === 1
          ? `${c.evidence[0].file.split('/').pop()} references ${asset}, but the file was not found in this snapshot.`
          : base.summary,
      impact: icon
        ? 'If the build does not provide this file, the browser tab may show the wrong icon or none at all.'
        : base.impact,
      fix: icon
        ? 'Use the project’s own icon, or remove the reference if it is unused. Verify the path after building the site.'
        : base.fix,
    }
  }
  if (c.id === 'test-files') {
    const runner = r.frameworks?.find((name) => ['Jest', 'Vitest', 'pytest'].includes(name))
    return {
      ...base,
      title: 'No conventional test files found',
      summary: runner
        ? `${runner} was detected, but no files matched common test names or folders. Tests may use a custom setup.`
        : c.summary,
      fix: `Check ${runner ? runner + ' settings' : 'the project configuration'} for custom test locations. If tests are missing, cover a successful user journey and one failure case.`,
    }
  }
  return base
}

// Keep setup separate from actions. A successful build or server startup
// alone cannot establish that a page or interaction was tested.
export function liveGroup(id) {
  if (/^live-(desktop|mobile|page)(-|$)/.test(id)) return 'pages'
  if (/^live-(form|control|password|link)(-|$)/.test(id)) return 'actions'
  if (id === 'live-limits') return 'limits'
  if (id.startsWith('live-')) return 'environment'
}

export function liveResults(checks) {
  const results = checks.filter((c) => liveGroup(c.id))
  if (!results.length) return
  const tests = results.filter((c) => ['actions', 'pages'].includes(liveGroup(c.id)))
  const completed = tests.filter((c) => c.status !== 'skip')
  const skipped = tests.length - completed.length
  const backend = results.find((c) => c.id === 'live-backend')
  const serverRan = backend?.status === 'pass'
  const execution = completed.length
    ? count(completed.length, 'browser check') + ' completed'
    : 'No browser checks completed'
  const summary = execution + (skipped ? ' · ' + skipped + ' skipped' : '')
  const service = backend && !serverRan ? 'The backend was not verified.' : ''
  const limitations = completed.length
    ? [execution + '.', service, 'Only the listed behaviors were assessed.']
    : [execution + '.', service, 'Interactive features remain unverified.']
  return {
    results,
    tests,
    completed,
    skipped,
    summary,
    serverRan,
    limitations: limitations.filter(Boolean).join(' '),
  }
}

export function describe(r) {
  const checks = r.checks,
    { fail, warn, skip } = r.counts
  const live = liveResults(checks)
  const ran = checks.some((c) => c.id.startsWith('runtime-') && c.status !== 'skip')
  const preview = checks.some((c) => c.id.startsWith('layout-') && c.status !== 'skip')
  const scope = r.sample
    ? 'Sample analysis'
    : live?.completed.length
      ? 'Source and browser tests'
      : live?.serverRan || ran
        ? 'Source and runtime checks'
        : live?.results.some((c) => c.id === 'live-build' && c.status !== 'skip')
          ? 'Source and build checks'
          : preview
            ? 'Source and layout review'
            : 'Source review'
  const headline = fail
    ? count(fail, 'failed check') + (warn ? ' and ' + count(warn, 'warning') : '')
    : warn
      ? count(warn, 'warning') + ' to review'
      : r.score == null
        ? 'No checks completed'
        : skip
          ? 'Completed checks passed'
          : 'All listed checks passed'
  const first =
    checks.find((c) => c.status === 'fail') || live?.completed.find(flagged) || checks.find(flagged)
  let summary = first
    ? describeCheck(first, r).summary
    : 'Review the scope before deciding whether this project is ready to release.'
  if (first?.id === 'empty-catches' && first.findings) {
    const row = groupEvidence(first)[0]
    summary = `${first.findings} of ${first.checked} error handlers silently ignore failures.`
    if (row?.lines.length > 1)
      summary += ` Start with ${row.file.split('/').pop()}, which contains ${row.lines.length} of them.`
  }
  if (r.sample) summary = r.message
  if (r.score == null) summary = 'Review the skipped checks to see what is needed for a usable result.'
  const unverified = r.pages?.includes('/login')
    ? 'Sign-in and other user journeys remain unverified.'
    : 'Interactive features remain unverified.'
  const limitations =
    (live?.limitations ||
      (ran || r.sample ? 'Only the listed scenarios were assessed.' : `The app did not run. ${unverified}`)) +
    ' Security was not assessed.'
  return { scope, headline, summary, limitations }
}
