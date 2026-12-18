import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { runLive } from '../server/live.mjs'
import { buildReport } from '../server/reports.mjs'
import { createHash } from 'node:crypto'

// Produce the optional, offline dashboard example from two real Chrome runs.
// Only the interaction and its visual evidence are packaged. No history entries.
const root = await mkdtemp(join(tmpdir(), 'autotest-replay-'))
async function record(previous) {
  const html = `<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1">
  <style>
  *{box-sizing:border-box}body{margin:0;background:#edf2f6;font:20px Arial;color:#132842}
  header{padding:24px 8%;background:white;font-size:25px;font-weight:bold}
  header span{font-weight:400;float:right;font-size:19px;color:#426178}
  main{max-width:890px;margin:50px auto;padding:15px}
  small{color:#027368;font-size:16px;font-weight:bold;letter-spacing:2px}
  h1{font-size:42px;margin:9px 0 24px}
  article{border-radius:20px;overflow:hidden;background:white;box-shadow:0 5px 20px #28385913}
  section{position:relative;padding:32px}
  h2{margin:0 0 8px;font-size:29px}
  button{position:absolute;top:40px;right:30px;color:white;background:#086e66;padding:15px 23px;border:0;border-radius:13px;font-size:20px;font-weight:bold}
  aside{padding:26px 32px;background:#fbfdfd;border-top:1px solid #d3e0e4}
  b{color:#086e66;margin-right:24px}svg{width:100%;display:block}
  @media(max-width:650px){button{position:static;margin-top:20px}header span{display:none}}
  </style>
  <header>↗ Wayfinder <span>My trips &nbsp; &nbsp; · &nbsp; &nbsp; Travel journal</span></header>
  <main><small>UPCOMING TRIPS</small><h1>Your next escape</h1><article>
  <svg viewBox="0 0 860 188" xmlns="http://www.w3.org/2000/svg">
  <rect width="860" height="188" fill="#b7e4e5"/><circle cx="594" cy="72" r="47" fill="#fff0c8"/>
  <path fill="#6ab4b4" d="M0 75L152 17 276 110 400 42 570 138 780 35 860 50V188H0Z"/>
  <path fill="#328488" d="M0 120L112 62 318 140 458 98 670 160 860 62V188H0Z"/>
  <path fill="#12555d" d="M0 105L270 166 446 154 550 178 860 104V188H0Z"/></svg>
  <section><h2>Blue Ridge Mountains</h2>3 nights &nbsp; · &nbsp; 2 travelers
  <button aria-expanded="false" aria-controls="trip" onclick="${previous ? '' : 'if(!trip.hidden)return;'}trip.hidden=!trip.hidden;this.setAttribute('aria-expanded',String(!trip.hidden))">Trip details</button></section>
  <aside id="trip" hidden><b>Day 1</b> Arrival and lakeside walk</aside></article></main>`
  await writeFile(join(root, 'index.html'), html)
  const checks = await runLive({
    root,
    signal: new AbortController().signal,
    retest: new Set(['live-control-panel']),
  })
  const report = buildReport({
    repo: { sha: createHash('sha1').update(html).digest('hex'), branch: 'main', fullName: 'demo/wayfinder' },
    analysis: { checks: [] },
    contracts: { checks: [] },
    runtime: { checks },
    previous,
  })
  const check = report.checks.find((c) => c.id === 'live-control-panel')
  assert.equal(check?.status, previous ? 'pass' : 'warn', JSON.stringify(checks.map((c) => c.summary)))
  assert.equal(check.replay.length, 2)
  return { check, report }
}
try {
  const first = await record()
  const next = await record(first.report)
  assert.equal(next.report.comparison.verification[0].state, 'verified')
  const sample = {
    check: first.check,
    pair: {
      before: first.check.screenshot,
      after: next.check.screenshot,
      previous: 'Original',
      current: 'After fix',
      summary: first.check.summary,
      reason: next.check.summary,
      state: 'verified',
    },
  }
  await writeFile(new URL('../server/replay-demo.json', import.meta.url), JSON.stringify(sample))
  console.log('Recorded the broken and fixed sample in Chrome.')
} finally {
  await rm(root, { recursive: true, force: true })
}
