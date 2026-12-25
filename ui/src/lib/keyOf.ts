/** The key of a shortcut, in small letters, whatever the keyboard's layout: with a Russian (Greek,
 * Hebrew…) layout on, the key that has a Latin letter on it stands for that letter. A layout of
 * Latin letters keeps its own places (AZERTY's A is A). */
export function keyOf(event: { key: string; code: string }): string {
  const key = event.key.toLowerCase()
  if (key.length !== 1 || key.charCodeAt(0) < 128) return key
  if (event.code === 'BracketLeft') return '['
  if (event.code === 'BracketRight') return ']'
  const place = /^(?:Key|Digit)([A-Z0-9])$/.exec(event.code)
  return place ? place[1].toLowerCase() : key
}
