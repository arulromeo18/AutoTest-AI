import test from 'node:test'
import assert from 'node:assert/strict'
import { join, dirname } from 'node:path'
import { mkdtemp, writeFile, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { analyze } from '../server/analysis.mjs'

async function scan(t, fixtures, options = {}) {
  const root = await mkdtemp(join(tmpdir(), 'autotest-static-'))
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 3 }))
  for (const [path, source] of Object.entries(fixtures)) {
    await mkdir(dirname(join(root, path)), { recursive: true })
    await writeFile(join(root, path), source)
  }
  const result = await analyze({ root, ...options })
  const checks = Object.fromEntries(result.checks.map((check) => [check.id, check]))
  assert.equal(result.checks.length, Object.keys(checks).length)
  return { ...result, checks }
}

test('static page review provides line-specific evidence, with no external requests', async (t) => {
  const stages = []
  const { checks, projectType, metrics } = await scan(
    t,
    {
      'index.html': [
        '<!DOCTYPE html><html><head><title>Page</title></head>',
        '<body><h1>Lorem ipsum</h1><img src="missing.jpg">',
        '<label for="name">Name</label><input id="name"><input placeholder="Phone">',
        '<a href="#">Coming soon</a><a href="missing.html">Missing</a>',
        '<a href="#yes">Jump</a><div id="yes"></div><a href="#gone">Lost</a>',
        '<img alt="" src="https://outside.example/no-network.jpg">',
        '<a href="present.html?x=1">Ready</a>',
        '</body></html>',
      ].join('\n'),
      'present.html': '<main>Here</main>',
      'photo.png': Buffer.alloc(1024 * 1024 + 1),
    },
    { onProgress: (n) => stages.push(n) },
  )
  assert.equal(projectType, 'Web project')
  assert.equal(metrics.files, 3)
  assert.equal(metrics.lines, 9)
  assert.equal(stages[0], 0)
  assert.equal(stages.at(-1), 100)
  assert.deepEqual(
    [...stages].sort((a, b) => a - b),
    stages,
  )
  for (const id of [
    'placeholder-copy',
    'viewport',
    'field-labels',
    'local-assets',
    'inactive-actions',
    'image-alt',
    'image-size',
  ]) {
    assert.equal(checks[id].findings, 1, id)
    assert.equal(checks[id].status, 'warn')
    assert.ok(checks[id].fix && checks[id].impact)
  }
  assert.equal(checks['image-alt'].evidence[0].line, 2)
  assert.equal(checks['image-size'].evidence[0].file, 'photo.png')
  assert.deepEqual(
    checks['local-links'].evidence.map((e) => e.line),
    [4, 5],
  )
  assert.ok(!checks['js-syntax'])
})

test('React checks honor TypeScript paths, dynamic JSX attributes and decorated fields', async (t) => {
  const { checks, frameworks, metrics, languages } = await scan(t, {
    'client/package.json': '{"dependencies":{"react":"19.0.0"},"devDependencies":{"vitest":"1"}}',
    'client/src/App.tsx': [
      'import { save } from "./store.js"',
      'import "./missing"',
      'export default function Page({src, props, desc}) {',
      '  try { save() } catch (e) {}',
      '  return <><img alt={desc} src={src}/><img {...props}/><img src="/ok.png" alt=""/>',
      '  <button onClick={() => {}}>Save</button>',
      '  <label htmlFor="name">Name</label><input id="name"/>',
      '  <label>Address<input/></label><a href="#" onClick={save}>Menu</a></>',
      '}',
    ].join('\n'),
    'client/public/ok.png': 'abc',
    'client/src/store.ts': 'export function save(): void {}',
    'client/src/save.test.ts': 'it.skip("save", () => {})',
    'client/node_modules/broken/index.js': '!!! syntax !!!',
    'client/dist/something.js': '!!! syntax !!!',
  })
  assert.deepEqual(frameworks, ['React', 'Vitest'])
  assert.deepEqual(
    languages.map((l) => l.name),
    ['TypeScript'],
  )
  assert.equal(metrics.testFiles, 1)
  assert.equal(metrics.generatedFiles, 2)
  assert.equal(checks['empty-catches'].status, 'warn')
  assert.equal(checks['local-imports'].findings, 1)
  assert.equal(checks['local-imports'].evidence[0].line, 2)
  assert.equal(checks['inactive-actions'].findings, 1)
  assert.equal(checks['disabled-tests'].status, 'warn')
  for (const id of ['test-files', 'js-syntax', 'package-json', 'local-assets', 'field-labels', 'image-alt']) {
    assert.equal(checks[id].status, 'pass', id)
  }
})

