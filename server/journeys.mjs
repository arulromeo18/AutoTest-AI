import { setTimeout as delay } from 'node:timers/promises'
import { randomUUID } from 'node:crypto'
import { recording } from './replay.mjs'

// Visit literal pages only. The browser factory owns the offline origin and
// request interception. Each visit uses a fresh context without prior state.
const unsafe =
  /(?:^|[\/_-])(?:api|logout|signout|delete|remove|destroy|unsubscribe|reset|revoke|confirm|verify|activate|disable|enable|cancel|callback|redirect|auth|pay|purchase|submit|update|mutate|clear|drop|webhook|vote|order|send|buy|checkout)(?:$|[\/._-])/i
const safe = (p) =>
  typeof p === 'string' &&
  p.length <= 160 &&
  (p === '/' || /^(?:\/[\w-]+)+(?:\.html?)?\/?$/i.test(p)) &&
  !unsafe.test(p)
const normalize = (p) => p.replace(/\/$/, '') || '/'
const priority = (p) =>
  /^\/(?:log-?in|sign-?(?:in|up)|register|contact|about)(?:\.html?)?$/i.test(p) ? 0 : 1
const pageLimit = 12
const linkLimit = 5
const screen = { desktop: { width: 1366, height: 768 }, mobile: { width: 390, height: 844 } }
const result = (kind, path, status, title, summary, detail = '', extra = {}) => ({
  id: 'live-' + kind + (path === '/' ? '' : '-' + path),
  category: ['desktop', 'mobile'].includes(kind) ? 'experience' : 'features',
  title,
  status,
  summary,
  evidence: [{ file: path, detail: detail || summary }],
  ...extra,
})
const readPath = (page, origin) => {
  const url = new URL(page.url())
  return url.origin === origin && !url.search && !url.hash ? normalize(url.pathname) : null
}

async function capture(page, quota) {
  if (quota.remaining <= 0) return {}
  const image = await page
    .screenshot({ type: 'jpeg', quality: 60, timeout: 2500, animations: 'disabled', scale: 'css' })
    .catch(() => null)
  if (!image || image.length > 145000) return {}
  quota.remaining--
  return { screenshot: 'data:image/jpeg;base64,' + image.toString('base64') }
}

// Ignore a transient loading message during React lazy imports. A visible
// error page or an unresolved spinner isn't proof that a page worked.
async function inspect(page) {
  let state
  for (let i = 0; i < 7; i++) {
    await delay(i ? 250 : 315)
    state = await page.evaluate(() => {
      const content = (document.body?.innerText || '').trim().slice(0, 1500)
      const heading = document.querySelector('h1,h2')?.innerText?.trim().slice(0, 100) || ''
      const controls = [...document.querySelectorAll('button,input,select,textarea,img,canvas,video')].slice(
        0,
        100,
      )
      return {
        content,
        heading,
        visible: !!content || controls.some((el) => el.getClientRects().length > 0),
        overflow: Math.max(0, document.documentElement.scrollWidth - innerWidth),
      }
    })
    if (state.visible && !/^(loading|please wait|checking session)[\w.…\s]{0,30}$/i.test(state.content)) break
    state.visible = false
  }
  const error =
    /^(?:404\b|page not found|something went wrong|application error|an unexpected error|this page (?:doesn.t exist|could not be found))/i
  state.error = error.test(state.heading) || error.test(state.content)
  return state
}

const anchors = 'a[href]:visible:is(:not([target]),[target="_self"]):not([download]):not([ping])'

// Pages discovered in a running app can be absent from the source route list.
// Keep the first source of each destination to avoid retesting shared navigation.
async function discoverLinks(ctx, page, source) {
  const urls = await page.locator(anchors).evaluateAll((links) => links.slice(0, 50).map((a) => a.href))
  for (const href of urls) {
    if (typeof href !== 'string' || !URL.canParse(href)) continue
    const next = new URL(href)
    const path = normalize(next.pathname)
    if (
      next.origin !== ctx.origin ||
      next.username ||
      next.password ||
      next.search ||
      next.hash ||
      path === '/' ||
      path === source ||
      !safe(path) ||
      ctx.links.has(path)
    )
      continue
    if (ctx.links.size < linkLimit) ctx.links.set(path, { source, href })
    else ctx.limited = true
    if (!ctx.pages.includes(path)) {
      if (ctx.pages.length < pageLimit) ctx.pages.push(path)
      else ctx.limited = true
    }
  }
}

