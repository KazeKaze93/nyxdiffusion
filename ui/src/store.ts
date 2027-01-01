import type { Box, OtherModel, Outfit } from '@/types'
import { create } from 'zustand'

import { api } from './api'
import {
  changesLine,
  checkpointSaid,
  unscaledSaid,
  chipsBlock,
  entryOfCheckpoint,
  hasLora,
  loraKey,
  loraNameOf,
  newChip,
  overSteps,
  ownFormValues,
  recommendedOf,
  plainWhy,
  shortName,
  triggersOf,
} from './lib/loras'
import { familyName, regionsBlock, regionsToSend } from './lib/regions'
import { exampleRequest } from './lib/civitai'
import { movedChip, unwritten, withoutRandom } from './lib/pieces'
import { keeper, knownWords, ownNegative, ownWords } from './lib/requestWords'
import { freeLines, readLines, takeLines, type ReadKey } from './lib/fileRead'
import { isSentences, joinWords, says } from './lib/words'
import { axisChoice, clashNotice, clashingOn, droppedFor, droppedNotice, listedOptions, samplingBlock, without } from './lib/sampling'
import { addedNames, addedOf, partsOf, RECIPE_PARTS } from '@/lib/recipeParts'
import { asPins, heldBack, leftWords, type Pin } from '@/lib/pins'
import type { Held } from '@/lib/sizes'
import type {
  Kit,
  KitId,
  AxisForm,
  CardMarkInfo,
  CardRef,
  CivitaiDownload,
  CivitaiPicture,
  FileRead,
  SavedFrom,
  FinishHow,
  Guide,
  Job,
  LoraChip,
  ModelEntry,
  ModelKind,
  ModelNote,
  Options,
  Picture,
  LibraryQuery,
  Recipe,
  RecipePart,
  SavedSetup,
  Setup,
  ReferenceCard,
  RefPick,
  RefWay,
  Regions,
  Sheet,
  MergeRecipe,
  SheetRequest,
  Stroke,
  Version,
  Viewing,
  AddonStation,
  Addon,
} from './types'
import { mergeWords } from '@/lib/merge'
import { appliedIn, appliedOf, cardsOf, firstOfWindow, keepSession, readSession, restored, storedRestore, toldOfMissing, toldOfStart, windowBegun, withoutExtras, type Applied } from '@/lib/session'
import { type Seed } from '@/lib/seeds'
import { basesBlock, canControl } from '@/lib/controls'
import { stoppedHalfWay, wholeFolder } from '@/lib/folderParts'
import { fromServer, t } from '@/lib/i18n'
import { savedFrom } from '@/lib/savedFrom'
import { placeWords, requestAt, valuesOfAxis } from '@/lib/axes'
import { play } from '@/lib/sounds'
import { keptSoon } from '@/lib/keptSoon'
import { arranged, named, shown, withPlace, type Arranged, type PlaceName } from '@/lib/layout'
import { everyStation, movedPin, withPin, type KnownStation, type StationRow } from '@/lib/addonStations'

interface State {
  options: Options | null
  request: SheetRequest | null
  /** Where a click on a card puts it: -1 the whole frame, else a part of the
   * regions. Not kept: after a reload it is the whole frame. */
  cardTarget: number
  setCardTarget: (target: number) => void
  finish: FinishHow | null
  /** The recipe the form was set from, as it came; it counts while `request.recipe` names it. */
  applied: Applied | null
  /** How different "more like this" is, 0 to 1. */
  likeness: number
  /** Sheets are shown at half of their steps and carried on in the background (kept in this browser). */
  early: boolean
  setEarly: (early: boolean) => void
  /** Whether sheets use turbo (TensorRT) where the engine has it: off unless turned on in this browser. */
  turbo: boolean
  setTurbo: (turbo: boolean) => void
  sheets: Sheet[]
  /** How many sheets the library keeps; the drafts of older ones are deleted (library.KEEP_SHEETS). */
  keep: number
  /** The batch pinned beside the others in Results, '' for none. The server keeps it: it is shown and its
   * drafts stay however old it is. */
  pinned: string
  pinSheet: (id: string) => Promise<void>
  tray: Picture[]
  jobs: Job[]
  viewing: Viewing | null
  /** The versions of the pictures the large view has shown, by each listed id; kept only while
   * it is open. An empty list: the picture has none, or the library did not say. */
  versions: Record<string, Version[]>
  loadVersions: (id: string) => Promise<void>
  /** The station on the page. */
  station: 'compose' | 'fix' | 'letter' | 'compare' | 'video' | 'audio' | 'mesh' | 'library' | 'recipes' | 'stats' | 'civitai' | 'addons' | 'merge' | 'settings' | AddonStation['key']
  /** The stations of the add-ons that are on and trusted, in the rail after the app's own. */
  addonStations: AddonStation[]
  /** Every station of every add-on installed, with why it cannot be opened (lib/addonStations.ts). */
  allStations: KnownStation[]
  /** Pin a station of an add-on to the rail, or not; move a pin up or down. Kept in the setup. */
  pinStation: (row: Pick<StationRow, 'addon' | 'name' | 'label' | 'addonName'>, on: boolean) => Promise<void>
  movePin: (key: string, step: -1 | 1) => Promise<void>
  /** Counts up when the station of an add-on on the page is to load its page again. */
  stationReloads: number
  /** Load its page again: the station of an add-on on the page. */
  reloadStation: () => void
  /** Read the library and the tray again (something outside the store added a picture). */
  loadLibraryAgain: () => Promise<void>
  /** Lay one place of the page out (lib/layout.ts): kept as the setup in use at once. */
  arrange: (place: PlaceName, parts: Arranged[]) => Promise<void>
  /** Use a setup; null: the page as it always is. */
  setSetup: (setup: Setup | null) => Promise<void>
  /** The setups kept by name, as Settings lists them. */
  savedSetups: SavedSetup[]
  loadSetups: () => Promise<void>
  /** Whether it was saved; a failure is said. */
  saveSetup: (name: string, note: string) => Promise<boolean>
  useSetup: (id: string) => Promise<boolean>
  renameSetup: (id: string, name: string, note: string) => Promise<void>
  deleteSetup: (id: string) => Promise<void>
  importSetup: (files: File[]) => Promise<void>
  /** Civitai's downloads as the host lists them; followed every second while one waits or runs. */
  downloads: CivitaiDownload[]
  /** Bytes a second of each running download, between the last two looks. */
  downloadSpeeds: Record<string, number>
  /** Finished downloads taken off the list: in the page only, until it is reloaded. */
  downloadsCleared: string[]
  readDownloads: () => Promise<void>
  /** The sets of models of the optional tools and what of them is here; null until first read. */
  kits: Kit[] | null
  /** Bytes left on the disk the sets go to; null until read, or where it cannot be told. */
  kitsFree: number | null
  kitsError: string
  readKits: () => Promise<void>
  /** The sets asked for that are not all here yet, as the server keeps them over a restart. */
  kitsWanted: KitId[]
  /** The sets ticked to be fetched together: one choice for Generate and the Catalog. */
  kitsPicked: KitId[]
  pickKits: (ids: KitId[]) => void
  /** The model chosen in a card of those to start with, by the card; kept with the page. */
  kitsChosen: Record<string, string>
  chooseKit: (card: string, id: KitId) => void
  /** Bytes of the video card's memory, said with the sets; 0: not known. */
  cardMemory: number
  /** Bytes of the computer's own memory; 0: not known. */
  systemMemory: number
  /** Whether the dialog of a draft post on Civitai is open. */
  draftOpen: boolean
  setDraftOpen: (open: boolean) => void
  /** The tray's Make a comic page dialog. */
  comicOpen: boolean
  setComicOpen: (open: boolean) => void
  /** The tray's Make a collage dialog. */
  collageOpen: boolean
  setCollageOpen: (open: boolean) => void
  /** Asks the Civitai station to open its key's popover: counts up on each ask. */
  keyAsked: number
  keySite: 'civitai' | 'huggingface'
  /** The tab, and the purpose of its search, the Catalog was asked to open with; null once it has. */
  catalogAsked: { tab: 'start' | 'huggingface'; purpose: string } | null
  openCatalog: (tab: 'start' | 'huggingface', purpose?: string) => void
  askKey: (site?: 'civitai' | 'huggingface') => void
  /** A model Compose's shelf opens on, selected (a finished download's `Show on the shelf`). */
  shelfAsk: { kind: ModelKind; file: string } | null
  showOnShelf: (kind: ModelKind, file: string) => void
  /** A Civitai example's settings into the request, on Compose, with Undo. */
  useExample: (settings: CivitaiPicture['settings']) => void
  /** The reference cards, and the ways this host can follow one. */
  refCards: ReferenceCard[]
  refWays: RefWay[]
  loadReferences: () => Promise<void>
  /** A file kept as a reference picture; its id, or '' when it could not be. */
  addReference: (file: File) => Promise<string>
  /** Keep a picture of the library as a reference card. */
  referenceFrom: (id: string) => Promise<void>
  deleteReference: (id: string) => Promise<void>
  /** Put a reference card into the request, or take it out. */
  toggleRef: (id: string) => void
  setRef: (id: string, changes: Partial<Pick<RefPick, 'kind' | 'weight' | 'box' | 'turn' | 'start'>>) => void
  /** A reference of the request swapped for another card (a pose set by hand), as it was chosen. */
  replaceRef: (id: string, next: string, cards: ReferenceCard[]) => void
  /** Put a guide into the request, at the end; gives its place, or -1 when there is no room. */
  addGuide: (guide: Guide) => number
  setGuide: (index: number, changes: Partial<Guide>) => void
  removeGuide: (index: number) => void
  /** Split the frame, change its parts, or make it one again (null). */
  setRegions: (regions: Regions | null) => void
  /** Make the frame one again, with `Undo` in the notice. */
  takeRegionsOff: () => void
  /** Turn a sampling option on with these settings (`true`: its defaults), or off (null). */
  setSampling: (name: string, value: true | Record<string, number | boolean | string> | null) => void
  /** Whether the request form's sampling options are open: for this page's life only. */
  samplingOpen: boolean
  /** The shape held while a side of the size is changed (lib/sizes.ts), or null. */
  heldSize: Held | null
  /** The fields of Generate that nothing but the user's own hand changes (lib/pins.ts). */
  pins: Pin[]
  togglePin: (pin: Pin) => void
  /** Whether the request form shows the fields the setup hides: for this page's life only. */
  formAll: boolean
  setFormAll: (all: boolean) => void
  setSamplingOpen: (open: boolean) => void
  /** What the library is to show when it opens next, asked for from another page. */
  libraryAsk: LibraryQuery | null
  showInLibrary: (query: LibraryQuery) => void
  /** Whether the window of quick find is open. */
  finding: boolean
  /** The section Settings opens on next. */
  settingsAsk: string
  /** The setting of that section to bring into sight, as a selector; '' for its top. */
  settingsAt: string
  showSettings: (section: string, at?: string) => void
  recipes: Recipe[]
  /** Whether the list was read since the page was loaded. */
  recipesRead: boolean
  loadRecipes: () => Promise<void>
  /** Keep the way of working the page has now as a recipe. */
  /** Kept with the `parts` chosen; with `id`, in place of that recipe. Gives its id, '' when it was not kept. */
  saveRecipe: (name: string, note: string, parts: RecipePart[], id?: string) => Promise<string>
  copyRecipe: (recipe: Recipe) => Promise<void>
  /** A checkpoint a recipe names, changed to one that is here. */
  recipeModel: (id: string, from: string, to: string) => Promise<void>
  /** Keep how a picture was made as a recipe. */
  /** `merge`: the merge the picture was made on, which a recipe cannot hold: said in its note. */
  recipeFrom: (id: string, merge?: MergeRecipe) => Promise<void>
  /** Fill the forms from a recipe and go to Pick. */
  /** Fills the form from a recipe, all it holds or only `parts` of it. */
  useRecipe: (id: string, parts?: RecipePart[]) => Promise<void>
  renameRecipe: (id: string, name: string, note: string) => Promise<void>
  deleteRecipe: (id: string) => Promise<void>
  /** The recipe file whose window is open; `at` tells one opening from the next. */
  openedRecipe: { file: File; at: number } | null
  /** The recipe files whose one window is open. */
  openedRecipes: { files: File[]; at: number } | null
  /** The .json files dropped or chosen: layouts are taken in, recipes are shown first, several in one window. */
  openJson: (files: File[]) => Promise<void>
  /** Keeps several recipe files; those that could not be kept are named. Whether all were. */
  takeRecipes: (files: File[]) => Promise<boolean>
  /** The recipe kept from a file last: it is unfolded, with all of its files named. */
  arrivedRecipe: string
  /** Keeps an opened recipe with what was chosen in place of its missing files, and uses it, all of it or `parts`. */
  takeRecipe: (file: File, changes: { kind: string; name: string; to?: string }[], use: boolean, parts?: RecipePart[]) => Promise<boolean>
  /** The axes of the next sheet of the Compare station. */
  axisX: AxisForm
  axisY: AxisForm
  axisZ: AxisForm
  setAxis: (which: AxisKey, changes: Partial<AxisForm>) => void
  /** Two axes change places, with their values. */
  swapAxes: (one: AxisKey, other: AxisKey) => void
  /** Ask for a sheet varied along the axes: `across` by `down` pictures (`down` 0: one row). */
  makeMatrix: (shape: MatrixAsked) => Promise<void>
  /** The sheets with axes that were asked for from this page, by the sheet's id, so that a
   * sheet can stand on the page with its headings before its first picture is there. */
  matrixAsked: Record<string, MatrixAsked>
  /** A plot asked for from this page once more, with a new seed. */
  repeatMatrix: (sheet: string) => Promise<void>
  /** The pictures a plot lacks (its run was stopped or failed), made into it: [x, y, z] each. */
  fillMatrix: (sheet: string, seed: Seed | undefined, places: number[][]) => Promise<void>
  /** What the axes changed for this picture of a plot, into the form. */
  applyPlace: (picture: Picture) => void
  /** What the tool on the page has in the top bar, or null on a station with no tool. */
  toolBar: ToolBar | null
  setToolBar: (bar: ToolBar | null) => void
  /** The picked picture the Fix or the Letter station is open for, or null. */
  fixing: string | null
  /** Which tool of the Fix station is on the page. */
  fixTool: FixTool
  setFixTool: (tool: FixTool) => void
  /** Ask for variants of the picture in Fix on a larger canvas; gives the job's id, or null. */
  extend: (sides: Sides, prompt: string, strength: number, count: number, inpaint: boolean, loras: boolean) => Promise<string | null>
  /** Ask for variants of the picture in Fix with a spot repainted; gives the job's id, or null.
   * Strokes with a colour are colour hints, the others mark the spot. */
  repaint: (strokes: Stroke[], prompt: string, strength: number, count: number, extra?: { soft?: boolean; blur?: number; inpaint?: boolean; hand?: boolean; take?: boolean; loras?: boolean; face?: string; faceBox?: Box; mask?: string; model?: string }) => Promise<string | null>
  /** Keep a variant of the picture in Fix. */
  /** Variants of the picture open in Fix drawn whole again with new words; gives the job's id, or null. */
  redraw: (prompt: string, strength: number, count: number, size?: 'model' | 'full') => Promise<string | null>
  /** A tool of Fix of an add-on run on the picture in Fix: its job's id, or null (the page says why). */
  fixAddon: (tool: string, settings: Record<string, unknown>, words: string, strokes: Stroke[], count: number) => Promise<string | null>
  /** Edit the picture in Fix with words, by an edit model: the job's id, or null. */
  instruct: (words: string, model: string, count: number, references?: string[], each?: string[], outfit?: Outfit, tool?: 'colour' | 'light') => Promise<string | null>
  promote: (variant: string, made?: string) => Promise<boolean>
  error: string
  notice: string
  /** What `Undo` in the notice does, while that notice is on the page. */
  noticeUndo: { notice: string; run: () => void; label?: string; /** Undoes nothing (shows a file): never in the way of an Undo. */ aside?: boolean; /** Until it is closed or its button is pressed: something the user has to do. */ stays?: boolean } | null
  /** Goes up whenever a card's picture changes, for the tiles to read theirs again. */
  cardPictureStamp: number
  /** What the places outside the grid know of a card's picture, by `source
name`. */
  cardMarks: Record<string, CardMarkInfo>
  /** Ask for the pictures of these cards, those not known yet (all of them with `again`). */
  markCards: (cards: CardRef[], again?: boolean) => Promise<void>
  /** Start asking how the jobs are getting on (a job was asked for elsewhere). */
  watchJobs: () => void
  /** A job a station asked for itself: shown at once and watched. */
  track: (job: Job) => void
  /** Empty the request of its cards, its own words and its references; the rest stays. */
  clearRequest: () => void
  /** Close the message on the page, whichever it is. */
  /** The smallest width of a tile on a sheet: small, medium or large. Kept across reloads. */
  tileSize: TileSize
  setTileSize: (size: TileSize) => void
  /** What the tool on the page holds that was not kept, as the title of a question (''. none). */
  unkept: string
  setUnkept: (title: string) => void
  /** Counts up each time something is kept from a tool, so the tool knows its work is kept. */
  kept: number
  /** Send a picked picture to the Fix station. */
  openFix: (id: string) => void
  /** Send a picked picture to the Letter station. */
  openLetter: (id: string) => void
  /** How many times a picture was sent to Letter: the same one sent again is told by it. */
  lettering: number
  /** The picture a film of the Video station starts on, or null. */
  videoFirst: string | null
  /** The picture a video ends on. */
  videoLast: string | null
  setVideoLast: (id: string | null) => void
  /** The model chosen in Video, Audio or 3D, by station: what the top bar names there. */
  stationModels: Record<string, string>
  setStationModel: (station: string, name: string) => void
  /** The models of the station open and how it takes one: the list of the pill in the top bar. */
  stationChoice: { station: string; names: string[]; pick: (name: string) => void } | null
  setVideoFirst: (id: string | null) => void
  /** The Video station, with a film to start on this picture. */
  openVideo: (id: string) => void
  /** The picture a 3D model of the 3D station is made from, or null. */
  meshFrom: string | null
  setMeshFrom: (id: string | null) => void
  /** The 3D station, with this picture to make a 3D model of. */
  openMesh: (id: string) => void
  /** A frame of a film taken out as a picture, picked, and opened in Fix. */
  takeFrame: (id: string, at: number) => Promise<void>
  closeFix: () => void
  /** Keep what the station on the page made: `session` is the editor's name for its work. */
  keepFix: (session: string, model?: string) => Promise<void>
  /** Keep a lettered comic page: a new picture of its own in the library and the tray. */
  /** Keep a comic page of Letter as a new picture; `page` says where it is saved, to open it again. */
  keepPage: (session: string, name: string, page?: { project: string; number: number }) => Promise<boolean>
  goTo: (station: State['station']) => void
  /** What the middle of Compose shows: the styles to choose from, or the sheets made. */
  middle: 'styles' | 'results'
  setMiddle: (middle: State['middle']) => void
  /** Compose with its results in the middle: where every way back from a picture leads. */
  showResults: () => void
  /** Counted up each time the reference images are asked for from elsewhere: Generate then shows them in its middle. */
  referencesAsk: number
  showReferences: () => void
  /** A block of the right panel of Generate to be brought into sight; `blockAsk` says which. */
  showBlock: (id: 'guides' | 'regions') => void
  blockAsk: 'guides' | 'regions' | ''
  /** The sheet asked for here a moment ago: the results go to it once. */
  toSheet: string
  /** The picture whose menu is open (the right button), and where. */
  /** `tray`: opened on the tray, which takes off and deletes nothing. `picture`: one of the library, whose batch may be on no page. */
  pictureMenu: { id: string; x: number; y: number; tray?: boolean; picture?: Picture & { final?: string } } | null
  /** The picture of the results last clicked or reached with the keyboard: its prompt is the one shown. */
  pointedPicture: string
  /** Take a picture into work, unless it is, and open it at a station. */
  sendTo: (id: string, where: 'fix' | 'letter' | 'video' | 'mesh') => Promise<void>
  /** Which of the panels that cover the request is open: one at a time. */
  openPanel: '' | 'form' | 'finish'
  /** Open a panel, or close it if it is the open one. */
  setOpenPanel: (panel: 'form' | 'finish', open: boolean) => void
  /** Batches taken off the results by hand; their pictures are kept as any others. */
  clearedSheets: string[]
  /** Take every batch that is made off the results, with Undo; show them again. */
  clearResults: () => void
  /** Pictures taken off the tray, with Undo. */
  clearTray: (ids: string[]) => Promise<void>
  /** One batch taken off the results, the files kept. */
  hideSheet: (id: string) => void
  /** A batch's prompt, styles and settings put into the form. */
  takeSheet: (id: string) => Promise<void>
  /** The same batch again on new seeds; the form stays as it is. */
  repeatSheet: (id: string) => Promise<void>
  /** A new batch of this one's settings that leans to its picked pictures (pickedBlock says when not). */
  batchFromPicked: (id: string, most: number) => Promise<void>
  /** Those taken off the screen back on it; of `ids` alone when they are given. */
  showCleared: (ids?: string[]) => void
  /** Put a card into the request, or take it out; into the part `Cards go to` names, or out of it. */
  /** `copies`: the packs that have this very style; whichever of them is chosen is taken out. */
  /** Put a style in or take it out; `add`: put in, and left alone when it is there. */
  toggleCard: (card: CardRef & { copies?: string[]; add?: boolean }) => void
  start: () => Promise<void>
  /** Read the options anew (an add-on was switched: its sampling options came or went). */
  reloadOptions: () => Promise<void>
  /** Counts the times the files of the models were found changed: the shelf reads its list again. */
  modelsSeen: number
  /** Whether models came or went on the disk since the last look; then every list of them is read
   * again. `now`: known to have changed. */
  lookForModels: (now?: boolean) => Promise<void>
  setRequest: (changes: Partial<SheetRequest>) => void
  setFinish: (changes: Partial<FinishHow>) => void
  setLikeness: (value: number) => void
  makeSheet: () => Promise<void>
  /** A sheet of the request on a merge not saved yet (the Merge station's trial), shown in the results. */
  trySheet: (merge: MergeRecipe) => Promise<void>
  /** One picture of each on one seed, without leaving the page: a merge, or a checkpoint as it
   * is. The one batch they are made into; '' when nothing could be asked. */
  tryBeside: (asked: { label: string; of: MergeRecipe | string }[]) => Promise<string>
  moreLike: (id: string) => Promise<void>
  finishPicked: () => Promise<void>
  /** One picture, whatever was made of it: from the version before its first Hires fix, never on top of an enlarged one. */
  finishAgain: (id: string) => Promise<void>
  /** The picture the settings of Hires fix are open for, '' for those picked; and them opened for one. */
  finishFor: string
  /** The jobs of Hires fix asked for on this page, each with its pictures. */
  finishAsked: Record<string, string[]>
  openFinish: (id: string) => void
  /** Finish every picture of a folder on the host's machine with the panel's settings; '' when
   * the job started, else the server's sentence. */
  finishFolder: (folder: string, prompt: string, told: (done: number, all: number) => void, wanted: () => boolean) => Promise<string>
  /** The picture files of a drop, read one at a time for what they say of how they were made
   *; a read is the answer, a sentence when it failed, undefined while it is read. */
  reading: { files: File[]; at: number; reads: (FileRead | string | undefined)[]; from: (SavedFrom | null | undefined)[] } | null
  readFiles: (files: File[]) => Promise<void>
  readAt: (at: number) => void
  closeReading: () => void
  /** A file of the window was put to use: it leaves the window, which closes after the last one. */
  readDone: (file: File) => void
  /** Take one line of the file read now into the request, or every line that differs ('all'), with Undo. */
  takeRead: (key: ReadKey | 'all') => Promise<void>
  /** The file read now into the library as a sheet of one, or every file of the drop as one sheet; the request stays. */
  addReadToLibrary: (all: boolean) => Promise<void>
  /** Pictures from outside into the library and straight into the tray, to be worked on. */
  /** Whether all of them were taken in. */
  openPictures: (files: File[], toTray?: boolean) => Promise<boolean>
  /** Pictures are being taken in. */
  opening: boolean
  /** A file is being dragged over the page. */
  dragging: boolean
  /** Read a picture's booru tags and put those the words lack at the end of them, with Undo; a
   * picture of the library opens Compose too. */
  putTags: (from: Blob | { id: string }, said?: string) => Promise<void>
  /** A version opened in another program; the page then asks every few seconds whether it came back. */
  editElsewhere: (id: string, editor: string) => Promise<void>
  /** An older version of a picture on top again, as a new one; nothing is deleted. `notice` says it. */
  makeCurrent: (id: string, notice: string) => Promise<boolean>
  /** A file edited elsewhere, dropped on the version `id`: its picture's newest version. */
  takeEdit: (id: string, file: Blob) => Promise<void>
  /** Compose's own words written out by TIPO, with Undo. */
  writeOut: () => Promise<void>
  /** A picture described in sentences by the captioner, put at the end of Compose's own words. */
  putDescription: (from: Blob | { id: string }) => Promise<void>
  cancel: (job: string) => Promise<void>
  /** Take jobs that wait out of the queue; one that has begun meanwhile goes on. */
  dropWaiting: (jobs: string[]) => Promise<void>
  /** Whether the library took it; a failure is said. */
  mark: (id: string, changes: Partial<Pick<Picture, 'picked' | 'rejected'>>) => Promise<boolean>
  /** How many marks the library took. */
  marks: number
  /** The picture marked last, as it is now. */
  marked: Picture | null
  /** The pictures the Library shows, of any batch: `sheets` holds the newest ones only. */
  shelf: Picture[]
  view: (viewing: Viewing | null) => void
  find: (id: string) => Picture | undefined
  /** The same, of any version of it: the picture of a sheet, or of the Library, that `id` is, or is the newest version of. */
  draftOf: (id: string) => Picture | undefined
  /** The host's models of each kind as the index has them, read once a kind is wanted. */
  models: Partial<Record<ModelKind, ModelEntry[]>>
  /** Read the models of a kind (again, with `fresh`). */
  readModels: (kind: ModelKind, fresh?: boolean) => Promise<ModelEntry[]>
  /** A list of models was read outside a look at the folders; `part`: only what a search found. */
  sawModels: (kind: ModelKind, seen: ModelEntry[], part?: boolean) => void
  /** Change NyxDiffusion's own note on a model; gives the note as kept, or null when that failed. */
  noteModel: (kind: ModelKind, file: string, changes: { [key in keyof ModelNote]?: ModelNote[key] | null }) => Promise<ModelNote | null>
  /** Put a LoRA into the request as a chip, at the end; nothing when it is in already. */
  addChip: (name: string) => void
  setChip: (index: number, changes: Partial<LoraChip>) => void
  removeChip: (index: number) => void
  /** The field is left: a LoRA whose tag was typed there gets its trigger words. */
  takeTags: () => void
  /** A chip put before another, or after all of them (null): the words it wrote go with it. */
  moveChip: (key: string, before: string | null) => void
  removeRandom: (key: string) => void
  /** The last change of the words and chips taken back, and made again; false when there is none. */
  /** An own style that is chosen was changed: its new words in the place of the old ones. */
  restyled: (card: CardRef, words: { prompt: string; negative: string }) => void
  undoWords: () => boolean
  redoWords: () => boolean
  /** Choose the checkpoint of the next sheet: its own settings, or its family's, are taken over the form's, with `Undo`. */
  /** `recommended`: with the settings recommended for it, even where the kind of model stays the same. */
  pickModel: (model: string, recommended?: boolean) => void
  /** Keep the form's settings as a checkpoint's own (null forgets them), then read the options again. */
  keepOwnSettings: (model: string, defaults: ModelNote['defaults'] | null, notice: string) => Promise<boolean>
}

