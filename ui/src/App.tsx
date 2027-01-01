import { useEffect, useRef, useState } from 'react'

import { readWatching } from '@/lib/watching'

import { keepOwnMenus } from './lib/ownMenus'
import { PictureMenu } from './components/PictureMenu'
import { DeletePictures } from '@/lib/deletePictures'
import { KeyWindow } from './components/KeyWindow'
import { Message, TopBar, Tray } from './components/Shell'
import { Collage } from './components/Collage'
import { FixPalette } from './components/FixPalette'
import { Guard } from './components/Guard'
import { Rail } from './components/Rail'
import { useOwnThemeAtStart } from './stations/settings/LookSection'
import { ComicPage } from './components/ComicPage'
import { DraftPost } from './components/DraftPost'
import { FileReading } from './components/FileReading'
import { pastedElsewhere } from './components/PicturePicker'
import { Tips } from './components/Tips'
import { QuickFind } from './components/QuickFind'
import { Viewer } from './components/Viewer'
import { CatalogStation } from './stations/civitai/CatalogStation'
import { CompareStation } from './stations/compare/CompareStation'
import { AddonToolStation } from './stations/addontool/AddonToolStation'
import { VideoStation } from './stations/video/VideoStation'
import { AudioStation } from './stations/audio/AudioStation'
import { MeshStation } from './stations/mesh/MeshStation'
import { ComposeStation } from './stations/compose/ComposeStation'
import { FixStation } from './stations/fix/FixStation'
import { LetterStation } from './stations/letter/LetterStation'
import { AddonsView } from './stations/addons/AddonsView'
import { AddonStationView } from './stations/addonstation/AddonStationView'
import { MergeView } from './stations/merge/MergeView'
import { SettingsView } from './stations/settings/SettingsView'
import { RecipeReading } from './stations/recipes/RecipeReading'
import { RecipesView } from './stations/recipes/RecipesView'
import { StatsView } from './stations/recipes/StatsView'
import { LibraryView } from './stations/recipes/LibraryView'
import { ExtendStation } from './stations/extend/ExtendStation'
import { InstructStation } from './stations/instruct/InstructStation'
import { LightStation } from './stations/light/LightStation'
import { RedrawStation } from './stations/redraw/RedrawStation'
import { AdjustStation } from './stations/adjust/AdjustStation'
import { FrameStation } from './stations/frame/FrameStation'
import { MotionStation } from './stations/motion/MotionStation'
import { WarpStation } from './stations/warp/WarpStation'
import { RetouchStation } from './stations/retouch/RetouchStation'
import { PixelStation } from './stations/pixel/PixelStation'
import { ColourStation } from './stations/colour/ColourStation'
import { FaceStation } from './stations/face/FaceStation'
import { RepaintStation } from './stations/repaint/RepaintStation'
import { TextStation } from './stations/text/TextStation'
import { reportToApp } from './lib/layer'
import { stationArrives } from './lib/motion'
import { followEnded } from './lib/endedElsewhere'
import { followSounds } from './lib/soundEvents'
import { choosePictures, windowOpen } from './lib/openPictures'
import { sayLibraryMoved } from './lib/libraryPlace'
import { lookRestored } from './lib/restored'
import { followRoom } from './components/RoomMessage'
import { followSaves } from './lib/saving'
import { sayLostKeys } from './lib/lostKeys'
import { sayWhatIsNew } from './lib/releaseNotes'
import { followUpdate } from './lib/update'
import { learnAdultAtFirst } from './lib/adult'
import { followTour } from './lib/tour'
import { ExportHost } from './components/ExportDialog'
import { useStore } from './store'
import { t } from '@/lib/i18n'
import { isFilm, takeFilms } from '@/lib/takeFilms'

/** The stations without the tray: none of them works on the pictures in work. */
const TRAYLESS: string[] = ['stats', 'settings', 'addons', 'civitai', 'merge']

