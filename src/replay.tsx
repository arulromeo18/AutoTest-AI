import { useState, useEffect, useRef, type ReactNode } from 'react'
import { Play, Pause, RotateCw, X, Columns2, Clapperboard, BadgeCheck, MousePointerClick } from 'lucide-react'
import { request, type Check, type Frame, type Verification, type Report } from './types'
import './replay.css'

type Pair = Pick<Verification, 'summary' | 'reason' | 'state'> & {
  previous: string
  current: string
  before: string
  after: string
}
type Selection = { check: Check; pair?: Pair; compare?: boolean }
const verdict = {
  verified: 'Fix verified',
  open: 'Still flagged',
  unverified: 'Unverified',
  repeat: 'Passed on same commit',
}

function Viewer({
  selection,
  close,
  tools,
  demo = false,
}: {
  selection: Selection
  close: () => void
  tools?: ReactNode
  demo?: boolean
}) {
  const { check: c, pair } = selection
  const ref = useRef<HTMLDialogElement>(null)
  const [compare, showPair] = useState(!!selection.compare)
  const [index, seek] = useState(0)
  const [playing, play] = useState(!compare && !window.matchMedia('(prefers-reduced-motion: reduce)').matches)
  const frames: Frame[] =
    c.replay && c.screenshot ? [...c.replay, { image: c.screenshot, caption: 'Observed result' }] : []
  const last = frames.length - 1
  const frame = frames[index]
  useEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])
  useEffect(() => {
    if (!playing || compare) return
    if (index >= last) {
      play(false)
      return
    }
    const timer = setTimeout(() => seek(index + 1), 1900)
    return () => clearTimeout(timer)
  }, [playing, index, last, compare])
  const move = (i: number) => {
    play(false)
    seek(i)
  }
  return (
    <dialog
      className="replayViewer"
      ref={ref}
      aria-label={compare ? 'Fix verification' : 'Visual bug replay'}
      onCancel={close}
      onClick={(e) => {
        if (e.target === ref.current) close()
      }}
      onKeyDown={(e) => {
        if (compare) return
        if (e.key === 'ArrowLeft') move(Math.max(0, index - 1))
        if (e.key === 'ArrowRight') move(Math.min(index + 1, last))
      }}
    >
      <div className="replayHead between">
        <div>
          <div className="inline blue">
            <Clapperboard size={16} />
            {demo ? 'Recorded demo · ' : ''}
            {compare ? 'Fix verification' : c.status === 'pass' ? 'Retest replay' : 'Visual bug replay'}
          </div>
          <h3>{c.title}</h3>
        </div>
        <button className="icon" aria-label="Close replay" onClick={close}>
          <X size={19} />
        </button>
      </div>
      {compare && pair ? (
        <div className="proofPair">
          {[
            [pair.previous, pair.before, pair.summary],
            [pair.current, pair.after, pair.reason],
          ].map(([label, image, description], i) => (
            <div key={i}>
              <div className="between">
                <b>{label}</b>
                <span className={'verdict ' + (i ? pair.state : 'open')}>
                  {i ? verdict[pair.state] : 'Flagged'}
                </span>
              </div>
              <img src={image} alt={i ? 'Current result' : 'Previous result'} />
              <p>{description}</p>
            </div>
          ))}
        </div>
      ) : (
        frame && (
          <>
            <div className="playStage">
              <div className="playImage">
                <img src={frame.image} alt={frame.caption} />
                {frame.point && (
                  <i
                    aria-hidden="true"
                    className="clickPoint"
                    key={index}
                    style={{ left: frame.point.x + '%', top: frame.point.y + '%' }}
                  >
                    <MousePointerClick size={20} />
                  </i>
                )}
              </div>
            </div>
            <div className="playBar">
              <button
                className="playBtn"
                aria-label={index === last ? 'Replay from start' : playing ? 'Pause replay' : 'Play replay'}
                onClick={() => {
                  if (index === last) {
                    seek(0)
                    play(true)
                  } else play(!playing)
                }}
              >
                {index === last ? <RotateCw size={17} /> : playing ? <Pause size={16} /> : <Play size={16} />}
              </button>
              <div>
                <div className="between">
                  <b aria-live="polite">{frame.caption}</b>
                  <small>
                    {index + 1} / {last + 1}
                  </small>
                </div>
                <div className="frameTrack">
                  {frames.map((f, i) => (
                    <button
                      key={i}
                      aria-label={'Frame ' + (i + 1) + ' · ' + f.caption}
                      title={f.caption}
                      aria-current={i === index ? 'step' : undefined}
                      className={i <= index ? 'played' : ''}
                      onClick={() => move(i)}
                    />
                  ))}
                </div>
              </div>
            </div>
          </>
        )
      )}
      <div className="replayFoot">
        {c.expected && (
          <p>
            <b>Expected</b> {c.expected}
          </p>
        )}
        {!compare && (
          <>
            <p>
              <b>Observed</b> {c.summary}
            </p>
            {c.fix && (
              <p>
                <b>Suggested fix</b> {c.fix}
              </p>
            )}
          </>
        )}
        <div className="inline wrap">
          {pair && frames.length > 0 && (
            <button
              className="primary"
              onClick={() => {
                showPair(!compare)
                seek(0)
                play(false)
              }}
            >
              {compare ? (
                <>
                  <Play size={16} /> View replay
                </>
              ) : (
                <>
                  <Columns2 size={16} /> Compare results
                </>
              )}
            </button>
          )}
          {tools}
        </div>
      </div>
    </dialog>
  )
}