// Replay each click in a clean context. Testing a form or opening a dialog
// on the source page must not hide the link or change its behavior.
async function navigation(ctx, path, { source, href }) {
  const title = `Link from ${source} to ${path}`
  const steps = [`Open ${source}.`, `Select the link to ${path}.`]
  const outcome = (status, summary, extra) =>
    result('link', path, status, title, summary, `Chromium tested navigation from ${source} to ${path}.`, {
      steps,
      ...extra,
    })
  try {
    return await withPage(ctx, 'desktop', async (page) => {
      await page.goto(ctx.origin + source, { waitUntil: 'domcontentloaded', timeout: 3000 })
      const before = await inspect(page)
      if (readPath(page, ctx.origin) !== source || before.error || !before.visible)
        return outcome('skip', 'The source page could not be reopened.')
      const links = page.locator(anchors)
      const index = await links.evaluateAll(
        (links, url) => links.slice(0, 50).findIndex((a) => a.href === url),
        href,
      )
      if (index < 0) return outcome('skip', 'The link was no longer visible on a fresh visit.')
      await protectInteractions(page, href)
      let failedResponse = false
      page.on('response', (r) => {
        if (r.request().isNavigationRequest() && r.status() >= 400) failedResponse = true
      })
      const trace = recording(ctx, page, 'link')
      await trace.step(links.nth(index), 'Follow the link to ' + path)
      await links.nth(index).click()
      const after = await inspect(page)
      const final = readPath(page, ctx.origin)
      if (final !== path && final !== source)
        return outcome('skip', 'The link redirected elsewhere. The destination could not be verified.')
      if (
        final === path &&
        !failedResponse &&
        after.visible &&
        !after.error &&
        after.content !== before.content
      )
        return trace.finish(
          outcome('pass', 'Clicking the link opened the expected address and changed the page content.'),
        )
      return trace.finish(
        outcome('warn', 'The click did not open a distinct, usable page at the expected address.', {
          fix: 'Verify the link destination and that the page renders after navigation.',
        }),
      )
    })
  } catch {
    return outcome('skip', 'The browser could not complete the click in isolation.')
  }
}

// No input values or form data are recorded. Never send a form's submitted
// fields to an application server, even a disposable one.
async function protectInteractions(page, allowedDocument) {
  await page.route('**/*', (route) => {
    const req = route.request()
    if (
      req.method() !== 'GET' ||
      ['xhr', 'fetch', 'websocket'].includes(req.resourceType()) ||
      (req.resourceType() === 'document' && req.url() !== allowedDocument)
    )
      return route.abort()
    return route.fallback()
  })
}

async function emptyForm(form, path, kind, title, trace) {
  const button = form
    .locator('button[type=submit]:visible,button:not([type]):visible,input[type=submit]:visible')
    .first()
  const report = (status, ...args) => result(kind, path, status, title, ...args)
  if (!(await button.isVisible())) return report('skip', 'There was no visible submit button to test.')
  const filled = await form.evaluate((f) =>
    Array.from(f.elements).some((el) =>
      el.matches('input:is([type=radio],[type=checkbox])')
        ? el.checked
        : el.matches('input:not([type=submit],[type=button],[type=reset]),textarea,select') && el.value,
    ),
  )
  if (filled) return report('skip', 'The form already contained values. No submission was attempted.')
  const steps = [`Open ${path} with an empty session.`, 'Leave the fields blank and try to continue.']
  const disabled = await button.isDisabled()
  await trace.step(button, disabled ? 'Check that submission is disabled' : 'Try to submit the empty form')
  if (disabled)
    return report(
      'pass',
      'The submit control was disabled while the form was empty.',
      'No values were entered.',
      { steps },
    )
  const feedback = () =>
    form.evaluate((f) => ({
      invalid: f.querySelectorAll('[aria-invalid=true]').length,
      native: !f.noValidate && !!f.querySelector(':invalid'),
      messages: [...f.querySelectorAll('[role=alert],.error,.error-text,[id$="-error"]')].filter(
        (el) => el.getClientRects().length && el.innerText?.trim(),
      ).length,
      visibleText: (f.innerText || '').trim().slice(0, 1600),
    }))
  const before = await feedback()
  await form.evaluate((f) => f.addEventListener('submit', (e) => e.preventDefault(), { once: true }))
  await button.click()
  await delay(420)
  const after = await feedback()
  const blocked = before.native && after.native && (await form.locator(':invalid:focus').count())
  const changed =
    after.visibleText !== before.visibleText &&
    /\b(required|invalid|please enter|must be|cannot be empty)\b/i.test(after.visibleText)
  if (blocked || after.invalid > before.invalid || after.messages > before.messages || changed)
    return report(
      'pass',
      blocked
        ? 'The browser stopped an empty submission.'
        : 'The form flagged missing or invalid input after a blank submission.',
      'No credentials were entered. Only browser-side validation was checked.',
      { steps },
    )
  return report(
    'warn',
    'The browser did not detect a new validation message for empty input.',
    'Server requests were blocked. Check whether validation happens only on the server.',
    { steps, fix: 'Mark required fields and show a clear message when they are empty.' },
  )
}

