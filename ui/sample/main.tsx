/* The shared parts of the page, all together, in both themes and every state. The parts are the
   app's own (src/components/ui), so what is seen here is what the stations get. */
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { Brush, Crop, Eraser, FolderOpen, Image, ImageOff, Layers, Palette, Play, Plus, Shirt, SlidersHorizontal, Sparkles, Trash2, Type, Users, X } from 'lucide-react'

import '../src/index.css'
import { Button, ReasonButton } from '../src/components/ui/button'
import { Chip } from '../src/components/ui/chip'
import { BusyField, Checkbox, Input, PageTabs, Select, SliderField, Switch, Textarea, ToggleGroup } from '../src/components/ui/controls'
import { EmptyState } from '../src/components/ui/empty'
import { NumberStepper, SeedField } from '../src/components/ui/number'
import { Row } from '../src/components/ui/row'
import { Tile } from '../src/components/ui/tile'

/* A state is shown by the page's own rules: each rule with :hover, :active or focus is written
   once more for a class, right after itself, so that the order between them stays. */
const FORCED: [RegExp, string][] = [
  [/:hover(?![\w-])/g, '.is-hover'],
  [/:active(?![\w-])/g, '.is-active'],
  [/:focus-visible(?![\w-])/g, '.is-focus'],
  [/:focus-within(?![\w-])/g, '.is-within'],
]
function force(list: CSSStyleSheet | CSSGroupingRule) {
  for (let at = list.cssRules.length - 1; at >= 0; at--) {
    const rule = list.cssRules[at]
    if (rule instanceof CSSStyleRule) {
      const made = FORCED.reduce((text, [from, to]) => text.replace(from, to), rule.selectorText)
      if (made !== rule.selectorText) list.insertRule(`${made}{${rule.style.cssText}}`, at + 1)
    } else if (rule instanceof CSSGroupingRule) force(rule)
  }
}
for (const sheet of document.styleSheets) force(sheet)

type State = 'usual' | 'hover' | 'active' | 'focus' | 'off'
const STATES: [State, string][] = [['usual', 'Обычное'], ['hover', 'Наведение'], ['active', 'Нажатие'], ['focus', 'Фокус'], ['off', 'Недоступно']]
const CLASSES: Record<State, string[]> = { usual: [], hover: ['is-hover'], active: ['is-hover', 'is-active'], focus: ['is-focus', 'is-within'], off: [] }

/** One part in one state; `at` is what the state is put on, the part itself if not said. */
function Shown({ state, at = 'button, input, textarea', children }: { state: State; at?: string; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    for (const one of at.split('|')) box.current?.querySelector(one)?.classList.add(...CLASSES[state])
  }, [state, at])
  return <div ref={box} className="flex min-w-0 items-center" data-state-shown={state}>{children}</div>
}

const GRID = 'grid grid-cols-[104px_repeat(5,minmax(0,1fr))] items-center gap-x-2.5 gap-y-2.5'

function Line({ name, at, make }: { name: string; at?: string; make: (off: boolean) => ReactNode }) {
  return (
    <>
      <span className="text-xs leading-tight text-muted-foreground">{name}</span>
      {STATES.map(([state]) => (
        <Shown key={state} state={state} at={at}>{make(state === 'off')}</Shown>
      ))}
    </>
  )
}

function Block({ n, title, about, children, states = true }: { n?: number; title: string; about: string; children: ReactNode; states?: boolean }) {
  return (
    <section className="border-t border-divider px-4 pb-4 pt-3 first:border-t-0" data-block={title}>
      <h3 className="text-sm font-semibold">{n ? `${n}. ` : ''}{title}</h3>
      <p className="mb-3 text-xs text-muted-foreground">{about}</p>
      {states ? (
        <div className={GRID}>
          <span />
          {STATES.map(([state, name]) => <span key={state} className="text-2xs text-muted-foreground">{name}</span>)}
          {children}
        </div>
      ) : children}
    </section>
  )
}

