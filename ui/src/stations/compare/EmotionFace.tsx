/** An emotion as a small drawn face, so that it is told at a glance. One the page has no drawing
 * of shows none. Eyes at 8 and 16, the mouth around 16 of a 24 by 24 box. */
const DOTS = 'M8 9.5v1 M16 9.5v1'
const FACES: Record<string, string> = {
  neutral: `${DOTS} M8.5 16h7`,
  happy: `${DOTS} M8 14.5q4 4 8 0`,
  laughing: 'M6.5 10.5l1.5-1.5 1.5 1.5 M14.5 10.5l1.5-1.5 1.5 1.5 M8 14h8q-1 4.5-4 4.5T8 14z',
  sad: `${DOTS} M8.5 17q3.5-3.5 7 0`,
  crying: 'M6.5 10q1.5 1 3 0 M14.5 10q1.5 1 3 0 M8 12v3.5 M16 12v3.5 M9.5 17.5q2.5-2 5 0',
  angry: 'M6.5 8l3 1.5 M17.5 8l-3 1.5 M8 11v.5 M16 11v.5 M8.5 17q3.5-3 7 0',
  surprised: 'M8 9v1.5 M16 9v1.5 M7 6.5h2 M15 6.5h2 M12 14a1.8 2.2 0 100 4.4 1.8 2.2 0 100-4.4z',
  scared: 'M6.5 7.5L9 6.5 M17.5 7.5L15 6.5 M8 9.5v1 M16 9.5v1 M8 16.5l1.3-1.5 1.4 1.5 1.3-1.5 1.3 1.5 1.4-1.5 1.3 1.5',
  embarrassed: `${DOTS} M5.5 13.5l1-1 M7.5 13.5l1-1 M15.5 13.5l1-1 M17.5 13.5l1-1 M9.5 17q1.2-1.2 2.5 0t2.5 0`,
  smug: 'M6.5 9.5h3 M14.5 9.5h3 M8 10.5v.5 M16 10.5v.5 M9 16.5q4 .5 6.5-2.5',
  thinking: 'M8 9v1 M16 9v1 M14.5 6.5l3-1 M9.5 16.5l5-1',
  sleepy: 'M6.5 10.5q1.5 1.2 3 0 M14.5 10.5q1.5 1.2 3 0 M12 15a1.3 1.3 0 100 2.6 1.3 1.3 0 100-2.6z',
}

export function EmotionFace({ name }: { name: string }) {
  const lines = FACES[name]
  if (!lines) return null
  return (
    <svg aria-hidden data-face={name} viewBox="0 0 24 24" className="size-7 shrink-0" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="12" r="10" />
      <path d={lines} />
    </svg>
  )
}
