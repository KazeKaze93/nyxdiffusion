import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AudioLines, FileAudio } from 'lucide-react'
import { api } from '@/api'
import { KitInstall } from '@/components/KitInstall'
import { NoModel } from '@/components/NoModel'
import { jobLine } from '@/components/Shell'
import { EmptyState } from '@/components/ui/empty'
import { Button, QUIET_LINK, ReasonButton } from '@/components/ui/button'
import { SeedField } from '@/components/ui/number'
import { lastSeedOf } from '@/lib/numbers'
import type { Seed } from '@/lib/seeds'
import { Field, Select, SliderField, Textarea, ToggleGroup } from '@/components/ui/controls'
import { useVariants, VariantsField } from '@/components/Variants'
import { useStationChoice } from '@/components/ModelPart'
import { useDeleteMade, useMade } from '@/lib/deleteMade'
import { t } from '@/lib/i18n'
import { SPEECH_KITS } from '@/lib/kits'
import { goneOf, paramsOf, saidTaken } from '@/lib/made'
import { cn } from '@/lib/utils'
import { useStore } from '@/store'
import type { AudioOptions, Picture, Sheet } from '@/types'
import { readyVoice, soundTitle, SoundBatch, useSoundPlayer, Volume } from './SoundTable'

const FORM_KEY = 'nyxdiffusion.audio.form'

type Mode = 'sound' | 'speech'
/** What a speech engine knows, said under its text. */
const KNOWS: Record<string, string> = {
  voxcpm2: t('30 languages, told by the text itself: English, Russian, Chinese and others. A long text is said in pieces, in one voice.'),
  supertonic3: t('31 languages, told by the text itself: English, Russian, German and others, but not Chinese. A long text is said in pieces.'),
  omnivoice: t('Over 600 languages, told by the text itself. A long text is said in pieces, in one voice where there is a sample.'),
  qwen3tts: t('10 languages, told by the text itself: English, Russian, Chinese, Japanese, Korean, German, French, Spanish, Italian, Portuguese.'),
  dots_tts: t('Many languages, told by the text itself: English, Russian, German, Spanish, Italian and others. A long text is said in pieces.'),
  qwen3tts_sample: t('10 languages, told by the text itself: English, Russian, Chinese, Japanese, Korean, German, French, Spanish, Italian, Portuguese.'),
}
const BY_TEXT = 'text'
/** A language by its code, in the words of the page. */
const languageName = (code: string) => {
  const name = new Intl.DisplayNames([document.documentElement.lang || 'en'], { type: 'language' }).of(code) ?? code
  return name[0].toUpperCase() + name.slice(1)
}
/** What a voice is made of, for the engines that know only these (their `traits`, in this order). */
const TRAIT_NAMES = [t('Voice type'), t('Age'), t('Pitch'), t('Manner'), t('Accent, in English')]
const TRAITS: Record<string, string> = {
  female: t('Female'), male: t('Male'),
  child: t('Child'), teenager: t('Teenager'), 'young adult': t('Young adult'), 'middle-aged': t('Middle-aged'), elderly: t('Elderly'),
  'very low pitch': t('Very low'), 'low pitch': t('Low'), 'moderate pitch': t('Moderate'), 'high pitch': t('High'), 'very high pitch': t('Very high'),
  whisper: t('Whisper'),
  'american accent': t('American'), 'australian accent': t('Australian'), 'british accent': t('British'), 'canadian accent': t('Canadian'), 'chinese accent': t('Chinese'),
  'indian accent': t('Indian'), 'japanese accent': t('Japanese'), 'korean accent': t('Korean'), 'portuguese accent': t('Portuguese'), 'russian accent': t('Russian'),
}
const ANY = 'any'
/** The Select's value for "no sample" (a Select has no empty value). */
const NO_SAMPLE = 'none'

interface Form {
  mode: Mode
  /** The model of sounds and music, and the one that speaks: each mode keeps its own. */
  model: string
  speaker: string
  /** What is said, how, and the sound whose voice it is, '' for none. */
  text: string
  voice: string
  /** The ready voice chosen for each engine that has them, by its family. */
  ready: Record<string, string>
  sample: string
  /** What is said in a sample, by its id. */
  words: Record<string, string>
  traits: string[]
  /** The language the text is said in, for the engines it can be named to; '' by the text. */
  spoken: string
  prompt: string
  lyrics: string
  seconds: number
  seed: Seed
  bpm: number
  key: string
  language: string
  meter: string
}

