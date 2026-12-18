import test from 'node:test'
import assert from 'node:assert/strict'
import { statfs, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import yazl from 'yazl'
import { importRepo } from '../server/import.mjs'
import { analyze } from '../server/analysis.mjs'

// Explicit smoke test only. Simulate GitHub with a real ZIP stream and real disk I/O.
const GiB = 1024 ** 3
for (const compress of [true, false]) {
  test(compress ? '1 GiB expanded project' : 'near-limit stored ZIP archive', async (t) => {
    const fs = await statfs(tmpdir())
    if (fs.bavail * fs.bsize < 4 * GiB) return t.skip('Need 4 GiB of free temporary space')
    const workDir = await mkdtemp(join(tmpdir(), 'autotest-size-'))
    t.after(() => rm(workDir, { recursive: true, force: true, maxRetries: 3 }))
    const bytes = compress ? GiB : GiB - 4096
    const script = Buffer.from('export const ok = true')
    const block = Buffer.alloc(1024 ** 2)
    async function* blocks() {
      for (let remaining = bytes - script.length; remaining > 0; remaining -= block.length)
        yield block.subarray(0, Math.min(remaining, block.length))
    }
    const archive = new yazl.ZipFile()
    archive.addBuffer(script, 'root/main.js')
    archive.addReadStream(Readable.from(blocks()), 'root/data.bin', { compress })
    archive.end()
    const responses = [
      Response.json({ private: false, default_branch: 'main' }),
      Response.json([{ sha: 'a'.repeat(40) }]),
      new Response(Readable.toWeb(archive.outputStream)),
    ]
    t.mock.method(globalThis, 'fetch', async () => responses.shift())
    const repo = await importRepo({ url: 'https://github.com/example/large', workDir })
    assert.equal(repo.bytes, bytes)
    assert.equal(repo.files, 2)
    const result = await analyze(repo)
    assert.equal(result.metrics.scannedFiles, 1)
    assert.equal(result.checks.find((c) => c.id === 'js-syntax').status, 'pass')
  })
}
