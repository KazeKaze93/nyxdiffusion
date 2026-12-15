import { play } from '@/lib/sounds'
import { useStore } from '@/store'

/** The sounds that follow the page: a job of this page's time that ends, something kept. A
 * picture picked is played where it is picked (store.mark). */
let following = false
export function followSounds() {
  if (following) return
  following = true
  const states = new Map<string, string>()
  let kept = useStore.getState().kept
  let first = true
  const look = () => {
    const state = useStore.getState()
    for (const job of state.jobs) {
      const before = states.get(job.id)
      states.set(job.id, job.state)
      // Jobs already over when the page opened say nothing; nor does one cancelled.
      if (first || before === undefined || before === job.state) continue
      if (before === 'done' || before === 'failed' || before === 'cancelled') continue
      if (job.state === 'done') play('done')
      else if (job.state === 'failed') play('failed')
    }
    first = false
    if (state.kept > kept) play('keep')
    kept = state.kept
  }
  look()
  useStore.subscribe(look)
}
