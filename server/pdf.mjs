import { PDFDocument, StandardFonts, rgb } from 'pdf-lib'
import { describe, describeCheck } from './presentation.mjs'

const color = (hex) => rgb(...hex.match(/../g).map((channel) => parseInt(channel, 16) / 255))
const ink = color('12203D'),
  body = color('354765'),
  muted = color('566985')
const brand = color('3159EC'),
  tint = color('EDF3FF'),
  pale = color('F5F8FD')
const white = color('FFFFFF'),
  rule = color('DDE5F0'),
  light = color('C5D5FF')
const status = {
  pass: ['Passed', color('087657'), color('18AD83')],
  fail: ['Failed', color('B82743'), color('EC5468')],
  warn: ['Warning', color('A05800'), color('F7AD39')],
  skip: ['Skipped', muted, color('A5B5CB')],
}
const W = 595.28,
  H = 841.89,
  left = 40,
  right = W - left,
  width = right - left,
  bottom = H - 63
const number = (n) => (Number.isFinite(n) ? n.toLocaleString('en-US') : '—')
const ordinal = (i) => String(i + 1).padStart(2, '0')

// Repeated findings can share a path or message. Preserve every recorded
// line number without repeating the same explanation for each occurrence.
function evidenceRows(check) {
  const groups = new Map()
  for (const { file, line, detail } of check.evidence || []) {
    const key = JSON.stringify([file, detail])
    if (!groups.has(key)) groups.set(key, { file, detail, lines: new Set() })
    if (line) groups.get(key).lines.add(line)
  }
  const rows = [...groups.values()]
  const shared = rows.length > 1 && rows.every((item) => item.detail === rows[0].detail)
  return rows.map(({ file, lines, detail }, index) => {
    const location = file + (lines.size ? ':' + [...lines].sort((a, b) => a - b).join(', ') : '')
    return { location, detail: shared && index > 0 ? undefined : detail }
  })
}

