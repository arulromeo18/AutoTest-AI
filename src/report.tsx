import { useState, useRef, useEffect } from 'react'
import {
  GitBranch,
  Download,
  ChevronDown,
  ChevronRight,
  RotateCw,
  Code2,
  CircleHelp,
  Sparkles,
  MessageCircle,
  FlaskConical,
  ListChecks,
  ClipboardList,
  AppWindow,
  WandSparkles,
  Send,
  Check as Tick,
  X,
  Minus,
  TriangleAlert,
  Copy,
  LoaderCircle,
  ArrowUpRight,
  GitCommitHorizontal,
  FileText,
  FileJson,
  SlidersHorizontal,
  Eye,
  ClipboardCheck,
} from 'lucide-react'
import { ReviewHeader, Findings } from './review'
import { Github } from './github'
import { request, when, type Check, type Report, type Status, type Scan } from './types'
import { problem, promptFor } from '../server/reports.mjs'
import { liveResults, describe } from '../server/presentation.mjs'
import { LiveTests } from './live'

const labels = { pass: 'Passed', fail: 'Failed', warn: 'Warnings', skip: 'Skipped' }
const names: Record<string, string> = {
  features: 'Functionality',
  quality: 'Code quality',
  testing: 'Testing',
  experience: 'User experience',
  performance: 'Performance',
  accessibility: 'Accessibility',
  reliability: 'Reliability',
}
const statuses = Object.keys(labels) as Status[]
const tabs = [
  ['Checks', ListChecks],
  ['Test plan', FlaskConical],
  ['Fix prompts', WandSparkles],
  ['Ask report', MessageCircle],
  ['Findings', ClipboardList],
  ['Live tests', AppWindow],
] as const
function Mark({ status }: { status: Status }) {
  const Icon = { pass: Tick, fail: X, warn: TriangleAlert, skip: Minus }[status]
  return (
    <span className={'mark ' + status}>
      <Icon size={status === 'warn' ? 18 : 12} strokeWidth={status === 'warn' ? 2.4 : 3.4} />
    </span>
  )
}
function CopyPrompt({ text, all = false }: { text: string; all?: boolean }) {
  const [copied, set] = useState('')
  async function copy() {
    try {
      await navigator.clipboard.writeText(text)
      set('Copied')
    } catch {
      set('Select and copy below')
    }
    window.setTimeout(() => set(''), 3000)
  }
  return (
    <button className="outline" onClick={copy}>
      {copied ? <ClipboardCheck /> : <Copy />}
      {copied || (all ? 'Copy all prompts' : 'Copy fix prompt')}
    </button>
  )
}

function Details({ r }: { r: Report }) {
  return (
    <div className="details">
      <div>
        <small>Project</small>
        <b>{r.projectType}</b>
        {r.frameworks.join(' · ')}
      </div>
      <div>
        <small>Files reviewed</small>
        <b>
          {r.metrics.scannedFiles.toLocaleString()} of {r.files.toLocaleString()}
        </b>
        {r.metrics.lines.toLocaleString()} lines
      </div>
      <div>
        <small>Languages detected</small>
        <b>{r.languages.map((l) => l.name).join(', ') || 'Unknown'}</b>
      </div>
      <div>
        <small>Test files</small>
        <b>{r.metrics.testFiles}</b>
        {r.endpoints || 0} API actions
      </div>
    </div>
  )
}

