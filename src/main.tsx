import { HostedBar, hosted } from './HostedBar'
import { useState, useEffect, useRef, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import {
  LayoutDashboard,
  History,
  BookOpen,
  Settings2,
  ArrowRight,
  X,
  ArrowLeft,
  ExternalLink,
  Clock3,
  Search,
  Trash2,
  RotateCw,
  LoaderCircle,
  CircleAlert,
  HardDrive,
  Globe,
  Check,
  ChevronRight,
  GitBranch,
  CircleStop,
  ArrowUpRight,
  FileCode2,
  MonitorSmartphone,
  ClipboardCheck,
} from 'lucide-react'
import { active, request, when, type Scan, type Job, type Index } from './types'
import { ReportView } from './report'
import { ReplayDemo } from './replay'
import '@fontsource-variable/inter/wght.css'
import './style.css'
import './review.css'
import './live.css'

import { Github } from './github'
function Modal({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const el = ref.current!
    el.showModal()
    return () => el.close()
  }, [])
  return (
    <dialog
      ref={ref}
      onCancel={close}
      aria-label={title}
      onClick={(e) => {
        if (e.target === ref.current) close()
      }}
    >
      <div className="dialogBody">
        <div className="between">
          <h2>{title}</h2>
          <button className="icon" onClick={close} aria-label="Close">
            <X />
          </button>
        </div>
        {children}
      </div>
    </dialog>
  )
}