async function passwordToggle(page, path, trace) {
  const field = page.locator('input[type=password]:visible').first()
  const toggle = page.getByRole('button', { name: /^(show|reveal|toggle) password( visibility)?$/i }).first()
  if (!(await field.isVisible()) || !(await toggle.isVisible())) return
  const input = await field.elementHandle()
  const title = 'Password visibility on ' + path
  if (await input.evaluate((el) => !!el.value))
    return result('password', path, 'skip', title, 'The field was already populated. It was left hidden.')
  if (await toggle.evaluate((el) => !!el.form && el.type === 'submit')) return
  await trace.step(toggle, 'Show the empty password field')
  await toggle.click()
  await delay(140)
  const shown = await input.evaluate((el) => el.type === 'text')
  const hide = page
    .getByRole('button', { name: /^(hide|show|toggle|conceal) password( visibility)?$/i })
    .first()
  if (
    shown &&
    (await hide.isVisible()) &&
    !(await hide.evaluate((el) => !!el.form && el.type === 'submit'))
  ) {
    await trace.step(hide, 'Hide the password field again')
    await hide.click()
  }
  await delay(140)
  const hidden = await input.evaluate((el) => el.type === 'password')
  return result(
    'password',
    path,
    shown && hidden ? 'pass' : 'warn',
    title,
    shown && hidden
      ? 'The empty password field switched to visible and back to hidden.'
      : 'The password control did not complete a show and hide cycle.',
  )
}

async function feedbackControl(page, path, trace) {
  const candidates = [
    [/^forgot (your )?password\??$/i, 'Forgot password'],
    [/^(?:open |toggle )?(?:navigation )?menu$/i, 'Menu'],
    [/^(?:open |toggle )?(?:help|faq)$/i, 'Help'],
    [/^(?:open |show |toggle )?filters?$/i, 'Filters'],
    [/^(?:open |show |toggle )?search$/i, 'Search'],
    [/^(?:show|read|load) more$/i, 'More content'],
  ]
  for (const [pattern, label] of candidates) {
    const button = page.getByRole('button', { name: pattern }).first()
    if (!(await button.isVisible()) || (await button.isDisabled())) continue
    if (
      await button.evaluate(
        (el) => el.matches('a,[aria-expanded][aria-controls]') || (!!el.form && el.type === 'submit'),
      )
    )
      continue
    const state = () =>
      page.evaluate(() => ({
        body: (document.body?.innerText || '').slice(0, 5000),
        modal: [...document.querySelectorAll('[role=dialog],dialog[open]')].filter(
          (el) => el.getClientRects().length,
        ).length,
        expanded: document.querySelectorAll('[aria-expanded=true]').length,
      }))
    const before = await state()
    const location = page.url()
    const title = label + ' control on ' + path
    await trace.step(button, 'Click “' + label + '”')
    await button.click()
    await delay(680)
    const after = await state()
    const steps = [`Open ${path}.`, `Select “${label}”.`]
    const change =
      location !== page.url()
        ? 'The address changed'
        : before.modal !== after.modal
          ? 'The number of visible dialogs changed'
          : before.expanded !== after.expanded
            ? 'The page reported a change in expanded controls'
            : before.body !== after.body
              ? 'The visible text changed'
              : ''
    if (change)
      return result(
        'control',
        path,
        'pass',
        title,
        change + ' after the click. Further steps were not tested.',
        `Selected “${label}” and checked for a response in the browser.`,
        { steps },
      )
    return result(
      'control',
      path,
      'warn',
      title,
      `Clicking “${label}” produced no visible feedback during the test.`,
      'No new text, dialog, expanded control or navigation was observed. A server connection may be required.',
      { steps, fix: 'Check the click handler. Show the next step or explain why it is unavailable.' },
    )
  }
}