export function ReplayDemo() {
  const [sample, set] = useState<Selection>()
  const [error, warn] = useState(false)
  const [loading, lock] = useState(false)
  async function open() {
    warn(false)
    lock(true)
    try {
      set(await request<Selection>('/demo/replay'))
    } catch {
      warn(true)
    } finally {
      lock(false)
    }
  }
  return (
    <>
      <button className="blue" disabled={loading} onClick={open}>
        <Clapperboard size={16} />
        {error ? 'Retry replay demo' : 'Watch replay demo'}
      </button>
      {sample && <Viewer selection={sample} demo close={() => set(undefined)} />}
    </>
  )
}

export function ReplayPanel({
  r,
  copy,
  retest,
}: {
  r: Report
  copy: (c: Check) => ReactNode
  retest: () => void
}) {
  const [selection, open] = useState<Selection>()
  const recorded = r.checks.filter((c) => c.replay?.length && c.screenshot)
  const previous = r.comparison?.verification || []
  if (!recorded.length && !previous.length) return null
  const rows = previous.map((v) => {
    const check = r.checks.find((c) => c.id === v.id)
    const pair: Pair | undefined =
      v.image && check?.screenshot
        ? {
            ...v,
            before: v.image,
            after: check.screenshot,
            previous: 'Previous · ' + r.comparison!.sha.slice(0, 7),
            current: 'Retest · ' + r.sha.slice(0, 7),
          }
        : undefined
    return { check, pair, v }
  })
  const fresh = recorded.filter((c) => !rows.some((row) => row.check === c && row.v.state !== 'unverified'))
  const replay = (c: Check, pair?: Pair) => (
    <button className="outline" onClick={() => open({ check: c, pair })}>
      <Play />
      {c.status === 'pass' ? 'Watch retest' : 'Replay issue'}
    </button>
  )
  const selected = selection?.check
  return (
    <div className="box proofBox">
      {fresh.length > 0 && (
        <>
          <h3 className="inline">
            <Clapperboard size={19} /> Visual bug replay
          </h3>
          <p className="proofHint">
            Review the recorded steps. After pushing a fix to this branch, select Retest to verify it.
          </p>
          {fresh.map((c) => (
            <div key={c.id} className="proofRow">
              <div>
                <b>{c.title}</b>
                <p>{c.summary}</p>
              </div>
              {replay(c)}
            </div>
          ))}
        </>
      )}
      {rows.length > 0 && (
        <>
          <h3 className="inline">
            <BadgeCheck size={19} /> Fix verification <small>vs. {r.comparison!.sha.slice(0, 7)}</small>
          </h3>
          <p className="proofHint">A verified fix means the same check passed on a different commit.</p>
          {rows.map(({ v, check, pair }) => (
            <div key={v.id} className="proofRow">
              <div>
                <div className="inline wrap">
                  <b>{v.title}</b>
                  <span className={'verdict ' + v.state}>{verdict[v.state]}</span>
                </div>
                <p>{v.reason}</p>
                {!pair && <small>Previous result · {v.summary}</small>}
              </div>
              <div className="inline wrap">
                {check?.replay?.length && v.state !== 'unverified' ? replay(check, pair) : null}
                {check && pair && (
                  <button className="outline" onClick={() => open({ check, pair, compare: true })}>
                    <Columns2 /> Compare results
                  </button>
                )}
              </div>
            </div>
          ))}
        </>
      )}
      {selection && selected && (
        <Viewer
          selection={selection}
          close={() => open(undefined)}
          tools={
            selected.status !== 'pass' && (
              <>
                {copy(selected)}
                <button
                  className="outline"
                  onClick={() => {
                    open(undefined)
                    retest()
                  }}
                >
                  <RotateCw /> Retest repository
                </button>
              </>
            )
          }
        />
      )}
    </div>
  )
}