/** Auto: the newest batch as large as its pictures allow, the older ones small. */
export type TileSize = 'Auto' | 'S' | 'M' | 'L'

/** The tools of the Fix station. */
export type FixTool = 'anatomy' | 'text' | 'repaint' | 'extend' | 'redraw' | 'instruct' | 'light' | 'adjust' | 'frame' | 'motion' | 'warp' | 'pixel' | 'colour' | 'face' | 'retouch' | `addon:${string}`

/** How far each side of a picture grows, in its pixels. */
export interface Sides {
  left: number
  right: number
  top: number
  bottom: number
}

/** What a tool of Fix or Letter has in the one top bar. */
export interface ToolBar {
  /** The seed of the picture the tool is open for. */
  seed: string
  /** Its size, as `768 × 1024`. */
  size?: string
  undo?: () => void
  redo?: () => void
  canUndo?: boolean
  canRedo?: boolean
  undoHint?: string
  redoHint?: string
  keep: () => void
  canKeep: boolean
  keepHint?: string
  /** What Keep makes, when it is not a new version of the picture: `Save as MP4`. */
  keepLabel?: string
  close: () => void
}

/** A sheet with axes as the form that asked for it knows it: its cells and its headings. */
export interface MatrixAsked {
  across: number
  down: number
  xname: string
  xs: string[]
  yname: string
  ys: string[]
  deep: number
  zname: string
  zs: string[]
  width: number
  height: number
  /** What was sent, to ask for it again or for what is missing. */
  sent?: { request: SheetRequest; x: unknown; y: unknown; z: unknown }
}
export type AxisKey = 'axisX' | 'axisY' | 'axisZ'
const NO_AXIS: AxisForm = { kind: 'none', values: '' }
const PLOTS_KEY = 'nyxdiffusion.plots'
/** The last plots asked for from this browser, so that one can be repeated or filled after a reload. */
function readPlots(): Record<string, MatrixAsked> {
  try {
    const kept: unknown = JSON.parse(localStorage.getItem(PLOTS_KEY) ?? '{}')
    return kept && typeof kept === 'object' && !Array.isArray(kept) ? (kept as Record<string, MatrixAsked>) : {}
  } catch {
    return {}
  }
}
function keepPlot(plots: Record<string, MatrixAsked>, sheet: string, plot: MatrixAsked): Record<string, MatrixAsked> {
  const { [sheet]: _, ...others } = plots
  const kept = Object.fromEntries([...Object.entries(others), [sheet, plot]].slice(-12)) as Record<string, MatrixAsked>
  try {
    localStorage.setItem(PLOTS_KEY, JSON.stringify(kept))
  } catch {
    // Kept until the page is loaded anew.
  }
  return kept
}
/** The fields the setup hides in the request form whose value changes the pictures and is said
 * nowhere else on Pick (the line of settings says the size, steps, sampler, seed and the rest;
 * the Make button the count), joined by commas: one string, so that the page is drawn again
 * only when it changes. */
export const hiddenInUse = (state: State): string => {
  const { request, options } = state
  if (!request || !options) return ''
  const inUse: Record<string, boolean> = {
    vae: !!request.vae,
    transparent: !!request.transparent,
    scheduler: request.scheduler !== options.defaults.scheduler && !options.sampledAs?.ownSchedule?.includes(familyOf(state)),
    seed: request.seed !== -1 || !!request.variation,
    shift: request.shift !== undefined,
    guidance: request.guidance !== undefined,
    prediction: !!request.prediction,
    clipSkip: !!request.clipSkip && !familyOf(state),
    sampling: Object.keys(request.sampling ?? {}).length > 0,
    early: state.early && !!options.early?.length,
    turbo: state.turbo,
    seamless: !!request.seamless,
    asWritten: !!request.asWritten && !!options.sampledAs?.captioned?.includes(options.modelDefaults?.[request.model || options.model]?.family ?? ''),
    likeness: state.likeness !== options.variation.default,
  }
  return arranged('request', options.setup)
    .filter((part) => part.hidden && inUse[part.id])
    .map((part) => part.id)
    .join(',')
}

/** Those fields put back as they are when nobody touched them, with Undo. */
export const resetHidden = () => {
  const state = useStore.getState()
  const ids = hiddenInUse(state).split(',').filter(Boolean)
  const { request, options, early, turbo, likeness } = state
  if (!ids.length || !request || !options) return
  const usual: Partial<SheetRequest> = {
    vae: '', transparent: false, seamless: false, asWritten: undefined, scheduler: options.defaults.scheduler, seed: -1, shift: undefined, guidance: undefined, prediction: undefined, clipSkip: 0, sampling: undefined,
  }
  const mine = Object.keys(usual).filter((id) => ids.includes(id)) as (keyof SheetRequest)[]
  if (ids.includes('seed')) mine.push('variation', 'subseed')
  const pick = (from: Partial<SheetRequest>) => Object.fromEntries(mine.map((id) => [id, from[id]])) as Partial<SheetRequest>
  const was = pick(request)
  state.setRequest(pick(usual))
  if (ids.includes('early')) state.setEarly(false)
  if (ids.includes('turbo')) state.setTurbo(false)
  if (ids.includes('likeness')) state.setLikeness(options.variation.default)
  const notice = t('The hidden settings are back to usual.')
  const run = () => {
    const now = useStore.getState()
    now.setRequest(was)
    if (ids.includes('early')) now.setEarly(early)
    if (ids.includes('turbo')) now.setTurbo(turbo)
    if (ids.includes('likeness')) now.setLikeness(likeness)
    useStore.setState({ notice: '', noticeUndo: null })
  }
  useStore.setState({ error: '', notice, noticeUndo: { notice, run } })
}

const KITS_CHOSEN_KEY = 'nyxdiffusion.starters'
const readKitsChosen = (): Record<string, string> => {
  try {
    const kept: unknown = JSON.parse(window.localStorage.getItem(KITS_CHOSEN_KEY) ?? '{}')
    return kept && typeof kept === 'object' && !Array.isArray(kept) ? (kept as Record<string, string>) : {}
  } catch {
    return {}
  }
}

const TILE_KEY = 'nyxdiffusion.tiles'
const storedTiles = (): TileSize => {
  try {
    const value = window.localStorage.getItem(TILE_KEY)
    return value === 'S' || value === 'M' || value === 'L' ? value : 'Auto'
  } catch {
    return 'Auto'
  }
}

/** The next reading of Civitai's downloads, while one waits or runs. */
/** The marks of models still on their way to the server (noteModel): a list picked by them waits. */
let noting: Promise<unknown> = Promise.resolve()
export const notesKept = () => noting

let downloadTimer: number | null = null
let downloadsRead = 0

/** The finishing settings are sent this long after their last change (POST /finish/settings). */
const FINISH_SAVE_MS = 500
/** A Hires fix began, and its settings could not be written. */
const FINISH_UNKEPT = t('The Hires fix settings could not be saved. This run uses them, but they will be lost at the next start.')
/** Between two looks at the folders of models. */
const LOOK_MODELS_MS = 3000
/** What the folders of models were like when their lists were last read. */
let modelsRev = ''
/** The word after a list was read that holds other files than the one before it: it may be of a
 *  moment no look has seen (a file that came and went between two), so the next look reads again. */
const READ_BETWEEN = 'read between two looks'
let modelsLooked = 0
let modelsAgain = 0
/** How soon the page asks again when it was opened before the engine was ready. */
const START_AGAIN_MS = 2000
const finishSaving = keptSoon(() => {
  const { finish } = useStore.getState()
  if (finish) api.finishSettings(finish).catch(fail)
}, FINISH_SAVE_MS)

/** The station on the page and the picture Fix or Letter is open for, kept across reloads. */
const STATION_KEY = 'nyxdiffusion.station'
const STATIONS: State['station'][] = ['compose', 'fix', 'letter', 'compare', 'video', 'audio', 'mesh', 'library', 'recipes', 'stats', 'civitai', 'addons', 'merge', 'settings']
/** What the middle of Compose shows, kept across reloads. */
const CLEARED_KEY = 'nyxdiffusion.clearedResults'
const storedCleared = (): string[] => {
  try {
    const kept: unknown = JSON.parse(window.localStorage.getItem(CLEARED_KEY) ?? '[]')
    return Array.isArray(kept) ? kept.filter((one): one is string => typeof one === 'string') : []
  } catch {
    return []
  }
}
const keepCleared = (ids: string[]) => {
  try {
    window.localStorage.setItem(CLEARED_KEY, JSON.stringify(ids))
  } catch {
    // Without storage they come back when the page is loaded anew.
  }
}
const MIDDLE_KEY = 'nyxdiffusion.middle'
const keepMiddle = (middle: State['middle']) => {
  try {
    window.localStorage.setItem(MIDDLE_KEY, middle)
  } catch {
    // A browser that keeps nothing: it holds until the page is left.
  }
}
const storedMiddle = (): State['middle'] | null => {
  try {
    const kept = window.localStorage.getItem(MIDDLE_KEY)
    return kept === 'styles' || kept === 'results' ? kept : null
  } catch {
    return null
  }
}
interface Place { station: State['station'] | null; fixing: string | null }
const NOWHERE: Place = { station: null, fixing: null }
const placeOf = (kept: unknown): Place => {
  const { station, fixing } = (kept ?? {}) as { station?: string; fixing?: string }
  return {
    station: STATIONS.find((entry) => entry === station) ?? (typeof station === 'string' && station.startsWith('station:') ? (station as AddonStation['key']) : null),
    fixing: typeof fixing === 'string' ? fixing : null,
  }
}
/** Where the page was left; `worked`: from Settings, the station before it. */
const storedStation = (): Place & { worked: Place } => {
  try {
    const kept = JSON.parse(window.localStorage.getItem(STATION_KEY) ?? 'null') as { worked?: unknown } | null
    return { ...placeOf(kept), worked: placeOf(kept?.worked) }
  } catch {
    return { ...NOWHERE, worked: NOWHERE }
  }
}

