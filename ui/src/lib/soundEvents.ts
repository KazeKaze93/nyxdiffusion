import { play } from '@/lib/sounds'
import { useStore } from '@/store'

/** The sounds that follow the page: a job of this page's time that ends, something kept. A
 * picture picked is played where it is picked (store.mark). */
/** Work the engine does of itself, nobody having asked for it: half-way pictures carried on, a
 * model made ready, turbo set up. */
const OWN = new Set(['go_on', 'prepare', 'turbo'])

let following = false
export function followSounds() {
  if (following) return
  following = true
  const states = new Map<string, string>()
  let kept = useStore.getState().kept
  const look = () => {
    const state = useStore.getState()
    for (const job of state.jobs) {
      const before = states.get(job.id)
      states.set(job.id, job.state)
      // A job first seen says nothing (those over when the page opened), nor one cancelled.
      if (before === undefined || before === job.state || OWN.has(job.kind)) continue
      if (job.state === 'done') play('done')
      else if (job.state === 'failed') play('failed')
    }
    if (state.kept > kept) play('keep')
    kept = state.kept
  }
  look()
  useStore.subscribe(look)
}