const menu = /^(?:open |toggle )?(?:navigation |mobile )?menu$/i
const chat = /^(?:open |toggle )?(?:chat|chat assistant|chatbot)$/i

// A changed attribute alone is insufficient. The associated content must
// actually appear, and disclosures must also close again.
async function panelCheck(ctx, page, path, button, type, kind, title, trace) {
  const tab = type === 'tab'
  const state = async (expected) => {
    for (let attempt = 0; attempt < 7; attempt++) {
      if (attempt) await delay(115)
      if (
        await button.evaluate(
          (el, { expected, type }) => {
            if (!el.isConnected) return false
            if (type === 'details') {
              const panel = el.parentElement
              return (
                panel.open === expected &&
                (!expected || panel.getBoundingClientRect().height > el.getBoundingClientRect().height)
              )
            }
            const panel = document.getElementById(el.getAttribute('aria-controls'))
            const visible =
              !!panel?.getClientRects().length && getComputedStyle(panel).visibility !== 'hidden'
            const attr = type === 'tab' ? 'aria-selected' : 'aria-expanded'
            return el.getAttribute(attr) === String(expected) && visible === expected
          },
          { expected, type },
        )
      )
        return true
    }
    return false
  }
  if (!(await state(false)))
    return result(
      kind,
      path,
      'skip',
      title,
      'The panel was not in a verifiable closed state before the click.',
    )
  await trace.step(button, tab ? 'Select the inactive tab' : 'Open the panel')
  await button.click()
  const open = await state(true)
  const image = open && ['control-chat', 'control-menu'].includes(kind) ? await capture(page, ctx.quota) : {}
  if (open && !tab) {
    await trace.step(button, 'Close the panel again')
    await button.click()
  }
  const ok = open && (tab || (await state(false)))
  const summary = tab
    ? ok
      ? 'Selecting the tab made its panel visible and marked the tab as active.'
      : 'The browser could not confirm that the tab became active and showed its panel.'
    : ok
      ? 'The panel opened and closed. Its visible state matched the control each time.'
      : open
        ? 'The panel opened, but the second click did not confirm it closed.'
        : 'The browser could not confirm that the panel opened after the click.'
  return result(
    kind,
    path,
    ok ? 'pass' : 'warn',
    title,
    summary,
    tab
      ? 'Checked the selected tab and its linked panel.'
      : 'Checked the control and the visibility of its content. No data was entered.',
    {
      ...image,
      steps: [
        `Open ${path}.`,
        tab
          ? 'Select the inactive tab.'
          : open
            ? 'Open the panel, then close it using the same control.'
            : 'Try to open the panel.',
      ],
      ...(!ok
        ? { fix: 'Check that the control displays the intended content and reports the correct state.' }
        : {}),
    },
  )
}

// Confirm a change to the visible data, not just that a button accepted a click.
// These checks run after protectInteractions. They never need a real account.
async function filterList(page, path, trace) {
  const field = page.locator(
    'input:visible:is([type="search"],[role="searchbox"],[placeholder*="filter" i],[placeholder*="search" i],[aria-label*="search" i],[aria-label*="filter" i])',
  )
  if ((await field.count()) !== 1 || !(await field.isEditable()) || (await field.inputValue())) return
  const items = page.locator(
    'main :is(li,[role="listitem"],tbody tr,article):visible, body:not(:has(main)) :is(li,[role="listitem"],tbody tr,article):visible',
  )
  const list = () =>
    items.evaluateAll((els) =>
      els
        .slice(0, 50)
        .filter((el) => !el.closest('nav,header,footer,[role="navigation"]'))
        .map((el) => el.innerText.trim().slice(0, 200))
        .filter(Boolean),
    )
  const before = await list()
  if (before.length < 2) return
  const query = before[0]
    .match(/[\p{L}\p{N}]{3,32}/gu)
    ?.find((word) => before.some((item) => !item.toLowerCase().includes(word.toLowerCase())))
  if (!query) return
  const other = before.find((item) => !item.toLowerCase().includes(query.toLowerCase()))
  const title = 'Filter a list on ' + path
  await trace.step(field, 'Filter using a word from the first result')
  await field.fill(query)
  await delay(600)
  const during = await list()
  const narrowed = during.length < before.length && during.includes(before[0]) && !during.includes(other)
  await trace.step(field, 'Clear the search field')
  await field.fill('')
  await delay(600)
  const restored = await list()
  const steps = [`Open ${path}.`, 'Enter a word from the first visible result, then clear the search field.']
  if (!narrowed)
    return result(
      'control-filter',
      path,
      'skip',
      title,
      'Typing did not confirm a local filter. This search may need a submit action or a server.',
      'The test did not send a search request.',
      { steps },
    )
  const ok = restored.includes(before[0]) && restored.includes(other)
  return result(
    'control-filter',
    path,
    ok ? 'pass' : 'warn',
    title,
    ok
      ? 'Filtering kept a matching item, hid another item and brought it back when the field was cleared.'
      : 'The list narrowed, but clearing the field did not bring back the original items.',
    `Visible sample before, during and after filtering: ${before.length}, ${during.length}, ${restored.length}.`,
    { steps, ...(!ok ? { fix: 'Check that clearing the search field resets the list.' } : {}) },
  )
}