/** What a start opens on when the person chose nothing, and what it opens on for `last`. */
export const START_USUAL = 'compose'
export const START_LAST = 'last'

/** The station a start of the program opens on, as chosen in Settings: one that is shown, or `last`. */
export const startOf = (setup: Setup | null | undefined): string => {
  const start = setup?.start
  if (start === START_LAST) return start
  return start && start !== 'fix' && start !== 'letter' && shown('stations', setup).includes(start) ? start : START_USUAL
}

/** The station to open on. A start of the program: the one chosen in Settings, else Compose; for `last`
 * the one worked on last, which Settings never is. The page loaded anew in the same window (`again`)
 * stays where it was, Settings too. Fix and Letter open again only for the picture they were open for,
 * while it is still in work; a station the setup hides, never: Compose then, with the results in its
 * middle when there are sheets. A setup or a page from before Pick became a part of Compose may still
 * say `pick`: Compose with its results. */
const opening = (sheets: Sheet[], tray: Picture[], setup: Setup | null, again: boolean): Pick<State, 'station' | 'fixing' | 'middle'> => {
  const stations = shown('stations', setup)
  // A station of an add-on opens again even before the add-ons are read: gone, it says so.
  const open = (id: string) => id === 'settings' || id.startsWith('station:') || stations.includes(id)
  const usual = sheets.length ? 'results' : 'styles'
  // Nothing made yet: the styles, whatever was shown last.
  const middle = sheets.length ? (storedMiddle() ?? usual) : 'styles'
  if (!again) {
    if (setup?.start === 'pick') return { station: 'compose', fixing: null, middle: usual }
    const start = startOf(setup)
    if (start !== START_LAST) return { station: start as State['station'], fixing: null, middle }
  }
  const kept = storedStation()
  const { station, fixing } = !again && kept.station === 'settings' ? kept.worked : kept
  if (station === 'fix' || station === 'letter') {
    if (open(station) && (fixing ? tray.some((picture) => picture.id === fixing) : station === 'letter')) return { station, fixing, middle }
  } else if (station && open(station)) return { station, fixing: null, middle }
  return { station: 'compose', fixing: null, middle }
}

/** The stations the add-ons that are on and trusted bring, in the order of the list. */
export const stationsOf = (addons: Addon[]): AddonStation[] =>
  addons
    .filter((addon) => addon.on && addon.trusted && !addon.problem)
    .flatMap((addon) =>
      (addon.stations ?? []).map((station) => ({ ...station, key: `station:${addon.id}:${station.name}` as const, addon: addon.id, addonName: addon.name })),
    )

/** The tool Fix opens with: the one chosen, unless the setup hides it; then the first shown. */
const shownTool = (tool: FixTool, setup: Setup | null | undefined, addons?: { tool: string }[]): FixTool => {
  const tools = shown('fixTools', setup) as FixTool[]
  // A tool of an add-on stays while its add-on is on; the setup does not list those.
  if (tool.startsWith('addon:') && addons?.some((entry) => entry.tool === tool)) return tool
  return tools.includes(tool) ? tool : (tools[0] ?? (tool.startsWith('addon:') ? 'adjust' : tool))
}

/** The family of the model the next sheet is made with ('anima', 'zimage', 'flux2klein'), or ''
 * for one of the A1111 family's kind (SDXL and the like). */
export const familyOf = (state: Pick<State, 'request' | 'options'>) => {
  const model = state.request?.model || state.options?.model || ''
  return state.options?.modelDefaults?.[model]?.family ?? ''
}

/** The base of the checkpoint the next batch is made with (`SDXL`, `SD 1.5`), or '' while it is not known. */
export const baseOfState = (state: Pick<State, 'request' | 'options'> & { models?: State['models'] }) =>
  entryOfCheckpoint(state.request?.model || state.options?.model || '', state.models?.checkpoints ?? [])?.base ?? ''

/** The base its ControlNets must be made for: that of the checkpoint, or of its family. */
export const controlBaseOf = (state: Pick<State, 'request' | 'options'> & { models?: State['models'] }) => {
  const family = familyOf(state)
  return family ? (state.options?.controls?.families?.[family] ?? '') : baseOfState(state)
}

/** The most cards of one part (regions.MOST_CARDS). */
export const MOST_PART_CARDS = 20

/** Where a click on a card goes: the part `Cards go to` names while it is there, else the whole frame (-1). */
export const cardTargetOf = (state: Pick<State, 'cardTarget' | 'request'>) =>
  state.cardTarget >= 0 && state.cardTarget < (state.request?.regions?.prompts.length ?? 0) ? state.cardTarget : -1

/** The request as it is sent, for the model of `state` (a batch made again brings its own):
 * one with no ControlNet made for it here takes no guides, and the regions of a family
 * of its own are not kept apart in the early steps. The words of its styles and LoRAs are in its texts already. */
export const sendable = (state: Pick<State, 'request' | 'options'>, request: SheetRequest): SheetRequest => {
  const family = familyOf(state)
  const { loras: _loras, pieces: _pieces, ...rest } = request
  let sent: SheetRequest = rest
  if (family && sent.controls?.length && !canControl(family, state.options?.controls)) sent = { ...sent, controls: [] }
  if (family === 'other' && sent.sampling) sent = { ...sent, sampling: undefined } // none is offered with it
  if (family && sent.clipSkip) sent = { ...sent, clipSkip: 0 } // only the encoders of SD 1.5, SD 2 and SDXL have one
  if (sent.regions) sent = { ...sent, regions: regionsToSend(sent.regions, family) }
  return sent
}

/** How soon a change of the form is kept. */
const KEEP_MS = 300

/** The form of the last session over a fresh one, without what is no longer on the disk. */
async function putBack(kept: Record<string, unknown>, fresh: SheetRequest, options: Options) {
  const named = cardsOf(kept)
  // What cannot be asked for now is not called missing: the style or the picture stays in the form.
  const [found, pictures] = await Promise.all([
    named.length ? api.compose('', '', named).catch(() => null) : null,
    api.references(typeof kept.model === 'string' && options.models.includes(kept.model) ? kept.model : '').catch(() => null),
  ])
  return restored(kept, fresh, {
    options,
    references: pictures ? new Set(pictures.cards.map((card) => card.id)) : { has: () => true } as unknown as Set<string>,
    hasCard: (card) => !found || found.used.some((one) => one.source === card.source && one.name === card.name),
  })
}

/** Whether the request has anything that `Clear` empties. */
export const clearable = (request: SheetRequest | null) =>
  !!request &&
  (request.cards.length > 0 ||
    request.prompt !== '' ||
    request.refs.length > 0 ||
    (request.controls?.length ?? 0) > 0 ||
    !!request.regions ||
    (request.loras?.length ?? 0) > 0)

/** The request with one change of it taken back: what the change set and nobody has touched since
 * is as it was, words typed before or after it stay. */
export function takenBack(now: SheetRequest, was: SheetRequest, made: SheetRequest): SheetRequest {
  const back: Record<string, unknown> = { ...now }
  const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b)
  for (const key of new Set([...Object.keys(was), ...Object.keys(made)]) as Set<keyof SheetRequest>) {
    if (key === 'pieces' || same(was[key], made[key])) continue
    if (same(now[key], made[key])) back[key] = was[key]
    else if (key === 'prompt' || key === 'negative') {
      const at = made[key] ? now[key].indexOf(made[key]) : -1
      if (at >= 0) back[key] = now[key].slice(0, at) + was[key] + now[key].slice(at + made[key].length)
    }
  }
  // Which words the chips wrote is found anew where the words are not those of then.
  back.pieces = back.prompt === was.prompt && back.negative === was.negative ? was.pieces : undefined
  return back as unknown as SheetRequest
}

/** While the pass goes on with a second model: what cannot be put into the request. */
export const GOING_ON = t('Not while continuing with a second model. Set it to None first.')

/** The first thing that stops `Go on with`, or ''. */
export function goOnBlock(state: Pick<State, 'request' | 'options'>): string {
  const { request } = state
  if (!request) return ''
  if (request.regions) return t('Not with regions: take them off first.')
  if (request.refs.length) return t('Not with reference images: remove them first.')
  if (request.controls?.length) return t('Not with ControlNet: remove it first.')
  if (request.loras?.some(overSteps)) return t('Not with LoRA weight changes over steps.')
  if (familyOf(state)) return t('Works only with SDXL-family checkpoints.')
  if (/align.?your.?steps|gits/i.test(request.scheduler)) return t('Not with the Align Your Steps or GITS schedule.')
  if (Object.keys(request.sampling ?? {}).length) return t('Not with sampling options: turn them off first.')
  return ''
}

/** How a new batch leans to the pictures picked: each picture follows one of them, in turn, so that
 * two are never read as two people; and from a share of the steps on, since the first steps lay out
 * the frame, and a batch that followed them there would be one picture many times. */
const PICKED = { kind: 'character', weight: 1, turn: true, start: 0.2 } as const
/** MiniMax H3 Image settles who is in the picture by its second step of six: read later, a picture is not followed at all (tried). */
const FOLLOWED_FROM: Record<string, number> = { h3image: 0.1 }

/** The references of a batch without those an earlier batch from the picked put in: the pictures
 * picked now take their place. */
export const keptRefs = (refs: RefPick[] | undefined, cards: ReferenceCard[]) =>
  (refs ?? []).filter((pick) => !(pick.turn && cards.find((card) => card.id === pick.id)?.from))

/** How many of the picked pictures of a batch a new one can lean to with its model (`ways`), and
 * why none where it cannot. */
export function fromPicked(sheet: Sheet, ways: RefWay[], cards: ReferenceCard[], anima: boolean): { most: number; why: string } {
  const params = sheet.pictures[0]?.params
  const no = (why: string) => ({ most: 0, why })
  if (!params || !sheet.pictures.some((picture) => picture.picked)) return no(t('Pick a picture of this batch first.'))
  if (params.matrix) return no(t('Not for an X/Y/Z plot.'))
  if (params.regions) return no(t('Not with regions.'))
  if (params.switch) return no(t('Not when the pass goes on with a second model.'))
  if (!ways.some((way) => way.kind === 'character')) return no(t('This model cannot follow a Character reference.'))
  const kept = keptRefs(params.refs, cards)
  if (anima && kept.some((pick) => pick.kind === 'character' || pick.kind === 'face')) return no(t('Anima follows one character, and this batch has its own already.'))
  if (kept.length >= 3) return no(t('This batch has three reference images already.'))
  return { most: 3 - kept.length, why: '' }
}

/** Why the pictures of the sheet go one at a time though more at once are asked for, or ''
 * (nyxdiffusion/batching.py why_not(), as far as the page can tell). */
export function batchBlock(state: Pick<State, 'request' | 'options' | 'turbo'>): string {
  const { request, options } = state
  if (!request || (request.batch ?? 1) <= 1) return ''
  if (/\{sgd?:|\{[^{}|]*\|[^{}]*\}|__[^_\s]\S*?__/i.test(`${request.prompt} ${request.negative}`))
    return t('Text drawn for each picture gives each picture its own prompt.')
  if (options?.batch?.alone?.includes(familyOf(state))) return t('This model makes one picture at a time.')
  if (request.refs.length) return t('References work with one picture at a time.')
  if (request.controls?.length) return t('With ControlNet, pictures are made one at a time.')
  if (request.regions) return t('Regions work with one picture at a time.')
  if (state.turbo) return t('A TensorRT engine is built for one picture at a time.')
  if (request.transparent) return t('Transparent pictures are made one at a time.')
  if (!options?.batch?.samplers.includes(request.sampler)) return t('This sampler works with one picture at a time.')
  return ''
}

/** The first thing that stops `Mix in`, or ''. */
export const mixBlock = (state: Pick<State, 'request' | 'options'>) =>
  familyOf(state) ? t('Works only with SDXL-family checkpoints.') : ''

/** The parts a model only ComfyUI's core knows has neither in its file nor found or chosen beside it, in words. */
export const lackedParts = (about: OtherModel | undefined) =>
  !about || about.what
    ? ''
    : [!about.inside?.includes('clip') && !about.encoders?.length ? t('a text encoder') : '', !about.inside?.includes('vae') && !about.vae ? 'VAE' : ''].filter(Boolean).join(', ')

/** Why the request cannot be made as it is, in one line; '' when it can. */
export function requestBlock(state: Pick<State, 'request' | 'options'> & { models?: State['models'] }): string {
  const request = state.request
  const lacks = lackedParts(state.options?.otherModels?.[modelOf(state)])
  if (lacks) return t('This model lacks {0}: see under it in Generation settings.', lacks)
  const misfit = canControl(familyOf(state), state.options?.controls) ? basesBlock(request?.controls, controlBaseOf(state), state.options?.controls) : ''
  if (misfit) return misfit
  const regions = regionsBlock(request, familyOf(state))
  if (regions) return regions
  const chips = chipsBlock(request)
  if (chips) return chips
  // Which face is meant is said before anything is drawn: the engine never guesses it.
  if (request?.refs.some((pick) => pick.kind === 'face' && !pick.box)) return t('Reference images: choose the face to follow.')
  if (request?.mix && mixBlock(state)) return t('Mix in {0}: {1}', shortName(request.mix.model), mixBlock(state))
  if (request?.switch && goOnBlock(state)) return t('Going on with {0}: {1}', shortName(request.switch.model), goOnBlock(state))
  return samplingBlock(state.options, request)
}

/** The model the next sheet is made with, by the host's name. */
export const modelOf = (state: Pick<State, 'request' | 'options'>) => state.request?.model || state.options?.model || ''

const POLL_MS = 700
let timer: number | null = null

/** Whether the tagger has read a picture in this page yet: its first read loads the model. */
export let tagsRead = false

/** A tag as compared: no case, spaces and underscores alike, escapes left out. */
const tagKey = (tag: string) => tag.replace(/\\/g, '').replace(/_/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase()

/** The words with the tags they lack put in at the end, after ", " (after a space when the
 * words end a sentence). Words written as sentences already have a tag they say anywhere. */
export function withTags(words: string, tags: string) {
  const have = new Set(words.split(',').map(tagKey).filter(Boolean))
  const sentences = isSentences(words)
  const fresh: string[] = []
  for (const tag of tags.split(',').map((entry) => entry.trim()).filter(Boolean)) {
    const key = tagKey(tag)
    if (have.has(key) || (sentences && says(words, key))) continue
    have.add(key)
    fresh.push(tag)
  }
  if (!fresh.length) return { text: words, added: 0 }
  return { text: joinWords([words, fresh.join(', ')]), added: fresh.length }
}

/** At most three names, then how many more. */
const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error))
export const namedFew = (names: string[]) => (names.length > 3 ? t('{0} and {1} more', names.slice(0, 3).join(', '), names.length - 3) : names.join(', '))

const TURBO_KEY = 'nyxdiffusion.turbo'
const readTurbo = () => {
  try {
    return window.localStorage.getItem(TURBO_KEY) === '1'
  } catch {
    return false
  }
}

// A name of its own: under the old one, `nyxdiffusion.early`, browsers kept it on without being asked.
const EARLY_KEY = 'nyxdiffusion.halfway'
/** Whether pictures are shown at half of their steps: off unless turned on in this browser. */
const readEarly = () => {
  try {
    return window.localStorage.getItem(EARLY_KEY) === '1'
  } catch {
    return false
  }
}

/** How many times the layout was changed: by hand, or by one kept. */
let setupsSent = 0
/** The last mark sent of a picture, while it is not answered. */
const marking = new Map<string, Promise<unknown>>()
let crowded = false
const busy = (jobs: Job[]) => jobs.some((job) => job.state === 'waiting' || job.state === 'running' || job.state === 'paused')
const made = (jobs: Job[]) => jobs.reduce((sum, job) => sum + job.done, 0)

/** The large view with every picture a newer version was just made of standing as that version;
 * null when nothing changes. Two pictures put beside each other are left as they are. */
function newerViewed(viewing: Viewing | null, before: Sheet[], now: Sheet[]): Viewing | null {
  if (!viewing || viewing.beside !== null) return null
  const was = new Map(before.flatMap((sheet) => sheet.pictures.map((picture) => [picture.id, picture.final || picture.id] as const)))
  const newer = new Map<string, string>()
  for (const sheet of now)
    for (const picture of sheet.pictures) if (picture.final && was.has(picture.id) && was.get(picture.id) !== picture.final) newer.set(was.get(picture.id) ?? '', picture.final)
  if (!viewing.ids.some((id) => newer.has(id))) return null
  return { ...viewing, ids: viewing.ids.map((id) => newer.get(id) ?? id) }
}

/** What is said of samplers and schedules a file names and the program does not have. */
const notKnown = (names: Set<string>) => (names.size ? ` ${t('Sampler or schedule type not available here. Its name is kept as written: {0}.', [...names].join(', '))}` : '')

