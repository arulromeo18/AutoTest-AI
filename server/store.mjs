import { DatabaseSync } from 'node:sqlite'
import { liveResults } from './presentation.mjs'

const browserCount = (report) => liveResults(report.checks)?.completed.length ?? null

export function createStore(path, archive) {
  const db = new DatabaseSync(path)
  db.exec(`PRAGMA busy_timeout=5000;
  CREATE TABLE IF NOT EXISTS scans (
    id TEXT PRIMARY KEY, started INTEGER NOT NULL, finished INTEGER, state TEXT NOT NULL,
    name TEXT NOT NULL, url TEXT NOT NULL, stage TEXT NOT NULL, progress INTEGER NOT NULL,
    branch TEXT, sha TEXT, score INTEGER, problems INTEGER, browserChecks INTEGER, report TEXT
  );
  CREATE INDEX IF NOT EXISTS recent ON scans(started DESC);
  UPDATE scans SET state='failed', stage='Analysis interrupted. Please try again.' WHERE state IN ('queued','running');`)
  // Keep history lightweight even when a report includes several screenshots.
  if (
    !db
      .prepare('PRAGMA table_info(scans)')
      .all()
      .some((row) => row.name === 'browserChecks')
  ) {
    db.exec('ALTER TABLE scans ADD COLUMN browserChecks INTEGER')
    const update = db.prepare('UPDATE scans SET browserChecks=? WHERE id=?')
    const old = db.prepare("SELECT id FROM scans WHERE state='done' AND report IS NOT NULL").all()
    const getChecks = db.prepare(
      "SELECT json_extract(report,'$.checks') AS checks FROM scans WHERE id=? AND json_valid(report)",
    )
    for (const row of old) {
      const checks = JSON.parse(getChecks.get(row.id)?.checks || 'null')
      if (!Array.isArray(checks)) continue
      const n = browserCount({ checks })
      if (n != null) update.run(n, row.id)
    }
  }
  archive?.attach(db, true)
  const fields =
    'id, started, finished, state, name, url, stage, progress, branch, sha, score, problems, browserChecks'
  const read = db.prepare(`SELECT ${fields} FROM scans WHERE id=?`)
  const getReport = db.prepare('SELECT report FROM scans WHERE id=?')
  const progress = db.prepare('UPDATE scans SET state=?, stage=?, progress=? WHERE id=?')
  return {
    close: () => db.close(),
    add: ({ id, name, url }) =>
      db
        .prepare(
          "INSERT INTO scans(id, started, state, name, url, stage, progress) VALUES (?,?,'queued',?,?,'Waiting for an available worker',0)",
        )
        .run(id, Date.now(), name, url),
    read: (id) => read.get(id),
    report: (id) => JSON.parse(getReport.get(id)?.report || 'null'),
    list: () => db.prepare(`SELECT ${fields} FROM scans ORDER BY started DESC, rowid DESC`).all(),
    progress: (id, stage, pct) => progress.run('running', stage, pct, id),
    previous: (name, branch) =>
      JSON.parse(
        db
          .prepare(
            "SELECT report FROM scans WHERE name=? COLLATE NOCASE AND branch=? AND state='done' ORDER BY started DESC, rowid DESC LIMIT 1",
          )
          .get(name, branch)?.report || 'null',
      ),
    finish: (id, report) =>
      db
        .prepare(
          `UPDATE scans SET finished=?, state='done', stage='Report ready',
       progress=100, branch=?, sha=?, score=?, problems=?, browserChecks=?, report=? WHERE id=?`,
        )
        .run(
          Date.now(),
          report.branch,
          report.sha,
          report.score,
          report.counts.fail + report.counts.warn,
          browserCount(report),
          JSON.stringify(report),
          id,
        ),
    stop: (id, state, reason) =>
      db.prepare('UPDATE scans SET finished=?,state=?,stage=? WHERE id=?').run(Date.now(), state, reason, id),
    remove: (id) => db.prepare('DELETE FROM scans WHERE id=?').run(id),
  }
}