async function addItem(page, path, trace) {
  const label =
    /^(?:(?:add|new|enter|create) (?:a )?(?:new )?)?(?:task|to-?do|item|note)(?: name| title)?[. …]*$/i
  const input = page
    .getByRole('textbox', { name: label })
    .or(page.getByPlaceholder(label))
    .filter({ visible: true })
  const add = page
    .getByRole('button', { name: /^(?:\+\s*)?add(?: (?:new )?(?:task|to-?do|item|note))?$/i })
    .filter({ visible: true })
  if ((await input.count()) !== 1 || (await add.count()) !== 1 || !(await input.isEditable())) return
  if (
    !(await input.evaluate(
      (el) =>
        el.matches('input[type="text"],input:not([type]),textarea') &&
        !el.value &&
        !el.form?.querySelector('[type=password],[type=email],[type=hidden],select'),
    ))
  )
    return
  const button = await add.elementHandle()
  if (!(await input.evaluate((el, button) => el.form === button.form && !button.closest('a'), button))) return
  const marker = 'AutoTest ' + randomUUID().slice(0, 8)
  const title = 'Add a list item on ' + path
  await trace.step(input, 'Enter a temporary list item')
  await input.fill(marker)
  if ((await input.inputValue()) !== marker || !(await add.isEnabled())) {
    await input.fill('')
    return
  }
  const rows = page
    .locator('li:visible,[role="listitem"]:visible,tbody tr:visible,article:visible')
    .filter({ hasText: marker })
  if (await rows.count()) {
    await input.fill('')
    return
  }
  await input.evaluate((el) =>
    el.form?.addEventListener('submit', (ev) => ev.preventDefault(), { once: true }),
  )
  let needsServer = false
  const attempted = (req) => {
    if (req.method() !== 'GET' || ['xhr', 'fetch'].includes(req.resourceType())) needsServer = true
  }
  page.on('request', attempted)
  try {
    await trace.step(add, 'Click Add once')
    await add.click()
    await rows
      .first()
      .waitFor({ state: 'visible', timeout: 1200 })
      .catch(() => {})
    const count = await rows.count()
    const steps = [
      `Open ${path}.`,
      'Type a unique test item into the empty field and select Add.',
      'Look for that item in the visible list.',
    ]
    if (!count)
      return result(
        'control-add',
        path,
        'skip',
        title,
        needsServer
          ? 'Adding the item attempted a server request. The request was blocked.'
          : 'The test could not identify the new item in a visible list.',
        'Only a temporary test value was used.',
        { steps },
      )
    return result(
      'control-add',
      path,
      count === 1 ? 'pass' : 'warn',
      title,
      count === 1
        ? 'The new item appeared in the list after one click. Saving it beyond this session was not checked.'
        : 'The test item appeared in more than one visible row after a single click.',
      'The browser session is discarded after this test.',
      { steps, ...(count > 1 ? { fix: 'Check whether the same item appears twice after one click.' } : {}) },
    )
  } finally {
    page.off('request', attempted)
  }
}