export const useStore = create<State>((write, get, store) => {
  /** The trigger words of a LoRA, by its name, from the index as far as it is read. */
  const triggersByName = (name: string) => triggersOf(get().models?.loras?.find((entry) => entry.name.toLowerCase() === name.toLowerCase()))
  // Whoever sets the request, its words and its chips are of one piece (lib/requestWords.ts).
  const words = keeper(() => get()?.request ?? null, (request) => write({ request }), { triggers: triggersByName, nameOf: (name) => loraNameOf(arriving ?? get().options)(name) })
  let arriving: Options | null | undefined
  /** What became of a request once it was set: the LoRA tags of its words are chips then. */
  const kept = new WeakMap<SheetRequest, SheetRequest>()
  const set: typeof write = (partial) => {
    const change = typeof partial === 'function' ? partial(get()) : partial
    arriving = change.options
    if (change.request && change.request !== get().request) {
      const request = words.settled(change.request)
      kept.set(change.request, request)
      write({ ...change, request })
    } else write(change)
    arriving = undefined
    if (change.models?.loras) words.again()
  }
  store.setState = set as typeof store.setState
  /** The asking again of a page opened before the engine was ready; 0 when there is none. */
  let starting = 0
  /** A variant is being kept. */
  let promoting = false
  const fail = (error: unknown) => set({ error: error instanceof Error ? error.message : String(error) })
  // The stations of the add-ons, read from the server's list (no engine needed): those of the
  // add-ons that are on, can be read and are trusted as they are now.
  const readStations = async () => {
    try {
      const { addons } = await api.addons()
      set({ addonStations: stationsOf(addons), allStations: everyStation(addons) })
    } catch {
      // The rail keeps what it had; the Add-ons station says what is wrong.
    }
  }

  const readLibrary = async () => {
    const { sheets, tray, keep, pinned = '' } = await api.library()
    return keep ? { sheets, tray, keep, pinned } : { sheets, tray, pinned }
  }
  const loadLibrary = async () => set(await readLibrary())
  /** Pin a batch, or none; false when it could not be. */
  const pinTo = async (id: string) => {
    try {
      const { pinned, sheets } = await api.pinSheet(id)
      set({ pinned, sheets })
      return true
    } catch (error) {
      fail(error)
      return false
    }
  }

  /** The large view moved to a new version of the picture it shows (an edit that came back). */
  const showNewest = async (newest: string, before: '' | null = null) => {
    if (!get().viewing) return
    const { versions } = await api.versions(newest)
    const viewing = get().viewing
    if (!viewing) return
    // Only when the picture on show is one of that picture's versions, or its draft.
    if (!versions.some((version) => version.id === viewing.ids[viewing.index])) return
    const ids = [...viewing.ids]
    ids[viewing.index] = newest
    set({ viewing: { ...viewing, ids, before }, versions: {} })
    void get().loadVersions(newest)
  }

  /** While pictures are out in another program: every few seconds, whether one came back. */
  const editing = new Set<string>()
  let editTimer: ReturnType<typeof setTimeout> | null = null
  let editsSeen = -1
  const watchEdits = (draft: string) => {
    editing.add(draft)
    if (editTimer !== null) return
    const started = Date.now()
    const tick = async () => {
      editTimer = null
      try {
        // The count is of all of them: one is asked about, and the others when it has grown.
        const [first, ...others] = editing
        const { changes, newest } = await api.editsState(first)
        if (editsSeen < 0) editsSeen = changes
        if (changes !== editsSeen) {
          const came = [newest, ...(await Promise.all(others.map((id) => api.editsState(id)))).map((state) => state.newest)]
          editsSeen = changes
          await loadLibrary()
          set({ versions: {}, notice: t('An edit came back as a new version.'), noticeUndo: null })
          for (const one of came) if (one) await showNewest(one)
        }
      } catch {
        // The next look tries again.
      }
      // Looked for as long as the page is open, up to a working day.
      if (Date.now() - started < 8 * 3600 * 1000) editTimer = setTimeout(tick, 3000)
    }
    // The count before this edit, so that only what comes back from now on is news.
    void api
      .editsState(draft)
      .then((state) => {
        editsSeen = state.changes
      })
      .catch(() => undefined)
      .finally(() => {
        editTimer = setTimeout(tick, 3000)
      })
  }

  /** Ask how the jobs are getting on while any is waiting or running; the sheets are read
   * again each time a picture is finished, and once more when the last job ends. */
  let unanswered = 0
  let owed = false // the library was not read when a job made something: read with the next answer
  let asking = false // one question at a time: an older answer that came late would put the jobs back to what they were
  let again = false // a job was asked for while a question was on its way
  const watch = () => {
    if (asking) again = true
    if (timer !== null || asking) return
    const tick = async () => {
      timer = null
      asking = true
      try {
        const before = get().jobs
        const { jobs, model } = await api.jobs()
        // A job may have loaded another checkpoint: the page says which one is loaded now.
        const options = get().options
        // A run of card pictures that made one more: every mark of its cards reads its picture again.
        const moved = jobs.some((job) => job.kind === 'card_pictures' && job.done !== (before.find((was) => was.id === job.id)?.done ?? 0))
        const stamp = moved ? { cardPictureStamp: get().cardPictureStamp + 1 } : {}
        // The library is read before the jobs are told, and both are put on the page at once: a batch
        // of one picture, over but not read yet, would be gone from Results for a moment.
        let library: Awaited<ReturnType<typeof readLibrary>> | null = null
        let unread: unknown = null
        if (owed || made(jobs) !== made(before) || busy(jobs) !== busy(before)) {
          try {
            library = await readLibrary()
            owed = false
          } catch (error) {
            unread = error
            owed = true
          }
        }
        // A job asked for meanwhile is on the page already and not in this answer.
        const known = new Set([...before, ...jobs].map((job) => job.id))
        jobs.push(...get().jobs.filter((job) => !known.has(job.id)))
        const viewed = library && newerViewed(get().viewing, get().sheets, library.sheets)
        set({ jobs, ...stamp, ...library, ...(viewed ? { viewing: viewed, versions: {} } : {}), ...(options && typeof model === 'string' && model !== options.model ? { options: { ...(get().options ?? options), model } } : {}) })
        if (unread) throw unread
        // A run of card pictures that has ended says so: the tiles show what it made.
        for (const job of jobs) {
          const was = before.find((entry) => entry.id === job.id)
          const otherwise = [
            job.notes?.gone && (job.kind === 'finish' ? t('The checkpoint {0} is not here: Hires fix used the one that is loaded.', job.notes.gone) : t('The checkpoint {0} is not here: the one that is loaded was used.', job.notes.gone)),
            checkpointSaid(job.notes),
            job.notes?.moved && t('It was cropped or outpainted since it was generated: Hires fix left out its regions and its pose.'),
            job.notes?.loras_gone?.length && t('{0|LoRA|LoRAs} not here any more: {1}. It was drawn without {0|it|them}.', job.notes.loras_gone.length, job.notes.loras_gone.join(', ')),
            job.notes?.loras_other?.length && t('Left out, made for another kind of model than the checkpoint of this repair: {0}.', job.notes.loras_other.join(', ')),
            job.kind !== 'merge_save' && unscaledSaid(job.notes),
            job.notes?.unread?.map(fromServer).join(' '),
            job.notes?.lost && t('A reference picture was deleted before this was made: it was made without it.'),
            ...(job.notes?.instead ?? []).map(([which, asked, used]) => (which === 'sampler' ? t('The sampler {0} is not here: {1} was used.', asked, used) : t('The schedule type {0} is not here: {1} was used.', asked, used))),
            job.notes?.opaque && t('Something was drawn outside what was cut out, so the picture has a background again: {0} of {1}. Save without background takes it away.', job.notes.opaque, job.done),
            job.notes?.without?.length && t('Not here any more: {0}. It was made without {1|it|them}.', job.notes.without.join(', '), job.notes.without.length),
          ].filter(Boolean)
          if (otherwise.length && was && was.state !== job.state && job.state === 'done') {
            set({ notice: otherwise.join(' '), noticeUndo: null })
            continue
          }
          // A finish in tiles that took some the plain way says which and why; else nothing more.
          const plain = job.notes?.plain ?? 0
          if (job.kind === 'finish' && plain > 0 && job.state === 'done' && was && was.state !== 'done') {
            const why = [...new Set((job.notes?.why ?? []).map(plainWhy))].join(', ')
            set({
              notice: t('Hires fix done for {0}. {1} went without tiles: {1|it has|they have} {2}.', job.done, plain, why),
              noticeUndo: null,
            })
            continue
          }
          // The GGUF loader installed: the models read again, the GGUF ones among them.
          if (job.kind === 'gguf_install' && was && was.state !== job.state) {
            if (job.state === 'done') {
              set({ notice: t('The GGUF loader is installed: the GGUF models are in the list of models.'), noticeUndo: null })
              void get().reloadOptions()
            } else if (job.state === 'failed') set({ error: job.error || t('The GGUF loader could not be installed.'), notice: '' })
            continue
          }
          // A merge saved or a LoRA taken out: the lists of models read again, and it is said where it went.
          if ((job.kind === 'merge_save' || job.kind === 'lora_extract') && was && was.state !== job.state) {
            if (job.state === 'done') {
              const where = job.notes?.kind === 'loras' ? t('LoRAs') : t('Checkpoints')
              set({ notice: [t('Saved {0} in {1}.', job.notes?.file ?? t('the file'), where), unscaledSaid(job.notes)].filter(Boolean).join(' '), noticeUndo: null })
              void get().reloadOptions()
              void get().readModels(job.notes?.kind === 'loras' ? 'loras' : 'checkpoints', true).catch(() => [])
            } else if (job.state === 'failed') set({ error: job.error || t('It could not be saved.'), notice: '' })
            continue
          }
          if (job.kind !== 'card_pictures' || !was || !(was.state === 'running' || was.state === 'waiting' || was.state === 'paused')) continue
          if (job.state !== 'done' && job.state !== 'cancelled') continue
          const what = (job.label ?? '').replace(/^Card pictures( · )?/, '')
          const tail = what ? t(' for {0}', what) : ''
          set({
            notice:
              job.state === 'done'
                ? t('Made {0} style {0|preview|previews}{1}.', job.done, tail)
                : t('Stopped: made {0} of {1} style previews{2}.', job.done, job.total, tail),
            noticeUndo: null,
          })
        }
        unanswered = 0
        if (busy(jobs)) timer = window.setTimeout(() => void tick(), POLL_MS)
      } catch (error) {
        // Said once; asked again as long as a job goes on, for the server may only be busy.
        if (!unanswered) fail(error)
        unanswered += 1
        if ((owed || busy(get().jobs)) && timer === null) timer = window.setTimeout(() => void tick(), Math.min(10, unanswered) * POLL_MS)
      } finally {
        asking = false
        if (again && timer === null) timer = window.setTimeout(() => void tick(), POLL_MS)
        again = false
      }
    }
    timer = window.setTimeout(() => void tick(), POLL_MS)
  }

  /** Many pictures put into the tray or taken off it by one request; the ids of those it was done to. */
  const markAll = async (ids: string[], picked: boolean): Promise<string[]> => {
    // A mark made a moment ago goes first, or its answer would put the tray back to what it was.
    await Promise.allSettled(marking.values())
    try {
      const { marked, sheets, tray } = await api.markAll(ids, { picked })
      set({ sheets, tray, marks: get().marks + 1 })
      return marked
    } catch (error) {
      fail(error)
      return []
    }
  }

  /** A request that came with LoRA tags in its words (a recipe, a picture taken in): their trigger words are read first. */
  const withChips = async (request: SheetRequest): Promise<SheetRequest> => {
    if (!hasLora(request.prompt)) return request
    await get()
      .readModels('loras')
      .catch(() => [])
    return request
  }

  /** Undo of a change of the request, from `was` to what it is once the change is made. */
  const undoing = (was: SheetRequest, made: SheetRequest) => () => {
    const now = get().request
    if (now) set({ request: takenBack(now, was, kept.get(made) ?? made), notice: '', noticeUndo: null })
  }

  /** The form `made` with what is pinned left as it is, and what a notice says of that. */
  const pinned = (was: SheetRequest, made: SheetRequest, pins = get().pins) => {
    const { request, left } = heldBack(was, made, pins, get().options)
    return { request, left, said: leftWords(left) }
  }

  /** A job was asked for: show it at once and start watching. */
  const started = (job: Job) => {
    set({ error: '', jobs: [...get().jobs.filter((entry) => entry.id !== job.id), job] })
    watch()
  }
  /** The form a batch was made with, as its first picture tells it: the words as written, before
   * the styles were put in. */
  const formOf = async (id: string) => {
    const { options, request, sheets } = get()
    const sheet = sheets.find((one) => one.id === id)
    const first = sheet?.pictures[0]
    if (!options || !request || !sheet || !first) return null
    const { own, ...params } = first.params
    // References that took turns: each picture has its own one, the batch had them all.
    params.refs = [...new Map(sheet.pictures.flatMap((picture) => picture.params.refs ?? []).map((pick) => [pick.id, pick])).values()]
    const words = own ?? { prompt: params.prompt, negative: params.negative }
    const empty = { ...request, variation: undefined, subseed: undefined, cards: [], refs: [], controls: [], loras: [], pieces: undefined, regions: undefined, sampling: undefined, switch: undefined, mix: undefined, shift: undefined, guidance: undefined, prediction: undefined, vae: '', clipSkip: 0, transparent: false, seamless: false, asWritten: undefined, batch: 1 }
    const regions = params.regions?.own ? { ...params.regions, ...params.regions.own, own: undefined } : params.regions
    const made = await putBack({ ...params, ...words, regions, width: first.width, height: first.height, count: sheet.pictures.length } as Record<string, unknown>, empty, options)
    // A merge that was only tried is no part of the form.
    // The form has one variation: that a like began from others is told, not left out in silence.
    const further = !!params.starts?.length
    return params.merge ? { ...made, further, missing: [...made.missing, t('the merge {0}', mergeWords(params.merge))] } : { ...made, further }
  }

  /** A sheet asked for on this page: the results go to it, and are shown at once unless the
   * person works in another station (a picture asked for from the large view over it, or `from`
   * left before the engine answered). */
  const startedHere = async (asked: Promise<{ job: Job }>, { show = true, from = get().station } = {}) => {
    const { job } = await asked
    if (show && get().station === from) get().showResults()
    else get().setMiddle('results')
    set({ toSheet: job.sheet ?? '' })
    started(job)
  }

  return {
    options: null,
    request: null,
    cardTarget: -1,
    setCardTarget: (cardTarget) => set({ cardTarget }),
    finish: null,
    applied: null,
    likeness: 0.25,
    early: readEarly(),
    turbo: readTurbo(),
    setTurbo: (turbo) => {
      try {
        window.localStorage.setItem(TURBO_KEY, turbo ? '1' : '0')
      } catch {
        // Not kept: it still holds for this page.
      }
      set({ turbo })
    },
    setEarly: (early) => {
      try {
        window.localStorage.setItem(EARLY_KEY, early ? '1' : '0')
      } catch {
        // Not kept: it still holds for this page.
      }
      set({ early })
    },
    sheets: [],
    pinned: '',
    keep: 0, // the server's number arrives with the library before the page is shown
    tray: [],
    jobs: [],
    cardPictureStamp: 0,
    cardMarks: {},
    markCards: async (cards, again = false) => {
      const known = get().cardMarks
      const seen = new Set<string>()
      const asked = cards.filter((card) => {
        const key = `${card.source}
${card.name}`
        if (seen.has(key) || (!again && known[key])) return false
        seen.add(key)
        return true
      })
      for (let at = 0; at < asked.length; at += 500) {
        try {
          const { cards: found } = await api.aboutPictures(asked.slice(at, at + 500))
          set((state) => ({ cardMarks: { ...state.cardMarks, ...Object.fromEntries(found.map((one) => [`${one.source}
${one.name}`, one])) } }))
        } catch {
          return // the marks stay dots; asked again with the next change
        }
      }
    },
    watchJobs: () => watch(),
    viewing: null,
    versions: {},
    station: 'compose',
    middle: 'styles',
    toSheet: '',
    setMiddle: (middle) => {
      keepMiddle(middle)
      set({ middle })
    },
    referencesAsk: 0,
    showReferences: () => {
      get().goTo('compose')
      get().setMiddle('styles')
      set({ referencesAsk: get().referencesAsk + 1 })
    },
    blockAsk: '',
    showBlock: (id) => {
      get().goTo('compose')
      set({ blockAsk: id, ...(get().openPanel === 'form' ? { openPanel: '' as const } : {}) })
    },
    showResults: () => {
      get().goTo('compose')
      get().setMiddle('results')
    },
    fixing: null,
    fixTool: 'anatomy',
    addonStations: [],
    allStations: [],
    pinStation: async (row, on) => {
      set({ error: '' })
      await get().setSetup(withPin(get().options?.setup, row, on))
      if (get().error) set({ error: t('Could not save the pin. Try again.') })
    },
    movePin: async (key, step) => {
      set({ error: '' })
      await get().setSetup(movedPin(get().options?.setup, key, step))
      if (get().error) set({ error: t('Could not save the order. Try again.') })
    },
    stationReloads: 0,
    reloadStation: () => set({ stationReloads: get().stationReloads + 1 }),
    loadLibraryAgain: () => loadLibrary(),

    kits: null,
    kitsFree: null,
    kitsError: '',
    kitsWanted: [],
    kitsPicked: [],
    pickKits: (kitsPicked) => set({ kitsPicked }),
    kitsChosen: readKitsChosen(),
    chooseKit: (card, id) => {
      const kitsChosen = { ...get().kitsChosen, [card]: id }
      set({ kitsChosen })
      try {
        window.localStorage.setItem(KITS_CHOSEN_KEY, JSON.stringify(kitsChosen))
      } catch {
        // Without storage the cards show the recommended models next time.
      }
    },
    cardMemory: 0,
    systemMemory: 0,
    readKits: async () => {
      try {
        const { kits, free, memory, ram } = await api.kits()
        set({ kits, kitsFree: free ?? null, cardMemory: memory ?? 0, systemMemory: ram ?? 0, kitsError: '' })
      } catch (error) {
        set({ kitsError: (error as Error).message })
      }
    },

    downloads: [],
    downloadSpeeds: {},
    downloadsCleared: [],
    readDownloads: async () => {
      if (downloadTimer !== null) window.clearTimeout(downloadTimer)
      downloadTimer = null
      try {
        const before = get().downloads
        const { jobs, wanted = [] } = await api.civitaiDownloads()
        const now = Date.now()
        const speeds: Record<string, number> = {}
        for (const job of jobs) {
          const was = before.find((one) => one.id === job.id)
          const past = (now - downloadsRead) / 1000
          if (job.state === 'running' && was?.state === 'running' && past > 0.2) speeds[job.id] = Math.max(0, (job.done - was.done) / past)
        }
        downloadsRead = now
        const same = wanted.join() === get().kitsWanted.join()
        set({ downloads: jobs, downloadSpeeds: speeds, ...(!same && { kitsWanted: wanted }) })
        // Something was left unfinished by an earlier run: what of it is here has to be known.
        if (wanted.length && !get().kits) void get().readKits()
        // A model that arrived: the shelf, its counts and the host's lists of names follow.
        const arrived = jobs.filter((job) => job.state === 'done' && !before.some((was) => was.id === job.id && was.state === 'done'))
        // A file of an optional tool: what is here is read anew, and what the tools can do with it.
        if (arrived.some((job) => job.kind === 'kit')) {
          await get().readKits()
          await get().reloadOptions()
          void get().loadReferences() // a set may be what a model follows references by
          void get().readModels('checkpoints', true).catch(() => undefined)
        }
        if (arrived.some((job) => job.kind !== 'kit') && before.length) {
          const listed = arrived.map((job) => job.kind).filter((kind): kind is ModelKind => kind === 'checkpoints' || kind === 'loras' || kind === 'embeddings')
          for (const kind of new Set(listed)) void get().readModels(kind, true).catch(() => undefined)
          // All of them: it may be a VAE or an upscaler, and a checkpoint brings its usual values.
          await get().reloadOptions()
        }
        if (jobs.some((job) => job.state === 'waiting' || job.state === 'running')) {
          downloadTimer = window.setTimeout(() => void get().readDownloads(), 1000)
        }
      } catch {
        // One question without an answer: asked again while a file is still on its way.
        if (get().downloads.some((job) => job.state === 'waiting' || job.state === 'running')) {
          downloadTimer = window.setTimeout(() => void get().readDownloads(), 3000)
        }
      }
    },
    draftOpen: false,
    setDraftOpen: (draftOpen) => set({ draftOpen }),
    comicOpen: false,
    setComicOpen: (comicOpen) => set({ comicOpen }),
    collageOpen: false,
    setCollageOpen: (collageOpen) => set({ collageOpen }),
    shelfAsk: null,
    showOnShelf: (kind, file) => set({ shelfAsk: { kind, file }, station: 'compose', error: '', notice: '' }),
    keyAsked: 0,
    keySite: 'civitai',
    catalogAsked: null,
    openCatalog: (tab, purpose = '') => set({ catalogAsked: { tab, purpose }, station: 'civitai', error: '', notice: '' }),
    askKey: (keySite = 'civitai') => set({ keyAsked: get().keyAsked + 1, keySite, draftOpen: false, station: 'civitai' }),

    useExample: (settings) => {
      const { request, options } = get()
      if (!request || !options) return
      const { changes } = exampleRequest(settings, options)
      const made = { ...request, ...('negative' in changes ? {} : { negative: unwritten(request).negative }), ...changes, cards: [], refs: [], controls: [], regions: undefined, loras: [], pieces: undefined }
      const { request: next, left, said } = pinned(request, made)
      const notice = [exampleRequest(settings, options, left).notice, said].filter(Boolean).join(' ')
      const run = undoing(request, next)
      set({
        station: 'compose',
        request: next,
        error: '',
        notice,
        noticeUndo: { notice, run },
      })
      // Its LoRA tags are chips: their trigger words are read for them.
      void get().readModels('loras').catch(() => [])
    },

    setFixTool: (fixTool) => set({ fixTool, error: '', notice: '' }),

    repaint: async (strokes, prompt, strength, count, extra) => {
      const id = get().fixing
      if (!id) return null
      try {
        const spot = strokes.filter((stroke) => !stroke.colour).map(({ points, width }) => ({ points, width }))
        const colours = strokes.filter((stroke) => !!stroke.colour)
        const { job } = await api.repaint({
          id,
          strokes: spot,
          prompt,
          strength,
          count,
          ...(colours.length ? { colours } : {}),
          ...(extra?.soft ? { soft: true } : {}),
          ...(extra?.blur ? { blur: extra.blur } : {}),
          ...(extra?.inpaint ? { inpaint: true } : {}),
          ...(extra?.hand ? { hand: true } : {}),
          ...(extra?.take ? { take: true } : {}),
          ...(extra?.loras ? { loras: true } : {}),
          ...(extra?.face ? { face: extra.face, ...(extra.faceBox ? { face_box: extra.faceBox } : {}) } : {}),
          ...(extra?.mask ? { mask: extra.mask } : {}),
          ...(extra?.model ? { model: extra.model } : {}),
          ...(get().turbo ? { turbo: true } : {}),
        })
        started(job)
        return job.id
      } catch (error) {
        fail(error)
        return null
      }
    },

    extend: async (sides, prompt, strength, count, inpaint, loras) => {
      const id = get().fixing
      if (!id) return null
      try {
        const { job } = await api.extend({
          id,
          sides,
          prompt,
          strength,
          count,
          ...(inpaint ? { inpaint: true } : {}),
          ...(loras ? { loras: true } : {}),
          ...(get().turbo ? { turbo: true } : {}),
        })
        started(job)
        return job.id
      } catch (error) {
        fail(error)
        return null
      }
    },

    redraw: async (prompt, strength, count, size) => {
      const id = get().fixing
      if (!id) return null
      try {
        // A new seed each time, as Repaint has (-1).
        const { job } = await api.redraw({ id, prompt, strength, count, seed: -1, ...(size === 'model' && { size }) })
        started(job)
        return job.id
      } catch (error) {
        fail(error)
        return null
      }
    },

    fixAddon: async (tool, settings, words, strokes, count) => {
      const id = get().fixing
      if (!id) return null
      try {
        const { job } = await api.fixAddon({ id, tool, settings, words, strokes, count, seed: -1 })
        started(job)
        return job.id
      } catch (error) {
        fail(error)
        return null
      }
    },

    instruct: async (words, model, count, references, each, outfit, tool) => {
      const id = get().fixing
      if (!id) return null
      try {
        // A new seed each time, as Repaint has (-1).
        const { job } = await api.instruct({ id, words, model, count, seed: -1, ...(references?.length ? { references } : {}), ...(each?.length ? { each } : {}), ...(outfit ? { outfit } : {}), ...(tool ? { tool } : {}) })
        started(job)
        return job.id
      } catch (error) {
        fail(error)
        return null
      }
    },

    promote: async (variant, made = t('repainted')) => {
      const id = get().fixing
      if (!id || promoting) return false // one press at a time: the second would find it kept already
      const was = get().tray.find((entry) => entry.id === id)
      promoting = true
      try {
        const { tray } = await api.promote(id, variant)
        set(keptAs(was, tray, t('Kept: the {0} picture stands in the tray in place of the one it was made from.', made)))
        return true
      } catch (error) {
        fail(error)
        return false
      } finally {
        promoting = false
      }
    },
    error: '',
    notice: '',
    noticeUndo: null,
    track: (job) => started(job),

    clearRequest: () => {
      const request = get().request
      if (!request || !clearable(request)) return
      const cleared = { refs: request.refs, controls: request.controls ?? [], regions: request.regions }
      // Its styles take what they wrote into the negative prompt with them; the user's own words stay there.
      const { negative } = unwritten(request)
      const notice = t('The prompt is cleared.')
      const run = () => {
        const now = get().request
        if (!now) return
        // What was cleared comes back as it was; anything put in since stays after it.
        const kept = new Set(get().refCards.map((card) => card.id))
        const refs = [...cleared.refs.filter((pick) => kept.has(pick.id)), ...now.refs.filter((pick) => !cleared.refs.some((old) => old.id === pick.id))]
        set({
          request: {
            ...now,
            recipe: now.recipe ?? request.recipe,
            ...(now.prompt.trim() || now.cards.length
              ? {
                  cards: [...request.cards, ...now.cards.filter((card) => !request.cards.some((old) => old.source === card.source && old.name === card.name))],
                  prompt: joinWords([request.prompt, now.prompt]),
                  negative: now.negative === negative ? request.negative : now.negative,
                  loras: undefined,
                  pieces: undefined,
                }
              : { cards: request.cards, prompt: request.prompt, negative: now.negative === negative ? request.negative : now.negative, loras: request.loras, pieces: now.negative === negative ? request.pieces : undefined }),
            refs: refs.slice(0, 3),
            // The guides come back with their settings, before any put in since, as many as there is room for.
            controls: [...cleared.controls.filter((guide) => kept.has(guide.ref)), ...(now.controls ?? [])].slice(0, get().options?.controls?.max ?? 4),
            // The split comes back as it was, unless the frame was split anew since.
            regions: now.regions ?? cleared.regions,
          },
          notice: '',
          noticeUndo: null,
        })
      }
      set({
        request: { ...request, cards: [], prompt: '', negative, refs: [], controls: [], regions: undefined, loras: [], pieces: undefined, recipe: undefined },
        error: '',
        notice,
        noticeUndo: { notice, run },
      })
    },

    tileSize: storedTiles(),
    setTileSize: (tileSize) => {
      try {
        window.localStorage.setItem(TILE_KEY, tileSize)
      } catch {
        // Without storage the choice lasts until the page is loaded anew.
      }
      set({ tileSize })
    },

    unkept: '',
    setUnkept: (unkept) => {
      if (get().unkept !== unkept) set({ unkept })
    },
    kept: 0,

    pictureMenu: null,
    pointedPicture: '',
    sendTo: async (id, where) => {
      const picture = get().tray.find((entry) => entry.id === id) ?? get().find(id)
      // Fix and Letter work on what is in the tray.
      if (!picture?.picked) await get().mark(id, { picked: true })
      // Deleted a moment ago: mark has said so.
      if (!get().tray.some((entry) => entry.id === id)) return
      const shown = picture?.final || id
      if (where === 'fix') get().openFix(id)
      else if (where === 'letter') get().openLetter(id)
      else if (where === 'video') get().openVideo(shown)
      else get().openMesh(shown)
    },
    openPanel: '',
    setOpenPanel: (panel, open) => {
      if (open) set({ openPanel: panel, finishFor: '' })
      else if (get().openPanel === panel) set({ openPanel: '', finishFor: '' })
    },
    pinSheet: async (id) => {
      const before = get().pinned
      if (id === before || !(await pinTo(id))) return
      // One taken off that only its pin held in Results leaves them, and its drafts are no longer safe: said, with a way back.
      if (!before || get().sheets.some((sheet) => sheet.id === before)) return
      const notice = get().keep
        ? t('Batch unpinned. It has left Results but is still in Library. The next batch may delete its unpicked drafts.')
        : t('Batch unpinned. It has left Results but is still in Library.')
      const run = () => {
        set({ notice: '', noticeUndo: null })
        void pinTo(before)
      }
      set({ error: '', notice, noticeUndo: { notice, run } })
    },
    clearedSheets: storedCleared(),
    clearResults: () => {
      const { sheets, jobs, clearedSheets: before, pinned } = get()
      const making = new Set(jobs.filter((job) => job.state === 'waiting' || job.state === 'running').map((job) => job.sheet))
      // The pinned batch stays: it is there to be seen until it is unpinned.
      const gone = sheets.map((sheet) => sheet.id).filter((id) => !making.has(id) && id !== pinned)
      // Those of batches deleted since are let go.
      keepCleared(gone)
      const notice = t('Results cleared. No files were deleted, and picked pictures are still in the tray.')
      const run = () => {
        keepCleared(before)
        set({ clearedSheets: before, notice: '', noticeUndo: null })
      }
      set({ clearedSheets: gone, error: '', notice, noticeUndo: { notice, run } })
    },
    clearTray: async (ids) => {
      const gone = await markAll(ids, false)
      if (!gone.length) return
      const notice = t('Removed {0} {0|picture|pictures} from the tray.', gone.length)
      const run = () => {
        set({ notice: '', noticeUndo: null })
        void markAll(gone, true).then((back) => {
          const lost = gone.length - back.length
          if (lost && !get().error) set({ notice: t('{0} {0|picture was|pictures were} deleted in the meantime and could not be put back in the tray.', lost), noticeUndo: null })
        })
      }
      set({ error: '', notice, noticeUndo: { notice, run } })
    },
    hideSheet: (id) => {
      const { clearedSheets: before, pinned } = get()
      if (pinned === id) void pinTo('')
      const gone = [...before.filter((one) => one !== id), id]
      keepCleared(gone)
      const notice = t('The batch is off this screen. Its files are kept.')
      const run = () => {
        const now = get().clearedSheets.filter((one) => one !== id)
        keepCleared(now)
        set({ clearedSheets: now, notice: '', noticeUndo: null })
        if (pinned === id) void pinTo(id)
      }
      set({ clearedSheets: gone, error: '', notice, noticeUndo: { notice, run } })
    },
    takeSheet: async (id) => {
      const was = get().request
      const made = await formOf(id)
      if (!made || !was) return
      const { request, said } = pinned(was, made.request)
      const { missing } = made
      const notice = [missing.length ? t('Prompt and settings taken. No longer here: {0}.', missing.join(', ')) : t('Prompt and settings taken.'), made.further && t('It was made like a picture that had a variation already: the form holds only the last one, so the same pictures will not come out.'), said].filter(Boolean).join(' ')
      set({ request, station: 'compose', error: '', notice, noticeUndo: { notice, run: undoing(was, request) } })
      get().takeTags()
    },
    repeatSheet: async (id) => {
      const from = get().station
      const made = await formOf(id)
      if (!made) return
      // Without a part of it, it would be another picture under the same name: said, not made.
      if (made.missing.length) return set({ error: t('This batch cannot be generated again. No longer here: {0}.', made.missing.join(', ')), notice: '' })
      try {
        await startedHere(api.sheet(sendable({ ...get(), request: made.request }, { ...made.request, seed: -1 }), get().early, get().turbo), { from })
      } catch (error) {
        fail(error)
      }
    },
    batchFromPicked: async (id, most) => {
      const from = get().station
      const picked = get().sheets.find((one) => one.id === id)?.pictures.filter((picture) => picture.picked) ?? []
      const made = await formOf(id)
      if (!made || !picked.length) return
      if (made.missing.length) return set({ error: t('This batch cannot be generated again. No longer here: {0}.', made.missing.join(', ')), notice: '' })
      try {
        const kept = keptRefs(made.request.refs, get().refCards)
        const refs = [...kept]
        for (const picture of picked.slice(-Math.min(most, 3 - kept.length))) {
          const { card, cards } = await api.referenceFrom(picture.id)
          set({ refCards: cards })
          if (!refs.some((pick) => pick.id === card.id)) refs.push({ id: card.id, ...PICKED, start: FOLLOWED_FROM[familyOf({ request: made.request, options: get().options })] ?? PICKED.start })
        }
        await startedHere(api.sheet(sendable({ ...get(), request: made.request }, { ...made.request, refs, seed: -1 }), get().early, get().turbo), { from })
      } catch (error) {
        fail(error)
      }
    },
    showCleared: (ids) => {
      const left = ids ? get().clearedSheets.filter((id) => !ids.includes(id)) : []
      keepCleared(left)
      set({ clearedSheets: left })
    },
    openFix: (id) => set({ station: 'fix', fixing: id, fixTool: shownTool(get().fixTool, get().options?.setup, get().options?.fixAddons), viewing: null, error: '', notice: '' }),

    lettering: 0,
    openLetter: (id) => set({ lettering: get().lettering + 1, station: 'letter', fixing: id, viewing: null, error: '', notice: '' }),
    videoFirst: null,
    videoLast: null,
    setVideoLast: (id) => set({ videoLast: id }),
    stationModels: {},
    stationChoice: null,
    setStationModel: (station, name) => set((state) => (state.stationModels[station] === name ? state : { stationModels: { ...state.stationModels, [station]: name } })),
    setVideoFirst: (id) => set({ videoFirst: id }),
    openVideo: (id) => set({ station: 'video', videoFirst: id, viewing: null, error: '', notice: '' }),
    meshFrom: null,
    setMeshFrom: (id) => set({ meshFrom: id }),
    openMesh: (id) => set({ station: 'mesh', meshFrom: id, viewing: null, error: '', notice: '' }),
    takeFrame: async (id, at) => {
      const { picture } = await api.videoFrame(id, at)
      await loadLibrary()
      get().openFix(picture.id)
    },

    closeFix: () => {
      set({ station: 'compose' })
      get().setMiddle('results')
    },

    goTo: (station) => {
      if (station !== 'fix' && station !== 'letter') return set({ station, error: '', notice: '' })
      // Fix needs a picture: the one in work, or the first of the tray. Letter without one opens on its comic pages.
      const { fixing, tray } = get()
      const id = fixing && tray.some((picture) => picture.id === fixing) ? fixing : tray[0]?.id
      if (id || station === 'letter') set({ station, fixing: id ?? null, viewing: null, error: '', notice: '', ...(station === 'fix' ? { fixTool: shownTool(get().fixTool, get().options?.setup, get().options?.fixAddons) } : {}) })
    },

    arrange: (place, parts) => get().setSetup(withPlace(get().options?.setup, place, parts)),

    setSetup: async (setup) => {
      const options = get().options
      if (!options) return
      // Laid out at once; what the host keeps follows.
      set({ options: { ...options, setup } })
      const mine = ++setupsSent
      try {
        const kept = await api.setSetup(setup)
        const now = get().options
        // Changed again since: this answer says what is no longer so.
        if (now && mine === setupsSent) set({ options: { ...now, setup: kept.setup } })
      } catch (error) {
        if (mine === setupsSent) set({ options: { ...(get().options ?? options), setup: options.setup } })
        fail(error)
      }
    },

    savedSetups: [],
    loadSetups: async () => {
      try {
        set({ savedSetups: (await api.setups()).setups })
      } catch (error) {
        fail(error)
      }
    },
    saveSetup: async (name, note) => {
      try {
        const { saved, setups } = await api.saveSetup(named(get().options?.setup, name, note))
        set({ savedSetups: setups, error: '', notice: t('Saved the layout “{0}”.', saved.name) })
        return true
      } catch (error) {
        fail(error)
        return false
      }
    },
    useSetup: async (id) => {
      const mine = ++setupsSent
      try {
        const { setup } = await api.useSetup(id)
        const options = get().options
        // Laid out otherwise since: that is what was wanted last.
        if (options && mine === setupsSent) set({ options: { ...options, setup }, error: '', notice: t('The page is laid out as “{0}”.', setup.name) })
        return true
      } catch (error) {
        fail(error)
        return false
      }
    },
    renameSetup: async (id, name, note) => {
      try {
        set({ savedSetups: (await api.renameSetup(id, name, note)).setups })
      } catch (error) {
        fail(error)
      }
    },
    deleteSetup: async (id) => {
      try {
        set({ savedSetups: (await api.deleteSetup(id)).setups, error: '', notice: '' })
      } catch (error) {
        fail(error)
      }
    },
    importSetup: async (files) => {
      const names: string[] = []
      for (const file of files)
        try {
          const { saved, setups } = await api.importSetup(file)
          names.push(saved.name)
          set({ savedSetups: setups, station: 'settings', notice: names.length > 1 ? t('Imported the layouts: {0}. Use one from the list.', names.join(', ')) : t('Imported the layout “{0}”: use it from the list.', saved.name) })
        } catch (error) {
          fail(files.length > 1 ? new Error(`${file.name}: ${error instanceof Error ? error.message : String(error)}`) : error)
        }
    },

    refCards: [],
    refWays: [],

    loadReferences: async () => {
      try {
        // What can be followed depends on the model the pictures will be made with.
        const { cards, ways } = await api.references(get().request?.model ?? '')
        set({ refCards: cards, refWays: ways })
        // A reference that this model cannot follow in the way it was put in goes out of the request.
        const request = get().request
        const kinds = ways.map((way) => way.kind)
        if (request?.refs?.some((ref) => !kinds.includes(ref.kind))) {
          set({ request: { ...request, refs: request.refs.filter((ref) => kinds.includes(ref.kind)) } })
        }
      } catch (error) {
        fail(error)
      }
    },

    addReference: async (file) => {
      try {
        const { card, cards } = await api.addReference(file, file.name)
        set({ refCards: cards, error: '' })
        return card.id
      } catch (error) {
        fail(error)
        return ''
      }
    },

    referenceFrom: async (id) => {
      try {
        const { card, cards } = await api.referenceFrom(id)
        set({ refCards: cards, error: '', notice: t('Kept as the reference image “{0}”. It is on Generate, under Reference images.', card.name || 'picture') })
      } catch (error) {
        fail(error)
      }
    },

    deleteReference: async (id) => {
      try {
        const { cards } = await api.deleteReference(id)
        const request = get().request
        // A deleted card goes out of the request: as a reference, as the card of a guide, as a guide's mask.
        const controls = (request?.controls ?? []).filter((guide) => guide.ref !== id).map((guide) => (guide.mask === id ? { ...guide, mask: undefined } : guide))
        set({ refCards: cards, request: request ? { ...request, refs: request.refs.filter((pick) => pick.id !== id), controls } : request })
      } catch (error) {
        fail(error)
      }
    },

    toggleRef: (id) => {
      const { request, refWays } = get()
      if (!request) return
      if (request.refs.some((pick) => pick.id === id)) return set({ request: { ...request, refs: request.refs.filter((pick) => pick.id !== id) } })
      // Three at most, and only in a way the host can follow. With regions, a Pose reference only.
      // None while the pass goes on with a second model.
      const ways = request.regions ? refWays.filter((way) => way.kind === 'pose') : refWays
      if (request.refs.length >= 3 || !ways.length || request.switch) return
      set({ request: { ...request, refs: [...request.refs, { id, kind: ways[0].kind, weight: 1 }] } })
    },

    setRef: (id, changes) => {
      const request = get().request
      if (request) set({ request: { ...request, refs: request.refs.map((pick) => (pick.id === id ? { ...pick, ...changes } : pick)) } })
    },

    replaceRef: (id, next, cards) => {
      const request = get().request
      set({ refCards: cards, request: request ? { ...request, refs: request.refs.map((pick) => (pick.id === id ? { ...pick, id: next } : pick)) } : request })
    },

    addGuide: (guide) => {
      const request = get().request
      const most = get().options?.controls?.max ?? 4
      const now = request?.controls ?? []
      if (!request || now.length >= most || request.switch) return -1
      set({ request: { ...request, controls: [...now, guide] } })
      return now.length
    },

    setGuide: (index, changes) => {
      const request = get().request
      if (!request?.controls?.[index]) return
      set({ request: { ...request, controls: request.controls.map((guide, place) => (place === index ? { ...guide, ...changes } : guide)) } })
    },

    removeGuide: (index) => {
      const request = get().request
      if (request?.controls) set({ request: { ...request, controls: request.controls.filter((_, place) => place !== index) } })
    },

    setRegions: (regions) => {
      const request = get().request
      if (!request) return
      const after: SheetRequest = { ...request, regions: regions ?? undefined }
      // Regions win over sampling options: an option the action makes
      // impossible goes off at once, and `Undo` takes the action back with it.
      const clashing = clashingOn(get().options, after)
      if (!clashing.length) return set({ request: after })
      const notice = clashing.map(clashNotice).join(' ')
      const run = () => {
        const now = get().request
        if (now) set({ request: { ...now, regions: request.regions, sampling: request.sampling }, notice: '', noticeUndo: null })
      }
      set({
        request: { ...after, sampling: without(after.sampling, clashing.map((option) => option.name)) },
        error: '',
        notice,
        noticeUndo: { notice, run },
      })
    },

    setSampling: (name, value) => {
      const request = get().request
      if (!request) return
      const sampling = value === null ? without(request.sampling, [name]) : { ...(request.sampling ?? {}), [name]: value }
      set({ request: { ...request, sampling } })
    },

    samplingOpen: false,
    heldSize: null,
    pins: [],
    togglePin: (pin) => {
      const { pins, request, options } = get()
      const on = !pins.includes(pin)
      set({ pins: on ? [...pins, pin] : pins.filter((one) => one !== pin) })
      // `Loaded now` may be another one later: what is pinned is this one.
      if (on && pin === 'model' && request && !request.model && options?.model) set({ request: { ...request, model: options.model } })
    },
    formAll: false,
    setFormAll: (formAll) => set({ formAll }),
    setSamplingOpen: (samplingOpen) => set({ samplingOpen }),

    takeRegionsOff: () => {
      const request = get().request
      const was = request?.regions
      if (!request || !was) return
      const notice = t('Regions removed.')
      const run = () => {
        const now = get().request
        if (now) set({ request: { ...now, regions: now.regions ?? was }, notice: '', noticeUndo: null })
      }
      set({ request: { ...request, regions: undefined }, error: '', notice, noticeUndo: { notice, run } })
    },

    libraryAsk: null,
    showInLibrary: (query) => set({ libraryAsk: query, station: 'library', error: '', notice: '' }),
    finding: false,
    settingsAsk: '',
    settingsAt: '',
    showSettings: (section, at = '') => set({ settingsAsk: section, settingsAt: at, station: 'settings', error: '', notice: '' }),
    recipes: [],
    recipesRead: false,

    loadRecipes: async () => {
      try {
        set({ recipes: (await api.recipes()).recipes, recipesRead: true })
      } catch (error) {
        fail(error)
      }
    },

    saveRecipe: async (name, note, parts, id) => {
      const { request, finish, axisX, axisY, axisZ } = get()
      if (!request) return ''
      try {
        // Its styles left out: the words without them. Its words left out: the styles write theirs anew.
        const held = !parts.includes('styles') ? unwritten(request) : !parts.includes('prompt') ? { ...request, cards: request.cards.map(({ source, name }) => ({ source, name })) } : request
        const { recipe, recipes } = await api.saveRecipe({ name, note, request: sendable(get(), held), finish, axes: parts.includes('axes') ? { x: axisX, y: axisY, z: axisZ } : null, parts, id })
        set({ recipes, recipesRead: true, error: '', notice: t('Saved the recipe “{0}”.', recipe.name) })
        return recipe.id
      } catch (error) {
        fail(error)
        return ''
      }
    },

    copyRecipe: async (recipe) => {
      try {
        const { recipes } = await api.copyRecipe(recipe.id, t('{0} (copy)', recipe.name).slice(0, 80))
        set({ recipes, error: '', notice: '' })
      } catch (error) {
        fail(error)
      }
    },

    recipeModel: async (id, from, to) => {
      try {
        set({ recipes: (await api.recipeModel(id, from, to)).recipes, error: '' })
      } catch (error) {
        fail(error)
      }
    },

    recipeFrom: async (id, merge) => {
      try {
        const { recipe, recipes } = await api.recipeFrom(id, merge && t('Made on a merge that was not saved, and is not in this recipe: {0}', mergeWords(merge)))
        set({ recipes, viewing: null, station: 'recipes', error: '', notice: t('Saved how that picture was made as the recipe “{0}”.', recipe.name) + (merge ? ` ${t('Its merge of checkpoints is not in it: save the merge to use it again.')}` : '') })
      } catch (error) {
        fail(error)
      }
    },

    useRecipe: async (id, parts) => {
      try {
        const { recipe, request, finish, axes, notes } = await api.useRecipe(id, parts)
        // An old one may miss a list the page counts on.
        const whole = await withChips({ ...request, negative: request.negative ?? '', cards: request.cards ?? [], refs: request.refs ?? [], controls: request.controls ?? [] })
        const now = get()
        const held = recipe.parts ?? RECIPE_PARTS
        const taken = held.filter((part) => !parts || parts.includes(part))
        const all = taken.length === RECIPE_PARTS.length || !now.request
        let some: Partial<SheetRequest> = partsOf(whole, taken)
        if (!all && taken.includes('prompt')) {
          // Without its styles its own words alone, and the styles of the form write theirs into them.
          if (!taken.includes('styles')) some = { ...some, ...(await ownWords(whole)), cards: now.request!.cards.map(({ source, name }) => ({ source, name })) }
          some = { ...some, loras: undefined, pieces: undefined }
        }
        // All of it takes the place of the form's request; a part of it goes over what is there.
        const asked: SheetRequest = { ...(all ? whole : { ...now.request!, ...some }), recipe: id }
        const { request: made, said } = now.request ? pinned(now.request, asked) : { request: asked, said: '' }
        // The whole recipe takes the form's place: what it had and the recipe has not is named.
        const went = now.request ? addedOf(now.request).filter((key) => !addedOf(asked).includes(key)) : []
        const gone = went.length ? t('Not in this recipe, so taken out of the form: {0}.', addedNames(went)) : ''
        // Hires fix and the plot are beside the request: Undo puts back those the recipe changed and nobody has since.
        const beside: Partial<Pick<State, 'finish' | 'axisX' | 'axisY' | 'axisZ'>> = {
          ...(finish && taken.includes('finish') ? { finish } : {}),
          ...(axes && taken.includes('axes') ? { axisX: axes.x ?? NO_AXIS, axisY: axes.y ?? NO_AXIS, axisZ: axes.z ?? NO_AXIS } : {}),
        }
        const run = () => {
          const { request: held } = get()
          const back = (Object.keys(beside) as (keyof typeof beside)[]).filter((key) => get()[key] === beside[key]).map((key) => [key, now[key]])
          set({ ...Object.fromEntries(back), applied: now.applied, ...(held && now.request ? { request: takenBack(held, now.request, kept.get(made) ?? made) } : {}), notice: '', noticeUndo: null })
        }
        const notice = [t('The prompt and settings are filled in from the recipe “{0}”. Nothing is generated until you ask.', recipe.name), gone, said, ...notes].filter(Boolean).join(' ')
        set({ request: made, ...beside, station: 'compose', error: '', notice, noticeUndo: now.request ? { notice, run } : null })
        set({ applied: appliedOf(recipe, kept.get(made) ?? made, taken, 'finish' in beside) })
      } catch (error) {
        fail(error)
      }
    },

    renameRecipe: async (id, name, note) => {
      try {
        set({ recipes: (await api.renameRecipe(id, name, note)).recipes })
      } catch (error) {
        fail(error)
      }
    },

    deleteRecipe: async (id) => {
      try {
        set({ recipes: (await api.deleteRecipe(id)).recipes, error: '', notice: '' })
      } catch (error) {
        fail(error)
      }
    },

    openedRecipe: null,
    arrivedRecipe: '',
    openedRecipes: null,
    openJson: async (files) => {
      // Before anything is waited for: what is said of this drop meanwhile stays.
      set({ error: '', notice: '' })
      const layout = (file: File) =>
        file.text().then(
          (text) => (JSON.parse(text.replace(/^\uFEFF/, '')) as { kind?: unknown } | null)?.kind === 'nyxdiffusion-setup',
        ).catch(() => false)
      const layouts = await Promise.all(files.map(layout))
      const recipes = files.filter((_, at) => !layouts[at])
      if (recipes.length < files.length) await get().importSetup(files.filter((_, at) => layouts[at]))
      if (recipes.length) set(recipes.length === 1 ? { openedRecipe: { file: recipes[0], at: Date.now() }, openedRecipes: null } : { openedRecipes: { files: recipes, at: Date.now() }, openedRecipe: null })
    },
    takeRecipes: async (files) => {
      const names = new Map<string, string>() // the same file twice is one recipe
      const failed: string[] = []
      for (const file of files)
        try {
          const { recipe, recipes } = await api.importRecipe(file)
          names.set(recipe.id, recipe.name)
          set({ recipes })
        } catch (error) {
          failed.push(`${file.name}: ${error instanceof Error ? error.message : String(error)}`)
        }
      set({
        ...(names.size ? { station: 'recipes' as const } : {}),
        notice: names.size === 1 ? t('Imported the recipe “{0}”.', [...names.values()][0]) : names.size ? t('Imported {0} recipes.', names.size) : '',
        error: failed.length ? t('Not imported: {0}', failed.join('; ')) : '',
      })
      return !failed.length
    },
    takeRecipe: async (file, changes, use, parts) => {
      try {
        const { recipe, recipes } = await api.importRecipe(file)
        set({ recipes, arrivedRecipe: recipe.id })
        for (const { name, to } of changes.filter((one) => one.to)) set({ recipes: (await api.recipeModel(recipe.id, name, to!)).recipes })
        const accept = changes.filter((one) => !one.to).map(({ kind, name }) => ({ kind, name }))
        if (accept.length) set({ recipes: (await api.recipeModel(recipe.id, '', '', accept)).recipes })
        if (!use) set({ station: 'recipes', error: '', notice: t('Imported the recipe “{0}”.', recipe.name) })
        else {
          set({ error: '' })
          await get().useRecipe(recipe.id, parts)
        }
        return !get().error
      } catch (error) {
        fail(error)
        return false
      }
    },

    axisX: { kind: 'text', values: '' },
    axisY: NO_AXIS,
    axisZ: NO_AXIS,

    setAxis: (which, changes) => set({ [which]: { ...get()[which], ...changes } } as Pick<State, AxisKey>),

    swapAxes: (one, other) => {
      const now = get()
      set({ [one]: now[other], [other]: now[one] } as Pick<State, AxisKey>)
    },

    matrixAsked: readPlots(),
    toolBar: null,
    setToolBar: (toolBar) => set({ toolBar }),

    makeMatrix: async (shape) => {
      const { request, axisX, axisY, axisZ } = get()
      if (!request) return
      // A sampling axis of one option names it and its setting; of several, only the values.
      const samplingAxis = (form: AxisForm) => {
        if (form.which === 'several') return { kind: 'sampling', values: form.values }
        const { option, setting } = axisChoice(listedOptions(get().options, familyOf(get())), form.option, form.setting)
        return { kind: 'sampling', option: option?.name ?? '', ...(setting ? { setting: setting.key } : {}), values: form.values }
      }
      // What the form holds, as the server takes it.
      const axis = (form: AxisForm) =>
        form.kind === 'none'
          ? null
          : form.kind.startsWith('cards:')
            ? { kind: 'cards', category: form.kind.slice('cards:'.length) }
            : form.kind === 'without'
              ? { kind: 'without' }
            : form.kind === 'lora' || form.kind === 'lora_blocks'
              ? { kind: form.kind, lora: form.lora ?? '', values: form.values }
              : form.kind === 'sampling'
                ? samplingAxis(form)
                : form.kind === 'seed'
                  ? // A random seed is drawn here, so that a picture made later has the same one.
                    { kind: 'seed', values: valuesOfAxis(form).join('\n').replace(/^-\d+$/gm, () => String(Math.floor(Math.random() * 2 ** 31))) }
                : { kind: form.kind, values: form.values }
      try {
        // A style that changes from picture to picture is put in by the server, not written into the words of all.
        const changing = [axisX, axisY, axisZ].some((form) => form.kind === 'without' || form.kind.startsWith('cards:'))
        const sent = { request: sendable(get(), changing ? unwritten(request) : request), x: axis(axisX), y: axis(axisY), z: axis(axisZ) }
        const { job, sheet, seed } = await api.matrix(sent)
        // The seed the server drew, so that what is missing later is made with the same one.
        set({ matrixAsked: keepPlot(get().matrixAsked, sheet, { ...shape, sent: { ...sent, request: { ...sent.request, seed } } }) })
        started(job)
      } catch (error) {
        fail(error)
      }
    },

    repeatMatrix: async (id) => {
      const plot = get().matrixAsked[id]
      if (!plot?.sent) return
      try {
        // A Seed axis is the plot's own seeds: as many new ones.
        const anew = (axis: unknown) => {
          const { kind, values } = (axis ?? {}) as { kind?: string; values?: string }
          return kind === 'seed' ? { kind, values: valuesOfAxis({ kind, values: values ?? '' }).map(() => String(Math.floor(Math.random() * 2 ** 31))).join('\n') } : axis
        }
        const sent = { ...plot.sent, x: anew(plot.sent.x), y: anew(plot.sent.y), z: anew(plot.sent.z), request: { ...plot.sent.request, seed: -1 } } as typeof plot.sent
        const { job, sheet, seed } = await api.matrix(sent)
        set({ matrixAsked: keepPlot(get().matrixAsked, sheet, { ...plot, sent: { ...sent, request: { ...sent.request, seed } } }) })
        started(job)
      } catch (error) {
        fail(error)
      }
    },

    fillMatrix: async (id, seed, places) => {
      const sent = get().matrixAsked[id]?.sent
      if (!sent) return
      try {
        started((await api.matrix({ ...sent, request: { ...sent.request, seed: seed ?? sent.request.seed }, sheet: id, places })).job)
      } catch (error) {
        fail(error)
      }
    },

    applyPlace: (picture) => {
      const { request: was, models } = get()
      const matrix = picture.params.matrix
      if (!was || !matrix?.set) return
      const asked = requestAt(get().request ?? was, matrix, (name) => newChip(name, models.loras?.find((entry) => entry.name.toLowerCase() === name.toLowerCase())))
      const { request, said } = pinned(was, asked)
      const notice = [t('Applied: {0}.', placeWords(matrix)), said].filter(Boolean).join(' ')
      set({ request, error: '', notice, noticeUndo: { notice, run: undoing(was, request) } })
    },

    toggleCard: (card) => {
      const request = get().request
      if (!request) return
      const same = (entry: CardRef) => entry.name === card.name && (entry.source === card.source || !!card.copies?.includes(entry.source))
      const target = cardTargetOf(get())
      if (target >= 0 && request.regions) {
        const regions = request.regions
        const lists = regions.prompts.map((_, index) => regions.cards?.[index] ?? [])
        const mine = lists[target]
        if (card.add && mine.some(same)) return
        if (!mine.some(same) && mine.length >= MOST_PART_CARDS) return set({ error: t('A region holds up to {0} styles.', MOST_PART_CARDS) })
        lists[target] = mine.some(same) ? mine.filter((entry) => !same(entry)) : [...mine, { source: card.source, name: card.name }]
        const cards = lists.some((list) => list.length) ? lists : undefined
        return set({ request: { ...request, regions: { ...regions, cards } } })
      }
      if (card.add && request.cards.some(same)) return
      const cards = request.cards.some(same)
        ? request.cards.filter((entry) => !same(entry))
        : [...request.cards, { source: card.source, name: card.name }]
      knownWords(card)
      set({ request: { ...request, cards } })
    },

    keepPage: async (session, name, page) => {
      try {
        await api.keepPage(session, name, page)
        await loadLibrary()
        set({ error: '', unkept: '', kept: get().kept + 1, notice: t('Kept: the comic page is a new picture in the tray.') })
        return true
      } catch (error) {
        fail(error)
        return false
      }
    },

    keepFix: async (session, model) => {
      const id = get().fixing
      if (!id) return
      const lettered = get().station === 'letter'
      try {
        // Only the editors of Fix keep through here; Adjust and the variant tools have their own.
        // What the editor was opened on: Letter the newest version without lettering, the
        // others the newest one (LetterStation, FixStation).
        const picture = get().tray.find((entry) => entry.id === id)
        const from = picture ? (lettered ? picture.clean || picture.id : picture.final || picture.id) : ''
        const { tray } = await api.keep(session, id, (lettered ? 'letter' : get().fixTool) as Parameters<typeof api.keep>[2], from, model)
        set(keptAs(picture, tray, lettered ? t('Kept: the lettered picture replaces its source picture in the tray.') : t('Kept: the fixed picture replaces its source picture in the tray.')))
      } catch (error) {
        fail(error)
      }
    },

    reloadOptions: async () => {
      void readStations()
      try {
        const options = await api.options()
        const { options: before, request, finish } = get()
        // The layout is the page's own: it may have been changed while this was asked for.
        // The model the page knows as loaded may have been deleted since.
        const kept = before?.model && (options.models.includes(before.model) || !before.models.includes(before.model)) ? before.model : options.model
        set({ options: { ...options, model: kept, ...(before ? { setup: before.setup } : {}) } })
        // The first model came while the page was open: the form takes the values it is made for.
        if (before && !before.model && options.model && request && !request.model) {
          const { steps, cfg, sampler, scheduler, width, height } = options.settings
          set({ request: pinned(request, { ...request, steps, cfg, sampler, scheduler, width, height }).request })
          void get().loadReferences()
        }
        if (finish && options.finishBase && !finish.own?.includes('upscaler')) set({ finish: { ...finish, upscaler: options.finishBase.upscaler } })
      } catch (error) {
        fail(error)
      }
    },

    modelsSeen: 0,

    lookForModels: async (now = false) => {
      if (!get().options) return
      window.clearTimeout(modelsAgain)
      const since = Date.now() - modelsLooked
      if (!now && since < LOOK_MODELS_MS) {
        // Put off, never left out: the shelf may show a file the other lists do not know yet.
        modelsAgain = window.setTimeout(() => void get().lookForModels(), LOOK_MODELS_MS - since + 50)
        return
      }
      modelsLooked = Date.now()
      try {
        const { rev } = await api.modelsRev()
        if (rev === modelsRev && !now) return
        const first = !modelsRev
        modelsRev = rev
        if (first && !now) return
        await get().reloadOptions()
        await Promise.all((Object.keys(get().models) as ModelKind[]).map((kind) => get().readModels(kind, true).catch(() => [])))
        set({ modelsSeen: get().modelsSeen + 1 })
        // A large file may still be on its way into the folder: looked at again until it stands still.
        if (!now) modelsAgain = window.setTimeout(() => void get().lookForModels(), LOOK_MODELS_MS + 1000)
      } catch {
        // No answer now: the next look asks again.
      }
    },

    start: async () => {
      void readStations()
      try {
        // Before the lists themselves: what comes in between is found at the next look.
        if (!modelsRev) modelsRev = await api.modelsRev().then((answer) => answer.rev, () => '')
        const options = await api.options()
        // The library is read before the page is shown, so that it opens on its station at once.
        const { sheets, tray, keep, pinned = '' } = await api.library()
        if (keep) set({ keep })
        set({ pinned })
        const { jobs } = await api.jobs()
        // Without the last session the results begin empty too, as after `Clear results`; a batch still being made stays.
        const making = new Set(jobs.filter((job) => job.state === 'waiting' || job.state === 'running').map((job) => job.sheet))
        const empty = firstOfWindow() && storedRestore() !== 'all'
        if (empty) {
          const clearedSheets = sheets.map((sheet) => sheet.id).filter((id) => !making.has(id) && id !== pinned)
          keepCleared(clearedSheets)
          set({ clearedSheets })
        }
        // The page starts with what `Clear` leaves: the settings of the last sheet (model, size,
        // steps and the rest, and its negative prompt), with no cards, no words and no references.
        // With a session kept, what stood in the panel then is put back over it.
        const kept = readSession()
        // What can be taken off is not taken from the last batch: it was taken off since, or never kept.
        const fresh = withoutExtras({ ...options.settings, negative: await ownNegative(options.settings), cards: [], prompt: '', refs: [], controls: [] })
        const begun = storedRestore() === 'nothing' ? { ...fresh, ...options.defaults, cards: [], prompt: '', refs: [], controls: [] } : fresh
        const { request, missing } = kept ? await putBack(kept, begun, options) : { request: begun, missing: [] }
        // The recipe the form was set from stays with it, and one deleted since is named once.
        const from = appliedIn(kept, options)
        if (from) request.recipe = from.applied.id
        const gone = from && !(await api.recipes().then(({ recipes }) => recipes.some((one) => one.id === from.applied.id), () => true)) ? from.applied.name : ''
        const lost = [
          missing.length ? t('The last session is restored. No longer here: {0}.', missing.join(', ')) : '',
          gone ? t('The recipe “{0}” was deleted. What it set stays in the form.', gone) : '',
        ].filter(Boolean).join(' ')
        // An add-on that kept the program from starting was left out of this start.
        // Said once for each start of the engine, not at each opening of the page.
        const stopped = toldOfStart(options.startedAs) ? [] : (options.stoppedAddons ?? [])
        const said = [
          stopped.length ? t('The add-on “{0}” kept the program from starting and was switched off. Add-ons says why.', stopped.join(', ')) : '',
          toldOfMissing(lost) ? '' : lost,
        ].filter(Boolean)
        if (said.length) set({ notice: said.join(' ') })
        // A model that is gone is pinned no more: another one stands in its place.
        const pins = asPins(kept?.pins).filter((pin) => pin !== 'model' || !missing.includes(String(kept?.model || kept?.loaded || '')))
        set({ options, request, pins, finish: from?.finish ?? options.finish, applied: from?.applied ?? null, likeness: options.variation.default, sheets, tray, ...opening(empty ? sheets.filter((sheet) => making.has(sheet.id)) : sheets, tray, options.setup ?? null, !firstOfWindow()), fixTool: shownTool(get().fixTool, options.setup, options.fixAddons) })
        windowBegun()
        words.forget()
        if (starting) set({ error: '' })
        starting = 0
        set({ jobs })
        if (busy(jobs)) watch() // a job started before the page was reloaded
        // A Civitai download that went on while the page was away: the top bar's dot follows it.
        void get().readDownloads()
      } catch (error) {
        // Opened before the engine is ready, or while it starts again: said once, asked again
        // until it answers, and the page opens then by itself.
        if (get().options) return fail(error)
        if (!starting) set({ error: `${error instanceof Error ? error.message : String(error)} ${t('This page opens by itself once it is ready.')}` })
        starting = window.setTimeout(() => void get().start(), START_AGAIN_MS)
      }
    },

    setRequest: (changes) => {
      const request = get().request
      if (!request) return
      set({ request: { ...request, ...changes } })
      // Another model may follow other kinds of references.
      if ('model' in changes && changes.model !== request.model) void get().loadReferences()
    },

    setFinish: (changes) => {
      const finish = get().finish
      if (!finish) return
      // Enlarging set by hand is kept as such; what is not keeps following the host's own settings.
      const touched = (['upscaler', 'scale', 'denoise'] as const).filter((key) => key in changes)
      const own = [...new Set([...(finish.own ?? []), ...touched])]
      set({ finish: { ...finish, ...changes, own: 'own' in changes ? (changes.own ?? []) : own } })
      // Kept on the server half a second after the last change, so a reload keeps it too.
      finishSaving.soon()
    },

    setLikeness: (value) => {
      const range = get().options?.variation
      if (range) set({ likeness: Math.min(range.max, Math.max(range.min, value)) })
    },

    makeSheet: async () => {
      const request = get().request
      if (!request) return
      // A request the server would refuse for its regions or its chips is not sent (Ctrl+Enter gets here too).
      const blocked = requestBlock(get())
      if (blocked) return set({ error: blocked, notice: '' })
      try {
        await startedHere(api.sheet(sendable(get(), request), get().early, get().turbo))
      } catch (error) {
        fail(error)
      }
    },

    trySheet: async (merge) => {
      const request = get().request
      if (!request) return
      const blocked = requestBlock(get())
      if (blocked) return set({ error: blocked, notice: '' })
      try {
        const sent: SheetRequest = { ...sendable(get(), request), model: merge.a, merge, mix: undefined, switch: undefined }
        await startedHere(api.sheet(sent, get().early, false))
      } catch (error) {
        fail(error)
      }
    },

    tryBeside: async (asked) => {
      const request = get().request
      if (!request) return ''
      const blocked = requestBlock(get())
      if (blocked) {
        set({ error: blocked, notice: '' })
        return ''
      }
      try {
        const sent: SheetRequest = { ...sendable(get(), request), count: 1, batch: 1, mix: undefined, switch: undefined }
        const { job, sheet } = await api.beside(sent, asked.map(({ label, of }) => (typeof of === 'string' ? { label, model: of } : { label, model: of.a, merge: of })))
        started(job)
        return sheet
      } catch (error) {
        fail(error)
        return ''
      }
    },

    moreLike: async (id) => {
      const { request, likeness, early, turbo } = get()
      if (!request) return
      try {
        await startedHere(api.like(id, likeness, request.count, early, turbo, request.batch ?? 1), { show: get().station === 'compose' })
      } catch (error) {
        fail(error)
      }
    },

    finishPicked: async () => {
      const { finish } = get()
      // What is finished already, or waits for it, is not finished again by this button.
      const ids = toFinish(get()).map((picture) => picture.id)
      if (!finish || !ids.length) return
      try {
        const { job, unkept } = await api.finish(ids, finish, get().turbo)
        set({ finishAsked: { ...get().finishAsked, [job.id]: ids } })
        started(job)
        if (unkept) set({ error: FINISH_UNKEPT })
      } catch (error) {
        fail(error)
      }
    },

    finishAsked: {},
    finishFor: '',
    openFinish: (id) => set({ finishFor: id, openPanel: 'finish' }),
    finishAgain: async (id) => {
      const { tray, find, finish, turbo } = get()
      const picture = tray.find((entry) => entry.id === id) ?? find(id)
      if (!finish) return
      get().setOpenPanel('finish', false)
      try {
        const again = !picture || !unfinished(picture)
        const { job, unkept } = await api.finish([id], finish, turbo, again)
        set({ finishAsked: { ...get().finishAsked, [job.id]: [id] } })
        started(job)
        if (unkept) set({ error: FINISH_UNKEPT })
      } catch (error) {
        fail(error)
      }
    },

    finishFolder: async (folder, prompt, told, wanted) => {
      const finish = get().finish
      if (!finish) return ''
      try {
        const taken = await wholeFolder('finish', folder, (from) => api.finishFolder(folder, finish, prompt, from), (part, done, all) => {
          told(done, all)
          if (part.job) started(part.job)
          // The new sheet is on Pick as any sheet is.
          void loadLibrary().catch(fail)
        }, wanted)
        const left = taken.skipped.length ? t(' · {0} skipped: {1}.', taken.skipped.length, namedFew(taken.skipped)) : ''
        if (taken.error) return stoppedHalfWay(taken.pictures, taken.left, errorText(taken.error))
        if (!taken.pictures) return `${t('None of that folder\'s pictures could be read.')} ${namedFew(taken.skipped)}.`
        set({
          error: '',
          notice: taken.left ? stoppedHalfWay(taken.pictures, taken.left) : taken.batches > 1 ? t('{0} {0|picture|pictures} added to Results in {1} batches.{2}', taken.pictures, taken.batches, left) : t('{0} {0|picture|pictures} added to Results as one batch.{1}', taken.pictures, left),
          noticeUndo: null,
        })
        return ''
      } catch (error) {
        const skipped: string[] = (error as { skipped?: string[] }).skipped ?? []
        return skipped.length ? `${errorText(error)} ${namedFew(skipped)}.` : errorText(error)
      }
    },

    dragging: false,
    putTags: async (from, said) => {
      try {
        const { words } = await api.tagsOf(from)
        tagsRead = true
        const request = get().request
        if (!request) return
        const { text, added } = withTags(request.prompt, words)
        const library = !(from instanceof Blob)
        const notice = added ? (said ?? t('{0} {0|tag|tags} added to the end of the prompt.', added)) : t('The prompt has all its tags already.')
        const run = undoing(request, { ...request, prompt: text })
        set({
          ...(library ? { station: 'compose' as const, viewing: null } : {}),
          request: { ...request, prompt: text },
          error: '',
          notice,
          noticeUndo: added ? { notice, run } : null,
        })
      } catch (error) {
        fail(error)
      }
    },

    editElsewhere: async (id, editor) => {
      try {
        const made = await api.editOpen(id, editor)
        set({ error: '', notice: t('Opened in {0}. Save it there: it comes back here as a new version.', made.editor), noticeUndo: null })
        watchEdits(made.draft)
      } catch (error) {
        fail(error)
      }
    },

    makeCurrent: async (id, notice) => {
      try {
        const { picture, tray } = await api.makeCurrent(id)
        set({ tray, versions: {}, error: '', notice, noticeUndo: null })
        await loadLibrary()
        // Two versions side by side stay so: the new one, and the one it was put over.
        await showNewest(picture.id, get().viewing?.before ? '' : null)
        return true
      } catch (error) {
        fail(error)
        return false
      }
    },

    takeEdit: async (id, file) => {
      try {
        const { picture, tray } = await api.editTake(id, file)
        set({ tray, versions: {}, error: '', notice: t('The edited file is the newest version now.'), noticeUndo: null })
        await loadLibrary()
        await showNewest(picture.id)
      } catch (error) {
        fail(error)
      }
    },

    writeOut: async () => {
      const request = get().request
      if (!request?.prompt.trim()) return
      try {
        set({ error: '', notice: t('Expanding the prompt…'), noticeUndo: null })
        const made = await api.writeOut({ words: request.prompt, negative: request.negative ?? '', width: request.width, height: request.height, seed: -1 })
        const now = get().request
        if (!now) return
        if (!made.added) return set({ notice: t('{0} had nothing to add.', made.model) })
        const notice = t('{0} expanded the prompt.', made.model)
        // To the prompt as it is now: it may have been typed on meanwhile.
        const next = { ...now, prompt: joinWords([now.prompt, made.added]) }
        const run = undoing(now, next)
        set({ request: next, notice, noticeUndo: { notice, run } })
      } catch (error) {
        fail(error)
      }
    },

    putDescription: async (from) => {
      try {
        // A caption takes seconds, the first one longer: the model is loaded then.
        set({ error: '', notice: t('Describing the picture…'), noticeUndo: null })
        const { text } = await api.describe(from)
        const request = get().request
        if (!request || !text) return
        const notice = t('Its description was added to the end of the prompt.')
        const next = { ...request, prompt: joinWords([request.prompt, text]) }
        const run = undoing(request, next)
        set({
          ...(!(from instanceof Blob) ? { station: 'compose' as const, viewing: null } : {}),
          request: next,
          error: '',
          notice,
          noticeUndo: { notice, run },
        })
      } catch (error) {
        fail(error)
      }
    },

    reading: null,
    readFiles: async (files) => {
      if (!files.length) return
      set({ reading: { files, at: 0, reads: files.map(() => undefined), from: files.map(() => undefined) } })
      // One request each, in turn; a newer drop stops the reading of this one.
      for (let at = 0; at < files.length; at += 1) {
        let read: FileRead | string
        const asked = savedFrom(files[at])
        try {
          read = await api.readPicture(files[at], files[at].name)
        } catch (error) {
          read = error instanceof Error ? error.message : String(error)
        }
        const from = await asked
        const now = get().reading
        if (!now) return
        // By the file, not its place: one put into the tray meanwhile has left the list.
        const place = now.files.indexOf(files[at])
        if (now.files !== files && !now.files.some((file) => files.includes(file))) return
        if (place < 0) continue
        const put = <T,>(list: T[], value: T) => list.map((entry, index) => (index === place ? value : entry))
        set({ reading: { ...now, reads: put(now.reads, read), from: put(now.from, from) } })
      }
    },
    readAt: (at) => {
      const reading = get().reading
      if (reading && at >= 0 && at < reading.files.length) set({ reading: { ...reading, at } })
    },
    closeReading: () => set({ reading: null }),
    readDone: (file) => {
      const { reading } = get()
      const at = reading?.files.indexOf(file) ?? -1
      if (!reading || at < 0) return
      const without = <T,>(list: T[]) => list.filter((_, index) => index !== at)
      const files = without(reading.files)
      set({ reading: files.length ? { files, at: Math.min(reading.at, files.length - 1), reads: without(reading.reads), from: without(reading.from) } : null })
    },

    takeRead: async (key) => {
      const { reading, request, options, finish } = get()
      const read = reading?.reads[reading.at]
      if (!reading || !request || !read || typeof read === 'string') return
      const name = reading.files[reading.at].name
      const lines = readLines(read, request, options, finish).filter((line) => line.take && line.differs && (key === 'all' || line.key === key))
      if (!lines.length) return
      let next = takeLines(read, request, lines, key === 'all')
      // The tags of LoRAs in the words taken become chips, as in a recipe.
      if (next.prompt !== request.prompt) next = await withChips(next)
      const was = request
      // One line taken by itself is the user's own hand: a pin holds against all of them only.
      const over = key === 'all' ? pinned(was, next) : null
      if (over) next = over.request
      const taken = freeLines(lines, over?.left ?? [])
      const back = undoing(was, next)
      const second = lines.find((line) => line.finish)?.finish
      const run = () => {
        back()
        if (second && finish) get().setFinish(finish)
      }
      if (second) get().setFinish({ ...second, own: [...new Set([...(finish?.own ?? []), ...(second.own ?? [])])] })
      const notice =
        key === 'all'
          ? [taken.length ? t('Took its settings from {0}: {1}.', name, taken.map((line) => line.said).join(', ')) : '', over!.said].filter(Boolean).join(' ')
          : t('Copied its {0} from {1}.', lines[0].said, name)
      set({ request: next, error: '', notice, noticeUndo: { notice, run }, ...(key === 'all' ? { reading: null } : {}) })
      if ((next.model || '') !== (was.model || '')) void get().loadReferences()
    },

    addReadToLibrary: async (all) => {
      const unknown = new Set<string>()
      const reading = get().reading
      if (!reading) return
      const files = all ? reading.files : [reading.files[reading.at]]
      const left: File[] = []
      let sheet = ''
      let wrong = ''
      for (const file of files) {
        try {
          const { picture, unknown: names } = await api.addToLibrary(file, file.name, sheet)
          sheet = picture.sheet
          names?.forEach((name) => unknown.add(name))
        } catch (error) {
          // One that cannot be taken in does not keep the others out.
          left.push(file)
          wrong ||= `${file.name}: ${error instanceof Error ? error.message : String(error)}`
        }
      }
      const added = files.length - left.length
      const notice = !added ? '' : (all ? t('Added {0} pictures to the library as one batch.', added) : t('Added {0} to the library. The prompt and settings are unchanged.', files[0].name)) + notKnown(unknown)
      // Those left out stay in the window, so that trying again does not add the others twice.
      if (all && get().reading?.files === reading.files) set({ reading: left.length ? { files: left, at: 0, reads: left.map((file) => reading.reads[reading.files.indexOf(file)]), from: left.map((file) => reading.from[reading.files.indexOf(file)]) } : null })
      else if (!left.length) get().readDone(files[0])
      set({ error: wrong, notice, noticeUndo: null })
      try {
        if (added) await loadLibrary()
      } catch (error) {
        fail(error)
      }
    },

    opening: false,
    openPictures: async (given, toTray = false) => {
      const files = given.filter((file) => file.type.startsWith('image/'))
      if (!files.length) {
        if (given.length) set({ error: t('There is no picture among these files.') })
        return false
      }
      if (get().opening) return false
      set({ opening: true, error: '' })
      const taken: { id: string; name: string }[] = []
      const unknown = new Set<string>()
      let sheet = ''
      let wrong = ''
      for (const file of files) {
        try {
          const { picture, unknown: names } = await api.addToLibrary(file, file.name, sheet)
          sheet = picture.sheet
          names?.forEach((name) => unknown.add(name))
          taken.push({ id: picture.id, name: file.name })
        } catch (error) {
          // One that cannot be read does not keep the others out.
          wrong = `${file.name}: ${error instanceof Error ? error.message : String(error)}`
        }
      }
      try {
        if (taken.length) await loadLibrary()
      } catch (error) {
        wrong ||= error instanceof Error ? error.message : String(error)
      }
      // Several are looked through first, as any batch is; dropped on the tray itself they go into it.
      if (taken.length > 1 && !toTray) {
        const ids = taken.map(({ id }) => id)
        const notice = t('Opened {0} pictures: they are one batch in Results. Pick the ones to work on.', ids.length) + notKnown(unknown)
        const run = () => {
          set({ notice: '', noticeUndo: null })
          void markAll(ids, true)
        }
        get().showResults()
        set({ opening: false, toSheet: sheet, error: wrong, notice, noticeUndo: { notice, label: t('Pick all'), run, aside: true } })
        return taken.length === files.length
      }
      for (const { id } of taken) await get().mark(id, { picked: true })
      const there = new Set(get().tray.map((picture) => picture.id))
      const ids = taken.filter(({ id }) => there.has(id)).map(({ id }) => id)
      set({ opening: false })
      if (wrong) set({ error: wrong })
      const all = taken.length === files.length
      if (!ids.length) return all
      const notice = (ids.length > 1 ? t('Opened {0} {0|picture|pictures}: they are in the tray.', ids.length) : t('Opened {0}: it is in the tray.', taken.find(({ id }) => id === ids[0])!.name)) + notKnown(unknown)
      set({ notice, noticeUndo: { notice, run: () => void get().clearTray(ids) } })
      return all
    },

    cancel: async (job) => {
      try {
        await api.cancel(job)
        watch()
      } catch (error) {
        fail(error)
      }
    },
    dropWaiting: async (ids) => {
      try {
        const gone = new Set((await api.dropWaiting(ids)).jobs.map((job) => job.id))
        set({ jobs: get().jobs.map((job) => (gone.has(job.id) ? { ...job, state: 'cancelled' as const } : job)) })
        watch()
      } catch (error) {
        fail(error)
      }
    },

    marks: 0,
    marked: null,
    shelf: [],
    mark: async (id, changes) => {
      if (changes.picked) play('pick')
      // Shown at once; the answer brings what the library really holds.
      const apply = (picture: Picture): Picture => {
        if (picture.id !== id) return picture
        const next = { ...picture, ...changes }
        if (changes.picked) next.rejected = false
        if (changes.rejected) next.picked = false
        return next
      }
      const was = get().shelf.find((one) => one.id === id)
      set({ sheets: get().sheets.map((sheet) => ({ ...sheet, pictures: sheet.pictures.map(apply) })), ...(was && { shelf: get().shelf.map(apply) }) })
      // One mark of a picture after the other, in the order they were made; the answer to one that
      // was followed by another says what is no longer so (a double click marks and takes it back).
      const asked = (marking.get(id) ?? Promise.resolve()).catch(() => undefined).then(() => api.mark(id, changes))
      marking.set(id, asked)
      try {
        const { picture, cleared, sheets, tray } = await asked
        set({ marks: get().marks + 1, ...(picture && { marked: picture }) })
        if (marking.get(id) !== asked) return false
        // Several at once are answered in any order, each with the tray as it was then: read anew after the last.
        if (marking.size > 1) crowded = true
        // A picture of the oldest sheet that was deleted a moment ago: nothing to pick, and
        // nothing went wrong either. The sheet goes with the answer's sheets.
        if (cleared) {
          set({ tray, sheets: sheets ?? get().sheets, error: '', notice: t('That batch was just deleted, so nothing was picked.') })
          return false
        }
        if (!picture) return false
        // How many drafts each sheet would lose follows the marks: it comes with the answer.
        const deletable = new Map((sheets ?? []).map((sheet) => [sheet.id, { deletable: sheet.deletable, deletes: sheet.deletes }]))
        // The newest version of each is told by the sheets, not by the picture itself.
        const newest = new Map((sheets ?? []).flatMap((sheet) => sheet.pictures.map((entry) => [entry.id, { final: entry.final, last: entry.last }] as const)))
        set({
          tray,
          sheets: get().sheets.map((sheet) => ({
            ...sheet,
            ...deletable.get(sheet.id),
            pictures: sheet.pictures.map((entry) => ({ ...(entry.id === picture.id ? { ...picture, final: entry.final, last: entry.last } : entry), ...newest.get(entry.id) })),
          })),
        })
        return true
      } catch (error) {
        fail(error)
        if (was) set({ shelf: get().shelf.map((one) => (one.id === id ? was : one)) })
        void loadLibrary().catch(() => undefined)
        return false
      } finally {
        if (marking.get(id) === asked) marking.delete(id)
        if (crowded && !marking.size) {
          crowded = false
          void loadLibrary().catch(() => undefined)
        }
      }
    },

    view: (viewing) => set(viewing ? { viewing } : { viewing: null, versions: {} }),

    loadVersions: async (id) => {
      if (get().versions[id]) return
      let list: Version[] = []
      try {
        list = (await api.versions(id)).versions
      } catch {
        // Not in the library (a picture of another session, say): nothing is before it.
      }
      // The answer may come after the viewer closed; then it is not kept.
      if (!get().viewing) return
      const known = { ...get().versions, [id]: list }
      for (const entry of list) known[entry.id] = list
      set({ versions: known })
    },

    models: {},

    sawModels: (kind, seen, part = false) => {
      const kept = get().models[kind]
      if (!kept || !modelsRev) return
      const files = new Set(kept.map((entry) => entry.file))
      if ((!part && seen.length !== kept.length) || seen.some((entry) => !files.has(entry.file))) modelsRev = READ_BETWEEN
    },

    readModels: async (kind, fresh = false) => {
      const kept = get().models[kind]
      if (kept && !fresh) return kept
      const { models } = await api.models(kind)
      get().sawModels(kind, models)
      set({ models: { ...get().models, [kind]: models } })
      return models
    },

    noteModel: async (kind, file, changes) => {
      try {
        const sent = api.modelNote(kind, file, changes)
        noting = Promise.allSettled([noting, sent])
        const { mine } = await sent
        const list = get().models[kind]
        if (list) set({ models: { ...get().models, [kind]: list.map((entry) => (entry.file === file ? { ...entry, mine } : entry)) } })
        return mine
      } catch (error) {
        fail(error)
        return null
      }
    },

    addChip: (name) => {
      const request = get().request
      if (!request || request.loras?.some((chip) => chip.name.toLowerCase() === name.toLowerCase())) return
      const entry = get().models.loras?.find((one) => one.name.toLowerCase() === name.toLowerCase())
      set({ request: { ...request, loras: [...(request.loras ?? []), newChip(entry?.name ?? name, entry)] } })
    },

    setChip: (index, changes) => {
      const request = get().request
      if (!request?.loras?.[index]) return
      set({ request: { ...request, loras: request.loras.map((chip, place) => (place === index ? { ...chip, ...changes } : chip)) } })
    },

    removeChip: (index) => {
      const request = get().request
      if (request?.loras) set({ request: { ...request, loras: request.loras.filter((_, place) => place !== index) } })
    },

    takeTags: () => {
      const request = get().request
      const typed = words.typed()
      if (!request?.loras || !typed.length) return
      // A LoRA whose tag was typed starts with the user's kept words, else the first trigger word.
      const loras = request.loras.map((chip) => {
        if (chip.triggers.length || !typed.includes(loraKey(chip.name))) return chip
        const entry = get().models.loras?.find((one) => one.name.toLowerCase() === chip.name.toLowerCase())
        return { ...chip, triggers: entry?.mine.triggers ?? triggersOf(entry).slice(0, 1) }
      })
      if (loras.some((chip, index) => chip !== request.loras![index])) set({ request: { ...request, loras } })
    },
    moveChip: (key, before) => {
      const request = get().request
      if (request) set({ request: movedChip(request, key, before) })
    },
    removeRandom: (key) => {
      const request = get().request
      if (request) set({ request: { ...request, ...withoutRandom(request, key) } })
    },
    restyled: words.restyled,
    undoWords: words.undo,
    redoWords: words.redo,

    pickModel: (picked, recommended = false) => {
      const { request, options } = get()
      if (!request || !options || (picked === request.model && !recommended)) return
      const next = picked || options.model
      const was = request.model || options.model
      // The model in use, asked for its settings: the form goes on naming it as it did.
      const model = recommended && next === was ? request.model : picked
      const family = options.modelDefaults?.[next]
      const before = options.modelDefaults?.[was]
      let values: Partial<SheetRequest> = {}
      let source = ''
      // From weakest to strongest (§5.2): the usual settings, the family's, the checkpoint's own.
      // The first two only where the kind of model changes, as before.
      if (family) {
        const { family: name, guidance: _own, ...rest } = family // its guidance stays the field's empty one
        values = rest
        source = t('{0}’s settings', name === 'other' ? shortName(next) : familyName(name))
      } else if (before) {
        const { steps, cfg, sampler, scheduler, width, height } = options.defaults
        values = { steps, cfg, sampler, scheduler, width, height }
        source = t('The usual settings')
      }
      // A checkpoint made for smaller pictures takes its size, and gives SDXL's back; so with the steps
      // and the sampler an author advises. What both have in common stays as it is in the form.
      if (!family && (options.usualSizes?.[next] || options.usualSizes?.[was])) {
        const now = { ...options.defaults, ...options.usualSizes?.[next] }
        const then = { ...options.defaults, ...options.usualSizes?.[was] }
        const { steps, cfg, sampler, scheduler, width, height } = now
        if (width !== then.width || height !== then.height) values = { ...values, width, height }
        if (steps !== then.steps) values = { ...values, steps }
        if (cfg !== then.cfg) values = { ...values, cfg }
        if (sampler !== then.sampler) values = { ...values, sampler }
        if (scheduler !== then.scheduler) values = { ...values, scheduler }
        source ||= t('The usual settings')
      }
      const own = options.checkpointDefaults?.[next]
      const mine = own ? ownFormValues(own, options) : {}
      if (Object.keys(mine).length) {
        values = { ...values, ...mine }
        source = t('{0}’s own settings', shortName(next))
      }
      // Asked for by name, they are taken whole, though the kind of model is the same.
      if (recommended) {
        values = ownFormValues(recommendedOf(options, next).values, options)
        source ||= t('The usual settings')
      }
      let after: SheetRequest = { ...request, guidance: undefined, ...values, model }
      // A shift or a prediction the model picked does not take is left behind with the model before.
      if (options.sampledAs?.shifts[family?.family ?? ''] === undefined) delete after.shift
      if (family) delete after.prediction
      // The model is picked by hand; what comes with it leaves the pinned fields alone.
      const held = pinned(request, after, get().pins.filter((pin) => pin !== 'model'))
      after = held.request
      const notices: string[] = []
      const changed = changesLine(request, after)
      if (changed) notices.push(t('{0} taken: {1}.', source, changed))
      if (held.said) notices.push(held.said)
      // The model set as the second one is the model now: the second one is off.
      const second = request.switch?.model ?? request.mix?.model
      if (second && second === next) {
        after = { ...after, switch: undefined, mix: undefined }
        notices.push(t('{0} is the model now, so the second model is off.', shortName(second)))
      }
      // Sampling options this model cannot take go off.
      const dropped = droppedFor(options, after, next)
      if (dropped.length) {
        after = { ...after, sampling: without(after.sampling, dropped.map((option) => option.name)) }
        notices.push(droppedNotice(dropped, options, next))
      }
      if (!notices.length) {
        set({ request: after, ...(recommended ? { notice: t('These settings are in the form already.'), noticeUndo: null } : {}) })
        if (model !== request.model) void get().loadReferences()
        return
      }
      const notice = notices.join(' ')
      const run = () => {
        const now = get().request
        if (!now) return
        get().setRequest({
          model: request.model,
          steps: request.steps,
          cfg: request.cfg,
          sampler: request.sampler,
          scheduler: request.scheduler,
          width: request.width,
          height: request.height,
          switch: request.switch,
          mix: request.mix,
          sampling: request.sampling,
          shift: request.shift,
          guidance: request.guidance,
          prediction: request.prediction,
        })
        set({ notice: '', noticeUndo: null })
      }
      set({ request: after, error: '', notice, noticeUndo: { notice, run } })
      if (model !== request.model) void get().loadReferences()
    },

    keepOwnSettings: async (model, defaults, notice) => {
      try {
        const checkpoints = await get().readModels('checkpoints')
        const entry = entryOfCheckpoint(model, checkpoints)
        if (!entry) {
          set({ error: t('That checkpoint is not indexed in the engine\'s folders, so it has no note.') })
          return false
        }
        const mine = await get().noteModel('checkpoints', entry.file, { defaults })
        if (!mine) return false
        const options = await api.options()
        // The model loaded now is the one the jobs said last; the rest is read anew.
        set({ options: { ...options, model: get().options?.model ?? options.model, setup: get().options ? get().options!.setup : options.setup }, error: '', notice })
        return true
      } catch (error) {
        fail(error)
        return false
      }
    },

    find: (id) => {
      for (const sheet of get().sheets) {
        const found = sheet.pictures.find((picture) => picture.id === id)
        if (found) return found
      }
      return get().shelf.find((picture) => picture.id === id)
    },

    draftOf: (id) => {
      for (const sheet of get().sheets) {
        const found = sheet.pictures.find((picture) => picture.id === id || picture.final === id)
        if (found) return found
      }
      return get().shelf.find((picture) => picture.id === id || picture.final === id)
    },
  }
})