const no = () => undefined
const Picture = ({ hue }: { hue: number }) => (
  <span className="block h-14 w-full" style={{ background: `linear-gradient(160deg, hsl(${hue} 22% 58%), hsl(${hue + 24} 26% 34%))` }} />
)

function Kinds() {
  return (
    <>
      <Block n={1} title="Главное действие" about="36 px. Единственная оранжевая вещь на экране, кроме логотипа.">
        <Line name="Генерация" make={(off) => <Button size="run" className="w-full px-2" disabled={off}>Генерировать</Button>} />
      </Block>
      <Block n={2} title="Обычная кнопка" about="32 px, в плотных местах 28 px. Четыре вида по важности.">
        <Line name="С рамкой" make={(off) => <Button variant="outline" className="w-full px-2" disabled={off}><FolderOpen />Открыть</Button>} />
        <Line name="Плотная, 28 px" make={(off) => <Button variant="outline" size="sm" className="w-full" disabled={off}>Оставить</Button>} />
        <Line name="Тихая" make={(off) => <Button variant="ghost" size="sm" className="w-full" disabled={off}><Eraser />Очистить</Button>} />
        <Line name="Удаление" make={(off) => <Button variant="destructive" size="sm" className="w-full" disabled={off}><Trash2 />Удалить</Button>} />
      </Block>
      <Block n={3} title="Значок в панели инструментов" about="32 или 28 px, всегда с подсказкой. Инструмент в руке голубой, под мышкой серый.">
        <Line name="Обычный" make={(off) => <Button variant="ghost" size="icon" aria-label="Кисть" title="Кисть" disabled={off}><Brush /></Button>} />
        <Line name="Включён" make={(off) => <Button variant="ghost" size="icon" aria-label="Обрезка" title="Обрезка" aria-pressed disabled={off}><Crop /></Button>} />
        <Line name="Малый, 28 px" make={(off) => <Button variant="ghost" size="icon-sm" aria-label="Закрыть" title="Закрыть" disabled={off}><X /></Button>} />
      </Block>
      <Block n={4} title="Строка списка" about="Нажимается целиком. Серая заливка показывает, где ты сейчас.">
        <Line name="Обычная" make={(off) => <Row icon={<Shirt />} label="Clothes" count={1288} disabled={off} />} />
        <Line name="Открытая" make={(off) => <Row icon={<Shirt />} label="Clothes" count={1288} chosen disabled={off} />} />
      </Block>
      <Block n={5} title="Чипс и фильтр" about="28 px. Включённый фильтр голубой.">
        <Line name="Стиль" make={(off) => <Chip label="Abaya" dot="hsl(var(--cat-3))" grip onRemove={no} disabled={off} />} />
        <Line name="Фильтр" make={(off) => <Chip label="Модель" menu disabled={off} />} />
        <Line name="Включён" make={(off) => <Chip label="NoobAI" menu on onRemove={no} disabled={off} />} />
      </Block>
      <Block n={6} title="Переключатель режимов" about="Один из нескольких. Выбранный серый, вкладка страницы с голубой чертой.">
        <Line name="Не выбран" at="button:nth-child(2)" make={(off) => <ToggleGroup value="a" onValueChange={no} label="Вид" className="w-full [&>button]:flex-1 [&>button]:justify-center [&>button]:px-1" items={[{ value: 'a', label: 'Файл', disabled: off }, { value: 'b', label: 'QR', disabled: off }]} />} />
        <Line name="Выбран" at="button:nth-child(1)" make={(off) => <ToggleGroup value="a" onValueChange={no} label="Вид" className="w-full [&>button]:flex-1 [&>button]:justify-center [&>button]:px-1" items={[{ value: 'a', label: 'Файл', disabled: off }, { value: 'b', label: 'QR', disabled: off }]} />} />
        <Line name="Вкладка" at="button:nth-child(1)" make={(off) => <PageTabs value="b" onValueChange={no} label="Страницы" items={[{ value: 'a', label: 'LoRA', disabled: off }]} />} />
        <Line name="Открытая" at="button:nth-child(1)" make={(off) => <PageTabs value="a" onValueChange={no} label="Страницы" items={[{ value: 'a', label: 'LoRA', disabled: off }]} />} />
      </Block>
      <Block n={7} title="Плитка" about="Картинка, стиль, раскладка. Выбранная голубая и с галочкой.">
        <Line name="Обычная" make={(off) => <Tile className="w-full" label="Sundress" note="Clothes" disabled={off}><Picture hue={210} /></Tile>} />
        <Line name="Выбранная" make={(off) => <Tile className="w-full" label="Sundress" note="Clothes" picked disabled={off}><Picture hue={210} /></Tile>} />
        <Line name="Без превью" make={(off) => <Tile className="w-full" label="Qipao" note="Clothes" disabled={off} />} />
      </Block>
    </>
  )
}