function Checks({
  r,
  dev,
  filter,
  choose,
}: {
  r: Report
  dev: boolean
  filter: string
  choose: (s: string) => void
}) {
  const [category, select] = useState('')
  const rows = r.checks.filter(
    (c) => (!filter || c.status === filter) && (!category || c.category === category),
  )
  return (
    <>
      <div className="filters">
        <div className="filterRow">
          {['', ...statuses].map((s) => (
            <button className={filter === s ? 'on' : ''} key={s} onClick={() => choose(s)}>
              {s ? labels[s as Status] : 'All checks'}{' '}
              <span>{s ? r.counts[s as Status] : r.checks.length}</span>
            </button>
          ))}
        </div>
        <label className="select">
          <SlidersHorizontal size={15} />
          <select aria-label="Filter by category" value={category} onChange={(e) => select(e.target.value)}>
            <option value="">All categories</option>
            {[...new Set(r.checks.map((c) => c.category))].map((key) => (
              <option key={key} value={key}>
                {names[key]}
              </option>
            ))}
          </select>
          <ChevronDown size={14} />
        </label>
      </div>
      <div className="box list">
        {!rows.length && (
          <div className="empty">
            No checks match these filters.
            <button
              className="blue"
              onClick={() => {
                select('')
                choose('')
              }}
            >
              Show all checks
            </button>
          </div>
        )}
        {rows.map((c) => (
          <details key={c.id} className="check">
            <summary>
              <Mark status={c.status} />
              <div>
                <b>{c.title}</b>
                <p>{c.summary}</p>
                {dev && (
                  <code>
                    {c.id} {c.checked != null ? ' · ' + c.checked + ' inspected' : ''}
                    {!!c.findings && ' · ' + c.findings + ' flagged'}
                  </code>
                )}
              </div>
              <span className="category">{names[c.category]}</span>
              <span className={'status ' + c.status}>
                {c.status === 'warn' ? 'Warning' : labels[c.status]}
              </span>
              <ChevronRight className="chev" size={17} />
            </summary>
            <div className="extra">
              {c.impact && (
                <>
                  <h4>Why it matters</h4>
                  <p>{c.impact}</p>
                </>
              )}
              {c.steps?.length ? (
                <>
                  <h4>How to reproduce</h4>
                  <ol>
                    {c.steps.map((s, i) => (
                      <li key={i}>{s}</li>
                    ))}
                  </ol>
                </>
              ) : null}
              {c.fix && (
                <>
                  <h4>What to do next</h4>
                  <p>{c.fix}</p>
                </>
              )}
              {c.screenshot && <img className="evidence" alt={c.title + ' screenshot'} src={c.screenshot} />}
              {c.evidence?.length ? (
                <>
                  <h4>Evidence</h4>
                  {c.evidence.map((item, i) => {
                    const target = item.file + (item.line ? ':' + item.line : '')
                    return (
                      <div key={i} className="codeLine">
                        {!r.sample && !/^(live|runtime)-/.test(c.id) ? (
                          <a
                            rel="noreferrer"
                            target="_blank"
                            href={
                              r.url +
                              '/blob/' +
                              r.sha +
                              '/' +
                              item.file.split('/').map(encodeURIComponent).join('/') +
                              (item.line ? '#L' + item.line : '')
                            }
                          >
                            {target} <ArrowUpRight size={13} />
                          </a>
                        ) : (
                          <b>{target}</b>
                        )}{' '}
                        {item.detail}
                      </div>
                    )
                  })}
                </>
              ) : null}
              {!c.impact && !c.steps?.length && !c.fix && !c.evidence?.length && (
                <p>
                  {c.status === 'skip'
                    ? 'This is excluded from the score.'
                    : c.checked
                      ? `${c.checked} items inspected. `
                      : 'This check applies only to the reviewed project snapshot.'}
                </p>
              )}
              {problem(c) && <CopyPrompt text={promptFor(r, [c])} />}
            </div>
          </details>
        ))}
      </div>
    </>
  )
}