// The form is kept each time it changes, a moment after the last change of a slider or a word; at
// once when the page is left.
let keeping: number | undefined
const keepNow = () => {
  if (keeping === undefined) return
  window.clearTimeout(keeping)
  keeping = undefined
  const { request, options, pins, applied, finish } = useStore.getState()
  if (request && storedRestore() !== 'nothing') keepSession(request, options?.model, pins, { applied, finish })
}
useStore.subscribe((state, before) => {
  // Hires fix is kept with the form only where a recipe set it: the server has the person's own.
  const finish = state.finish === before.finish || !state.applied?.finish
  if (!before.request || (state.request === before.request && state.pins === before.pins && state.applied === before.applied && finish && state.options?.model === before.options?.model)) return
  if (keeping === undefined) keeping = window.setTimeout(keepNow, KEEP_MS)
})
window.addEventListener('pagehide', keepNow)

// The station is kept from the moment the page has opened on one, each time it changes.
useStore.subscribe((state, before) => {
  if (!state.options || (state.station === before.station && state.fixing === before.fixing && before.options)) return
  try {
    const fixing = state.station === 'fix' || state.station === 'letter' ? state.fixing : null
    const was = storedStation()
    const worked = state.station !== 'settings' ? undefined : was.station === 'settings' ? was.worked : placeOf(was)
    window.localStorage.setItem(STATION_KEY, JSON.stringify({ station: state.station, fixing, worked }))
  } catch {
    // Without storage the page opens by the sheets it finds.
  }
})

