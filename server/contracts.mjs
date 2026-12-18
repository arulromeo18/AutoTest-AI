import { opendir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'

// Kept self-contained so the downloaded suite can repeat these same checks
// against edited local files, without embedding the repository's sample data.
function checkDocument(doc) {
  const errors = []
  const names = new Set()
  const methods = new Set(['get', 'put', 'post', 'patch', 'delete', 'head', 'options', 'trace'])
  let routes = 0,
    samples = 0,
    incomplete = false,
    budget = 30_000
  const issue = (text) => {
    if (errors.length < 20) errors.push(text.slice(0, 240))
  }
  const object = (x) => x !== null && typeof x === 'object' && !Array.isArray(x)

  function resolve(value) {
    if (!object(value) || !Object.hasOwn(value, '$ref')) return value
    const ref = value.$ref
    if (typeof ref !== 'string' || !ref.startsWith('#/') || ref.length > 1024) {
      incomplete = true // Never fetch external references.
      return
    }
    let target = doc
    for (const part of ref.slice(2).split('/')) {
      const key = part.replaceAll('~1', '/').replaceAll('~0', '~')
      if (!target || !Object.hasOwn(target, key)) {
        issue('A reference points to a missing definition in ' + ref)
        return
      }
      target = target[key]
    }
    if (target?.$ref) {
      incomplete = true
      return
    }
    return target
  }

  function compare(rawSchema, value, label, depth = 0) {
    if (--budget < 0 || depth > 10) {
      incomplete = true
      return
    }
    const schema = resolve(rawSchema)
    if (!object(schema)) {
      incomplete = true
      return
    }
    if (schema.oneOf || schema.anyOf || schema.allOf) incomplete = true
    if (schema.nullable && value === null) return
    const types = [].concat(schema.type ?? [])
    const actual = Array.isArray(value) ? 'array' : value === null ? 'null' : typeof value
    if (types.length && !types.includes(actual) && !(types.includes('integer') && Number.isInteger(value))) {
      issue(label + ' has the wrong value type.')
      return
    }
    if (object(value)) {
      for (const name of Array.isArray(schema.required) ? schema.required : []) {
        if (--budget < 0) {
          incomplete = true
          break
        }
        if (typeof name === 'string' && !Object.hasOwn(value, name))
          issue(label + ' is missing the required field ' + name)
      }
      if (object(schema.properties)) {
        for (const [name, child] of Object.entries(value)) {
          if (--budget < 0) {
            incomplete = true
            break
          }
          if (Object.hasOwn(schema.properties, name))
            compare(schema.properties[name], child, label + '.' + name, depth + 1)
        }
      }
    } else if (Array.isArray(value) && schema.items) {
      for (const child of value) {
        compare(schema.items, child, label + ' item', depth + 1)
        if (budget < 0) break
      }
    }
  }

  function examples(raw, label) {
    const media = resolve(raw)?.content?.['application/json']
    if (!object(media) || !media.schema) return
    const schema = resolve(media.schema)
    if (!schema) return
    const check = (value) => {
      samples++
      compare(schema, value, label)
    }
    if (Object.hasOwn(media, 'example')) check(media.example)
    if (Object.hasOwn(schema, 'example')) check(schema.example)
    if (object(media.examples)) {
      for (const example of Object.values(media.examples)) {
        if (--budget < 0) {
          incomplete = true
          break
        }
        const item = resolve(example)
        if (item && Object.hasOwn(item, 'value')) check(item.value)
        else incomplete = true
      }
    }
  }

  if (!object(doc?.paths)) issue('The API description has no list of paths to check.')
  else
    for (const [path, raw] of Object.entries(doc.paths)) {
      if (--budget < 0) {
        incomplete = true
        break
      }
      if (!path.startsWith('/')) continue
      const item = resolve(raw)
      if (!object(item)) continue
      for (const [method, operation] of Object.entries(item)) {
        if (--budget < 0) {
          incomplete = true
          break
        }
        if (!methods.has(method)) continue
        routes++
        const label = method.toUpperCase() + ' ' + path.slice(0, 120)
        if (typeof operation?.operationId === 'string') {
          if (names.has(operation.operationId)) issue(label + ' reuses another action’s name.')
          names.add(operation.operationId)
        }
        examples(operation?.requestBody, label + ' request example')
        const codes = object(operation?.responses)
          ? Object.keys(operation.responses).filter((code) => /^(default|[1-5](?:\d\d|XX))$/.test(code))
          : []
        if (!codes.length) issue(label + ' has no documented response status.')
        for (const code of codes) {
          if (--budget < 0) {
            incomplete = true
            break
          }
          const response = resolve(operation.responses[code])
          if (response !== undefined && typeof response?.description !== 'string')
            issue(label + ' has no description for status ' + code)
          examples(response, label + ' ' + code + ' example')
        }
      }
    }
  return { errors, routes, samples, incomplete }
}

function suite(files) {
  return [
    '// Save in the repository root. Run with node --test contracts.test.mjs from that folder.',
    '// Checks local API descriptions only. No requests are sent.',
    "import test from 'node:test'",
    "import assert from 'node:assert/strict'",
    "import { realpath, readFile, stat } from 'node:fs/promises'",
    "import { relative, isAbsolute } from 'node:path'",
    checkDocument.toString(),
    'for (const file of ' + JSON.stringify(files) + ') {',
    '  test(file, async t => {',
    '    const target = await realpath(file)',
    '    const local = relative(await realpath("."), target)',
    '    assert.ok(!local.startsWith("..") && !isAbsolute(local))',
    '    const info = await stat(target)',
    '    assert.ok(info.isFile() && info.size <= 2_097_152)',
    '    const doc = JSON.parse(await readFile(target, "utf8"))',
    '    assert.match(doc.openapi, /^3\\./)',
    '    const result = checkDocument(doc)',
    '    if (result.incomplete) t.diagnostic("Some references or complex schemas were skipped.")',
    '    assert.deepEqual(result.errors, [])',
    '    assert.ok(result.routes, "No HTTP operations found")',
    '    t.diagnostic(result.routes + " operations, " + result.samples + " JSON examples")',
    '  })',
    '}',
  ].join('\n')
}

export async function inspectContracts({ root, signal }) {
  const checks = [],
    files = [],
    queue = ['']
  const exclude = new Set(['node_modules', 'vendor', '.git', 'dist', 'build', '.next', '.venv'])
  let endpoints = 0,
    visited = 0
  while (queue.length && visited < 5000 && checks.length < 6) {
    const dir = queue.shift()
    for await (const entry of await opendir(join(root, dir))) {
      signal?.throwIfAborted()
      if (++visited > 5000 || checks.length >= 6) break
      const file = dir + entry.name
      if (entry.isDirectory() && !exclude.has(entry.name) && file.split('/').length <= 5)
        queue.push(file + '/')
      if (!entry.isFile() || !/(?:^|[.-])(?:openapi|swagger)(?:[.-][\w.-]+)?\.json$/i.test(entry.name))
        continue
      const path = join(root, file)
      const check = { category: 'testing', id: 'api-contract-' + file, title: 'API description in ' + file }
      if ((await stat(path)).size > 2_097_152) {
        checks.push({
          ...check,
          status: 'skip',
          summary: 'This file exceeds the 2 MiB limit for API descriptions.',
        })
        continue
      }
      let doc
      try {
        doc = JSON.parse(await readFile(path, { encoding: 'utf8', signal }))
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error
        checks.push({
          ...check,
          status: 'fail',
          summary: 'This file is not readable JSON.',
          fix: 'Correct the JSON formatting and run the check again.',
          evidence: [{ file, detail: 'Invalid JSON' }],
        })
        continue
      }
      if (typeof doc?.openapi !== 'string' || !doc.openapi.startsWith('3.')) {
        checks.push({
          ...check,
          status: 'skip',
          summary: 'Only OpenAPI version 3 JSON descriptions are supported.',
        })
        continue
      }
      files.push(file)
      const { errors, routes, samples, incomplete } = checkDocument(doc)
      endpoints += routes
      const status = errors.length ? 'fail' : !routes ? 'skip' : incomplete ? 'warn' : 'pass'
      checks.push({
        ...check,
        status,
        summary:
          'Checked response descriptions for ' +
          routes +
          ' actions and basic field types in ' +
          samples +
          ' JSON examples. No live requests were sent.' +
          (incomplete ? ' Some references or complex rules were skipped.' : ''),
        ...(errors.length
          ? {
              impact: 'People building against this API may send or expect the wrong information.',
              fix: 'Check the listed actions and align the examples and response descriptions with the intended behavior.',
              evidence: errors.map((detail) => ({ file, detail })),
            }
          : {}),
      })
    }
  }
  return { checks, endpoints, ...(files.length ? { apiTests: suite(files) } : {}) }
}
