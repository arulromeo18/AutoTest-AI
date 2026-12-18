import { createHash } from 'node:crypto'
import { liveGroup } from './presentation.mjs'

const expected = {
  link: 'The destination opens and displays different, usable content.',
  form: 'The form stops an empty submission or explains what is missing.',
  password: 'The empty password field can be shown and hidden again.',
  control: 'The button gives visible feedback or opens the next screen.',
  'control-filter': 'Clearing the filter brings back the original results.',
  'control-add': 'One new row appears after a single click.',
  'control-tab': 'The selected tab becomes active and displays its panel.',
  'control-details': 'The section expands and collapses again.',
}

// Only the first target identifies the check. A broken interaction may never
// reach the second step. Never keep input values or the inspected HTML.
export function recording(ctx, page, kind) {
  const frames = []
  let target,
    incomplete = false
  async function step(element, caption) {
    if (!target) {
      const key = await element
        .evaluate((el) => {
          const form = el.form
          return [
            el.tagName,
            el.type,
            el.id,
            el.name,
            el.getAttribute('aria-label'),
            el.getAttribute('aria-controls'),
            el.getAttribute('placeholder'),
            el.labels?.[0]?.innerText?.slice(0, 120),
            /^(BUTTON|SUMMARY|A)$/.test(el.tagName) || el.hasAttribute('role')
              ? el.innerText.trim().slice(0, 120)
              : '',
            form?.id,
            form?.name,
            form
              ? Array.from(form.elements)
                  .slice(0, 32)
                  .map((x) => [x.name, x.type])
              : null,
          ]
        })
        .catch(() => null)
      if (key) target = createHash('sha256').update(JSON.stringify(key)).digest('hex').slice(0, 24)
    }
    if (incomplete || ctx.replayBudget.attempts-- <= 0 || ctx.replayBudget.left < frames.length + 2) {
      incomplete = true
      return
    }
    await element.scrollIntoViewIfNeeded({ timeout: 500 }).catch(() => {})
    const rect = await element.boundingBox().catch(() => null)
    const { width, height } = page.viewportSize()
    const image = await snap(page)
    if (!image) {
      incomplete = true
      return
    }
    const point = rect
      ? { x: (100 * (rect.x + rect.width / 2)) / width, y: (100 * (rect.y + rect.height / 2)) / height }
      : null
    frames.push({
      image,
      caption,
      ...(point && point.x >= 0 && point.x <= 100 && point.y >= 0 && point.y <= 100 ? { point } : {}),
    })
  }
  async function finish(check) {
    if (!check || check.status === 'skip') return check
    check.target = target
    check.expected =
      expected[kind === 'form-2' ? 'form' : kind] || 'The panel opens and closes with the control.'
    if (check.status === 'pass' && !ctx.retest.has(check.id)) return check
    if (!ctx.replayBudget.left) return check
    const end = await snap(page)
    if (end) {
      ctx.replayBudget.left--
      check.screenshot = end
      if (!incomplete && frames.length && frames.length <= ctx.replayBudget.left) {
        check.replay = frames
        ctx.replayBudget.left -= frames.length
      }
    }
    return check
  }
  return { step, finish }
}

async function snap(page) {
  const data = await page
    .screenshot({
      type: 'jpeg',
      quality: 57,
      scale: 'css',
      timeout: 1100,
      mask: [page.locator('input[type=password]:visible, input[autocomplete="one-time-code"]:visible')],
    })
    .catch(() => null)
  if (data && data.length <= 145000) return 'data:image/jpeg;base64,' + data.toString('base64')
}

export function sameCheck(a, b) {
  if (!a || !b || a.id !== b.id) return false
  if (['pages', 'actions'].includes(liveGroup(a.id)) && a.site !== b.site) return false
  if (liveGroup(a.id) !== 'actions') return true
  return a.title === b.title && !!a.target && a.target === b.target
}

export function verifyBrowser(previous, now, sha) {
  let images = 8
  return previous.checks
    .filter((c) => ['warn', 'fail'].includes(c.status) && ['actions', 'pages'].includes(liveGroup(c.id)))
    .map((old) => {
      const current = now.get(old.id)
      const matched = sameCheck(old, current)
      const state =
        !matched || current.status === 'skip'
          ? 'unverified'
          : current.status !== 'pass'
            ? 'open'
            : previous.sha === sha
              ? 'repeat'
              : 'verified'
      const reason = !current
        ? 'This check did not run again.'
        : current.status === 'skip'
          ? current.summary
          : !matched
            ? 'The original control could not be matched with confidence.'
            : current.summary
      return {
        id: old.id,
        title: old.title,
        summary: old.summary,
        status: old.status,
        state,
        reason,
        ...(matched && current.screenshot && old.screenshot && images-- > 0 ? { image: old.screenshot } : {}),
      }
    })
}