// `Cards go to` goes back to the whole frame when the part it names is taken out or the regions go off.
useStore.subscribe((state) => {
  if (state.cardTarget >= 0 && cardTargetOf(state) < 0) useStore.setState({ cardTarget: -1 })
})

/** What went wrong, said in the page's line of messages. */
export const fail = (error: unknown) => useStore.setState({ notice: '', error: error instanceof Error ? error.message : String(error) })

/** Whether Hires fix is still to be made of a picture in the tray: nothing was made of it, or the picture itself is on top again. */
export const unfinished = (picture: Picture) => !picture.final || picture.last === 'draft'

/** The pictures of the tray that `Hires fix` takes: those without it that no job asked for here is still to make. */
export function toFinish({ tray, jobs, finishAsked }: { tray: Picture[]; jobs: Job[]; finishAsked: Record<string, string[]> }) {
  const asked = new Set(jobs.filter((job) => finishAsked[job.id] && (job.state === 'waiting' || job.state === 'running' || job.state === 'paused')).flatMap((job) => finishAsked[job.id]))
  return tray.filter((picture) => unfinished(picture) && !asked.has(picture.id))
}

/** What the page is told once an edit of `was` (its state before) is kept: the notice can put the version before back on top. */
export function keptAs(was: Picture | undefined, tray: Picture[], notice: string = t('Kept.')) {
  const before = was && (was.final || was.id)
  const now = was && tray.find((entry) => entry.id === was.id)?.final
  const run = () => void useStore.getState().makeCurrent(before!, t('The version before it is the current one again. The one kept stays among the versions.'))
  return { tray, error: '', unkept: '', kept: useStore.getState().kept + 1, notice, noticeUndo: before && now && now !== before ? { notice, run } : null }
}