function Hero({ start, busy }: { start: (url: string) => Promise<void>; busy: boolean }) {
  const [value, set] = useState('')
  const [error, warn] = useState('')
  async function run(url: string) {
    warn('')
    try {
      await start(url)
    } catch (err) {
      warn((err as Error).message)
    }
  }
  return (
    <section className="hero">
      <div className="intro">
        <h1>Test your repository</h1>
        <p>Paste a public GitHub link to start testing automatically.</p>
        <form
          onSubmit={(e) => {
            e.preventDefault()
            void run(value)
          }}
          className="entry"
        >
          <label>
            <Github size={23} />
            <input
              aria-label="Public GitHub repository URL"
              placeholder="https://github.com/owner/repository"
              value={value}
              disabled={busy}
              onPaste={(e) => {
                const url = e.clipboardData.getData('text/plain').trim()
                const input = e.currentTarget
                if (input.selectionStart !== 0 || input.selectionEnd !== input.value.length) return
                if (url.length > 2048 || !/^(?:https:\/\/)?(?:www\.)?github\.com\/[^\s/]+\/\S+$/i.test(url))
                  return
                e.preventDefault()
                const clean = url.split(/[?#]/)[0]
                set(clean)
                void run(clean)
              }}
              onChange={(e) => {
                set(e.target.value)
                warn('')
              }}
              maxLength={2048}
              spellCheck={false}
              autoCapitalize="off"
              autoComplete="off"
            />
          </label>
          <button className="primary" disabled={busy}>
            {busy ? (
              <LoaderCircle className="spin" />
            ) : (
              <>
                Run tests <ArrowRight size={18} />
              </>
            )}
          </button>
        </form>
        {error ? (
          <div className="helper red" role="alert">
            <CircleAlert size={16} />
            {error}
          </div>
        ) : (
          <div className="helper">
            <Globe size={15} />
            Public repositories only <i /> <HardDrive size={16} />
            {hosted ? 'Up to 50 MiB' : 'Up to 1 GB'}
          </div>
        )}
      </div>
    </section>
  )
}

function runTime(j: Job) {
  const n = j.browserChecks
  return (
    when(j.started) +
    (n == null
      ? ''
      : n === 0
        ? ' · No browser checks completed'
        : ' · ' + n + ' browser check' + (n === 1 ? '' : 's'))
  )
}

function Dashboard({ jobs, live }: { jobs: Job[]; live: boolean }) {
  const steps = [
    [FileCode2, 'Code review', 'Find broken links, missing files and errors in supported code.'],
    [
      MonitorSmartphone,
      'Live browser tests',
      live
        ? 'Open supported apps in Chrome, try controls and check desktop and mobile layouts.'
        : 'Browser testing is off for this workspace. Only the other checks will run.',
    ],
    [
      ClipboardCheck,
      'Results and fixes',
      'See what passed, what needs fixing and which features still need a check.',
    ],
  ] as const
  return (
    <section className="dashboard">
      <div className="between wrap">
        <h2>What runs automatically</h2>
        <div className="inline wrap demoLinks">
          <ReplayDemo />
          <a className="blue inline" href="#/report/demo">
            View sample report <ArrowUpRight size={16} />
          </a>
        </div>
      </div>
      <div className="box workflow">
        {steps.map(([Icon, title, detail]) => (
          <div key={title}>
            <span>
              <Icon size={22} />
            </span>
            <div>
              <h3>{title}</h3>
              <p>{detail}</p>
            </div>
          </div>
        ))}
      </div>
      {jobs.length > 0 && (
        <>
          <div className="between wrap">
            <h2>Recent runs</h2>
            <a className="blue inline" href="#/history">
              View history <ArrowRight size={16} />
            </a>
          </div>
          <div className="box recent">
            {jobs.slice(0, 3).map((j) => (
              <a key={j.id} href={'#/report/' + j.id}>
                <Github size={22} />
                <div>
                  <strong>{j.name}</strong>
                  <small>{runTime(j)}</small>
                </div>
                {active(j) ? (
                  <span className="inline blue">
                    <LoaderCircle size={16} className="spin" />
                    {j.progress}%
                  </span>
                ) : j.state === 'done' ? (
                  <span className="inline">
                    <strong>{j.score == null ? 'Unscored' : j.score + '/100'}</strong>
                    <small>{j.problems} flagged</small>
                  </span>
                ) : (
                  <span>{j.state === 'failed' ? 'Could not finish' : 'Cancelled'}</span>
                )}
                <ChevronRight size={17} />
              </a>
            ))}
          </div>
        </>
      )}
    </section>
  )
}

const phases = [
  [0, 'Import'],
  [45, 'Code review'],
  [59, 'App setup'],
  [76, 'Browser tests'],
  [92, 'Project tests'],
  [96, 'Report'],
] as const

function JobStatus({ job, stop, retry }: { job: Job; stop: () => void; retry: () => void }) {
  return (
    <section className="box progress" aria-live="polite">
      <h2>
        <Github />
        {job.name}
      </h2>
      {active(job) ? (
        <>
          <div className="between">
            <span className="inline">
              <LoaderCircle className="spin blue" size={17} />
              {job.stage}
            </span>
            <strong>{job.progress}%</strong>
          </div>
          <progress max="100" value={job.progress} />
          <ol className="phases">
            {phases.map(([start, title], i) => {
              const current =
                job.state === 'running' && job.progress >= start && job.progress < (phases[i + 1]?.[0] ?? 100)
              return (
                <li key={title} aria-current={current ? 'step' : undefined}>
                  {title}
                </li>
              )
            })}
          </ol>
          <div className="between">
            <small>Your report opens automatically. You can also find it in History.</small>
            <button className="outline" onClick={stop}>
              <CircleStop /> Cancel
            </button>
          </div>
        </>
      ) : (
        <>
          <p>{job.stage}</p>
          <button className="outline" onClick={retry}>
            <RotateCw /> Try again
          </button>
        </>
      )}
    </section>
  )
}

function Past({
  jobs,
  remove,
  retry,
}: {
  jobs: Job[]
  remove: (j: Job) => void
  retry: (url: string) => void
}) {
  const [q, search] = useState('')
  const rows = jobs.filter((j) => j.name.toLowerCase().includes(q.trim().toLowerCase()))
  return (
    <section className="past">
      <div className="between wrap">
        <h1>Analysis history</h1>
        <a className="primary" href="#/">
          <ArrowLeft size={17} /> Dashboard
        </a>
      </div>
      <p>Reports stored in this workspace. Open any analysis to see its results.</p>
      <label className="search">
        <Search size={18} />
        <input
          placeholder="Search repositories"
          aria-label="Search repositories"
          value={q}
          onChange={(e) => search(e.target.value)}
        />
      </label>
      <div className="box">
        {!rows.length ? (
          <div className="empty">
            <History size={32} />
            <h3>{jobs.length ? 'No matching repositories' : 'No analyses yet'}</h3>
            {!jobs.length && (
              <a href="#/" className="inline blue">
                Analyze your first repository <ArrowUpRight size={17} />
              </a>
            )}
          </div>
        ) : (
          rows.map((j) => (
            <div className="pastRow" key={j.id}>
              <a href={'#/report/' + j.id}>
                <Github size={26} />
                <div>
                  <strong>{j.name}</strong>
                  <small className="inline">
                    <Clock3 size={14} />
                    {runTime(j)}
                    {j.branch && (
                      <>
                        <GitBranch size={14} />
                        {j.branch} · {j.sha?.slice(0, 7)}
                      </>
                    )}
                  </small>
                </div>
              </a>
              <a className="inline" href={'#/report/' + j.id}>
                {j.state === 'done' ? (
                  <>
                    <strong>{j.score == null ? 'Unscored' : j.score + '/100'}</strong>
                    <small>{j.problems} flagged</small>
                  </>
                ) : (
                  j.state
                )}
                <ChevronRight size={17} />
              </a>
              {!active(j) && (
                <div className="inline">
                  <button
                    className="icon"
                    aria-label={'Retest ' + j.name}
                    title="Retest"
                    onClick={() => retry(j.url)}
                  >
                    <RotateCw />
                  </button>
                  <button
                    className="icon"
                    title="Delete"
                    aria-label={'Delete ' + j.name}
                    onClick={() => remove(j)}
                  >
                    <Trash2 />
                  </button>
                </div>
              )}
            </div>
          ))
        )}
      </div>
    </section>
  )
}

function App() {
  const [route, routeTo] = useState(location.hash || '#/')
  const [index, update] = useState<Index>({ jobs: [], runner: false, live: false, model: null })
  const [loaded, ready] = useState(false)
  const [data, show] = useState<Scan>()
  const [error, warn] = useState('')
  const [busy, lock] = useState(false)
  const [modal, open] = useState<'guide' | 'preferences' | Job | null>(null)
  const [dev, setDev] = useState(localStorage.getItem('view') === 'developer')
  const [tick, refresh] = useState(0)
  const history = route === '#/history',
    focus = route.startsWith('#/report/')
  const id = focus ? route.split('/')[2] : ''
  const current = data?.job.id === id ? data : undefined
  function mode(d: boolean) {
    localStorage.setItem('view', d ? 'developer' : 'simple')
    setDev(d)
  }
  useEffect(() => {
    const change = () => {
      routeTo(location.hash || '#/')
      window.scrollTo(0, 0)
      warn('')
    }
    window.addEventListener('hashchange', change)
    return () => window.removeEventListener('hashchange', change)
  }, [])
  useEffect(() => {
    let dead = false,
      timer: number
    async function load() {
      try {
        const result = await request<Index>('')
        if (dead) return
        update(result)
        ready(true)
        if (focus) {
          const scan = await request<Scan>('/' + encodeURIComponent(id))
          if (dead) return
          show(scan)
          if (!active(scan.job)) return
        }
        if (result.jobs.some(active)) timer = window.setTimeout(load, 700)
      } catch (e) {
        if (!dead) warn((e as Error).message)
      }
    }
    void load()
    return () => {
      dead = true
      clearTimeout(timer)
    }
  }, [route, tick])
  async function start(url: string) {
    if (busy) return
    lock(true)
    try {
      const job = await request<Job>('', 'POST', { url })
      location.hash = '#/report/' + job.id
      refresh((n) => n + 1)
    } finally {
      lock(false)
    }
  }
  const attempt = (fn: () => Promise<unknown>) => {
    warn('')
    fn()
      .then(() => refresh((n) => n + 1))
      .catch((e) => warn(e.message))
  }
  const retry = (url: string) => attempt(() => start(url))
  const close = () => open(null)
  return (
    <>
      <header>
        <div className="shell bar">
          <a className="brand" href="#/">
            <img width="36" height="36" src="/logo.svg" alt="" />
            AutoTest<span>AI</span>
          </a>
          <nav>
            <a href="#/" className={!history ? 'selected' : ''}>
              <LayoutDashboard />
              Dashboard
            </a>
            <a href="#/history" className={history ? 'selected' : ''}>
              <History />
              History
            </a>
          </nav>
          <div className="tools">
            <button onClick={() => open('guide')} aria-label="Guide">
              <BookOpen />
              <span>Guide</span>
            </button>
            <i />
            <button aria-label="Settings" title="Settings" onClick={() => open('preferences')}>
              <Settings2 />
            </button>
          </div>
        </div>
      </header>
      <main className="shell">
        <HostedBar />
        {!focus && !history && <Hero start={start} busy={busy} />}
        {focus && !current?.report && (
          <a className="inline back" href="#/">
            <ArrowLeft size={17} /> Dashboard
          </a>
        )}
        {error && (
          <div className="error" role="alert">
            {error}
            <button
              onClick={() => {
                warn('')
                refresh((n) => n + 1)
              }}
            >
              Retry
            </button>
          </div>
        )}
        {history ? (
          <Past jobs={index.jobs} remove={open} retry={retry} />
        ) : !focus ? (
          loaded && <Dashboard jobs={index.jobs} live={index.live} />
        ) : !current ? (
          !error && (
            <div className="loading">
              <LoaderCircle className="spin" />
            </div>
          )
        ) : current.report ? (
          <ReportView
            key={id}
            full
            scan={current}
            dev={dev}
            mode={mode}
            retest={() => retry(current.job.url)}
            model={index.model}
            guide={() => open('guide')}
          />
        ) : (
          <JobStatus
            job={current.job}
            retry={() => retry(current.job.url)}
            stop={() => attempt(() => request('/' + id + '/cancel', 'POST'))}
          />
        )}
        {loaded && (
          <footer>
            <span>AutoTest AI</span>
            <span className="inline">
              <HardDrive size={15} /> {hosted ? 'Private cloud' : 'Local workspace'}
            </span>
          </footer>
        )}
      </main>
      {modal === 'guide' && (
        <Modal title="How AutoTest works" close={close}>
          <h3>1. Paste a public GitHub link</h3>
          <p>
            Pasting a repository URL or its /tree/branch link starts a run. If you type the link, select Run
            tests. We download a ZIP of one commit, then remove the temporary files after the scan. Downloads
            can be up to {hosted ? '50 MiB, with a 150 MiB' : '1 GiB, with a 3 GiB'} extraction limit.
          </p>
          <h3>2. Check the evidence</h3>
          <p>
            We inspect JavaScript, TypeScript, HTML, Python and OpenAPI 3 JSON. Source checks cover up to
            4,000 selected files, 512 KiB per file and 32 MiB total.
          </p>
          <p>
            With live testing enabled, AutoTest tries to run supported frontends in a fresh Chrome session
            with restricted network access. Open Live tests for page checks, interactions, screenshots and
            unavailable services. Reaching a sign-in screen does not verify the features behind it. Docker is
            optional for supported project test suites.
          </p>
          <h3>3. Read your quality score</h3>
          <p>
            A passed check earns one point, a warning earns half, and a failure earns zero. The score is the
            percentage earned across completed checks. Skipped checks are excluded. Security is outside this
            report. Review critical workflows before launch.
          </p>
          <h3>4. Fix and retest</h3>
          <p>
            Choose Replay issue to step through recorded screenshots of a flagged interaction. Review the fix
            prompt, push your changes to the same branch and select Retest. Fix verification compares the
            latest two completed runs. A verified fix means that the matching check passed on a different
            commit. Older reports may have only a single screenshot.
          </p>
          <a href="https://github.com" target="_blank" rel="noreferrer" className="inline blue">
            Open GitHub <ExternalLink size={15} />
          </a>
        </Modal>
      )}
      {modal === 'preferences' && (
        <Modal title="Workspace settings" close={close}>
          <h3>Default report view</h3>
          {['Simple', 'Developer'].map((name, i) => (
            <button key={name} className="preference" onClick={() => mode(!!i)}>
              {name}
              {dev === !!i && <Check size={18} className="blue" />}
            </button>
          ))}
          <h3>Analysis services</h3>
          <p>
            Browser tests ·{' '}
            {index.live
              ? 'Automatic for supported web apps. See Live tests in each report for actual results.'
              : 'Off. New scans will not use the automatic browser runner.'}
          </p>
          <p>
            Project test suites ·{' '}
            {index.runner
              ? 'Docker requested. Each check confirms availability.'
              : 'Docker is off. This setting is separate from browser tests.'}
          </p>
          <p>Report assistant · {index.model || 'Local report lookup'}</p>
          <p>
            To configure Docker or a local Ollama model, see the project README. Scan history follows your
            workspace storage setting. Delete saved reports from History.
          </p>
        </Modal>
      )}
      {modal && typeof modal === 'object' && (
        <Modal title="Delete analysis?" close={close}>
          <p>
            This will permanently remove the saved record for {modal.name} from {when(modal.started)}.
          </p>
          <div className="inline">
            <button className="outline" onClick={close}>
              Keep it
            </button>
            <button
              className="primary danger"
              onClick={() => {
                close()
                attempt(() => request('/' + modal.id, 'DELETE'))
              }}
            >
              Delete
            </button>
          </div>
        </Modal>
      )}
    </>
  )
}
createRoot(document.getElementById('root')!).render(<App />)
