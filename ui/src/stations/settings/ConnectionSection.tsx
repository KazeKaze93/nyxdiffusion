import { useEffect, useState } from 'react'

import { api } from '@/api'
import { Button } from '@/components/ui/button'
import { ToggleGroup } from '@/components/ui/controls'
import { FIELD, Labeled } from '@/components/Sheet'
import { t } from '@/lib/i18n'
import type { ProxyMode, ProxyState } from '@/types'

/** The proxy the program downloads through: the system's, one of one's own, or none. */
export function ConnectionSection() {
  const [kept, setKept] = useState<ProxyState | null>(null)
  const [mode, setMode] = useState<ProxyMode>('system')
  const [address, setAddress] = useState('')
  const [name, setName] = useState('')
  const [password, setPassword] = useState<string | null>(null) // null: the one kept stays
  const [busy, setBusy] = useState<'' | 'keep' | 'check'>('')
  const [said, setSaid] = useState<{ ok: boolean; text: string } | null>(null)
  const take = (state: ProxyState) => {
    setKept(state)
    setMode(state.mode)
    setAddress(state.address)
    setName(state.name)
    setPassword(null)
  }
  const read = () => void api.proxy().then(take, (error: Error) => setSaid({ ok: false, text: error.message }))
  useEffect(read, [])

  const keep = async (body: Parameters<typeof api.setProxy>[0]) => {
    setBusy('keep')
    setSaid(null)
    try {
      take(await api.setProxy(body))
    } catch (error) {
      setSaid({ ok: false, text: (error as Error).message })
    }
    setBusy('')
  }
  const choose = (next: ProxyMode) => {
    setMode(next)
    setSaid(null)
    // One's own begins with an address: until it is saved, what is kept stays in force.
    if (next !== 'own' || kept?.address) void keep({ mode: next })
  }
  const check = async () => {
    setBusy('check')
    setSaid(null)
    try {
      const answer = await api.checkProxy()
      setSaid(answer.ok ? { ok: true, text: t('Hugging Face answers.') } : { ok: false, text: answer.error ?? '' })
    } catch (error) {
      setSaid({ ok: false, text: (error as Error).message })
    }
    setBusy('')
  }
  if (!kept) return said ? <div className="flex flex-col items-start gap-2 text-sm"><p role="alert" className="text-destructive">{said.text}</p><Button variant="outline" onClick={read}>{t('Try again')}</Button></div> : null
  const written = address.trim() !== kept.address || name.trim() !== kept.name || password !== null
  const unsaved = mode === 'own' && (kept.mode !== 'own' || written)
  const system = kept.system
  return (
    <section className="flex max-w-xl flex-col gap-4" data-setting="proxy">
      <div className="flex flex-col items-start gap-2">
        <h3 className="text-sm font-semibold">{t('Proxy')}</h3>
        <ToggleGroup
          label={t('Proxy')}
          value={mode}
          onValueChange={choose}
          items={[
            { value: 'system', label: t('From the system') },
            { value: 'own', label: t('Own address') },
            { value: 'off', label: t('No proxy') },
          ]}
        />
        <p className="text-xs leading-snug text-muted-foreground">
          {t('For the Catalog, models, fonts, tags, updates and the Python packages.')}</p>
      </div>
      {kept.lost && (
        <div className="flex flex-col items-start gap-2">
          <p role="alert" className="text-sm text-destructive">
            {!kept.name ? t('What was set here cannot be read any more. Set it again.')
              : mode === 'own' ? t('The kept password cannot be read by this user on this computer. Type it in again.')
              : t('The kept password of your own proxy cannot be read by this user on this computer. Type it in again under “Own address”.')}
          </p>
          <Button variant="outline" disabled={busy !== ''} onClick={() => void keep({ mode: kept.mode, address: kept.address, name: kept.name, password: '' })}>{t('Do without it')}</Button>
        </div>
      )}
      {mode === 'system' && (
        <p className="text-sm [overflow-wrap:anywhere]">
          {system.address
            ? system.from === 'windows' ? t('Set in Windows: {0}', system.address) : t('Set in the environment variables: {0}', system.address)
            : system.script ? t('Windows gets its proxy from a setup script (PAC), which NyxDiffusion does not read. If downloads fail, enter the address under “Own address”.') : t('The system has no proxy set: downloads go straight.')}
        </p>
      )}
      {mode === 'own' && (
        <form
          className="flex flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault()
            if (unsaved && address.trim()) void keep({ mode: 'own', address: address.trim(), name: name.trim(), ...(password !== null && { password }) })
          }}
        >
          <Labeled label={t('Address')}>
            {(id) => <input id={id} className={FIELD} value={address} maxLength={600} spellCheck={false} autoComplete="off" placeholder="http://host:8080" onChange={(event) => setAddress(event.target.value)} />}
          </Labeled>
          <div className="grid grid-cols-2 gap-3">
            <Labeled label={t('Name, if it asks for one')}>
              {(id) => <input id={id} className={FIELD} value={name} maxLength={255} spellCheck={false} autoComplete="off" onChange={(event) => setName(event.target.value)} />}
            </Labeled>
            <Labeled label={t('Password')}>
              {(id) => <input id={id} type="password" className={FIELD} value={password ?? ''} maxLength={255} autoComplete="new-password" placeholder={kept.password ? t('Password saved') : ''} onChange={(event) => setPassword(event.target.value)} />}
            </Labeled>
          </div>
          <p className="text-xs leading-snug text-muted-foreground">
            {t('Also https:// and socks5://. The password is never shown or written into the logs.')}{' '}
            {kept.plain ? t('It is kept on this computer as plain text: the system has no protected place for it, or did not take it.') : t('It is kept in the protected store of the system.')}</p>
          <div>
            <Button type="submit" variant="outline" busy={busy === 'keep'} disabled={!unsaved || !address.trim()} title={!address.trim() ? t('Write the address first') : undefined}>{t('Save')}</Button>
          </div>
        </form>
      )}
      <div className="flex flex-wrap items-center gap-3 border-t border-divider pt-4">
        <Button variant="outline" busy={busy === 'check'} disabled={unsaved} title={unsaved ? t('Save the address first') : undefined} onClick={() => void check()}>{t('Check the connection')}</Button>
        {said && <p role={said.ok ? 'status' : 'alert'} className={said.ok ? 'text-sm' : 'min-w-0 flex-1 text-sm text-destructive [overflow-wrap:anywhere]'}>{said.text}</p>}
      </div>
    </section>
  )
}
