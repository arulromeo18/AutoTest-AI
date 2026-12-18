import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  AppWindow,
  ArrowRight,
  ChevronRight,
  CircleCheck,
  CircleMinus,
  CircleX,
  Maximize2,
  Monitor,
  MousePointerClick,
  PlugZap,
  Smartphone,
  TriangleAlert,
  X,
} from 'lucide-react'
import { liveGroup, liveResults } from '../server/presentation.mjs'
import type { Check, Report } from './types'
import { ReplayPanel } from './replay'

const labels = { pass: 'Passed', warn: 'Warning', fail: 'Failed', skip: 'Skipped' }
const sections = [
  ['actions', 'Interactions', MousePointerClick],
  ['pages', 'Pages and screen sizes', AppWindow],
  ['environment', 'App setup and services', PlugZap],
  ['limits', 'Other limitations', CircleMinus],
] as const

function Outcome({ check }: { check: Check }) {
  const Icon = { pass: CircleCheck, fail: CircleX, warn: TriangleAlert, skip: CircleMinus }[check.status]
  return (
    <span className={'status liveOutcome ' + check.status}>
      <Icon size={14} />
      {labels[check.status]}
    </span>
  )
}

function Capture({ check, close }: { check: Check; close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const d = ref.current!
    d.showModal()
    return () => d.close()
  }, [])
  return (
    <dialog
      ref={ref}
      aria-label={check.title + ' screenshot'}
      className="capture"
      onCancel={close}
      onClick={(e) => {
        if (e.target === ref.current) close()
      }}
    >
      <div className="between">
        <h3>{check.title}</h3>
        <button className="icon" aria-label="Close screenshot" onClick={close}>
          <X size={19} />
        </button>
      </div>
      <img alt={check.title} src={check.screenshot} />
      <div className="inline">
        <Outcome check={check} />
        <p>{check.summary}</p>
      </div>
    </dialog>
  )
}

function Snapshot({ check, open }: { check: Check; open: () => void }) {
  const mobile = check.id === 'live-mobile'
  const Icon = mobile ? Smartphone : Monitor
  return (
    <button
      className={'snapshot' + (mobile ? ' phone' : '')}
      onClick={open}
      aria-label={'Enlarge ' + check.title + ' screenshot'}
    >
      <img src={check.screenshot} alt="" />
      <span>
        <Icon size={13} />
        {mobile ? 'Mobile' : check.id === 'live-desktop' ? 'Desktop' : 'Screenshot'} <Maximize2 size={12} />
      </span>
    </button>
  )
}

export function LiveTests({
  r,
  retest,
  dev,
  more,
  copy,
}: {
  r: Report
  retest: () => void
  dev: boolean
  more?: () => void
  copy: (c: Check) => ReactNode
}) {
  const [shot, preview] = useState<Check>()
  const live = liveResults(r.checks)
  const replays = <ReplayPanel r={r} copy={copy} retest={retest} />
  if (!live) return replays
  const checks: Check[] = live.results
  const complete: Check[] = live.completed
  const shots = ['live-desktop', 'live-mobile'].flatMap((id) =>
    checks.filter((c) => c.id === id && c.screenshot),
  )
  const blocked = checks.filter((c) => c.status !== 'pass' && liveGroup(c.id) === 'environment')
  const setupReason = blocked.find((c) => c.id !== 'live-backend') || blocked[0]
  const passed = complete.filter((c) => c.status === 'pass').length
  const actions = complete.filter((c) => liveGroup(c.id) === 'actions')
  const runtimeSummary = actions.length
    ? actions.length + ' interaction' + (actions.length === 1 ? '' : 's') + ' checked.'
    : 'No interactions were verified.'
  return (
    <section className="livePanel" aria-label="Live application testing">
      <div className="box liveCard">
        <div className="liveLead">
          <div className="liveLabel">
            <AppWindow size={17} /> Live application tests
          </div>
          <h3>{live.summary}</h3>
          {complete.length > 0 ? (
            <p>
              {passed} passed, {complete.length - passed} flagged. {runtimeSummary}
            </p>
          ) : (
            <p>
              {setupReason?.summary ||
                'Open the check details to see which parts of the application could be tested.'}
            </p>
          )}
          {complete.length > 0 &&
            blocked.map((c) => (
              <p key={c.id} className="serviceGap">
                {c.summary}
              </p>
            ))}
          {more && (
            <button className="blue" onClick={more}>
              View live tests <ArrowRight size={15} />
            </button>
          )}
        </div>
        {shots.length > 0 && (
          <div className="snapshots">
            {shots.map((c) => (
              <Snapshot key={c.id} check={c} open={() => preview(c)} />
            ))}
          </div>
        )}
      </div>
      {replays}
      {!more && (
        <div className="liveSections">
          {sections.map(([key, title, Icon]) => {
            const rows = checks.filter((c) => liveGroup(c.id) === key)
            if (!rows.length) return null
            return (
              <section key={key} className="box">
                <h3>
                  <Icon size={18} />
                  {title}
                  <small>{rows.length}</small>
                </h3>
                {rows.map((c) => (
                  <details key={c.id}>
                    <summary>
                      <div>
                        <b>{c.title}</b>
                        <p>{c.summary}</p>
                        {dev && <code>{c.id}</code>}
                      </div>
                      <Outcome check={c} />
                      <ChevronRight className="chev" size={16} />
                    </summary>
                    <div className="liveDetail">
                      {!!c.steps?.length && (
                        <>
                          <h4>Test steps</h4>
                          <ol>
                            {c.steps.map((step, i) => (
                              <li key={i}>{step}</li>
                            ))}
                          </ol>
                        </>
                      )}
                      {c.evidence?.map((e, i) => (
                        <div className="codeLine" key={i}>
                          <b>
                            {e.file}
                            {e.line ? ' · ' + e.line : ''}
                          </b>{' '}
                          {e.detail}
                        </div>
                      ))}
                      {c.impact && <p>{c.impact}</p>}
                      {c.fix && (
                        <p>
                          <b>Next step</b> · {c.fix}
                        </p>
                      )}
                      {c.status === 'skip' ? (
                        <p>This check is excluded from the score.</p>
                      ) : (
                        !c.steps?.length &&
                        !c.evidence?.length &&
                        !c.impact &&
                        !c.fix &&
                        !c.screenshot && <p>No additional evidence was recorded.</p>
                      )}
                      <div className="inline wrap">
                        {c.screenshot && (
                          <button className="outline" onClick={() => preview(c)}>
                            <Maximize2 /> View screenshot
                          </button>
                        )}
                        {(c.status === 'warn' || c.status === 'fail') && copy(c)}
                      </div>
                    </div>
                  </details>
                ))}
              </section>
            )
          })}
        </div>
      )}
      {shot && <Capture check={shot} close={() => preview(undefined)} />}
    </section>
  )
}