test('Python and JavaScript syntax errors can coexist with other independent checks', async (t) => {
  const { checks, frameworks, projectType } = await scan(t, {
    'app.py': 'from fastapi import FastAPI\n# TODO: implement queue\napp = FastAPI()',
    'test_app.py': '@pytest.mark.skip(reason="later")\ndef test_waiting():\n    pass\n',
    'broken.py': 'def broken(:\n    pass\n',
    'client/package.json': '{ "missing": }',
    'client/index.js': 'const a = 1\nconst = ;',
    'client/index.html': '<html><head><meta name="viewport" content="width=device-width"></head></html>',
  })
  assert.ok(frameworks.includes('FastAPI'))
  assert.equal(projectType, 'Full-stack web project')
  assert.equal(checks['viewport'].status, 'pass')
  assert.equal(checks['js-syntax'].status, 'fail')
  assert.equal(checks['js-syntax'].evidence[0].line, 2)
  assert.equal(checks['package-json'].status, 'fail')
  assert.equal(checks['python-syntax'].evidence[0].file, 'broken.py')
  assert.equal(checks['unfinished'].evidence[0].line, 2)
  assert.equal(checks['disabled-tests'].status, 'warn')
})

test('unsupported, generated, and oversized files do not count as reviewed code', async (t) => {
  const { metrics, checks } = await scan(t, {
    'a.java': 'class Application {}',
    'src/large.js': 'a'.repeat(512 * 1024 + 1),
    'module.min.js': 'const = ',
    'dist/index.html': 'obsolete',
    'app.py': 'import os\nraise RuntimeError("Never run me")\n',
    'binary.ts': 'text\0data',
  })
  assert.equal(metrics.scannedFiles, 1)
  assert.equal(metrics.unsupportedFiles, 1)
  assert.equal(metrics.omittedFiles, 2)
  assert.equal(metrics.generatedFiles, 2)
  assert.equal(checks['source-scope'].status, 'skip')
  assert.equal(checks['test-files'].status, 'warn')
  assert.equal(checks['python-syntax'].status, 'pass')
  assert.ok(!checks['js-syntax'])
})

test('cancelling a source scan interrupts the worker', async (t) => {
  const controller = new AbortController()
  await assert.rejects(
    scan(
      t,
      { 'index.html': '<main>OK</main>' },
      {
        signal: controller.signal,
        onProgress: () => controller.abort(),
      },
    ),
    { name: 'AbortError' },
  )
})

test('single-file websites get inline script checks at the correct HTML line', async (t) => {
  const { checks } = await scan(t, {
    'index.html': [
      '<html><script type="application/ld+json">{"page":"Only data"}</script>',
      '<script src="bundle.js"></script>',
      '<script type="module">',
      'const = ;',
      '</script></html>',
    ].join('\n'),
  })
  assert.equal(checks['js-syntax'].checked, 1)
  assert.equal(checks['js-syntax'].status, 'fail')
  assert.equal(checks['js-syntax'].evidence[0].line, 4)
})

test('generated page tests use static React Router paths, filter unsafe actions and skip redirects', async (t) => {
  const { pages, pageTests } = await scan(t, {
    'router.tsx': [
      'import { Route, createBrowserRouter } from "react-router-dom";',
      'const sites = createBrowserRouter([{ path: "/", children: [{ path: "contact" }] }]);',
      'const links = <Route path="/shop">',
      '  <Route path="catalog" /> <Route path=":id" /> <Route path={dynamic} />',
      '  <Route path="//external.example" /> <Route path="/logout" />',
      '  <Route path="/delete/123" /> <Route path="/a?x=y" />',
      '  <Route path={"/x;process.exit(1)"} />',
      '</Route>',
    ].join('\n'),
  })
  assert.deepEqual(pages, ['/', '/contact', '/shop', '/shop/catalog'])
  assert.match(pageTests, /http:\/\/127\.0\.0\.1:/)
  assert.match(pageTests, /maxRedirects: 0/)
  assert.doesNotMatch(pageTests, /external|logout|process.exit|delete/)
})

test('Next.js page conventions and static HTML omit API, dynamic routes, templates and fixtures', async (t) => {
  const { pages } = await scan(t, {
    'package.json': '{"dependencies":{"next":"14"}}',
    'app/page.tsx': 'export default function Home() {}',
    'app/(public)/terms/page.tsx': 'export default function Terms() {}',
    'app/notes/[id]/page.tsx': 'export default function Note() {}',
    'pages/about.tsx': 'export default function About() {}',
    'pages/_document.tsx': 'export default function Document() {}',
    'pages/api/hello.ts': 'export const handler = () => {}',
    'faq/index.html': '<main>Help</main>',
    'templates/sample.html': '<div>Hi</div>',
    'pricing.html': '<main>Prices</main>',
  })
  assert.deepEqual(pages, ['/', '/about', '/faq', '/pricing.html', '/terms'])
})
