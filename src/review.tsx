import { useState, type ReactNode } from 'react'
import {
  ChevronRight,
  GitBranch,
  GitCommitHorizontal,
  CalendarDays,
  CircleHelp,
  ArrowUpRight,
  Info,
  FolderOpen,
  FileCode2,
  Layers,
  FileText,
  TestTubeDiagonal,
  Route,
  CircleCheck,
  ChevronDown,
  TriangleAlert,
  CircleX,
  ListChecks,
  MonitorOff,
} from 'lucide-react'
import { Github } from './github'
import type { Scan, Report, Check, Status } from './types'
import { describe, describeCheck, groupEvidence } from '../server/presentation.mjs'
import { problem } from '../server/reports.mjs'

export function ReviewHeader({
  scan,
  actions,
  view,
  guide,
  filter,
}: {
  scan: Scan
  actions: ReactNode
  view: ReactNode
  guide: () => void
  filter: (s: Status) => void
}) {
  const r = scan.report!,
    d = describe(r),
    { job } = scan
  const [owner, name] = r.fullName.split('/')
  const statusNames = { pass: 'Passed', warn: 'Warnings', fail: 'Failed', skip: 'Skipped' }
  const pct = r.score ?? 0
  return (
    <>
      <div className="reportNav between">
        <div className="inline">
          <a href="#/">Dashboard</a>
          <ChevronRight size={14} />
          Report overview
        </div>
        {view}
      </div>
      <div className="projectHead between">
        <div>
          <h1>{name}</h1>
          <div className="meta">
            <span>
              <Github size={16} />
              {owner}
            </span>
            <span>
              <GitBranch size={15} />
              {r.branch}
            </span>
            {r.sample ? (
              <span>Sample report</span>
            ) : (
              <a href={r.url + '/commit/' + r.sha} target="_blank" rel="noreferrer">
                <GitCommitHorizontal size={17} />
                {r.sha.slice(0, 7)} <ArrowUpRight size={13} />
              </a>
            )}
            {job.finished && (
              <span>
                <CalendarDays size={15} />
                {new Date(job.finished).toLocaleString(undefined, {
                  month: 'short',
                  day: 'numeric',
                  year: 'numeric',
                  hour: 'numeric',
                  minute: '2-digit',
                })}
              </span>
            )}
          </div>
        </div>
        <div className="actions inline">{actions}</div>
      </div>
      <div className="reviewStats box">
        <div className="executive">
          <button className="dial" onClick={guide} aria-label="How quality scores work">
            <svg viewBox="0 0 140 140" aria-hidden="true">
              <defs>
                <linearGradient id="dialGradient" x2="1" y2="1">
                  <stop stopColor="#3265fb" />
                  <stop offset="1" stopColor="#614ef3" />
                </linearGradient>
              </defs>
              <circle cx="70" cy="70" r="63" stroke="#e2e9fa" strokeWidth="10" />
              {pct > 0 && (
                <circle
                  cx="70"
                  cy="70"
                  r="63"
                  stroke="url(#dialGradient)"
                  strokeWidth="10"
                  strokeLinecap="round"
                  pathLength="100"
                  strokeDasharray={pct + ' 100'}
                  transform="rotate(-90 70 70)"
                />
              )}
            </svg>
            <b>{r.score ?? '–'}</b>
            <span>out of 100</span>
          </button>
          <div>
            <button className="scopeName" onClick={guide}>
              {d.scope}
              <CircleHelp size={14} />
            </button>
            <h2>{d.headline}</h2>
            <p>{d.summary}</p>
          </div>
        </div>
        <div className="checkTotals">
          <h4>
            Check results <small>{r.checks.length} total</small>
          </h4>
          <div className="stack">
            {(Object.keys(statusNames) as Status[]).map(
              (s) => r.counts[s] > 0 && <i key={s} style={{ flex: r.counts[s] }} className={s} />,
            )}
          </div>
          <div>
            {(Object.keys(statusNames) as Status[]).map((s) => (
              <button onClick={() => filter(s)} key={s}>
                <i className={s} />
                {statusNames[s]}
                <b>{r.counts[s]}</b>
              </button>
            ))}
          </div>
        </div>
        <div className="scopeBar">
          <Info size={16} />
          {d.limitations}
        </div>
      </div>
    </>
  )
}