const modelsOf = (sound: AudioOptions, mode: Mode) => {
  const those = sound.models.filter((one) => sound.families[one.family].speech === (mode === 'speech'))
  // The first is the usual one: of the speech engines one that speaks at once, in the language of the page, takes any
  // voice without asking for the words of a sample, and is told in words how.
  const easy = ({ family }: { family: string }) => {
    const { needs, speaks, hears, words, told } = sound.families[family]
    const reads = !speaks.length || speaks.includes(document.documentElement.lang.split('-')[0] || 'en')
    return (needs ? 0 : 8) + (reads ? 4 : 0) + (hears && words !== 'must' ? 2 : 0) + (told === true ? 1 : 0)
  }
  return mode === 'speech' ? those.sort((a, b) => easy(b) - easy(a)) : those
}

function startForm(sound: AudioOptions): Form {
  const [model, speaker] = (['sound', 'speech'] as const).map((mode) => modelsOf(sound, mode)[0])
  const defaults = model ? sound.families[model.family].defaults : { seconds: 10 } as AudioOptions['families'][string]['defaults']
  const usual: Form = {
    mode: model || !speaker ? 'sound' : 'speech', model: model?.name ?? '', speaker: speaker?.name ?? '', text: '', voice: '', ready: {}, sample: '', words: {}, traits: [], spoken: '', prompt: '', lyrics: '', seconds: defaults.seconds, seed: -1,
    bpm: defaults.bpm ?? 120, key: defaults.key ?? 'C major', language: defaults.language ?? 'en', meter: defaults.meter ?? '4',
  }
  try {
    const kept = JSON.parse(localStorage.getItem(FORM_KEY) || 'null') as Partial<Form> | null
    if (!kept) return usual
    const merged = { ...usual, ...kept }
    if (!modelsOf(sound, 'sound').some((one) => one.name === merged.model)) merged.model = usual.model
    if (!modelsOf(sound, 'speech').some((one) => one.name === merged.speaker)) merged.speaker = usual.speaker
    return merged
  } catch {
    return usual
  }
}

/** The file types a sound is taken from: any sound, and films for their sound. */
export const SOUND_FILES = 'audio/*,video/*,.flac,.ogg,.opus,.m4a,.wav,.mp3,.mkv,.webm'

/** As the server counts them: an emoji is one. */
const charactersOf = (text: string) => [...text].length

/** Said under a field whose text is longer than the model is given: nothing of it is dropped in silence. */
function TooLong({ text, most }: { text: string; most: number }) {
  const long = charactersOf(text)
  return long > most ? <p role="status" className="text-xs text-destructive">{t('{0} characters, {1} at most: shorten it.', long, most)}</p> : null
}

