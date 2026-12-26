/** The editors that hold a picture on the server (Anatomy, Text) by the picture they were left on: come
 * back to, it is as it was. The server holds six pictures of each, so no more than a few are kept here. */
export function leftWork<T extends { shown: string }>(most = 3) {
  const kept = new Map<string, T>()
  return {
    leave: (picture: string, work: T) => {
      kept.delete(picture)
      kept.set(picture, work)
      for (const oldest of [...kept.keys()].slice(0, -most)) kept.delete(oldest)
    },
    /** What was left on that version of the picture; a newer version is opened anew. */
    back: (picture: string, shown: string) => {
      const work = kept.get(picture)
      kept.delete(picture)
      return work && work.shown === shown ? work : null
    },
  }
}
