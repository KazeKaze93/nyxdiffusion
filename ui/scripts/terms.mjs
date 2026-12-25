// One name for one thing, in every language: terms.json holds the terms, this reads the texts by it.
//   term    the name in English
//   in      which English texts speak of it (a pattern, any case)
//   old     English names it went by before: no text of the page may be one of them again
//   say     what a translation of such a text holds; never: what it may not hold (patterns)
//   except  texts where the word means something else

/** What is wrong in the translations `strings` of the language `code`, one line each. */
export function termFaults(terms, code, strings) {
  const faults = []
  for (const one of terms) {
    const rule = one[code]
    if (!rule) continue
    const speaks = new RegExp(one.in, 'i')
    const say = new RegExp(rule.say)
    const never = rule.never ? new RegExp(rule.never) : null
    for (const [text, translation] of Object.entries(strings)) {
      if (!translation || !speaks.test(text) || one.except?.includes(text)) continue
      if (!say.test(translation)) faults.push(`${code}, ${one.term}: without “${rule.say}”: ${text} => ${translation}`)
      else if (never?.test(translation)) faults.push(`${code}, ${one.term}: holds “${never.exec(translation)[0]}”: ${text} => ${translation}`)
    }
  }
  return faults
}

/** The old English names among the texts of the page, and exceptions no text needs any more. */
export function oldNames(terms, texts) {
  const known = new Set(texts)
  return terms.flatMap((one) => [
    ...(one.old ?? []).filter((name) => known.has(name)).map((name) => `en, ${one.term}: the old name “${name}” is a text of the page`),
    ...(one.except ?? []).filter((text) => !known.has(text)).map((text) => `en, ${one.term}: an exception no text of the page needs: ${text}`),
  ])
}