function Fields() {
  return (
    <>
      <Block title="Поля" about="32 px, в плотных местах 28 px. Число: «−» и «+» с удержанием, точка и запятая при вводе.">
        <Line name="Текст" make={(off) => <Input defaultValue="nyx" aria-label="Имя" disabled={off} />} />
        <Line name="Пустое" make={(off) => <Input placeholder="Поиск стиля" aria-label="Поиск" disabled={off} />} />
        <Line name="Ошибка" make={(off) => <Input defaultValue="a/b" aria-label="Имя файла" aria-invalid disabled={off} />} />
        <Line name="Число" at="[data-slot=number]|button:last-child" make={(off) => <NumberStepper label="Картинки" value={4} min={1} max={64} onChange={no} disabled={off} className="w-full" />} />
        <Line name="Плотное, 28 px" at="[data-slot=number]|button:last-child" make={(off) => <NumberStepper small label="CFG" value={5} min={1} max={30} step={0.5} onChange={no} disabled={off} className="w-full" />} />
        <Line name="Список" make={(off) => <Select value="Karras" onValueChange={no} options={['Karras', 'SGM Uniform']} label="Schedule type" disabled={off} />} />
        <Line name="Промпт" make={(off) => <Textarea defaultValue="1girl, red coat" aria-label="Промпт" className="min-h-14 resize-none" disabled={off} />} />
      </Block>
      <Block title="Переключатели и ползунок" about="Включённое и заполненное голубое.">
        <Line name="Выключен" make={(off) => <Switch aria-label="Hires fix" checked={false} disabled={off} />} />
        <Line name="Включён" make={(off) => <Switch aria-label="Hires fix" checked disabled={off} />} />
        <Line name="Галочка" make={(off) => <Checkbox aria-label="Выбрать" checked={false} disabled={off} />} />
        <Line name="Отмечена" make={(off) => <Checkbox aria-label="Выбрать" checked disabled={off} />} />
        <Line name="Ползунок" at="[role=slider]" make={(off) => <div className="w-full pr-2"><SliderField label="Вес" value={0.8} min={0} max={2} step={0.05} onChange={no} disabled={off} /></div>} />
      </Block>
    </>
  )
}

/** What is on its way: the part keeps its place, its size and its colours. */
function Waiting() {
  const items: [string, ReactNode][] = [
    ['Главное действие', <Button size="run" busy>Генерировать</Button>],
    ['С рамкой', <Button variant="outline" busy><FolderOpen />Открыть</Button>],
    ['Тихая', <Button variant="ghost" size="sm" busy><Eraser />Очистить</Button>],
    ['Значок', <Button variant="ghost" size="icon" aria-label="Обновить" title="Обновить" busy><Sparkles /></Button>],
    ['Поле поиска', <BusyField busy><Input defaultValue="платье" aria-label="Поиск" /></BusyField>],
    ['Список', <Select busy value="" placeholder="Читаю модели…" onValueChange={no} options={[]} label="Чекпоинт" />],
    ['Плитка', <Tile className="w-full" label="Sundress" note="Clothes" busy><Picture hue={210} /></Tile>],
  ]
  return (
    <Block title="Загрузка" about="Место, размер и цвет не меняются. Кнопка не нажимается второй раз, поле можно править." states={false}>
      <div className="grid grid-cols-[repeat(auto-fill,minmax(148px,1fr))] items-start gap-x-4 gap-y-3">
        {items.map(([name, part]) => <div key={name} className="flex min-w-0 flex-col items-start gap-1.5"><span className="text-2xs text-muted-foreground">{name}</span>{part}</div>)}
      </div>
    </Block>
  )
}