async function exercise(ctx, page, path, device, deadline) {
  await protectInteractions(page)
  const check = async (kind, title, run) => {
    if (deadline.aborted || readPath(page, ctx.origin) !== path) {
      ctx.limited = true
      return
    }
    const trace = recording(ctx, page, kind)
    const outcome = await run(trace).catch(() =>
      result(kind, path, 'skip', title, 'The browser could not complete this interaction in isolation.'),
    )
    if (!outcome) return
    await trace.finish(outcome)
    if (
      !outcome.screenshot &&
      (outcome.status === 'warn' || (kind.startsWith('form') && outcome.status === 'pass'))
    )
      Object.assign(outcome, await capture(page, ctx.quota))
    ctx.checks.push(outcome)
  }
  const mobile = device === 'mobile'
  if (path === '/') {
    const button = page.getByRole('button', { name: mobile ? menu : chat }).first()
    const kind = mobile ? 'control-menu' : 'control-chat',
      title = mobile ? 'Mobile menu' : 'Chat panel'
    if (
      (await button.isVisible()) &&
      (await button.isEnabled()) &&
      (await button.evaluate(
        (el) => !el.form && !el.matches('a') && el.matches('[aria-expanded=false][aria-controls]'),
      ))
    )
      await check(kind, title, async (trace) =>
        panelCheck(ctx, page, path, await button.elementHandle(), 'panel', kind, title, trace),
      )
  }
  if (mobile) return
  await check('control-filter', 'Filter a list on ' + path, (trace) => filterList(page, path, trace))
  await check('password', 'Password visibility on ' + path, (trace) => passwordToggle(page, path, trace))
  const forms = page.locator('form:visible').filter({
    has: page.locator(
      'input:visible:is([required],[type=email],[type=password]),textarea:visible[required],select:visible[required]',
    ),
  })
  const count = await forms.count()
  if (count > 2) ctx.limited = true
  for (let i = 0; i < Math.min(count, 2); i++) {
    const kind = i ? 'form-2' : 'form'
    const title = 'Empty form ' + (count > 1 ? i + 1 + ' ' : '') + 'on ' + path
    await check(kind, title, (trace) => emptyForm(forms.nth(i), path, kind, title, trace))
  }

  const controls = [
    ['details', 'details:not([open]) > summary:visible', 'Section'],
    ['panel', ':is(button,[role=button])[aria-controls][aria-expanded=false]:visible', 'Panel'],
    ['tab', '[role=tab][aria-selected=false][aria-controls]:visible', 'Tab'],
  ]
  for (const [type, selector, label] of controls) {
    if (deadline.aborted) break
    const candidates = page.locator(selector)
    const names = await candidates.evaluateAll((els) =>
      els
        .slice(0, 12)
        .map((el) =>
          el.form || el.closest('a,form') || el.matches(':disabled,[aria-disabled=true]')
            ? ''
            : (el.getAttribute('aria-label') || el.innerText || '').trim().replace(/\s+/g, ' ').slice(0, 80),
        ),
    )
    const index = names.findIndex(
      (name) => name && !(path === '/' && chat.test(name)) && !unsafe.test(name.replace(/\W+/g, '-')),
    )
    if (index < 0) continue
    const kind = 'control-' + type,
      title = `${label} “${names[index]}” on ${path}`
    await check(kind, title, async (trace) => {
      // Keep the original DOM node because the selector no longer matches
      // after the first click changes the expanded or selected state.
      const button = await candidates.nth(index).elementHandle()
      return panelCheck(ctx, page, path, button, type, kind, title, trace)
    })
  }
  await check('control-add', 'Add a list item on ' + path, (trace) => addItem(page, path, trace))
  await check('control', 'Button feedback on ' + path, (trace) => feedbackControl(page, path, trace))
}

async function withPage(ctx, device, run) {
  const page = await ctx.newPage(screen[device])
  const close = () =>
    page
      .context()
      .close()
      .catch(() => {})
  const deadline = AbortSignal.any([ctx.signal, AbortSignal.timeout(9000)])
  deadline.addEventListener('abort', close, { once: true })
  try {
    deadline.throwIfAborted()
    page.setDefaultTimeout(1500)
    return await run(page, deadline)
  } finally {
    if (deadline.aborted) ctx.limited = true
    deadline.removeEventListener('abort', close)
    await close()
  }
}