function Ask({ path, model }: { path: string; model: string | null }) {
  const [q, set] = useState('')
  const [answers, add] = useState<{ q: string; text: string; source: string }[]>([])
  const [busy, wait] = useState(false)
  async function ask(question: string) {
    if (!question.trim() || busy) return
    wait(true)
    set('')
    try {
      const result = await request<{ text: string; source: string }>(path + 'ask', 'POST', { question })
      add([{ q: question, ...result }, ...answers])
    } catch {
      add([{ q: question, text: 'Please try again in a moment.', source: 'Connection error' }, ...answers])
    } finally {
      wait(false)
    }
  }
  return (
    <div className="box padded">
      <h3>Ask about this report</h3>
      <p>
        {model
          ? 'Using local AI with report lookup as a fallback.'
          : 'Search the findings by topic or choose a question. You can enable a local AI model in the server configuration.'}
      </p>
      <div className="suggest">
        {['What should I fix first?', 'What was skipped?', 'Can I launch?'].map((s) => (
          <button className="outline" key={s} onClick={() => ask(s)} disabled={busy}>
            {s}
          </button>
        ))}
      </div>
      <form
        className="ask"
        onSubmit={(e) => {
          e.preventDefault()
          void ask(q)
        }}
      >
        <input
          placeholder="Ask about a check…"
          maxLength={600}
          value={q}
          onChange={(e) => set(e.target.value)}
          aria-label="Question"
        />
        <button className="primary" disabled={busy} aria-label="Ask">
          {busy ? <LoaderCircle className="spin" /> : <Send size={17} />}
        </button>
      </form>
      {answers.map((a, i) => (
        <div key={i} className="answer">
          <h4>{a.q}</h4>
          <p>{a.text}</p>
          <small>{a.source}</small>
        </div>
      ))}
    </div>
  )
}

function DownloadMenu({ base }: { base: string }) {
  const [open, toggle] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const out = (e: Event) => {
      if (!ref.current?.contains(e.target as Node)) toggle(false)
    }
    document.addEventListener('pointerdown', out)
    return () => document.removeEventListener('pointerdown', out)
  }, [])
  return (
    <div
      className="download"
      ref={ref}
      onKeyDown={(e) => {
        if (e.key === 'Escape') toggle(false)
      }}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) toggle(false)
      }}
    >
      <button
        className="outline"
        onClick={() => toggle(!open)}
        aria-expanded={open}
        aria-label="Download report"
      >
        <Download />
        <span>Download report</span>
        <ChevronDown size={14} />
      </button>
      {open && (
        <div className="menu" onClick={() => toggle(false)}>
          <a href={base + 'pdf'} download>
            <FileText size={17} /> PDF report
          </a>
          <a href={base + 'json'} download>
            <FileJson size={17} /> JSON data
          </a>
        </div>
      )}
    </div>
  )
}