const RU = { tab: ['Стили', 'Результаты', 'Regional Prompter'], run: 'Генерировать', stop: 'Отмена', keep: 'Оставить черновики', clear: 'Очистить результаты', images: 'Картинки', row: 'Дополнительные параметры генерации', note: 'Skip Early CFG, Discard penultimate sigma', style: 'Свадебное платье с открытыми плечами и длинным шлейфом', reason: 'Сначала скачайте модель или выберите файл с диска.', seed: 'Сид', steps: 'Шаги', cfg: 'CFG' }
const ZH = { tab: ['风格', '结果', '区域提示词'], run: '生成', stop: '取消', keep: '保留这些草稿', clear: '清除屏幕上的结果', images: '图片', row: '其他生成参数与采样选项', note: '跳过早期 CFG，丢弃倒数第二个 sigma', style: '露肩长拖尾婚纱配蕾丝手套与头纱', reason: '请先下载模型，或从磁盘中选择一个文件。', seed: '种子', steps: '步数', cfg: 'CFG' }

/** The parts at work: a panel as narrow as the app's, with real words, that answers. */
function Panel({ words, zh }: { words: typeof RU; zh?: boolean }) {
  const [tab, setTab] = useState('0')
  const [count, setCount] = useState(4)
  const [steps, setSteps] = useState(25)
  const [cfg, setCfg] = useState(5)
  const [seed, setSeed] = useState(-1)
  const [model, setModel] = useState(!zh)
  const [picked, setPicked] = useState([0])
  return (
    <div lang={zh ? 'zh-CN' : 'ru'} data-panel={zh ? 'zh' : 'ru'} className="flex w-[320px] max-w-full flex-col gap-3 rounded-panel border bg-card p-3">
      <ToggleGroup value={tab} onValueChange={setTab} label={words.tab.join(', ')} className="w-full [&>button]:min-w-0 [&>button]:flex-auto [&>button]:justify-center" items={words.tab.map((label, at) => ({ value: String(at), label: <span className="truncate" title={label}>{label}</span> }))} />
      <div className="flex min-w-0 flex-wrap gap-1.5">
        <Chip label={words.style} dot="hsl(var(--cat-3))" grip onRemove={no} />
        <Chip label="Abaya" dot="hsl(var(--cat-8))" grip onRemove={no} />
      </div>
      <Row icon={<SlidersHorizontal />} label={words.row} note={words.note} />
      <div className="grid grid-cols-2 gap-2 text-xs text-muted-foreground">
        <label className="flex min-w-0 flex-col gap-1">{words.steps}<NumberStepper small label={words.steps} value={steps} min={1} max={150} onChange={setSteps} /></label>
        <label className="flex min-w-0 flex-col gap-1">{words.cfg}<NumberStepper small label={words.cfg} value={cfg} min={1} max={30} step={0.5} onChange={setCfg} /></label>
        {!zh && <label className="col-span-2 flex min-w-0 flex-col gap-1">{words.seed}<SeedField small value={seed} onChange={setSeed} last={1099321845} /></label>}
      </div>
      <div className="grid grid-cols-3 gap-2">
        {[210, 20, 150].map((hue, at) => (
          <Tile key={hue} label={['Sundress', 'Abaya', words.style][at]} picked={picked.includes(at)} onClick={() => setPicked(picked.includes(at) ? picked.filter((one) => one !== at) : [...picked, at])}><Picture hue={hue} /></Tile>
        ))}
      </div>
      <div className="flex flex-wrap gap-2 [&>button]:flex-auto">
        <Button variant="outline" size="sm">{words.keep}</Button>
        <Button variant="outline" size="sm"><Eraser />{words.clear}</Button>
      </div>
      <div className="flex items-start gap-2 border-t border-divider pt-3">
        <NumberStepper label={words.images} title={words.images} value={count} min={1} max={64} onChange={setCount} className="h-9 w-[92px] shrink-0" />
        <ReasonButton size="run" className="flex-1" reason={model ? undefined : words.reason} onClick={no}>{words.run}</ReasonButton>
        <Button variant="outline" className="h-9">{words.stop}</Button>
      </div>
      <label className="flex items-center justify-between gap-2 text-2xs text-muted-foreground">{zh ? '示例：已有模型' : 'Для примера: модель есть'}<Switch checked={model} onCheckedChange={setModel} /></label>
    </div>
  )
}

