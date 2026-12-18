import { Worker } from 'node:worker_threads'

// A large or malformed source file must not block the server's event loop.
export async function analyze({ root, signal, onProgress = () => {} }) {
  signal?.throwIfAborted()
  const worker = new Worker(new URL('./analysis-worker.mjs', import.meta.url), {
    workerData: { root },
    execArgv: [],
    resourceLimits: { maxOldGenerationSizeMb: 384, maxYoungGenerationSizeMb: 32 },
  })
  let timer, cancel
  try {
    return await new Promise((resolve, reject) => {
      timer = setTimeout(
        () => reject(new Error('Source analysis exceeded two minutes. Try a smaller project.')),
        120_000,
      )
      cancel = () => reject(signal.reason)
      signal?.addEventListener('abort', cancel, { once: true })
      worker.on('message', (data) => {
        if (data.result) resolve(data.result)
        else {
          try {
            onProgress(data.percent, data.message)
          } catch (error) {
            reject(error)
          }
        }
      })
      worker.once('error', reject)
      worker.once('exit', () =>
        reject(new Error('The source analyzer stopped before completing this repository.')),
      )
    })
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', cancel)
    await worker.terminate()
  }
}
