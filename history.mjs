import { Pool } from 'pg'
import { gzip, gunzip } from 'node:zlib'
import { promisify } from 'node:util'
import { historyId } from './hosted.mjs'
const encode = promisify(gzip),
  decode = promisify(gunzip)
const cap = 20 * 1024 ** 2
export function postgresOptions(value) {
  const u = new URL(value)
  if (
    !['postgres:', 'postgresql:'].includes(u.protocol) ||
    !u.password ||
    !u.username ||
    u.pathname.length < 2
  )
    throw Error('Invalid history connection.')
  // Never let a query parameter switch off server verification or load local certificate files.
  return {
    host: u.hostname,
    port: Number(u.port || 5432),
    user: decodeURIComponent(u.username),
    password: decodeURIComponent(u.password),
    database: decodeURIComponent(u.pathname.slice(1)),
    ssl: { rejectUnauthorized: true },
    max: 1,
    connectionTimeoutMillis: 12000,
    query_timeout: 18000,
    idleTimeoutMillis: 4000,
    allowExitOnIdle: true,
  }
}
export async function openHistory(settings, client) {
  if (!settings?.historyUrl) return null
  let pool = client,
    rev = 0,
    restored,
    dirty = false,
    timer,
    writing,
    snapshot,
    error = '',
    last = null,
    closing = false
  try {
    if (!pool) pool = new Pool(postgresOptions(settings.historyUrl))
    pool.on?.('error', () => {
      error = 'Database unavailable. Check history sync.'
    })
    await pool.query(
      'CREATE TABLE IF NOT EXISTS pilot_history_v1 (app text PRIMARY KEY, revision int NOT NULL, content bytea NOT NULL, saved_at timestamptz NOT NULL DEFAULT now())',
    )
    const row = (
      await pool.query('SELECT revision,content,saved_at FROM pilot_history_v1 WHERE app=$1', [historyId])
    ).rows[0]
    if (row) {
      restored = JSON.parse((await decode(row.content, { maxOutputLength: cap })).toString())
      if (restored.app !== historyId || !Array.isArray(restored.records)) throw Error()
      rev = row.revision
      last = row.saved_at
    }
  } catch {
    await pool?.end().catch(() => {})
    throw Error(
      'Cannot restore private history. Check PILOT_HISTORY_URL and database permissions. Startup stopped to protect the previous copy.',
    )
  }
  function schedule() {
    dirty = true
    if (!timer && !closing) {
      timer = setTimeout(() => {
        timer = null
        void flush()
      }, 750)
      timer.unref()
    }
  }
  async function flush() {
    if (writing) await writing
    if (!dirty || !snapshot || writing) return
    dirty = false
    writing = (async () => {
      try {
        const json = JSON.stringify({ app: historyId, ...snapshot() })
        if (Buffer.byteLength(json) > cap) throw Error('capacity')
        const bytes = await encode(json)
        const out = rev
          ? await pool.query(
              'UPDATE pilot_history_v1 SET revision=revision+1,content=$2,saved_at=now() WHERE app=$1 AND revision=$3 RETURNING revision,saved_at',
              [historyId, bytes, rev],
            )
          : await pool.query(
              'INSERT INTO pilot_history_v1(app,revision,content) VALUES ($1,1,$2) ON CONFLICT DO NOTHING RETURNING revision,saved_at',
              [historyId, bytes],
            )
        if (!out.rows.length) throw Error('conflict')
        rev = out.rows[0].revision
        last = out.rows[0].saved_at
        error = ''
      } catch (e) {
        dirty = true
        error =
          e.message === 'capacity'
            ? 'History exceeds 20 MiB. Export and remove older items.'
            : e.message === 'conflict'
              ? 'Another instance updated history. Export your work before restarting.'
              : 'History backup failed. Export your work and check the database.'
      }
    })()
    try {
      await writing
    } finally {
      writing = null
    }
  }
  function attach(db, auto = false) {
    const tables = auto ? ['scans'] : ['scans', 'prefs']
    // Only data rows are restored. SQL and column names always come from this installation.
    if (restored) {
      db.exec('BEGIN IMMEDIATE')
      try {
        for (const table of tables) {
          const cols = db
            .prepare('PRAGMA table_info(' + table + ')')
            .all()
            .map((c) => c.name)
          db.exec('DELETE FROM ' + table)
          const add = db.prepare(
            'INSERT INTO ' +
              table +
              ' (' +
              cols.join(',') +
              ') VALUES (' +
              cols.map(() => '?').join(',') +
              ')',
          )
          for (const row of table === 'scans' ? restored.records : restored.prefs || [])
            add.run(...cols.map((c) => row[c] ?? null))
        }
        db.exec('COMMIT')
      } catch (e) {
        db.exec('ROLLBACK')
        throw e
      }
      restored = undefined
    }
    const where = auto ? " WHERE state NOT IN ('queued','running')" : ''
    snapshot = () => {
      const total = db
        .prepare(
          'SELECT SUM(length(CAST(' + (auto ? 'report' : 'data') + ' AS BLOB))) AS bytes FROM scans' + where,
        )
        .get().bytes
      if (total > cap) throw Error('capacity')
      return {
        records: db.prepare('SELECT * FROM scans' + where).all(),
        prefs: auto ? [] : db.prepare('SELECT * FROM prefs').all(),
      }
    }
    db.function('pilot_history_change', () => {
      schedule()
      return 0
    })
    for (const table of tables)
      for (const op of ['INSERT', 'UPDATE', 'DELETE']) {
        const when = auto && op !== 'DELETE' ? " WHEN new.state NOT IN ('queued','running')" : ''
        db.exec(
          'CREATE TEMP TRIGGER sync_' +
            table +
            op +
            ' AFTER ' +
            op +
            ' ON ' +
            table +
            when +
            ' BEGIN SELECT pilot_history_change(); END',
        )
      }
  }
  return {
    attach,
    schedule,
    flush,
    journal(read) {
      snapshot = () => ({ records: read() })
      return restored?.records || []
    },
    status: () => ({ enabled: true, pending: dirty || !!writing, error, last }),
    async close() {
      closing = true
      clearTimeout(timer)
      await flush()
      await pool.end()
    },
  }
}
export async function historyRequest(req, res, archive) {
  if (req.url !== '/api/owner-history') return false
  if (req.method === 'POST') await archive?.flush()
  res.writeHead(200, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify(archive?.status() || { enabled: false }))
  return true
}
