import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { importRepo, parseRepo } from './import.mjs'
import { analyze } from './analysis.mjs'
import { inspectContracts } from './contracts.mjs'
import { runTests } from './runtime.mjs'
import { checkLayout } from './layout.mjs'
import { runLive } from './live.mjs'
import { buildReport, enrich } from './reports.mjs'

export function createQueue(db, importer = importRepo, hosted = false) {
  const jobs = new Map()
  let running = false
  async function drain() {
    if (running) return
    running = true
    while (jobs.size) {
      const [id, controller] = jobs.entries().next().value
      const { signal } = controller
      const progress = (base, weight) => (n, message) => {
        if (!signal.aborted) db.progress(id, message, Math.round(base + (weight * n) / 100))
      }
      let workDir,
        importing = false
      try {
        signal.throwIfAborted()
        workDir = await mkdtemp(join(tmpdir(), 'autotest-'))
        importing = true
        const repo = await importer({ url: db.read(id).url, workDir, signal, onProgress: progress(1, 43) })
        importing = false
        const opts = { root: repo.root, signal }
        const analysis = await analyze({ ...opts, onProgress: progress(45, 12) })
        progress(58, 0)(0, 'Reviewing API definitions')
        const contracts = await inspectContracts(opts)
        const previous = db.previous(repo.fullName, repo.branch)
        const retest = new Set(
          previous?.checks.filter((c) => ['fail', 'warn'].includes(c.status)).map((c) => c.id),
        )
        const live = hosted
          ? []
          : await runLive({ ...opts, pages: analysis.pages, retest, onProgress: progress(59, 32) })
        const visited = live.some((c) => c.id === 'live-desktop' && c.status !== 'skip')
        const layouts = hosted || visited ? [] : await checkLayout(opts)
        const runtime = hosted
          ? {
              checks: [
                {
                  id: 'hosted-review',
                  title: 'Live browser and container runs',
                  status: 'skip',
                  category: 'testing',
                  summary: 'Hosted mode reviews source only. Run locally for Chrome and Docker.',
                },
              ],
            }
          : await runTests({
              ...opts,
              live: live.length > 0,
              visited,
              onProgress: progress(92, 3),
            })
        runtime.checks.push(...live, ...layouts)
        progress(96, 0)(
          0,
          process.env.OLLAMA_MODEL ? 'Asking the local AI for a summary' : 'Preparing your report',
        )
        const report = buildReport({ repo, analysis, runtime, contracts, previous })
        if (!hosted)
          await enrich(report, signal).catch(() =>
            console.warn('Local model unavailable or invalid response. Using the evidence-based summary.'),
          )
        signal.throwIfAborted()
        db.finish(id, report)
      } catch (err) {
        if (signal.aborted) db.stop(id, 'cancelled', 'Cancelled')
        else {
          console.error('Scan failed', id, err.message)
          db.stop(
            id,
            'failed',
            importing
              ? err.message
              : 'The analysis could not finish. Check available memory and disk space or try a smaller project.',
          )
        }
      } finally {
        if (workDir)
          await rm(workDir, { recursive: true, force: true, maxRetries: 4 }).catch(() =>
            console.error('Cleanup needed:', workDir),
          )
        jobs.delete(id)
      }
    }
    running = false
  }
  return {
    submit(raw) {
      if (jobs.size >= (hosted ? 1 : 6)) throw new Error('The queue is full. Wait for a scan to finish.')
      const { fullName: name } = parseRepo(raw)
      const url = raw.trim().split(/[?#]/)[0]
      const id = randomUUID()
      db.add({ id, name, url })
      jobs.set(id, new AbortController())
      void drain()
      return db.read(id)
    },
    cancel(id) {
      const controller = jobs.get(id)
      if (!controller || !['running', 'queued'].includes(db.read(id)?.state)) return false
      controller.abort()
      db.stop(id, 'cancelled', 'Cancelled')
      if (jobs.keys().next().value !== id) jobs.delete(id)
      return true
    },
  }
}