async function visit(ctx, path, device) {
  const viewport = screen[device]
  const kind = path === '/' ? device : 'page'
  const title =
    path === '/' ? (device === 'mobile' ? 'Phone-sized homepage' : 'Desktop homepage') : 'Open ' + path
  const add = (status, summary, detail, extra) =>
    ctx.checks.push(result(kind, path, status, title, summary, detail, extra))
  const initial = ctx.checks.length
  try {
    await withPage(ctx, device, async (page, deadline) => {
      let errors = 0
      page.on('pageerror', () => {
        errors++
      })
      const response = await page.goto(ctx.origin + path, { waitUntil: 'domcontentloaded', timeout: 5500 })
      const state = await inspect(page)
      const final = readPath(page, ctx.origin)
      const detail = `Chromium at ${viewport.width} × ${viewport.height}. ${errors} uncaught script errors.`
      const image = path === '/' || ctx.retest.has('live-page-' + path) ? await capture(page, ctx.quota) : {}
      if (final !== path) {
        const dest = safe(final) ? final : 'another address'
        return add(
          'skip',
          `The browser redirected to ${dest}. We could not test the requested page.`,
          detail,
          image,
        )
      }
      if (!response?.ok() || !state.visible || state.error) {
        return add(
          'fail',
          !response?.ok()
            ? 'The browser did not receive a successful page response.'
            : state.error
              ? 'The app displayed an error screen.'
              : 'No usable page content appeared within the check window.',
          detail,
          {
            ...image,
            ...(path !== '/' && !image.screenshot ? await capture(page, ctx.quota) : {}),
            fix: 'Check the browser errors, required services and loading state. Retry with all dependencies available.',
          },
        )
      }
      if (path !== '/' && state.content && state.content === ctx.home) {
        return add(
          'skip',
          'This address showed the same content as the homepage. A distinct page was not verified.',
          detail,
        )
      }
      if (path === '/' && device === 'desktop') ctx.home = state.content
      const issue = state.overflow > 2 || errors > 0
      if (issue && !image.screenshot) Object.assign(image, await capture(page, ctx.quota))
      const summary =
        state.overflow > 2
          ? `Content extends ${state.overflow}px beyond the ${viewport.width}px screen.`
          : errors
            ? 'The page displayed content but a script reported an error.'
            : 'The page displayed content that fit the screen width.'
      add(issue ? 'warn' : 'pass', summary, detail, {
        ...image,
        ...(issue
          ? {
              fix: 'Check the page at the reported size and review script errors with its services available.',
            }
          : {}),
      })
      if (device === 'desktop') await discoverLinks(ctx, page, path)
      await exercise(ctx, page, path, device, deadline)
    })
  } catch {
    if (ctx.checks.length === initial)
      add('skip', 'The isolated browser could not finish opening this page in time.')
    else ctx.limited = true
  }
}

export async function runJourneys({
  newPage,
  retest = new Set(),
  origin = 'https://app.invalid',
  pages = [],
  signal = new AbortController().signal,
  onProgress = () => {},
}) {
  signal.throwIfAborted()
  const paths = [...new Set(pages.filter(safe).map(normalize))]
    .filter((p) => p !== '/')
    .sort((a, b) => priority(a) - priority(b))
  const ctx = {
    newPage,
    origin,
    pages: paths.slice(0, pageLimit),
    links: new Map(),
    limited: paths.length > pageLimit,
    checks: [],
    signal: AbortSignal.any([signal, AbortSignal.timeout(45000)]),
    quota: { remaining: 8 },
    retest,
    replayBudget: { left: 18, attempts: 36 },
  }
  let progress = 0
  for (let i = 0; i < ctx.pages.length + 2; i++) {
    if (ctx.signal.aborted) break
    const path = i < 2 ? '/' : ctx.pages[i - 2],
      device = i === 1 ? 'mobile' : 'desktop'
    progress = Math.max(progress, Math.round((80 * i) / (ctx.pages.length + 2)))
    onProgress(progress, `Opening ${path} on ${device === 'desktop' ? 'desktop' : 'a phone-sized screen'}`)
    await visit(ctx, path, device)
  }
  let clicked = 0
  for (const [path, link] of ctx.links) {
    if (ctx.signal.aborted) break
    onProgress(80 + Math.round((20 * clicked++) / ctx.links.size), `Following the link to ${path}`)
    ctx.checks.push(await navigation(ctx, path, link))
  }
  signal.throwIfAborted()
  if (ctx.signal.aborted || ctx.limited)
    ctx.checks.push(
      result(
        'limits',
        '/',
        'skip',
        'Browser visit limits',
        'Some checks were left out. The browser samples up to 12 extra pages, five links and two empty forms per page within 45 seconds.',
      ),
    )
  onProgress(100, 'Finished the browser checks')
  return { checks: ctx.checks }
}
