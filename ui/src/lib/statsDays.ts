import { dayKey } from '@/components/ui/filter'
import type { Tally } from '@/types'

export type Unit = 'day' | 'week' | 'month' | 'year'
/** A bar over the days `from` to `to`, both counted, as 'YYYY-MM-DD'. */
export interface Stretch extends Tally {
  from: string
  to: string
}

const at = (key: string) => {
  const [year, month, day] = key.split('-').map(Number)
  return new Date(year, month - 1, day)
}
const later = (date: Date, days: number) => new Date(date.getFullYear(), date.getMonth(), date.getDate() + days)
/** Whole days between two days; a day of 23 or 25 hours is one too. */
const between = (from: string, to: string) => Math.round((at(to).getTime() - at(from).getTime()) / 86400000) + 1

/** The most bars that still can be told apart in the smallest window. */
const MOST = 62

const NEXT: Record<Unit, (start: Date) => Date> = {
  day: (start) => later(start, 1),
  // Monday first, as in the calendar of the filters.
  week: (start) => later(start, 7 - ((start.getDay() + 6) % 7)),
  month: (start) => new Date(start.getFullYear(), start.getMonth() + 1, 1),
  year: (start) => new Date(start.getFullYear() + 1, 0, 1),
}

/** The days with pictures as bars over the time asked for (`from`, `to`, '' where it is open), the
 * empty ones between them too. Over a longer time a bar is a week, a month or a year, and the time
 * goes from the first picture to the last. */
export function spread(days: (Tally & { day: string })[], from: string, to: string): { unit: Unit; bars: Stretch[] } {
  if (!days.length) return { unit: 'day', bars: [] }
  const first = days[0].day
  const last = days[days.length - 1].day
  let start = from || first
  let end = to || last
  if (between(start, end) > MOST) [start, end] = [first, last]
  const long = between(start, end)
  const unit: Unit = long <= MOST ? 'day' : long <= MOST * 7 ? 'week' : long <= MOST * 30 ? 'month' : 'year'
  const bars: Stretch[] = []
  let next = 0
  for (let begin = at(start); dayKey(begin) <= end; begin = NEXT[unit](begin)) {
    const until = dayKey(later(NEXT[unit](begin), -1))
    const bar = { from: dayKey(begin), to: until < end ? until : end, made: 0, picked: 0, rejected: 0 }
    for (; next < days.length && days[next].day <= bar.to; next++) {
      bar.made += days[next].made
      bar.picked += days[next].picked
      bar.rejected += days[next].rejected
    }
    bars.push(bar)
  }
  return { unit, bars }
}
