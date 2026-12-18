// A check exists only if the analyzer found something it could actually inspect.
// Titles remain stable between runs so comparisons and fix prompts are predictable.
const rules = {
  'package-json': {
    category: 'quality',
    title: 'Project settings',
    severity: 'fail',
    pass: 'The package files we read contain valid JSON objects.',
    problem: 'A package file could not be read as a JSON object.',
    impact: 'Installation and build tools may stop before your app starts.',
    fix: 'Correct the JSON in the listed package files, then install dependencies and rebuild.',
  },
  'js-syntax': {
    category: 'quality',
    title: 'JavaScript and TypeScript syntax',
    severity: 'fail',
    pass: 'The source parser found no syntax errors in the scripts it read.',
    problem: 'The source parser could not understand part of a script.',
    impact: 'A syntax error can prevent the whole app from building.',
    fix: "Check the marked lines and the lines immediately above them. Repair the syntax and rebuild with the project's own tools.",
  },
  'python-syntax': {
    category: 'quality',
    title: 'Python syntax',
    pass: 'The Python grammar check found no parsing errors in the files it read.',
    problem: 'Some Python code could not be parsed. A different Python version can also cause this.',
    impact: 'Python may stop when it tries to load the affected module.',
    fix: "Check the affected lines with the project's target Python version and correct any syntax or indentation errors.",
  },
  'local-imports': {
    category: 'reliability',
    title: 'Connections between code files',
    pass: 'The relative imports we inspected have matching files in the repository.',
    problem: 'Some imports point to files we could not find. Build tools may generate them later.',
    impact: 'A missing file can prevent a page or the entire app from loading.',
    fix: 'Check spelling, capitalization and build output for each listed import. Restore missing files or correct the paths, then rebuild.',
  },
  'empty-catches': {
    category: 'reliability',
    title: 'Handling unexpected errors',
    pass: 'None of the catch blocks we reviewed was empty.',
    problem: 'Some code catches an error and takes no action.',
    impact: 'People may think a change was saved even if something went wrong.',
    fix: 'Check whether each ignored error is intentional. For recoverable failures, explain what happened and offer a safe retry.',
  },
  unfinished: {
    category: 'quality',
    title: 'Unfinished work',
    pass: 'We found no TODO or FIXME comments in the code we reviewed.',
    problem: 'Developers left reminders about unfinished work.',
    impact:
      'Some reminders may describe missing behavior. A comment alone does not prove a feature is broken.',
    fix: 'Review each reminder. Complete the work that affects users, test it and remove any obsolete comments.',
  },
  'inactive-actions': {
    category: 'features',
    title: 'Buttons and links with no action',
    pass: 'We found no obvious placeholder links or empty click handlers in the controls we reviewed.',
    problem: 'We found a placeholder destination or an empty action in the page code.',
    impact:
      'Clicking may do nothing or jump to the top of the page. A script might also attach the action later.',
    fix: 'Try each marked control. Connect it to its intended action or remove it until it works, then add a click test.',
  },
  'local-links': {
    category: 'features',
    title: 'Links to pages and sections',
    pass: 'The local page and section links we checked have matching destinations.',
    problem: 'A local link has no matching page or section in the files we checked.',
    impact:
      'A visitor may be unable to reach the linked information unless your app creates the destination at runtime.',
    fix: 'Check each destination in a browser, correct the link or add the missing page or section, and try the link again.',
  },
  'local-assets': {
    category: 'experience',
    title: 'Images and page resources',
    pass: 'We found files for the local page resources we checked.',
    problem: 'A page references a local resource we could not find in the source tree.',
    impact:
      'An image, style or script might be missing when the page opens. Some projects generate these files during the build.',
    fix: 'Check the deployed paths and filenames, including capitalization. Restore any missing resources and verify they load.',
  },
  'placeholder-copy': {
    category: 'experience',
    title: 'Sample text on pages',
    pass: 'We found no common filler phrases in the visible text we reviewed.',
    problem: 'Some page text looks like a draft or a sample.',
    impact: 'Visitors might see unfinished content instead of useful information.',
    fix: 'Replace any unintended filler with final copy, then preview the affected pages.',
  },
  viewport: {
    category: 'experience',
    title: 'Mobile page sizing',
    pass: 'The HTML documents we checked ask the browser to match the screen width.',
    problem: 'A page does not request screen-width sizing in its HTML.',
    impact: 'Text and controls may look very small on phones unless the app adds this setting later.',
    fix: 'Set the viewport width to device-width in the page head and check the page at phone and tablet sizes.',
  },
  'image-alt': {
    category: 'accessibility',
    title: 'Image descriptions',
    pass: 'The images we checked have a description field or are marked as decorative.',
    problem: 'Some images have no text alternative in the page code.',
    impact: 'A screen reader may announce a filename or skip useful information.',
    fix: 'Add concise alt text for meaningful images and an empty alt attribute for decorative ones. Check with a screen reader.',
  },
  'field-labels': {
    category: 'accessibility',
    title: 'Form field labels',
    pass: 'We found label references or labels for the form fields we checked.',
    problem: 'Some fields have no clear label in the page code.',
    impact: 'People using screen readers may not know what to enter.',
    fix: 'Provide a visible label linked to each field by its ID or wrap the field in a label. Confirm each field has an accessible name.',
  },
  'image-size': {
    category: 'performance',
    title: 'Large image files',
    pass: 'Every image file we measured is at most 1 MiB.',
    problem: 'The repository contains images larger than 1 MiB.',
    impact:
      'If shown at full size, these images could slow down pages on mobile data. This is a size check, not a speed measurement.',
    fix: "Check which large files reach the browser. Resize or compress them and compare the page's transfer size before and after.",
  },
  'disabled-tests': {
    category: 'testing',
    title: 'Tests that might be left out',
    pass: 'We found no common skip or run-only markers in the tests we read.',
    problem: 'We found test instructions that can leave some checks out of a normal run.',
    impact: 'A problem could go unnoticed even if the remaining tests pass.',
    fix: 'Check each marker. Remove unintended skip or run-only instructions and rerun the whole suite.',
  },
}

export function collectChecks() {
  const results = new Map()
  return {
    record(id, finding) {
      if (!results.has(id)) results.set(id, { count: 0, issues: 0, evidence: [] })
      const entry = results.get(id)
      entry.count++
      if (!finding) return
      entry.issues++
      if (entry.evidence.length < 10) entry.evidence.push(finding)
    },
    finish() {
      return Object.entries(rules).flatMap(([id, rule]) => {
        const row = results.get(id)
        if (!row) return []
        const { category, title, pass, severity = 'warn', problem, impact, fix } = rule
        const base = { id, category, title, checked: row.count, findings: row.issues }
        if (!row.issues) return [{ ...base, status: 'pass', summary: pass }]
        const suffix =
          row.issues > row.evidence.length ? ` Showing the first 10 of ${row.issues} findings.` : ''
        return [{ ...base, status: severity, summary: problem + suffix, impact, fix, evidence: row.evidence }]
      })
    },
  }
}