export function AudioStation() {
  const sound = useStore((state) => state.options?.audio)
  const jobs = useStore((state) => state.jobs)
  const { watchJobs, cancel, setStationModel, showSettings } = useStore.getState()
  const [count, setCount] = useVariants('audio', sound?.most)

  const [form, setFormState] = useState<Form | null>(() => (sound ? startForm(sound) : null))
  const [found, setSheets] = useState<Sheet[] | null>(null)
  const [error, setError] = useState('')
  const [taking, setTaking] = useState(false)
  const [listening, setListening] = useState(false)
  const file = useRef<HTMLInputElement>(null)
  const player = useSoundPlayer()
  const voiceFile = useRef<HTMLInputElement>(null)
  const modelName = (form?.mode === 'speech' ? form.speaker : form?.model) ?? ''
  useEffect(() => {
    if (modelName) setStationModel('audio', modelName)
  }, [modelName, setStationModel])
  // A model that came since (a download, a new look) is chosen where there was none.
  useEffect(() => {
    if (!sound) return
    setFormState((was) => {
      if (!was) return startForm(sound)
      const [model, speaker] = [was.model || (modelsOf(sound, 'sound')[0]?.name ?? ''), was.speaker || (modelsOf(sound, 'speech')[0]?.name ?? '')]
      return model === was.model && speaker === was.speaker ? was : { ...was, model, speaker }
    })
  }, [sound])
  const setForm = (changes: Partial<Form> | ((was: Form) => Partial<Form>)) =>
    setFormState((was) => {
      if (!was) return was
      const next = { ...was, ...(typeof changes === 'function' ? changes(was) : changes) }
      localStorage.setItem(FORM_KEY, JSON.stringify(next))
      return next
    })
  useStationChoice('audio', sound && form ? modelsOf(sound, form.mode).map((one) => one.name) : [], (name) => setForm(form?.mode === 'speech' ? { speaker: name } : { model: name }))
  const madeChanged = useMade((state) => state.changed)
  const load = useCallback(() => {
    api.sounds().then(({ sheets }) => setSheets(sheets), (failed: Error) => setError(failed.message))
  }, [])
  // The sounds are read again whenever a job of sounds makes one more or ends.
  const soundsMade = jobs.filter((job) => job.kind === 'audio').map((job) => `${job.id}:${job.done}:${job.state}`).join(',')
  useEffect(() => {
    load()
  }, [load, soundsMade, madeChanged])

  const all = useMemo(() => (found ?? []).flatMap((sheet) => sheet.pictures), [found])
  const heard = useMemo(() => new Map(all.map((one) => [one.id, one])), [all])
  const deleting = useDeleteMade('data-sound', all, (ids) => ids.includes(player.id) && player.empty())

  if (!sound || !form) return <main className="flex-1" />
  const speaking = form.mode === 'speech'
  const here = modelsOf(sound, form.mode)
  const model = here.find((one) => one.name === modelName) ?? here[0]
  const family = model && sound.families[model.family]
  const [shortest, longest] = family?.seconds ?? [1, 1]
  const ready = family?.voices.find((one) => one === form.ready[model.family]) ?? family?.voices.find((one) => family.tongues[one] === document.documentElement.lang.split('-')[0]) ?? family?.voices[0]
  // Where a voice speaks one language only, the language is chosen first and leaves its own voices.
  const tongue = ready && family?.tongues[ready]
  const voices = tongue ? family.voices.filter((one) => family.tongues[one] === tongue) : family?.voices ?? []
  const spoken = family?.named && family.speaks.includes(form.spoken) ? form.spoken : ''
  const seconds = Math.min(longest, Math.max(shortest, form.seconds))
  const long = speaking ? charactersOf(form.text) > sound.mostSpeech
    : charactersOf(form.prompt) > sound.mostText || (family?.lyrics === true && charactersOf(form.lyrics) > sound.mostText)
  const sheets = found ?? []
  const nameOf = (id: string) => { const one = heard.get(id); return one ? soundTitle(one) : '' }
  // Until the sounds are read the sample stands as it was kept; one that is gone is no sample.
  const sample = family?.hears && (!found || heard.has(form.sample)) ? form.sample : ''
  // The words of a sample that was said here are known; those of any other are asked for.
  const from = String((heard.get(sample)?.params as { family?: string } | undefined)?.family ?? '')
  // Only the beginning of a long sample is listened to, so words of the whole of it would mislead.
  const sampled = heard.get(sample)
  const wordless = Boolean(family?.words && sample && (sampled?.audio?.seconds ?? sampled?.video?.seconds ?? 0) > sound.wordsSeconds)
  const askWords = Boolean(family?.words && sample && !wordless && !sound.families[from]?.speech)
  // Why nothing can be made yet, the first of it.
  const why = speaking && family?.needs && !sample ? t('Choose a voice sample: this engine speaks in the voice of a sound.')
    : speaking && wordless && family?.words === 'must' ? t('This engine takes a voice sample of {0} seconds at most: choose a shorter one.', sound.wordsSeconds)
    : !(speaking ? form.text : form.prompt).trim() ? (speaking ? t('Write the text to be said.') : t('Write what the sound should be.'))
    : long ? t('The text is too long: shorten it.') : ''
  const takeIn = async (chosen: File | undefined, asVoice = false) => {
    if (!chosen) return
    setError('')
    setTaking(true)
    try {
      const { sound: added } = await api.addSound(chosen, chosen.name)
      load()
      if (asVoice) setForm({ sample: added.id })
    } catch (failed) {
      setError((failed as Error).message)
    } finally {
      setTaking(false)
      if (file.current) file.current.value = ''
      if (voiceFile.current) voiceFile.current.value = ''
    }
  }
  const writeDown = async () => {
    setError('')
    setListening(true)
    try {
      const { text } = await api.wordsIn(sample)
      setForm((was) => ({ words: { ...was.words, [sample]: text.slice(0, 2000) } }))
    } catch (failed) {
      setError((failed as Error).message)
    } finally {
      setListening(false)
    }
  }
  // The engine in use may not listen to a sample: then the first that does takes its place.
  const hearing = modelsOf(sound, 'speech').filter((one) => sound.families[one.family].hears)
  const takeVoice = (one: Picture) =>
    setForm({ mode: 'speech', sample: one.id, ...(hearing.some((engine) => engine.name === form.speaker) ? {} : { speaker: hearing[0].name }) })
  const speaks = (one: Picture) => {
    const { family, seconds } = paramsOf(one)
    return sound.families[family ?? '']?.speech ?? seconds === undefined
  }
  const whyNotUse = (one: Picture) => (modelsOf(sound, speaks(one) ? 'speech' : 'sound').length ? ''
    : speaks(one) ? t('There is no speech engine here to use them with.') : t('There is no audio model here to use them with.'))
  /** The words and settings of a sound in the form, with what stood in it before kept for Undo. */
  const use = async (one: Picture) => {
    const made = paramsOf(one)
    const speech = speaks(one)
    const gone = await goneOf([made.sample])
    const name = String(made.model)
    const known = modelsOf(sound, speech ? 'speech' : 'sound').some((other) => other.name === name)
    const of = sound.families[made.family ?? '']
    const missing = [!known && name, made.sample && gone.has(made.sample) && t('Voice sample')].filter((lost): lost is string => !!lost)
    const from = made.sample && !gone.has(made.sample) ? made.sample : ''
    const instrumental = made.lyrics?.trim().toLowerCase() === '[instrumental]'
    setForm((was) => ({
      mode: speech ? 'speech' : 'sound', seed: made.seed ?? -1,
      ...(speech ? {
        text: made.prompt ?? '', ...(known ? { speaker: name } : {}), sample: from, spoken: made.language ?? '',
        voice: of?.traits.length ? was.voice : made.voice ?? '', traits: of?.traits.length ? (made.voice ?? '').split(', ').filter(Boolean) : was.traits,
        ...(made.speaker && made.family ? { ready: { ...was.ready, [made.family]: made.speaker } } : {}),
        ...(from && made.words ? { words: { ...was.words, [from]: made.words } } : {}),
      } : {
        prompt: made.prompt ?? '', ...(known ? { model: name } : {}), seconds: made.seconds ?? was.seconds,
        ...(made.lyrics !== undefined ? { lyrics: instrumental ? '' : made.lyrics } : {}),
        ...(made.bpm ? { bpm: made.bpm, key: made.key ?? was.key, language: made.language ?? was.language, meter: made.meter ?? was.meter } : {}),
      }),
    }))
    const kept = form
    saidTaken(missing, () => {
      localStorage.setItem(FORM_KEY, JSON.stringify(kept))
      setFormState(kept)
    })
  }
  const soundJobs = jobs.filter((job) => job.kind === 'audio' && (job.state === 'waiting' || job.state === 'running'))
  const now = soundJobs.find((job) => job.state === 'running') ?? soundJobs[0]
  const make = async () => {
    if (!model || !family) return
    setError('')
    try {
      await api.makeAudio(speaking ? {
        model: model.name, prompt: form.text, count, seed: form.seed,
        ...(!family.told || (sample && family.told === 'alone') ? {} : { voice: family.traits.length ? family.traits.flat().filter((one) => form.traits.includes(one)).join(', ') : form.voice }),
        ...(family.hears ? { sample } : {}),
        ...(askWords ? { words: form.words[sample] ?? '' } : {}),
        ...(ready && !sample ? { speaker: ready } : {}),
        ...(spoken ? { language: spoken } : {}),
      } : {
        model: model.name, prompt: form.prompt, seconds, count, seed: form.seed,
        ...(family.lyrics ? { lyrics: form.lyrics } : {}),
        ...(family.tune ? { bpm: form.bpm, key: form.key, language: form.language, meter: form.meter } : {}),
      })
      watchJobs()
    } catch (failed) {
      setError((failed as Error).message)
    }
  }
  return (
    <div className="flex min-h-0 flex-1">
      <aside aria-label={t('The sound to make')} className="scroll-thin flex w-80 shrink-0 flex-col gap-3 overflow-y-auto border-r bg-background p-3">
        <ToggleGroup label={t('What to make')} columns={2} value={form.mode} onValueChange={(mode) => setForm({ mode })}
          items={[{ value: 'sound', label: t('Sounds and music') }, { value: 'speech', label: t('Speech') }]} />
        {error && !family && <p role="alert" className="text-xs text-destructive">{error}</p>}
        {!family ? (
          speaking ? (
            <>
              {SPEECH_KITS.slice(0, 2).map((id, index) => <KitInstall key={id} id={id} under={index > 0} />)}
              <button type="button" className={cn(QUIET_LINK, 'self-start text-xs')} onClick={() => showSettings('models')}>{t('More speech engines')}</button>
            </>
          ) : (
            <div className="flex flex-col gap-2 text-xs text-muted-foreground">
              <p>{t('There is no audio model here. Put one in the diffusion models or checkpoints folder, with its text encoder beside it.')}</p>
              <p>{t('Made here: Stable Audio 3 and Open for sounds and music, ACE-Step 1.5, MiniMax Music 3 and YuE2 for songs.')}</p>
              <KitInstall id="sound-stable" />
              <KitInstall id="song-minimax" under />
              <NoModel purpose="text-to-audio" className="py-1" />
            </div>
          )
        ) : (
        <>
        {speaking ? (
          <>
            <Field label={t('Text')} hint={KNOWS[model.family] ?? (family.speaks.length ? t('Speaks: {0}. A long text is said in pieces.', family.speaks.map(languageName).join(', ')) : undefined)}>
              <Textarea aria-label={t('Text')} value={form.text} rows={8} onChange={(event) => setForm({ text: event.target.value })}
                placeholder={t('e.g. {0}', t('Good evening. Tonight we go up to the lighthouse.'))} />
              <TooLong text={form.text} most={sound.mostSpeech} />
            </Field>
            {(tongue || family.named) && (
              <Field label={t('Language')}>
                <Select label={t('Language')} value={tongue || spoken || BY_TEXT} options={[...(tongue ? [] : [BY_TEXT]), ...family.speaks]}
                  renderOption={(one) => (one === BY_TEXT ? t('By the text') : languageName(one))}
                  onValueChange={(one) => setForm(tongue
                    ? { ready: { ...form.ready, [model.family]: family.voices.find((voice) => family.tongues[voice] === one) ?? ready } }
                    : { spoken: one === BY_TEXT ? '' : one })} />
              </Field>
            )}
            {ready && !sample && (
              <Field label={t('Voice preset')}>
                <Select label={t('Voice preset')} value={ready} options={voices} renderOption={readyVoice}
                  onValueChange={(voice) => setForm({ ready: { ...form.ready, [model.family]: voice } })} />
              </Field>
            )}
            {family.hears && (
            <Field label={t('Voice sample')} hint={t('The text is said in the voice of this sound: its first 30 seconds are listened to. Take only a voice you may use.')}>
              <Select label={t('Voice sample')} value={sample || NO_SAMPLE} options={[NO_SAMPLE, ...heard.keys()]}
                renderOption={(id) => (id === NO_SAMPLE ? (family.needs ? t('Choose a sound') : ready ? t('None: a ready voice') : t('None')) : nameOf(id))}
                onValueChange={(id) => setForm({ sample: id === NO_SAMPLE ? '' : id })} />
              <input ref={voiceFile} type="file" accept={SOUND_FILES} hidden aria-label={t('A voice file')} onChange={(event) => void takeIn(event.target.files?.[0], true)} />
              <Button variant="outline" size="sm" className="mt-1.5 w-full" disabled={taking} onClick={() => voiceFile.current?.click()}>
                {taking ? t('Adding the sound…') : t('A voice from a file…')}
              </Button>
            </Field>
            )}
            {wordless && family.words !== 'must' && (
              <p data-wordless className="text-xs leading-snug text-muted-foreground">{t('The sample is longer than {0} seconds, so the words said in it are not used: the voice is taken by the sound alone. With a shorter sample it comes out closer.', sound.wordsSeconds)}</p>
            )}
            {askWords && (
              <Field label={t('Words of the sample')} hint={family.words === 'must'
                ? t('What is said in it, word for word: this engine copies a voice only by its words. 30 seconds at most.')
                : t('What is said in it, word for word: the voice comes out closer. Empty: by the sound alone.')}>
                <Textarea aria-label={t('Words of the sample')} value={form.words[sample] ?? ''} maxLength={2000} rows={2}
                  onChange={(event) => setForm({ words: { ...form.words, [sample]: event.target.value } })} />
                {sound.hearing && (
                  <Button variant="outline" size="sm" className="mt-1.5 w-full" disabled={listening} onClick={() => void writeDown()}>
                    {listening ? t('Listening…') : t('Write down what is said')}
                  </Button>
                )}
              </Field>
            )}
            {family.traits.length > 0 && !sample && (
              <div className="grid grid-cols-2 items-end gap-2">
                {family.traits.map((kind, index) => (
                  <Field key={kind[0]} label={TRAIT_NAMES[index]}>
                    <Select label={TRAIT_NAMES[index]} value={kind.find((one) => form.traits.includes(one)) ?? ANY} options={[ANY, ...kind]}
                      renderOption={(one) => (one === ANY ? t('Any') : (TRAITS[one] ?? one))}
                      onValueChange={(one) => setForm({ traits: [...form.traits.filter((other) => !kind.includes(other)), ...(one === ANY ? [] : [one])] })} />
                  </Field>
                ))}
              </div>
            )}
            {family.told && !family.traits.length && !(sample && family.told === 'alone') && (
            <Field label={sample || ready ? t('How to speak') : t('Voice description')}
              hint={sample ? t('The mood and the pace, in your own words. Empty: as in the sample.')
                : ready ? t('The mood and the pace, in your own words. Empty: in the voice’s own way.')
                : t('Who speaks and how, in your own words. Empty: the model picks a voice, another one for each seed.')}>
              <Textarea aria-label={sample || ready ? t('How to speak') : t('Voice description')} value={form.voice} maxLength={500} rows={2} onChange={(event) => setForm({ voice: event.target.value })}
                placeholder={t('e.g. {0}', sample || ready ? t('a little faster, cheerful') : t('an old man, warm and slow'))} />
            </Field>
            )}
          </>
        ) : (
          <>
        <Field
          label={family.lyrics ? t('Music style') : family.speaks.length ? t('What it sounds like, in English or Chinese') : t('What it sounds like')}
          hint={!family.lyrics ? t('The sound, where it is, what makes it.')
            : family.tune ? t('The kind of music, the instruments, the voice and the mood.')
            : t('The kind of music, the instruments, the voice and the mood; the tempo, key and language too.')}
        >
          <Textarea
            aria-label={family.lyrics ? t('Music style') : t('What it sounds like')}
            value={form.prompt}
            onChange={(event) => setForm({ prompt: event.target.value })}
            rows={4}
            placeholder={family.lyrics ? t('e.g. {0}', t('Warm acoustic folk, fingerpicked guitar, soft vocals, hopeful.')) : t('e.g. {0}', t('Heavy rain on a tin roof, distant thunder.'))}
          />
          <TooLong text={form.prompt} most={sound.mostText} />
        </Field>
        {family.lyrics && (
          <Field label={t('Words of the song')} hint={[family.alwaysSings ? t('Parts in brackets: [verse], [chorus], [bridge].')
            : t('Parts in brackets: [verse], [chorus], [bridge]. Empty: an instrumental.'),
            family.sings.length > 0 && t('Sings best in: {0}.', family.sings.map(languageName).join(', '))].filter(Boolean).join(' ')}>
            <Textarea
              aria-label={t('Words of the song')}
              value={form.lyrics}
              onChange={(event) => setForm({ lyrics: event.target.value })}
              rows={7}
              placeholder={t('e.g. {0}', t('[verse]\nMorning light across the river\n\n[chorus]\nLet the day go easy now'))}
            />
            {family.alwaysSings && <p className="text-2xs text-muted-foreground">{t('This model always sings: without words it makes up its own.')}</p>}
            <TooLong text={form.lyrics} most={sound.mostText} />
          </Field>
        )}
        <SliderField label={t('Duration')} value={seconds} min={shortest} max={longest} step={shortest >= 10 ? 5 : 1}
          format={(value) => t('{0} s', value.toFixed(0))} onChange={(value) => setForm({ seconds: value })} />
        {/* Those that plan the song themselves end it where they see fit. */}
        {family.lyrics && !family.tune && <p className="-mt-1 text-2xs text-muted-foreground">{t('The song may end before this length.')}</p>}
        {family.tune && (
          <>
            <SliderField label={t('Beats per minute')} value={form.bpm} min={40} max={240} step={1} format={(value) => String(value)}
              onChange={(bpm) => setForm({ bpm })} />
            <div className="grid grid-cols-[1.5fr_1fr_1fr] items-end gap-2">
              <Field label={t('Key')}>
                <Select label={t('Key')} value={form.key} options={sound.keys} onValueChange={(key) => setForm({ key })} />
              </Field>
              <Field label={t('Beats per bar')}>
                <Select label={t('Beats per bar')} value={form.meter} options={sound.meters} onValueChange={(meter) => setForm({ meter })} />
              </Field>
              <Field label={t('Language')}>
                <Select label={t('Language')} value={form.language} options={sound.languages} onValueChange={(language) => setForm({ language })} />
              </Field>
            </div>
          </>
        )}
          </>
        )}
        <Field label={t('Model')}>
          <Select label={t('Model')} value={model.name} options={here.map((one) => one.name)} onValueChange={(name) => setForm(speaking ? { speaker: name } : { model: name })} />
          {speaking && <button type="button" className={cn(QUIET_LINK, 'mt-1.5 text-xs')} onClick={() => showSettings('models')}>{t('More speech engines')}</button>}
        </Field>
        <Field label={t('Seed')} hint={t('Empty: a new one each time. Each sound of a batch takes the next one.')}>
          <SeedField value={form.seed} last={lastSeedOf(sheets)} onChange={(seed) => setForm({ seed })} />
        </Field>
        <div className="sticky -bottom-3 -mx-3 -mb-3 mt-auto flex flex-col gap-2 border-t bg-background p-3">
        {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
        <VariantsField value={count} onChange={setCount} most={sound.most} className="justify-between" />
        <ReasonButton onClick={() => void make()} reason={why}>
          {t('Generate {0} {0|sound|sounds}', count)}
        </ReasonButton>
        </div>
        </>
        )}
      </aside>
      <main aria-label={t('Sounds')} className="scroll-thin min-w-0 flex-1 overflow-y-auto pb-4">
        <div className="sticky top-0 z-10 flex min-h-11 items-center gap-3 border-b bg-background px-4 py-1">
          {now ? (
            <div role="status" className="flex min-w-0 flex-1 items-center gap-2 text-xs tabular-nums">
              <span className="min-w-0 truncate">{jobLine(now, jobs)}</span>
              <Button variant="outline" size="sm" onClick={() => void cancel(now.id)}>{t('Cancel')}</Button>
            </div>
          ) : <span className="flex-1" />}
          {sheets.length > 0 && <Volume player={player} />}
          <input ref={file} type="file" accept={SOUND_FILES} hidden aria-label={t('A sound file')} onChange={(event) => void takeIn(event.target.files?.[0])} />
          <Button variant="ghost" size="sm" disabled={taking} onClick={() => file.current?.click()}>
            <FileAudio aria-hidden />
            {taking ? t('Adding the sound…') : t('Add a sound file')}
          </Button>
        </div>
        {!found ? null : sheets.length === 0 ? (
          <EmptyState icon={AudioLines} title={t('No sounds yet')}>{t('The sounds you make come here, newest first.')}</EmptyState>
        ) : (
          sheets.map((sheet, index) => <SoundBatch key={sheet.id} sheet={sheet} newest={index === 0} player={player} deleting={deleting}
            onVoice={hearing.length ? takeVoice : undefined} voiceOf={nameOf} onUse={(one) => void use(one)} whyNotUse={whyNotUse} />)
        )}
        <audio ref={player.element} hidden />
        {deleting.dialog}
      </main>
    </div>
  )
}