export default function App() {
  const error = useStore((state) => state.error)
  const ready = useStore((state) => state.options !== null)
  const station = useStore((state) => state.station)
  // Another station opens: its content fades in short where it stands; the rail and bar stay.
  const area = useRef<HTMLDivElement>(null)
  const firstStation = useRef(true)
  useEffect(() => {
    if (firstStation.current) {
      firstStation.current = false
      return
    }
    stationArrives(area.current)
  }, [station])
  const fixTool = useStore((state) => state.fixTool)
  useOwnThemeAtStart()
  const over = useStore((state) => state.dragging)
  const [filmOver, setFilmOver] = useState(false)
  const setOver = (dragging: boolean) => useStore.setState({ dragging })

  useEffect(() => {
    void useStore.getState().start()
    reportToApp()
    followSounds()
    followEnded()
    readWatching()
    sayLibraryMoved()
    sayLostKeys()
    void learnAdultAtFirst().catch(() => undefined)
    const [saves, tour, news, update] = [followSaves(), followTour(), sayWhatIsNew(), followUpdate()]
    return () => {
      saves()
      tour()
      news()
      update()
    }
  }, [])
  // Once the engine is there: it is the one that puts a damaged library right.
  useEffect(() => {
    if (!ready) return
    lookRestored()
    return followRoom()
  }, [ready])
  useEffect(() => keepOwnMenus('__TAURI__' in window), [])

  // Back from the folders, where a model may have been put meanwhile.
  useEffect(() => {
    const look = () => void (document.visibilityState === 'visible' && useStore.getState().lookForModels())
    window.addEventListener('focus', look)
    document.addEventListener('visibilitychange', look)
    return () => {
      window.removeEventListener('focus', look)
      document.removeEventListener('visibilitychange', look)
    }
  }, [])

  // A picture from the disk: Ctrl+O chooses it, Ctrl+V takes the one copied.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.code !== 'KeyO' || !(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return
      event.preventDefault()
      if (!event.repeat && !windowOpen()) choosePictures()
    }
    window.addEventListener('keydown', onKey)
    const over = pastedElsewhere((files) => void useStore.getState().openPictures(files))
    return () => {
      window.removeEventListener('keydown', onKey)
      over()
    }
  }, [])

  // A file dropped anywhere on the page: a recipe, or pictures to read.
  useEffect(() => {
    const files = (event: DragEvent) => Array.from(event.dataTransfer?.types ?? []).includes('Files')
    const onOver = (event: DragEvent) => {
      if (!files(event)) return
      event.preventDefault()
      setOver(true)
      const items = Array.from(event.dataTransfer?.items ?? [])
      setFilmOver(items.length > 0 && items.every((item) => item.type.startsWith('video/')))
    }
    const onLeave = (event: DragEvent) => {
      if (event.relatedTarget === null) setOver(false)
    }
    const onDrop = (event: DragEvent) => {
      // A words field took it for its tags (TagDrop).
      if (!files(event) || event.defaultPrevented) return
      event.preventDefault()
      setOver(false)
      const dropped = Array.from(event.dataTransfer?.files ?? [])
      // Layouts of the page are taken in. Recipe files and pictures are read first, for what they
      // hold, and nothing is taken until a choice is made there.
      const json = dropped.filter((entry) => entry.name.toLowerCase().endsWith('.json'))
      const pictures = dropped.filter((entry) => entry.type.startsWith('image/'))
      const films = dropped.filter(isFilm)
      if (json.length) void useStore.getState().openJson(json)
      // What nothing here opens is named: a file dropped is never passed over in silence.
      const strange = dropped.filter((entry) => !json.includes(entry) && !pictures.includes(entry) && !films.includes(entry))
      if (strange.length) {
        const names = strange.slice(0, 3).map((entry) => entry.name).join(', ') + (strange.length > 3 ? '…' : '')
        useStore.setState({ error: t('Not opened: {0}. Pictures, videos, recipes and layouts (.json) can be dropped here.', names) })
      }
      if (pictures.length) void useStore.getState().readFiles(pictures)
      if (films.length) {
        takeFilms(films)
        if (!pictures.length && !json.length && useStore.getState().station !== 'video') useStore.getState().goTo('video')
      }
    }
    window.addEventListener('dragover', onOver)
    window.addEventListener('dragleave', onLeave)
    window.addEventListener('drop', onDrop)
    return () => {
      window.removeEventListener('dragover', onOver)
      window.removeEventListener('dragleave', onLeave)
      window.removeEventListener('drop', onDrop)
    }
  }, [])

  return (
    // The rail of stations at the left; at the right the station's bar, its work area and the tray.
    <div className="relative flex h-full">
      {ready && <Rail />}
      <div className="relative flex min-w-0 flex-1 flex-col">
      <Guard place="strip"><TopBar /></Guard>
      {/* The work area. Messages lie over it and move nothing. */}
      <div ref={area} className="relative flex min-h-0 flex-1">
        {ready && station === 'fix' && <FixPalette />}
        <Guard place="station" of={station === 'fix' ? `fix ${fixTool}` : station}>
        {ready ? (
          station === 'fix' ? (
            fixTool === 'text' ? <TextStation /> : fixTool === 'repaint' ? <RepaintStation /> : fixTool === 'extend' ? <ExtendStation /> : fixTool === 'redraw' ? <RedrawStation /> : fixTool === 'instruct' ? <InstructStation /> : fixTool === 'light' ? <LightStation /> : fixTool === 'adjust' ? <AdjustStation /> : fixTool === 'frame' ? <FrameStation /> : fixTool === 'motion' ? <MotionStation /> : fixTool === 'warp' ? <WarpStation /> : fixTool === 'retouch' ? <RetouchStation /> : fixTool === 'pixel' ? <PixelStation /> : fixTool === 'colour' ? <ColourStation /> : fixTool === 'face' ? <FaceStation /> : fixTool.startsWith('addon:') ? <AddonToolStation /> : <FixStation />
          ) : station === 'letter' ? (
            <LetterStation />
          ) : station === 'compare' ? (
            <CompareStation />
          ) : station === 'video' ? (
            <VideoStation />
          ) : station === 'audio' ? (
            <AudioStation />
          ) : station === 'mesh' ? (
            <MeshStation />
          ) : station === 'library' ? (
            <LibraryView />
          ) : station === 'recipes' ? (
            <RecipesView />
          ) : station === 'stats' ? (
            <StatsView />
          ) : station === 'civitai' ? (
            <CatalogStation />
          ) : station === 'addons' ? (
            <AddonsView />
          ) : station.startsWith('station:') ? (
            <AddonStationView />
          ) : station === 'merge' ? (
            <MergeView />
          ) : station === 'settings' ? (
            <SettingsView />
          ) : (
            <ComposeStation />
          )
        ) : (
          !error && <p className="m-auto text-sm text-muted-foreground">{t('Opening NyxDiffusion…')}</p>
        )}
        </Guard>
        <Message />
        <Guard place="window" close={() => useStore.setState({ pictureMenu: null })}><PictureMenu /></Guard>
        <Guard place="window"><DeletePictures /></Guard>
        <Guard place="window"><KeyWindow /></Guard>
        <Guard place="window"><ExportHost /></Guard>
        {/* A file dragged over the page: dropped anywhere but on a words field, it is taken in. */}
        {over && (
          <div className="pointer-events-none absolute inset-2 z-40 flex items-center justify-center rounded-[10px] border-2 border-dashed border-[hsl(var(--foreground)/0.7)] bg-[hsl(var(--canvas)/0.55)]">
            <span className="text-sm font-semibold">{filmOver ? t('Drop here to add it to the videos') : t('Drop here to add it to the results')}</span>
          </div>
        )}
      </div>
      {/* The places that have nothing to do with the pictures in work give its height back. */}
      {!TRAYLESS.includes(station) && <Guard place="strip"><Tray /></Guard>}
      </div>
      <Guard place="window" close={() => useStore.setState({ viewing: null })}><Viewer /></Guard>
      {ready && <Guard place="window"><QuickFind /></Guard>}
      <Guard place="window"><Tips /></Guard>
      {ready && <Guard place="window" close={() => useStore.setState({ draftOpen: false })}><DraftPost /></Guard>}
      {ready && <Guard place="window" close={() => useStore.setState({ reading: null })}><FileReading /></Guard>}
      {ready && <Guard place="window" close={() => useStore.setState({ openedRecipe: null, openedRecipes: null })}><RecipeReading /></Guard>}
      {ready && <Guard place="window" close={() => useStore.setState({ comicOpen: false })}><ComicPage /></Guard>}
      {ready && <Guard place="window" close={() => useStore.setState({ collageOpen: false })}><Collage /></Guard>}
    </div>
  )
}
