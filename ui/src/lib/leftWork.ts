/** The editors that hold a picture on the server (Anatomy, Text) by the picture they were left on: come
 * back to, it is as it was, however many others were open meanwhile. The server holds six pictures of each:
 * one it has let go of is opened there anew by the editor, and what the user made is put on it. */
export function leftWork<T extends { shown: string }>() {
  const kept = new Map<string, T>()
  return {
    leave: (picture: string, work: T) => {
      kept.delete(picture)
      kept.set(picture, work)
    },
    /** What was left on that version of the picture; a newer version is opened anew. */
    back: (picture: string, shown: string) => {
      const work = kept.get(picture)
      kept.delete(picture)
      return work && work.shown === shown ? work : null
    },
    /** The work left that is asked for: an answer may come for a picture no longer open. */
    find: (mine: (work: T) => boolean) => [...kept.values()].find(mine),
    /** That answer put into the work left. */
    change: (mine: (work: T) => boolean, next: (work: T) => T) => {
      for (const [picture, work] of kept) if (mine(work)) kept.set(picture, next(work))
    },
  }
}
