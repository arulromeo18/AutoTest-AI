import ts from 'typescript'
import { posix as path } from 'node:path'

// The generated file contains only validated, literal paths. Never copy code,
// route parameters, comments, hosts or query strings from the repository.
const excluded =
  /(?:^|[\/_-])(?:api|logout|log-out|signout|sign-out|delete|remove|destroy|unsubscribe|reset|revoke|confirm|verify|activate|disable|enable|cancel|callback|redirect|auth|pay|purchase|submit|update|mutate|clear|drop|webhook|404|500)(?:$|[\/._-])/i
const nonPages =
  /(^|\/)(?:__tests__|tests?|fixtures?|examples?|templates?|partials?|components?|emails?)(\/|$)/i

function candidate(routes, value) {
  if (routes.size >= 100 || !value || value.length > 160) return
  const page = value === '/' ? value : value.replace(/\/$/, '')
  if (page !== '/' && !/^(?:\/[a-zA-Z0-9_-]+)+(?:\.html?)?$/.test(page)) return
  if (!excluded.test(page)) routes.add(page)
}

function staticValue(node) {
  return node && ts.isStringLiteralLike(node) ? node.text : null
}

function routePath(parent, segment) {
  if (segment === null || parent === null) return null
  if (segment.startsWith('/')) return segment
  return segment ? parent.replace(/\/$/, '') + '/' + segment : parent
}

// Walk only literal route arrays passed directly to a known React Router API.
function objectRoutes(routes, array, parent = '/', depth = 0) {
  if (!array || !ts.isArrayLiteralExpression(array) || depth >= 12) return
  for (const item of array.elements) {
    if (!ts.isObjectLiteralExpression(item) || item.properties.some(ts.isSpreadAssignment)) continue
    const fields = new Map(
      item.properties.filter(ts.isPropertyAssignment).map((p) => [p.name.text, p.initializer]),
    )
    const current = fields.has('path') ? routePath(parent, staticValue(fields.get('path'))) : parent
    if (current === null) continue
    if (fields.has('path') || fields.get('index')?.kind === ts.SyntaxKind.TrueKeyword)
      candidate(routes, current)
    objectRoutes(routes, fields.get('children'), current, depth + 1)
  }
}

export function reactRoutes(tree, routes, file) {
  if (nonPages.test(file) || routes.size >= 100) return
  const names = new Map()
  for (const statement of tree.statements) {
    if (
      !ts.isImportDeclaration(statement) ||
      !['react-router', 'react-router-dom'].includes(statement.moduleSpecifier.text)
    )
      continue
    for (const element of statement.importClause?.namedBindings?.elements || []) {
      names.set(element.name.text, element.propertyName?.text ?? element.name.text)
    }
  }
  if (!names.size || [...names.values()].includes('HashRouter')) return
  const visit = (node, parent = '/', depth = 0) => {
    if (depth > 80 || routes.size >= 100 || parent === null || parent.length > 160) return
    if (
      ts.isCallExpression(node) &&
      ['createBrowserRouter', 'useRoutes'].includes(names.get(node.expression.text))
    ) {
      if (node.arguments.length === 1) objectRoutes(routes, node.arguments[0])
    }
    const tag = ts.isJsxElement(node) ? node.openingElement : ts.isJsxSelfClosingElement(node) ? node : null
    if (tag && names.get(tag.tagName.text) === 'Route') {
      if (tag.attributes.properties.some(ts.isJsxSpreadAttribute)) return
      const attrs = new Map(tag.attributes.properties.map((prop) => [prop.name.text, prop.initializer]))
      if (attrs.has('path')) {
        const value = attrs.get('path')
        parent = routePath(parent, staticValue(value && ts.isJsxExpression(value) ? value.expression : value))
        candidate(routes, parent)
      } else if (attrs.has('index')) candidate(routes, parent)
    }
    ts.forEachChild(node, (child) => {
      visit(child, parent, depth + 1)
    })
  }
  visit(tree)
}

function nextPage(routes, file) {
  const match = /^(?:src\/)?(app|pages)\/(.+)\.[jt]sx?$/.exec(file)
  if (!match) return
  const parts = match[2].split('/')
  if (parts.some((name) => name.startsWith('_'))) return
  if (match[1] === 'app') {
    if (parts.pop() !== 'page') return
  } else if (parts.at(-1) === 'index') parts.pop()
  candidate(routes, '/' + parts.filter((name) => !/^\([\w-]+\)$/.test(name)).join('/'))
}

export function pageReport(routes, files, nextRoots, paths) {
  for (const file of files) {
    if (routes.size >= 100) break
    if (nonPages.test(file)) continue
    if (/\.html?$/.test(file)) {
      const route =
        (paths.has('public/index.html') || nextRoots.has('.')) && !paths.has('index.html')
          ? file.replace(/^public\//, '')
          : file
      candidate(routes, '/' + route.replace(/(^|\/)index\.html?$/, '$1'))
    } else if (nextRoots.size) {
      let dir = path.dirname(file)
      while (dir !== '.' && !paths.has(dir + '/package.json')) dir = path.dirname(dir)
      if (nextRoots.has(dir)) nextPage(routes, dir === '.' ? file : file.slice(dir.length + 1))
    }
  }
  const pages = [...routes].sort().slice(0, 24)
  if (!pages.length) return { pages }
  return {
    pages,
    pageTests: [
      '// Run against an isolated local test copy with disposable data.',
      '// Start your app on 127.0.0.1:3000 or set AUTOTEST_PORT to its local port.',
      '// With @playwright/test installed, run npx playwright test pages.spec.mjs',
      '// These checks inspect page responses only. A client router can serve the same HTML for different paths.',
      "import { test, expect } from '@playwright/test'",
      '',
      'const port = Number(process.env.AUTOTEST_PORT || 3000)',
      "if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid local port')",
      "const origin = 'http://127.0.0.1:' + port",
      'const pages = ' + JSON.stringify(pages, null, 2),
      '',
      'for (const path of pages) {',
      "  test('GET ' + path + ' returns a page', async ({ playwright }) => {",
      '    const client = await playwright.request.newContext()',
      '    try {',
      '      const response = await client.get(origin + path, { maxRedirects: 0, timeout: 10000 })',
      "      expect(response.ok(), 'Expected success, got HTTP ' + response.status()).toBe(true)",
      "      expect(response.headers()['content-type']).toMatch(/^text\\/html\\b/i)",
      '      expect(await response.text()).toMatch(/<(?:html|head|body|main|div|section|article|h1)\\b/i)',
      '    } finally {',
      '      await client.dispose()',
      '    }',
      '  })',
      '}',
      '',
    ].join('\n'),
  }
}
