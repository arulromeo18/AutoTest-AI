import { createWriteStream } from 'node:fs'
import { mkdir, mkdtemp, rm, unlink } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { crc32 } from 'node:zlib'
import yauzl from 'yauzl'

const hostedImport = process.env.PILOT_HOSTED === '1'
const archiveLimit = hostedImport ? 50 * 1024 ** 2 : 1024 ** 3
const MAX_ENTRIES = hostedImport ? 25_000 : 150_000
const MAX_EXPANDED = 3 * archiveLimit
const INVALID_URL = 'Paste a public GitHub repository URL like https://github.com/owner/project.'
const UNSAFE_ZIP = 'This repository contains an unsupported file path or a damaged archive.'

class ImportError extends Error {}

function parseInput(input) {
  if (typeof input !== 'string' || input.length > 2048) throw new ImportError(INVALID_URL)
  // Match the original text before URL parsers can normalize away dot segments.
  const match =
    /^(?:https:\/\/)?(?:www\.)?github\.com\/([a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?)\/([\w.-]{1,104})(?:\/tree\/([^?#]+?))?\/?(?:[?#][^\s]*)?$/i.exec(
      input.trim(),
    )
  if (!match) throw new ImportError(INVALID_URL)
  const owner = match[1]
  const repo = match[2].replace(/\.git$/i, '')
  if (!repo || repo.length > 100 || /^\.+$/.test(repo)) throw new ImportError(INVALID_URL)
  let branch
  if (match[3]) {
    try {
      branch = decodeURIComponent(match[3])
    } catch {
      throw new ImportError(INVALID_URL)
    }
    if (/[\s\x00-\x1f\x7f~^:?*\[\\]|\.\.|@\{|(^|\/)\.|\/$|\/\/|\.$/.test(branch)) {
      throw new ImportError('Check the GitHub branch URL or use the main repository link.')
    }
  }
  const fullName = owner + '/' + repo
  return { repository: { owner, repo, fullName, url: 'https://github.com/' + fullName }, branch }
}

export function parseRepo(input) {
  return parseInput(input).repository
}

async function request(url, signal) {
  signal.throwIfAborted()
  const response = await fetch(url, {
    signal,
    redirect: 'manual',
    headers: { 'User-Agent': 'AutoTest-AI' },
  })
  if (response.ok) return response
  await response.body?.cancel()
  if (response.status === 404)
    throw new ImportError(
      'GitHub could not find this public repository or branch. Check the link and its visibility.',
    )
  if (response.status === 409) throw new ImportError('This repository has no commits to analyze yet.')
  if (response.status === 403 || response.status === 429) {
    throw new ImportError('GitHub limited access. Check that the repository is public and try again later.')
  }
  if (response.status >= 300 && response.status < 400) {
    throw new ImportError('GitHub redirected this request. Paste the current repository URL.')
  }
  throw new ImportError(
    'GitHub could not provide this project (HTTP ' + response.status + '). Please try again later.',
  )
}

async function metadata(path, signal) {
  const response = await request(
    'https://api.github.com/repos/' + path,
    AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
  )
  return response.json()
}

async function download(url, file, signal, progress) {
  const response = await request(url, signal)
  const size = Number(response.headers.get('content-length'))
  const tooLarge = hostedImport
    ? 'This archive exceeds 50 MiB. Use the desktop app for larger projects.'
    : 'The GitHub ZIP download exceeds the 1 GiB limit.'
  if (size > archiveLimit) {
    await response.body?.cancel()
    throw new ImportError(tooLarge)
  }
  let bytes = 0
  let lastUpdate = Date.now()
  await pipeline(
    response.body,
    async function* (chunks) {
      for await (const chunk of chunks) {
        bytes += chunk.length
        if (bytes > archiveLimit) throw new ImportError(tooLarge)
        if (Date.now() - lastUpdate > 500) {
          const percent = Math.min(54, 10 + Math.floor((45 * bytes) / (size || archiveLimit)))
          progress(percent, 'Downloaded ' + (bytes / 1024 ** 2).toFixed(1) + ' MiB from GitHub')
          lastUpdate = Date.now()
        }
        yield chunk
      }
    },
    createWriteStream(file, { flags: 'wx', mode: 0o600 }),
    { signal },
  )
}

// GitHub wraps every file in a single directory. Reject ambiguous names on
// both Windows and Unix, including devices and NTFS alternate data streams.
function unsafePart(part) {
  return (
    !part ||
    part.length > 255 ||
    /[<>:"\\|?*\x00-\x1f]|[. ]$/.test(part) ||
    /^(con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[0-9¹²³]) *(?:\.|$)/i.test(part)
  )
}

async function unpack(archive, root, signal, progress) {
  const zip = await yauzl.openPromise(archive, { strictFileNames: true, autoClose: false })
  let wrapper,
    bytes = 0,
    files = 0,
    skippedLinks = 0,
    lastUpdate = Date.now()
  try {
    if (zip.entryCount > MAX_ENTRIES)
      throw new ImportError(
        'The project exceeds the limit of ' + MAX_ENTRIES.toLocaleString('en-US') + ' archive entries.',
      )
    // The private staging directory encloses this entire tree. Only the
    // source subtree is mounted read-only for the unprivileged test runner.
    await mkdir(root, { mode: 0o755 })
    for await (const entry of zip.eachEntry()) {
      signal.throwIfAborted()
      const parts = entry.fileName.split('/')
      const directory = parts.at(-1) === ''
      if (directory) parts.pop()
      if (!parts.length || parts.length > 128 || parts.some(unsafePart)) throw new ImportError(UNSAFE_ZIP)
      const prefix = parts.shift()
      wrapper ??= prefix
      if (prefix !== wrapper || (!parts.length && !directory)) throw new ImportError(UNSAFE_ZIP)

      const kind = (entry.externalFileAttributes >>> 16) & 0o170000
      if (kind === 0o120000) {
        skippedLinks++
        continue
      }
      if (kind && kind !== 0o100000 && kind !== 0o040000) throw new ImportError(UNSAFE_ZIP)
      const target = join(root, ...parts)
      if (directory) {
        await mkdir(target, { recursive: true, mode: 0o755 })
        continue
      }

      if (entry.uncompressedSize > MAX_EXPANDED - bytes) {
        throw new ImportError(
          'The extracted project would exceed the ' + (hostedImport ? '150 MiB' : '3 GiB') + ' disk limit.',
        )
      }
      await mkdir(dirname(target), { recursive: true, mode: 0o755 })
      const source = await zip.openReadStreamPromise(entry)
      let checksum = 0
      await pipeline(
        source,
        async function* (chunks) {
          for await (const chunk of chunks) {
            bytes += chunk.length
            if (bytes > MAX_EXPANDED)
              throw new ImportError(
                'The extracted project exceeds the ' + (hostedImport ? '150 MiB' : '3 GiB') + ' disk limit.',
              )
            checksum = crc32(chunk, checksum)
            yield chunk
          }
        },
        createWriteStream(target, { flags: 'wx', mode: 0o644 }),
        { signal },
      )
      if (checksum !== entry.crc32) throw new ImportError(UNSAFE_ZIP)
      files++
      if (Date.now() - lastUpdate > 500) {
        progress(55 + Math.floor((44 * zip.entriesRead) / zip.entryCount), 'Unpacked ' + files + ' files')
        lastUpdate = Date.now()
      }
    }
  } finally {
    zip.close()
  }
  if (!files) throw new ImportError('This repository contains no regular files to analyze.')
  return { bytes, files, skippedLinks }
}

export async function importRepo({ url, workDir, signal: cancellation, onProgress = () => {} }) {
  const { repository, branch: requestedBranch } = parseInput(url)
  const timeout = AbortSignal.timeout(30 * 60_000)
  const signal = cancellation ? AbortSignal.any([cancellation, timeout]) : timeout
  const { fullName } = repository
  let staging
  try {
    onProgress(0, 'Checking access to ' + fullName)
    const info = await metadata(fullName, signal)
    if (info.private !== false) throw new ImportError('Only public GitHub repositories can be analyzed.')
    const branch = requestedBranch || info.default_branch
    if (!branch) throw new ImportError('GitHub did not provide a default branch for this project.')
    onProgress(5, 'Finding the latest commit')
    const commits = await metadata(fullName + '/commits?per_page=1&sha=' + encodeURIComponent(branch), signal)
    const sha = commits[0]?.sha
    if (!/^[0-9a-f]{40}$/i.test(sha)) throw new ImportError('GitHub did not return a commit for this branch.')

    // Pin the actual download to the same commit shown in the report.
    staging = await mkdtemp(join(workDir, 'github-'))
    const archive = join(staging, 'download.zip')
    const root = join(staging, 'source')
    onProgress(10, 'Downloading commit ' + sha.slice(0, 7))
    await download('https://codeload.github.com/' + fullName + '/zip/' + sha, archive, signal, onProgress)
    onProgress(55, 'Checking and unpacking the source files')
    const stats = await unpack(archive, root, signal, onProgress)
    signal.throwIfAborted()
    await unlink(archive)
    onProgress(
      100,
      'Imported ' +
        stats.files +
        ' files' +
        (stats.skippedLinks ? ', skipped ' + stats.skippedLinks + ' symbolic links' : ''),
    )
    return { root, fullName, url: repository.url, branch, sha, ...stats }
  } catch (error) {
    // Only this call's private staging directory is removed. The caller
    // owns workDir and is responsible for disposing of successful imports.
    if (staging) await rm(staging, { recursive: true, force: true, maxRetries: 3 }).catch(() => {})
    cancellation?.throwIfAborted()
    if (error instanceof ImportError) throw error
    if (timeout.aborted || error.name === 'TimeoutError')
      throw new ImportError('Import timed out. Try again on a faster connection.')
    if (error.code === 'ENOSPC')
      throw new ImportError('There is not enough disk space to import this repository.')
    if (error instanceof TypeError || error instanceof SyntaxError) {
      throw new ImportError('Could not reach GitHub. Check your internet connection and try again.')
    }
    throw new ImportError(UNSAFE_ZIP)
  }
}
