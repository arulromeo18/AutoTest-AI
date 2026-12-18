import { posix as path } from 'node:path'
import ts from 'typescript'
import { parser } from '@lezer/python'
import { markup } from './analysis-markup.mjs'
import { reactRoutes } from './analysis-pages.mjs'

const moduleSuffixes = [
  '',
  '.js',
  '.mjs',
  '.cjs',
  '.ts',
  '.tsx',
  '.jsx',
  '.mts',
  '.cts',
  '.json',
  '.vue',
  '.svelte',
  '.d.ts',
]
function moduleExists({ file, paths }, specifier) {
  const target = path.join(path.dirname(file), specifier)
  const stem = target.replace(/\.[cm]?jsx?$/, '')
  return (
    moduleSuffixes.some(
      (ext) =>
        paths.has(target + ext) ||
        paths.has(target + '/index' + ext) ||
        (stem !== target && ext && paths.has(stem + ext)),
    ) || paths.has(target + '/package.json')
  )
}

function jsxElement(node, page, line) {
  const tag = node.tagName.text
  if (!tag || !/^[a-z]/.test(tag)) return
  const attrs = new Map()
  let empty = false
  for (const attribute of node.attributes.properties) {
    if (!ts.isJsxAttribute(attribute)) return // a spread can supply unseen labels or handlers
    const name = attribute.name.text?.toLowerCase()
    const value = attribute.initializer
    const expr = value && ts.isJsxExpression(value) ? value.expression : value
    attrs.set(name, !value ? '' : expr && ts.isStringLiteralLike(expr) ? expr.text : null)
    if (
      ['onclick', 'onsubmit'].includes(name) &&
      expr &&
      (ts.isArrowFunction(expr) || ts.isFunctionExpression(expr)) &&
      ts.isBlock(expr.body) &&
      !expr.body.statements.length
    )
      empty = true
  }
  let enclosed = false
  if (['input', 'select', 'textarea'].includes(tag)) {
    for (let parent = node.parent; parent; parent = parent.parent) {
      if (ts.isJsxElement(parent) && parent.openingElement.tagName.text === 'label') {
        enclosed = true
        break
      }
    }
  }
  page.element(tag, attrs, line, enclosed, empty)
}

export function inspectScript(ctx, source, htmlLineOffset) {
  const { record, file, isTest, detect } = ctx
  const tree = ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.Latest,
    true,
    htmlLineOffset === undefined ? undefined : ts.ScriptKind.JS,
  )
  const line = (pos) => tree.getLineAndCharacterOfPosition(pos).line + 1 + (htmlLineOffset || 0)
  const first = tree.parseDiagnostics[0]
  record(
    'js-syntax',
    first && {
      file,
      line: line(first.start),
      detail:
        'TS' + first.code + ' · ' + ts.flattenDiagnosticMessageText(first.messageText, ' ').slice(0, 180),
    },
  )
  if (first) return
  if (!isTest) reactRoutes(tree, ctx.routes, file)
  const page = markup(ctx)
  const stack = [tree]
  let skipped
  while (stack.length) {
    const node = stack.pop()
    const note = (detail) => ({ file, line: line(node.getStart(tree)), detail })
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      const specifier = node.moduleSpecifier?.text?.split(/[?#]/, 1)[0]
      if (specifier && /^\.\.?\//.test(specifier)) {
        record(
          'local-imports',
          !moduleExists(ctx, specifier) && note('No matching file for ' + specifier.slice(0, 120)),
        )
      } else if (specifier && !isTest)
        detect(
          specifier
            .split('/')
            .slice(0, specifier.startsWith('@') ? 2 : 1)
            .join('/'),
        )
    }
    if (isTest && ts.isCallExpression(node)) {
      const call = node.expression.getText(tree)
      if (/^(?:(?:it|test|describe)\.(?:only|skip|todo)|xit|xtest|xdescribe|fit|fdescribe)$/.test(call)) {
        skipped ??= note(call + ' can exclude tests from a normal run.')
      }
    }
    if (!isTest && ts.isCatchClause(node)) {
      record(
        'empty-catches',
        !node.block.statements.length && note('This error handler has no instructions.'),
      )
    }
    if (!isTest && (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node))) {
      jsxElement(node, page, line(node.getStart(tree)))
    }
    if (!isTest && ts.isJsxText(node)) page.text(node.text, line(node.pos))
    ts.forEachChild(node, (child) => {
      stack.push(child)
    })
  }
  if (isTest) record('disabled-tests', skipped)
  page.finish()
}

export function inspectPython(ctx, source) {
  const { file, isTest, record, detect } = ctx
  let syntax, skipped
  const note = (offset, detail) => ({ file, line: source.slice(0, offset).split('\n').length, detail })
  parser.parse(source).iterate({
    enter(node) {
      if (node.type.isError) syntax ??= note(node.from, 'The Python grammar parser stopped matching here.')
      if (node.name === 'ImportStatement' && !isTest) {
        const module = /^(?:from|import)\s+(\w+)/.exec(source.slice(node.from, node.to))?.[1]
        if (module) detect(module)
      }
      if (
        isTest &&
        node.name === 'Decorator' &&
        /^@(?:pytest\.mark\.skip|unittest\.skip|skip)\b/.test(source.slice(node.from, node.to))
      ) {
        skipped ??= note(node.from, 'This decorator tells the test runner to skip a test.')
      }
    },
  })
  record('python-syntax', syntax)
  if (isTest && !syntax) record('disabled-tests', skipped)
}