export async function pdf(report, job = {}) {
  const doc = await PDFDocument.create()
  const regular = await doc.embedFont(StandardFonts.Helvetica)
  const bold = await doc.embedFont(StandardFonts.HelveticaBold)
  const mono = await doc.embedFont(StandardFonts.Courier)
  const charset = new Set(regular.getCharacterSet())
  const project = report.fullName
  const snapshot = report.sha.slice(0, 10)
  const date = job.finished
    ? new Date(job.finished).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })
    : ''
  const presentation = describe(report)
  const checks = report.checks.map((c) => ({ ...c, ...describeCheck(c, report) }))
  const failed = checks.filter((c) => c.status === 'fail')
  const warnings = checks.filter((c) => c.status === 'warn')
  const passed = checks.filter((c) => c.status === 'pass')
  const skipped = checks.filter((c) => c.status === 'skip')
  const issues = [...failed, ...warnings]
  doc.setTitle(`${report.sample ? 'Sample · ' : ''}${project} · Quality report`)
  doc.setAuthor('AutoTest AI')
  doc.setSubject(`${presentation.scope} · ${snapshot}`)

  // All coordinates below are measured down from the top of the page.
  let page, y
  const safe = (value) =>
    [...String(value ?? '').slice(0, 5000)]
      .map((c) => (/\s/.test(c) ? ' ' : charset.has(c.codePointAt(0)) ? c : '?'))
      .join('')
      .trim()
  const rect = (x, top, w, h, fill) =>
    page.drawRectangle({ x, y: H - top - h, width: w, height: h, color: fill })
  const line = (x1, t1, x2, t2, c = rule, thickness = 0.7) =>
    page.drawLine({
      start: { x: x1, y: H - t1 },
      end: { x: x2, y: H - t2 },
      color: c,
      thickness,
    })
  const draw = (text, x, top, size = 10, c = body, font = regular) => {
    if (text) page.drawText(safe(text), { x, y: H - top - size, font, size, color: c })
  }
  const rightText = (text, x, top, size, c, font = regular) =>
    draw(text, x - font.widthOfTextAtSize(safe(text), size), top, size, c, font)
  const wrap = (value, w, size, font = regular) => {
    const rows = []
    let current = ''
    // Standard PDF fonts may have different kerning in the reader.
    const fits = (text) => font.widthOfTextAtSize(text, size) <= w * 0.97
    for (const word of safe(value).split(/\s+/)) {
      const candidate = current ? current + ' ' + word : word
      if (fits(candidate)) {
        current = candidate
        continue
      }
      if (current) rows.push(current)
      current = ''
      if (fits(word)) {
        current = word
        continue
      }
      for (const ch of word) {
        if (!fits(current + ch)) {
          rows.push(current)
          current = ''
        }
        current += ch
      }
    }
    if (current) rows.push(current)
    return rows
  }
  const rows = (strings, x, top, size, leading, c, font = regular) => {
    strings.forEach((s, i) => draw(s, x, top + i * leading, size, c, font))
  }
  function sheet(label) {
    page = doc.addPage([W, H])
    const a = left,
      b = 31
    page.drawSvgPath('M10 0L20 5.5V16L10 22L0 16V5.5Z', { x: a, y: H - b, color: brand })
    line(a + 5, b + 11, a + 9, b + 14.5, white, 2.2)
    line(a + 8.1, b + 14.5, a + 15, b + 7.2, white, 2.2)
    draw('AutoTest', a + 27, b + 2, 13, ink, bold)
    draw('AI', a + 27 + bold.widthOfTextAtSize('AutoTest', 13) + 3, b + 2, 13, brand, bold)
    if (report.sample) {
      rect(150, 33, 58, 18, tint)
      draw('SAMPLE', 161, 37, 8.3, brand, bold)
    }
    rightText(label.toUpperCase(), right, 37, 9, muted, bold)
    line(left, 68, right, 68)
    y = 86
  }
  function section(title, label) {
    sheet(label)
    draw(title, left, y, 21, ink, bold)
    y += 37
  }
  function ensure(h, label = 'Report overview') {
    if (y + h <= bottom) return false
    sheet(label + ' · continued')
    return true
  }
  function paragraph(
    value,
    { size = 10, leading = 14, c = body, font = regular, x = left, w = width, label } = {},
  ) {
    for (const text of wrap(value, w, size, font)) {
      ensure(leading, label)
      draw(text, x, y, size, c, font)
      y += leading
    }
  }

  sheet('Repository quality report')
  draw('QUALITY REPORT' + (date ? '     /     ' + date.toUpperCase() : ''), left, y, 9, brand, bold)
  y += 16
  paragraph(project, { size: 21, leading: 26, font: bold, c: ink })
  y += 5
  paragraph(`Branch   ${report.branch}        /        Commit   ${snapshot}`, { size: 10, c: muted })
  y += 15

  const score = report.score == null ? '—' : String(report.score)
  const textWidth = width - 179
  const scope = wrap(presentation.scope.toUpperCase(), 112, 8.5, bold)
  const title = wrap(presentation.headline, textWidth, 16, bold)
  const intro = wrap(presentation.summary, textWidth, 10.5)
  const heroH = Math.max(115, 83 + scope.length * 11, 44 + title.length * 20 + intro.length * 14)
  rect(left, y, width, heroH, ink)
  rect(left, y, 4, heroH, brand)
  rows(scope, left + 19, y + 20, 8.5, 11, light, bold)
  const scoreTop = y + 23 + scope.length * 11
  draw(score, left + 18, scoreTop, 39, white, bold)
  if (report.score != null)
    draw('/ 100', left + 22 + bold.widthOfTextAtSize(score, 39), scoreTop + 22, 12, light)
  const completed = checks.length - skipped.length
  draw(
    report.score == null ? 'No score available' : `${completed} / ${checks.length} completed`,
    left + 20,
    scoreTop + 47,
    9,
    light,
  )
  line(left + 139, y + 19, left + 139, y + heroH - 19, color('405274'))
  rows(title, left + 159, y + 18, 16, 20, white, bold)
  rows(intro, left + 159, y + 24 + title.length * 20, 10.5, 14, color('E2EBFF'))
  y += heroH + 17
  let edge = left
  const segments = Object.keys(status).filter((key) => report.counts[key])
  segments.forEach((key, i) => {
    const length = ((width - (segments.length - 1) * 2) * report.counts[key]) / checks.length
    rect(edge, y, length, 6, status[key][2])
    edge += length + 2
  })
  y += 14
  Object.entries(status).forEach(([key, [name, fg, fill]], i) => {
    const x = left + (i * width) / 4
    rect(x, y + 5, 7, 7, fill)
    const n = report.counts[key]
    draw(String(n), x + 13, y, 13, ink, bold)
    draw(
      name + (key === 'warn' && n !== 1 ? 's' : ''),
      x + 19 + bold.widthOfTextAtSize(String(n), 13),
      y + 3,
      10,
      fg,
    )
  })
  y += 37
  draw('Review scope', left, y, 14, ink, bold)
  y += 24
  const metrics = report.metrics || {}
  const stats = [
    ['Files imported', report.files],
    ['Files reviewed', metrics.scannedFiles],
    ['Lines reviewed', metrics.lines],
    ['Test files found', metrics.testFiles],
  ]
  rect(left, y, width, 56, pale)
  stats.forEach(([key, value], i) => {
    const x = left + (i * width) / 4
    if (i) line(x, y + 11, x, y + 45)
    draw(number(value), x + 12, y + 7, 16, ink, bold)
    draw(key, x + 12, y + 31, 9, muted)
  })
  y += 68
  const stack = [...(report.languages || []).map((l) => l.name), ...(report.frameworks || [])]
  if (stack.length) {
    paragraph(stack.join('   ·   '), { font: bold, size: 9.5, leading: 13 })
    y += 6
  }
  const limitations = wrap(presentation.limitations, width - 28, 10.5)
  const limitationH = limitations.length * 14 + 18
  ensure(limitationH)
  rect(left, y, width, limitationH, tint)
  rect(left, y, 2.5, limitationH, brand)
  rows(limitations, left + 13, y + 8, 10.5, 14, body)
  y += limitationH + 19
  if (issues.length) {
    ensure(74)
    draw('What to address first', left, y, 14, ink, bold)
    if (issues.length > 3) rightText(`3 of ${issues.length} findings`, right, y + 3, 10, muted)
    y += 24
    for (const [i, issue] of issues.slice(0, 3).entries()) {
      const headings = wrap(issue.title, width - 104, 11, bold)
      const bodyLines = wrap(issue.summary, width - 29, 9.5)
      const height = 17 + headings.length * 14 + bodyLines.length * 12
      ensure(height)
      line(left, y, right, y)
      draw(ordinal(i), left, y + 8, 10, brand, bold)
      rows(headings, left + 26, y + 7, 11, 14, ink, bold)
      rightText(status[issue.status][0], right, y + 8, 9, status[issue.status][1], bold)
      rows(bodyLines, left + 26, y + 9 + headings.length * 14, 9.5, 12, body)
      y += height
    }
  }
  if (report.comparison) {
    const prev = report.comparison
    y += 9
    paragraph(
      `Compared with ${prev.sha.slice(0, 10)}    /    ${prev.fixed.length} resolved    /    ${prev.newIssues.length} newly flagged`,
      { size: 9.5, c: muted },
    )
  }

  // Measure each finding before drawing it. Keep normal cases together and
  // split exceptionally long evidence lists along their line boundaries.
  if (issues.length) section('Findings and next steps', 'Action plan')
  for (const [i, issue] of issues.entries()) {
    const pieces = []
    function add(label, text, font = regular, size = 10, c = body) {
      if (!text) return
      const strings = wrap(text, width - 94, size, font)
      strings.forEach((s, n) =>
        pieces.push({ label: n ? '' : label, text: s, font, size, c, space: n ? 0 : 5 }),
      )
    }
    const headings = wrap(issue.title, width - 105, 13, bold)
    add('Finding', issue.summary)
    add('Why it matters', issue.impact)
    add('How to fix', issue.fix)
    add('Verify', issue.verify)
    for (const [n, step] of (issue.steps || []).entries()) add(n ? '' : 'Reproduce', `${n + 1}. ${step}`)
    const evidence = evidenceRows(issue)
    for (const [n, item] of evidence.entries()) {
      add(n ? '' : 'Evidence', item.location, mono, 8.8, ink)
      if (item.detail) add('', item.detail, regular, 9, muted)
    }
    if (issue.screenshot) add('Screenshot', 'Open the dashboard to see the captured page.')
    const height = 29 + headings.length * 16 + pieces.reduce((sum, p) => sum + p.space + 13, 0)
    if (y > 125 && y + height > bottom) section('Findings and next steps', 'Action plan · continued')
    line(left, y, right, y)
    draw(ordinal(i), left, y + 10, 12, brand, bold)
    rows(headings, left + 26, y + 9, 13, 16, ink, bold)
    rightText(status[issue.status][0].toUpperCase(), right, y + 12, 9, status[issue.status][1], bold)
    y += 15 + headings.length * 16
    for (const p of pieces) {
      if (ensure(p.space + 13, 'Action plan')) {
        draw(`Finding ${ordinal(i)}  /  Continued`, left, y, 11, brand, bold)
        y += 24
      }
      y += p.space
      draw(p.label, left, y, 9.2, muted, bold)
      draw(p.text, left + 94, y, p.size, p.c, p.font)
      y += 13
    }
    y += 14
  }

  // A separate, scannable record of what was actually verified.
  if (skipped.length || passed.length) {
    section('Check results', 'Verification summary')
    for (const [key, group] of [
      ['skip', skipped],
      ['pass', passed],
    ]) {
      if (!group.length) continue
      const [label, fg, accent] = status[key]
      const heading = () => {
        rect(left, y, width, 23, pale)
        rect(left, y, 3, 23, accent)
        draw(`${label}   /   ${group.length}`, left + 10, y + 6, 9, fg, bold)
        draw(key === 'pass' ? 'What we verified' : 'Why it was skipped', left + 187, y + 6, 9, muted, bold)
        y += 23
      }
      if (y + 75 > bottom) section('Check results', 'Verification summary · continued')
      heading()
      for (const check of group) {
        const name = wrap(check.title, 167, 9.6, bold)
        const summary = wrap(check.summary, width - 196, 9.6)
        const h = Math.max(name.length, summary.length) * 12 + 16
        if (y + h > bottom) {
          section('Check results', 'Verification summary · continued')
          heading()
        }
        rows(name, left + 10, y + 7, 9.6, 12, ink, bold)
        rows(summary, left + 187, y + 7, 9.6, 12, body)
        y += h
        line(left, y, right, y)
      }
      y += 18
    }
  }
  ensure(61, 'Scoring')
  draw('How to read the score', left, y, 11, ink, bold)
  y += 18
  paragraph(
    'Each passed check earns one point, each warning half a point and each failure zero. We divide by completed checks and round to a percentage. Skipped checks do not count. No security assessment was performed.',
    { size: 9.5, leading: 13, c: muted, label: 'Scoring' },
  )

  const pages = doc.getPages()
  pages.forEach((sheet, i) => {
    page = sheet
    line(left, H - 48, right, H - 48)
    const brief = project.length > 54 ? project.slice(0, 51) + '...' : project
    draw(`${brief}     /     ${snapshot}`, left, H - 35, 8.5, muted)
    rightText(`${i + 1}   /   ${pages.length}`, right, H - 36, 9, ink, bold)
  })
  return Buffer.from(await doc.save())
}