export function Findings({
  r,
  dev,
  copy,
  all,
  goTo,
}: {
  r: Report
  dev: boolean
  copy: (c: Check) => ReactNode
  all: ReactNode
  goTo: () => void
}) {
  const issues = r.checks.filter(problem)
  const gaps = r.checks.filter((c) => c.status === 'skip' && !c.id.startsWith('live-'))
  return (
    <div className="reviewGrid">
      <div className="issueList">
        <div className="between problemTitle">
          <h3>{issues.length ? 'What to address first' : 'No flagged checks'}</h3>
          {!!issues.length && all}
        </div>
        {!issues.length && (
          <div className="box clean">
            <CircleCheck size={28} />
            <p>
              {r.score == null
                ? 'No checks could be completed.'
                : 'The completed checks did not flag any issues.'}
            </p>
            <button className="blue" onClick={goTo}>
              Review checks <ChevronRight size={15} />
            </button>
          </div>
        )}
        {issues.map((c, i) => (
          <Issue key={c.id} c={c} index={i} r={r} dev={dev} copy={copy(c)} />
        ))}
        {r.aiSummary && (
          <div className="box padded">
            <h3>Local AI suggestions</h3>
            <p>{r.aiSummary}</p>
          </div>
        )}
      </div>
      <aside>
        <div className="box facts">
          <h3>
            <Layers size={18} /> Analysis scope
          </h3>
          <div className="factList">
            <div>
              <FolderOpen />
              Files reviewed
              <b>
                {r.metrics.scannedFiles.toLocaleString()} <small>of {r.files.toLocaleString()}</small>
              </b>
            </div>
            <div>
              <FileText />
              Lines reviewed<b>{r.metrics.lines.toLocaleString()}</b>
            </div>
            <div>
              <TestTubeDiagonal />
              Test files found<b>{r.metrics.testFiles}</b>
            </div>
            {!!r.pages?.length && (
              <details>
                <summary>
                  <Route />
                  Possible pages<b>{r.pages.length}</b>
                  <ChevronDown size={14} />
                </summary>
                <p>Detected in source. These pages may require a running server.</p>
                {r.pages.map((p) => (
                  <code key={p}>{p}</code>
                ))}
              </details>
            )}
          </div>
          <div className="technology">
            <h4>{r.projectType}</h4>
            <div>
              {[...r.languages.slice(0, 4).map((l) => l.name), ...r.frameworks].map((t) => (
                <span key={t}>{t}</span>
              ))}
            </div>
          </div>
        </div>
        {gaps.length > 0 && (
          <div className="box gaps">
            <h3>
              <MonitorOff size={18} /> Not verified
            </h3>
            {gaps.map((c) => (
              <div key={c.id}>
                <b>{c.title}</b>
                <p>{c.summary}</p>
              </div>
            ))}
          </div>
        )}
      </aside>
    </div>
  )
}

function Issue({
  c,
  index,
  r,
  dev,
  copy,
}: {
  c: Check
  index: number
  r: Report
  dev: boolean
  copy: ReactNode
}) {
  const [expanded, expand] = useState(index === 0)
  const d = describeCheck(c, r)
  const runtime = /^(live|runtime)-/.test(c.id)
  const evidence = groupEvidence(c) as { file: string; lines: number[]; details: string[] }[]
  const Icon = c.status === 'fail' ? CircleX : TriangleAlert
  return (
    <article className={'box finding ' + c.status}>
      <button className="issueToggle" aria-expanded={expanded} onClick={() => expand(!expanded)}>
        <span className="alertIcon">
          <Icon size={20} />
        </span>
        <span>
          <span className="issueMeta">
            {c.status === 'fail' ? 'Failed' : 'Warning'}
            <i /> {c.category}
            {evidence.length > 0 && !runtime && (
              <>
                {' '}
                <i />
                {evidence.length} {evidence.length === 1 ? 'file' : 'files'}
              </>
            )}
          </span>
          <strong>{d.title}</strong>
        </span>
        <ChevronDown size={19} />
      </button>
      <div className="issueBody">
        <p>{d.summary}</p>
        {dev && (
          <code>
            {c.id}
            {c.checked != null ? ' · ' + c.checked + ' inspected' : ''}
            {!!c.findings && ' · ' + c.findings + ' flagged'}
          </code>
        )}
        {expanded && (
          <>
            {d.impact && (
              <div>
                <h4>Why it matters</h4>
                <p>{d.impact}</p>
              </div>
            )}
            {d.fix && (
              <div className="solution">
                <h4>
                  <ListChecks size={16} /> Recommended fix
                </h4>
                <p>{d.fix}</p>
              </div>
            )}
            {c.steps?.length ? (
              <div>
                <h4>How to reproduce</h4>
                <ol>
                  {c.steps.map((s, i) => (
                    <li key={i}>{s}</li>
                  ))}
                </ol>
              </div>
            ) : null}
            {c.screenshot && <img className="evidence" alt={c.title} src={c.screenshot} />}
            {evidence.length > 0 && (
              <div className="locations">
                <h4>{runtime ? 'Test evidence' : 'Where we found it'}</h4>
                {evidence.map(({ file, lines, details }) => {
                  const link =
                    r.sample || runtime
                      ? ''
                      : r.url + '/blob/' + r.sha + '/' + file.split('/').map(encodeURIComponent).join('/')
                  const short =
                    !runtime && !dev && file.includes('/') ? file.split('/').slice(-2).join('/') : file
                  return (
                    <div className="fileRow" key={file}>
                      <div className="fileName">
                        <FileCode2 size={16} />
                        {link ? (
                          <a
                            href={link + (lines.length ? '#L' + lines[0] : '')}
                            title={file}
                            target="_blank"
                            rel="noreferrer"
                          >
                            {short} <ArrowUpRight size={13} />
                          </a>
                        ) : (
                          <span>{file}</span>
                        )}
                        <div>
                          {lines.map((n) =>
                            link ? (
                              <a
                                key={n}
                                href={link + '#L' + n}
                                target="_blank"
                                rel="noreferrer"
                                aria-label={file + ' line ' + n}
                              >
                                L{n}
                              </a>
                            ) : (
                              <span key={n}>L{n}</span>
                            ),
                          )}
                        </div>
                      </div>
                      {(dev || c.id !== 'empty-catches') && details.map((t) => <p key={t}>{t}</p>)}
                    </div>
                  )
                })}
                {!!c.findings && c.findings > (c.evidence?.length ?? 0) && (
                  <small>
                    Showing {c.evidence?.length ?? 0} of {c.findings} locations.
                  </small>
                )}
              </div>
            )}
            {d.verify && (
              <div>
                <h4>How to verify</h4>
                <p>{d.verify}</p>
              </div>
            )}
            <div className="issueFoot">{copy}</div>
          </>
        )}
      </div>
    </article>
  )
}