export function ReportView({
  full,
  scan,
  dev,
  mode,
  retest,
  model,
  guide,
}: {
  full: boolean
  scan: Scan
  dev: boolean
  mode: (d: boolean) => void
  retest: () => void
  model: string | null
  guide: () => void
}) {
  const { job, plan } = scan,
    r = scan.report!
  const [tab, change] = useState(full ? 4 : 0)
  const [filter, choose] = useState('')
  const path = '/' + job.id + '/',
    base = '/api/scans' + path
  const problems: Check[] = r.checks.filter(problem)
  const [owner, repo] = r.fullName.split('/')
  const diff = r.comparison
  const nav = useRef<HTMLDivElement>(null)
  const actions = (
    <>
      {' '}
      {!r.sample && (
        <button className="outline" aria-label="Retest" onClick={retest}>
          <RotateCw />
          <span>Retest</span>
        </button>
      )}
      <DownloadMenu base={base} />{' '}
    </>
  )
  const view = (
    <div className="switch">
      {['Simple', 'Developer'].map((v, i) => (
        <button key={v} aria-pressed={dev === !!i} onClick={() => mode(!!i)}>
          {i ? <Code2 size={16} /> : <Eye size={16} />}
          {v}
        </button>
      ))}
    </div>
  )

  const pick = (s: Status) => {
    choose(s)
    change(0)
    nav.current?.scrollIntoView({ behavior: 'smooth' })
  }
  const live = liveResults(r.checks)
  const liveTab = live ? [5] : []
  const order = full ? [4, ...liveTab, 0, 1, 2, 3] : [0, ...liveTab, 1, 2, 3]
  const copy = (c: Check) => <CopyPrompt text={promptFor(r, [c])} />

  return (
    <section className={full ? 'report fullReview' : 'report'}>
      {full ? (
        <ReviewHeader scan={scan} actions={actions} view={view} filter={pick} guide={guide} />
      ) : (
        <>
          <div className="between reportTitle">
            <div className="inline">
              <h2>Report overview</h2>
              {r.sample && <span className="sample">Sample report</span>}
            </div>
            <div className="inline">{actions}</div>
          </div>
          <div className="box overview">
            <div className="between repoHead">
              <div className="repoInfo">
                <Github size={24} />
                <h3>
                  {owner}
                  <span>/</span>
                  {repo}
                </h3>
                <span className="branch">
                  <GitBranch size={14} />
                  {r.branch}
                </span>
                {dev ? (
                  <span className="inline commit">
                    <GitCommitHorizontal size={16} />
                    {r.sha.slice(0, 7)}
                  </span>
                ) : (
                  job.finished && <small>{when(job.finished)}</small>
                )}
              </div>
              {view}{' '}
            </div>
            <div className="stats">
              <div className="score">
                <div className="ring">
                  <svg viewBox="0 0 108 108">
                    <circle cx="54" cy="54" r="48" stroke="#e8edfb" />
                    <circle
                      cx="54"
                      cy="54"
                      r="48"
                      pathLength="100"
                      stroke="#375df6"
                      strokeDasharray={`${r.score ?? 0} 100`}
                      strokeLinecap="round"
                    />
                  </svg>
                  <b>{r.score ?? '—'}</b>
                  <small>/ 100</small>
                </div>
                <div>
                  <h4>
                    Quality score
                    <button onClick={guide} aria-label="How quality scores work">
                      <CircleHelp size={15} />
                    </button>
                  </h4>
                  <span
                    className={
                      'rating ' +
                      (r.counts.fail ? 'fail' : r.counts.warn ? 'warn' : r.counts.skip ? 'skip' : 'pass')
                    }
                  >
                    {r.label}
                  </span>
                </div>
              </div>
              <div className="distribution">
                <h4>
                  Check results<span>{r.checks.length} total</span>
                </h4>
                <div className="stack">
                  {statuses.map((s) =>
                    r.counts[s] ? <i key={s} className={s} style={{ flex: r.counts[s] }} /> : null,
                  )}
                </div>
                <div className="counts">
                  {statuses.map((s) => (
                    <button
                      key={s}
                      onClick={() => {
                        choose(s)
                        change(0)
                        nav.current?.scrollIntoView({ behavior: 'smooth' })
                      }}
                    >
                      <b>
                        <i className={s} />
                        {r.counts[s]}
                      </b>
                      {labels[s]}
                    </button>
                  ))}
                </div>
              </div>
              <div className="summary">
                <h4>
                  <Sparkles size={18} />
                  {r.sample || r.aiSummary ? 'AI summary' : 'Summary'}
                </h4>
                <p>{r.aiSummary || describe(r).summary}</p>
                {live ? (
                  <small>{live.summary}</small>
                ) : (
                  r.checks.some((c) => c.id === 'runtime-offline') && (
                    <small>Project execution was skipped.</small>
                  )
                )}
              </div>
            </div>
            {dev && <Details r={r} />}
          </div>
        </>
      )}
      {!full && !r.sample && (
        <a className="fullLink" href={'#/report/' + job.id}>
          Open full report <ArrowUpRight size={16} />
        </a>
      )}
      {diff && (
        <details className="comparison box">
          <summary>
            <GitCommitHorizontal size={18} /> Compared with {diff.sha.slice(0, 7)} · {diff.fixed.length}{' '}
            resolved · {diff.newIssues.length} newly flagged <ChevronDown size={16} />
          </summary>
          <p>
            {diff.comparable
              ? `Previous score: ${diff.score ?? 'Unscored'}.`
              : 'The checks completed on each run differ. Scores may not be comparable.'}{' '}
            Only checks that changed between passed and flagged count here.
          </p>
          {diff.fixed.length > 0 && <p>Resolved · {diff.fixed.join(', ')}</p>}
          {diff.newIssues.length > 0 && <p>New · {diff.newIssues.join(', ')}</p>}
        </details>
      )}
      <div className="tabs" ref={nav}>
        {order.map((i) => {
          const [name, Icon] = tabs[i]
          return (
            <button
              key={name}
              aria-pressed={tab === i}
              className={tab === i ? 'selected' : ''}
              onClick={() => {
                change(i)
                if (i === 0) choose('')
              }}
            >
              <Icon size={17} />
              {name}
              {i === (full ? 4 : 2) && <span>{problems.length}</span>}
            </button>
          )
        })}
      </div>
      {tab === 5 && <LiveTests r={r} dev={dev} copy={copy} retest={retest} />}
      {tab === 4 && (
        <>
          <LiveTests
            retest={retest}
            r={r}
            dev={dev}
            copy={copy}
            more={() => {
              change(5)
              nav.current?.scrollIntoView({ behavior: 'smooth' })
            }}
          />
          <Findings
            r={r}
            dev={dev}
            all={<CopyPrompt all text={promptFor(r, problems)} />}
            copy={copy}
            goTo={() => {
              choose('')
              change(0)
            }}
          />
        </>
      )}
      {tab === 0 && <Checks r={r} dev={dev} filter={filter} choose={choose} />}
      {tab === 1 && (
        <div className="box padded">
          <div className="between wrap">
            <h3>Suggested regression tests</h3>
            <a className="outline" download href={base + 'plan'}>
              <Download /> Download plan
            </a>
          </div>
          <p>Use these scenarios to verify changes in a test environment. They have not been run.</p>
          {r.pageTests && (
            <>
              <a className="blue inline" href={base + 'pages'} download>
                <Download size={16} /> Download Playwright page tests
              </a>
              <p>
                Checks local HTML responses for these possible routes on port 3000. Run only against a
                disposable test copy.
              </p>
              <code>{r.pages?.join(' · ')}</code>
            </>
          )}
          {r.apiTests && (
            <a className="blue inline" href={base + 'tests'} download>
              <Download size={16} /> Download runnable OpenAPI tests for Node.js
            </a>
          )}
          {!!r.aiCases?.length && (
            <p>
              The first {r.aiCases.length} scenarios were suggested by local AI. Review their assumptions
              before testing.
            </p>
          )}
          {plan.map((t, i) => (
            <div className="case" key={i}>
              <h4>
                {i + 1}. {t.title}
              </h4>
              <p>{t.action}</p>
              <p>
                <b>Expected</b> · {t.expected}
              </p>
              {t.targets?.length ? <code>{t.targets.join(', ')}</code> : null}
            </div>
          ))}
        </div>
      )}
      {tab === 2 && (
        <div className="box padded">
          {problems.length ? (
            <>
              <div className="between wrap">
                <h3>Fix prompts</h3>
                <div className="inline">
                  <CopyPrompt all text={promptFor(r, problems)} />
                  <a className="outline" aria-label="Download fix prompts" download href={base + 'prompts'}>
                    <Download />
                  </a>
                </div>
              </div>
              <p>Review the prompts before pasting them into your coding assistant.</p>
              {problems.map((c) => (
                <div key={c.id} className="case">
                  <div className="between wrap">
                    <h4>{c.title}</h4>
                    <CopyPrompt text={promptFor(r, [c])} />
                  </div>
                  <pre>{promptFor(r, [c])}</pre>
                </div>
              ))}
            </>
          ) : (
            <p>No issues were flagged by completed checks.</p>
          )}
        </div>
      )}
      {tab === 3 && <Ask path={path} model={model} />}
      <div className="note">
        {r.sample ? 'Illustrative results for a fictional project. ' : ''}Security was not assessed. Scores
        reflect completed checks only.{' '}
        <button className="blue" onClick={guide}>
          Learn more
        </button>
      </div>
    </section>
  )
}