function Toolbar() {
  const [tool, setTool] = useState(1)
  const tools = [[Brush, 'Кисть'], [Crop, 'Обрезка'], [Palette, 'Цвет'], [Layers, 'Слои'], [Type, 'Надписи'], [Users, 'Области']] as const
  return (
    <div className="flex w-[300px] max-w-full flex-col gap-3">
      <div role="toolbar" aria-label="Инструменты" className="flex gap-1 rounded-panel border bg-card p-1">
        {tools.map(([Icon, name], at) => <Button key={name} variant="ghost" size="icon" aria-label={name} title={name} aria-pressed={tool === at} onClick={() => setTool(at)}><Icon /></Button>)}
      </div>
      <div className="flex flex-col gap-0.5 rounded-panel border bg-card p-1.5">
        {[['Чекпоинты', 1], ['LoRA', 138], ['Clothes', 1288], ['Style', 204]].map(([name, count], at) => <Row key={name} dense icon={[<Sparkles />, <Plus />, <Shirt />, <Palette />][at]} label={String(name)} count={count} chosen={at === 2} />)}
      </div>
      <div className="flex rounded-panel border bg-card">
        <EmptyState icon={ImageOff} title="Картинок пока нет" className="p-5" action={<Button variant="outline"><Image />Выбрать стили</Button>}>Здесь появятся результаты генерации.</EmptyState>
      </div>
    </div>
  )
}

/** What opens over the page (a list) belongs to the page's own theme: the side last touched. */
const own = (theme: string) => () => { document.documentElement.className = theme }

function Side({ theme, name }: { theme: 'dark' | 'light'; name: string }) {
  return (
    <div className={`${theme} min-w-0 flex-1 bg-background text-foreground`} data-side={theme} onPointerDownCapture={own(theme)} onFocusCapture={own(theme)}>
      <h2 className="px-5 pb-3 pt-5 text-lg font-semibold">{name}</h2>
      <div className="mx-5 rounded-panel border bg-card"><Kinds /></div>
      <h2 className="px-5 pb-3 pt-6 text-lg font-semibold">Поля и переключатели</h2>
      <div className="mx-5 rounded-panel border bg-card"><Fields /><Waiting /></div>
      <h2 className="px-5 pb-1 pt-6 text-lg font-semibold">В работе</h2>
      <p className="px-5 pb-3 text-xs text-muted-foreground">Живые: нажимай, удерживай «+», ходи клавишей Tab. Справа те же элементы с китайскими подписями.</p>
      <div className="flex flex-wrap items-start gap-4 px-5 pb-8">
        <Panel words={RU} />
        <Panel words={ZH} zh />
        <Toolbar />
      </div>
    </div>
  )
}

createRoot(document.getElementById('root')!).render(
  <div className="flex h-full flex-col overflow-auto min-[1500px]:flex-row min-[1500px]:items-start">
    <Side theme="dark" name="Тёмная тема" />
    <Side theme="light" name="Светлая тема" />
  </div>,
)
