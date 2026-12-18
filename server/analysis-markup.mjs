import { posix as path } from 'node:path'
import { parse } from 'parse5'

const relevant = new Set([
  'meta',
  'img',
  'a',
  'button',
  'input',
  'select',
  'textarea',
  'link',
  'script',
  'video',
  'audio',
  'source',
  'form',
  'base',
])

function localPath(value) {
  if (!value || /^(?:[a-z][\w+.-]*:|\/\/)/i.test(value) || /[{}$<>]/.test(value)) return null
  try {
    return decodeURIComponent(value.split(/[?#]/, 1)[0])
  } catch {
    return null
  }
}

function assetExists({ file, paths }, value) {
  const folder = path.dirname(file)
  if (!value.startsWith('/')) return paths.has(path.join(folder, value))
  // Root-relative URLs may be relative to a nested app or its public folder.
  for (let dir = folder; ; dir = path.dirname(dir)) {
    if (['', 'public', 'static', 'wwwroot'].some((base) => paths.has(path.join(dir, base, value))))
      return true
    if (dir === '.') return false
  }
}

// Parse5 and the JSX walker feed the same checks. null means the value is
// computed at runtime, so it must not be treated as an empty string.
export function markup(ctx, jsx = false) {
  const { file, record } = ctx
  const ids = new Set(),
    labels = new Set(),
    entries = []
  let base = false,
    viewport = false
  function element(tag, attrs, line, enclosed, emptyAction = false) {
    if (attrs.get('id')) ids.add(attrs.get('id'))
    if (tag === 'a' && attrs.get('name')) ids.add(attrs.get('name'))
    if (tag === 'label') labels.add(attrs.get('for') ?? attrs.get('htmlfor'))
    if (tag === 'base' && attrs.has('href')) base = true
    if (
      tag === 'meta' &&
      attrs.get('name')?.toLowerCase() === 'viewport' &&
      /width\s*=\s*device-width/i.test(attrs.get('content') || '')
    )
      viewport = true
    if (relevant.has(tag)) entries.push({ tag, attrs, line, enclosed, emptyAction })
  }

  function text(value, line) {
    if (!value.trim()) return
    const draft = /\b(?:lorem ipsum|your (?:text|headline) here|insert (?:text|title) here)\b/i.test(value)
    record('placeholder-copy', draft && { file, line, detail: 'Possible sample text.' })
  }

  function finish(documentLine) {
    if (documentLine)
      record(
        'viewport',
        !viewport && { file, line: documentLine, detail: 'Missing a device-width viewport setting.' },
      )
    for (const { tag, attrs, line, enclosed, emptyAction } of entries) {
      const note = (detail) => ({ file, line, detail })
      const get = (name) => attrs.get(name)?.trim()
      const has = (name) => attrs.get(name) === null || !!get(name)
      const hidden = get('aria-hidden') === 'true' || attrs.has('hidden')
      const href = get('href')
      if (['a', 'button', 'form'].includes(tag)) {
        const placeholder =
          tag === 'a' &&
          href !== undefined &&
          /^(?:#|javascript:\s*void\(0\);?)?$/i.test(href) &&
          !has('onclick') &&
          !attrs.has('download')
        record(
          'inactive-actions',
          emptyAction
            ? note('This action has an empty handler.')
            : placeholder && note('This link has a placeholder destination.'),
        )
      }
      if (!hidden && tag === 'img' && !['presentation', 'none'].includes(get('role'))) {
        record(
          'image-alt',
          !attrs.has('alt') &&
            !has('aria-label') &&
            !has('aria-labelledby') &&
            note('This image has no text alternative.'),
        )
      }
      if (
        !hidden &&
        ['input', 'select', 'textarea'].includes(tag) &&
        !['hidden', 'submit', 'button', 'image', 'reset'].includes(get('type')?.toLowerCase()) &&
        attrs.get('id') !== null &&
        attrs.get('type') !== null
      ) {
        const labeled =
          enclosed ||
          has('aria-label') ||
          has('aria-labelledby') ||
          has('title') ||
          (has('id') && labels.has(attrs.get('id')))
        record('field-labels', !labeled && note('No label found for this ' + tag + '.'))
      }
      if (base) continue
      if (!jsx && tag === 'a' && href) {
        const link = localPath(href)
        if (/^#[\w.-]+$/.test(href)) {
          record('local-links', !ids.has(href.slice(1)) && note('No section matches ' + href.slice(0, 120)))
        } else if (link && /\.html?$/i.test(link)) {
          record('local-links', !assetExists(ctx, link) && note('Page not found at ' + link.slice(0, 120)))
        }
      }
      const resource =
        tag === 'link' && /^(stylesheet|icon)$/i.test(get('rel'))
          ? href
          : ['img', 'script', 'audio', 'video', 'source'].includes(tag) && get('src')
      const asset = localPath(resource)
      if (asset && (!jsx || asset.startsWith('/'))) {
        record(
          'local-assets',
          !assetExists(ctx, asset) && note('Resource not found at ' + asset.slice(0, 120)),
        )
      }
    }
  }
  return { element, text, finish }
}

export function inspectHTML(ctx, source, inspectScript) {
  const page = markup(ctx)
  const stack = [[parse(source, { sourceCodeLocationInfo: true }), false, false]]
  let documentLine
  while (stack.length) {
    const [node, inLabel, skipText] = stack.pop()
    const { tagName: tag, sourceCodeLocation: loc } = node
    if (tag && loc) {
      if (tag === 'html' || tag === 'head') documentLine = loc.startLine
      const attributes = new Map(node.attrs.map((a) => [a.name, a.value]))
      page.element(tag, attributes, loc.startLine, inLabel)
      // Review embedded scripts on single-page sites. Ignore data blocks such as
      // JSON-LD and preserve line numbers relative to the original HTML file.
      if (
        tag === 'script' &&
        !attributes.has('src') &&
        /^(?:module|(?:text|application)\/(?:java|ecma)script)?$/i.test(attributes.get('type')?.trim() || '')
      ) {
        const script = node.childNodes?.[0]?.value
        if (script?.trim()) inspectScript(ctx, script, loc.startTag.endLine - 1)
      }
    }
    if (!skipText && node.nodeName === '#text') page.text(node.value, loc?.startLine)
    const children = node.childNodes || []
    for (let i = children.length - 1; i >= 0; i--) {
      stack.push([
        children[i],
        inLabel || tag === 'label',
        skipText || ['script', 'style', 'noscript'].includes(tag),
      ])
    }
  }
  page.finish(documentLine)
}
