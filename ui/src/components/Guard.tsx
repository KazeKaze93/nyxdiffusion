import { Component, Fragment, type ErrorInfo, type ReactNode } from 'react'

import { Button, SMALL_OUTLINE } from '@/components/ui/button'
import { t } from '@/lib/i18n'
import { useStore } from '@/store'

/* An error while the page draws itself takes off everything up to the nearest of these. Without one it would
 * take off the whole page. */

interface Props {
  /** The whole page; a station; a strip of the page such as the tray; a window over it, which is closed. */
  place: 'page' | 'station' | 'strip' | 'window'
  /** What is drawn in it: another one is tried anew. */
  of?: string
  /** Closes the window: what opens it is taken back before it is drawn again. */
  close?: () => void
  children: ReactNode
}
interface State {
  error: Error | null
  /** How many times it was drawn anew. */
  tries: number
  of?: string
}

/** A window that fails again at once after it was closed stays away until the page is loaded anew. */
const AT_ONCE_MS = 1000

/** What went wrong, as a report needs it. */
const said = (error: Error) => String(error?.stack || error?.message || error)

export class Guard extends Component<Props, State> {
  state: State = { error: null, tries: 0, of: this.props.of }
  private closedAt = 0

  static getDerivedStateFromError(error: unknown): Partial<State> {
    return { error: error instanceof Error ? error : new Error(String(error)) }
  }
  static getDerivedStateFromProps(props: Props, state: State): Partial<State> | null {
    return props.of === state.of ? null : { of: props.of, error: null }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error(error, info.componentStack)
    if (this.props.place !== 'window') return
    const again = performance.now() - this.closedAt < AT_ONCE_MS
    this.closedAt = performance.now()
    this.props.close?.()
    useStore.setState({ error: t('A window was closed by an error in the program: {0}. Everything else goes on working.', error.message || String(error)) })
    if (!again) this.again()
  }

  again = () => this.setState(({ tries }) => ({ error: null, tries: tries + 1 }))

  render() {
    const { error, tries } = this.state
    const { place, children } = this.props
    if (!error) return <Fragment key={tries}>{children}</Fragment>
    if (place === 'window') return null
    if (place === 'strip')
      return (
        <div role="alert" className="flex min-h-10 shrink-0 items-center gap-3 border-y bg-card px-4 text-xs">
          <span className="min-w-0 truncate" title={said(error)}>{t('This part of the page stopped: {0}', error.message)}</span>
          <button type="button" className={SMALL_OUTLINE} onClick={this.again}>{t('Show it again')}</button>
        </div>
      )
    const whole = place === 'page'
    return (
      <div role="alert" className={whole ? 'flex h-full overflow-y-auto bg-background p-6' : 'flex min-h-0 min-w-0 flex-1 overflow-y-auto p-6'}>
        <div className="m-auto flex w-full max-w-xl flex-col gap-3 text-sm">
          <h2 className="text-md font-bold">{whole ? t('The page stopped because of an error in the program') : t('This station stopped because of an error in the program')}</h2>
          <p>{whole ? t('Work in progress goes on without the page. Saved pictures, the prompt and the settings are kept.') : t('The other stations work, and so does what is being made. Saved pictures, the prompt and the settings are kept.')}</p>
          <p className="text-muted-foreground">{t('What was not saved here may be lost. If it happens again, copy the details and report the problem.')}</p>
          <div className="flex flex-wrap gap-2">
            {!whole && <Button onClick={this.again}>{t('Open it again')}</Button>}
            <Button variant={whole ? 'default' : 'outline'} onClick={() => window.location.reload()}>{t('Load the page again')}</Button>
          </div>
          <details className="min-w-0 text-xs text-muted-foreground">
            <summary className="w-fit cursor-pointer">{t('Details')}</summary>
            <pre className="scroll-thin mt-2 max-h-48 select-text overflow-auto whitespace-pre-wrap break-words rounded-md border bg-sunken p-2">{said(error)}</pre>
          </details>
        </div>
      </div>
    )
  }
}
