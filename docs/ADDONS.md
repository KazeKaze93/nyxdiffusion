# How to make an add-on

An add-on is a folder (handed out as a `.zip`) with a manifest and some of the folders below.
Install it in **Add-ons › Install from ZIP**, or drop the archive on that page. What is in it is
shown before anything is added.

## The manifest

`nyxdiffusion-addon.json`, at the top of the archive or in its only folder:

```json
{
  "id": "quiet-places",
  "name": "Quiet places",
  "version": "1.0",
  "api": 1,
  "author": "You",
  "license": "MIT",
  "url": "https://example.com",
  "description": "Reading rooms and gardens."
}
```

`id` (2 to 63 lowercase Latin letters, digits and dashes), `name` and `api` are required. An archive with the
`id` of an installed add-on updates it: one that is off stays off, one whose new code does not load is
put back as it was, and the folder of the version before goes to the Recycle Bin, or into `former versions` beside the add-ons where there is none. `cover.png` (or `.jpg`, `.webp`) beside the manifest is
its picture; a readme and a licence may stand there too.

Before an add-on takes the place of one by another author, or of a newer version, the user is warned.

## Resources

| Folder | Files | What they are |
|---|---|---|
| `cards/` | `.csv` | Style packs, in the format of Style Grid |
| `luts/` | `.cube` | LUTs for Adjust |
| `fonts/` | `.ttf` `.otf` `.ttc` | Fonts for Letter and the text tool |
| `looks/` | `.json` | Looks for Adjust |
| `recipes/` | `.json` | Recipes, as `Export recipe…` of the Recipes page saves them |
| `wildcards/` | `.txt` | Lists for `__name__` in a prompt, one entry a line |
| `mockups/` | `.json` and its picture | Mock-up templates |
| `themes/` | `.json` and sounds | Themes of the interface |
| `setups/` | `.json` | Layouts of the interface |
| `locales/` | `.json` | Translations of the interface |

Two folders take code as well (`.json` and `.py` in `sampling/`, `adjust/` and `fix/`) or pages
`stations/`: see below.

A file of any other kind, or a link, and the whole archive is refused. So leave these out, too:
`.gitignore`, `pyproject.toml`, `.DS_Store`, and the folder `__MACOSX` that the archiver of macOS adds.

- The files lie in the folder itself: no folders inside it, but for a station's page.
- Beside the manifest only pictures (`.png` `.jpg` `.jpeg` `.webp`), `.md`, `.txt`, and `LICENSE`, `LICENCE`
  or `COPYING` without an ending. A `requirements.txt` may lie there and does nothing: nothing is installed.
- At most 5000 files and 2 GB unpacked, and an archive of 200 MB; 1 MB for a `.json` that describes an
  option, a step, a tool, a station or presets.
- In `sampling/`, `adjust/`, `fix/` and `stations/` every `.json` is read as a description: a table of
  numbers for your code cannot lie there as one.

## Tools with code

These run Python in the engine, with the rights of the user: such code can read and change the
user's files, the saved keys among them, and use the network. Nothing holds it back, so the user is
told this before it runs. The manifest must say
`"permissions": ["code"]`, and the user is asked to trust the add-on; when its code changes, they are asked again.

The app does not hand its keys to the engine, and `HF_TOKEN` and `CIVITAI_API_KEY` are taken out of
its environment. That keeps a key from being used by mistake and is no protection from code that
looks for it. An add-on that needs a key asks the user for one of its own and says so in its readme.

The code is one `.py` for each description (several may name the same one): a `.py` beside it cannot be
imported, and no data files are taken. Of other packages the engine has numpy, Pillow, scipy, OpenCV
(`cv2`) and torch. Their versions change with the program.

While you write it: a file changed in `<data>/addons/<id>` does nothing until the add-on is switched
off and on again, and then its code is asked to be trusted anew. Code that could not be loaded is named in
the add-on's row with the reason. Code that hangs while it is loaded holds the engine up: restart it, and it
starts without that add-on.

**A step of Adjust**: `adjust/posterise.json` and the `.py` it names.

```json
{ "name": "posterise", "label": "Posterise", "code": "posterise.py",
  "description": "Fewer tones, as a print.",
  "settings": { "levels": { "default": 0, "min": 0, "max": 16, "label": "Levels" } } }
```

```python
def apply(image, settings, ctx):   # float32 RGB, cut to 0..1, H x W x 3; the same size back
    ...
    return image
```

`ctx` has `seed` (the picture's, 0 when it has none), `full` (its full size, `(width, height)`) and `scale`
(1.0 for the whole picture; less for the smaller copy a preview is made on). Anything measured in
pixels, as the radius of a blur, is multiplied by `scale`, or the preview and the kept picture differ.

With every setting at its default the step must change nothing: it is skipped then. A preset with a step whose
add-on is off or gone keeps the step, and it works again when the add-on is back. When a new version of the add-on no longer
takes a setting as a preset has it, the preset is kept and named as one that cannot be used now: widen a range, do not narrow it.

**A tool of Fix**: `fix/ink-wash.json` with the same keys and `"icon"`, `"mask"` (the page gives a
brush), `"words"` (the page asks for a prompt), `"model"` (the code may call `ctx["repaint"]`).

```python
def run(image, mask, settings, ctx):   # mask: bool H x W, or None
    return ctx["repaint"](image, mask, ctx["words"], settings["strength"])
```

`image` is as in a step of Adjust, and a picture of the same size is given back. `ctx` has:

| Key | What it is |
|---|---|
| `seed` | The seed of this picture |
| `index` | Which of the pictures asked for it is, from 0 (`run` is called once for each) |
| `words` | The prompt typed in, `""` when the tool asks for none |
| `stopped` | A function: `True` once the user pressed `Cancel` |
| `repaint` | Only with `"model": true`: `repaint(image, mask, words, strength, seed=None)` draws the spot again with the loaded model and gives the picture back; `strength` 0 to 1 |

Nothing stops your code from outside. Ask `ctx["stopped"]()` in every long loop and return, or `Cancel`
does nothing and the jobs after it wait until the engine is restarted.

**A sampling option**: `sampling/cfg-zero.json`. Either `"node": "nodes_cfg.CFGZeroStar"` names a node
of ComfyUI's core, and no code is needed, or `"code"` names a `.py` with
`patch(model, settings, ctx) -> model`. `"models"` is `unet`, `dit` or `any`. `ctx` of `patch` has `family` (the
model's family, `None` for SD 1.x and SDXL) and `node`: `ctx["node"]("nodes_cfg", "CFGZeroStar", model, {})`
puts a node of the core on the model. `helpers` is the program's own and may change.

`"place"` says where in a pass it goes. `guidance` (when none is given) and `model` are for a node or `patch`:
with what changes the guidance, or earlier, with what changes the inside of the model. The others are for code
alone, and its `.py` has a function with the name of the place:

| `"place"` | The function | What it is given and gives back |
|---|---|---|
| `prompt` | `prompt(words, settings, ctx)` | `{"prompt": …, "negative": …}`, before they are encoded |
| `conditioning` | `conditioning(encoded, settings, ctx)` | `{"positive": …, "negative": …}`, as ComfyUI has them |
| `start` | `start(latent, settings, ctx)` | `{"samples": …}`, the latent before sampling |
| `end` | `end(latent, settings, ctx)` | `{"samples": …}`, after sampling |
| `picture` | `picture(image, settings, ctx)` | A Pillow picture, as soon as it is decoded |

There `ctx` has `seed`, `seeds` (of every picture of the pass), `width`, `height`, `steps`, `cfg`, `checkpoint` and
`family`; from `start` on also `vae`; at `picture` also `index`, the number of the picture in the pass. Each function must
give something back. They are of the pass that makes the pictures; Hires fix and the tools of Fix do not call them.

A setting is a number (`default`, `min`, `max`), a switch (`default` true or false) or a choice
(`default`, `choices`), each with an optional `label`; at most 16.

## A station

`stations/board.json` describes it, `stations/board/index.html` is its page. A station needs
`"permissions": ["code"]` too.

```json
{ "name": "board", "label": "Board", "icon": "grid", "description": "Copies a picked picture.",
  "asks": ["pictures.picked", "picture.read", "picture.add", "notify"] }
```

`"page"` names another `.html` of the folder than `index.html`. Beside it, and in folders up to five deep, may lie
`.html` `.htm` `.js` `.mjs` `.css` `.json` `.png` `.jpg` `.jpeg` `.webp` `.gif` `.svg` `.woff` `.woff2` `.ttf` `.otf` `.txt` `.md`.

The page runs in a sandboxed frame without storage, and the browser is told to let it reach no network. One
that cannot hold it to that (Chromium and WebView2 before 152, and others) may still let it out: the station's
menu says which it is. Scripts, styles, pictures and fonts of its own
folder load as usual, but `fetch` is closed even to them: put data into a `.js`. Nothing loads from another site.

It asks the app by messages, `{nyxd: 1, id, call, args}`, and is answered `{nyxd: 1, id, ok, value}` or
`{nyxd: 1, id, ok: false, error}`. Only `hello` is answered without standing in `asks`:

| `call` | `args` | `value` |
|---|---|---|
| `hello` | | `api`, `addon` (`id`, `name`), `station` (`name`, `label`), `asks`, `language` (`en`, `ru`…), `theme` (`dark`, and `tokens`: the colours and fonts of the app by name, the colours as `"H S% L%"`) |
| `pictures.picked` | | The pictures in work, a list of `{id, width, height, words}`; `words` is the prompt |
| `picture.read` | `id` | `{type, data}`, the whole file as an `ArrayBuffer`. Only a picture in work, or one the page added itself |
| `picture.add` | `data` (a `Blob` or an `ArrayBuffer`, up to 64 MB), `name` | A new picture in the library: `{id, width, height}` |
| `notify` | `text` (up to 200 characters) | `true`; a short notice with the station's name before it |

When the theme changes the page is sent `{nyxd: 1, event: 'theme', value}`, the same as `theme` of `hello`.

A whole station, `stations/board/index.html` for the description above:

```html
<!doctype html>
<meta charset="utf-8">
<button id="copy">Copy the first picked picture</button>
<p id="said"></p>
<script>
  const waiting = new Map()
  let last = 0
  const ask = (call, args) => new Promise((done, failed) => {
    const id = ++last
    waiting.set(id, { done, failed })
    parent.postMessage({ nyxd: 1, id, call, args }, '*')
  })
  const look = ({ dark, tokens }) => {
    document.documentElement.style.colorScheme = dark ? 'dark' : 'light'
    document.body.style.background = `hsl(${tokens.background})`
    document.body.style.color = `hsl(${tokens.foreground})`
  }
  window.addEventListener('message', ({ data }) => {
    if (data?.nyxd !== 1) return
    if (data.event === 'theme') return look(data.value)
    const one = waiting.get(data.id)
    if (!one) return
    waiting.delete(data.id)
    data.ok ? one.done(data.value) : one.failed(new Error(data.error))
  })
  const say = (text) => { document.getElementById('said').textContent = text }
  document.getElementById('copy').onclick = async () => {
    try {
      const [first] = await ask('pictures.picked')
      if (!first) return say('Pick a picture first.')
      const { type, data } = await ask('picture.read', { id: first.id })
      const added = await ask('picture.add', { data: new Blob([data], { type }), name: 'copy.png' })
      say(`Copied, ${added.width} x ${added.height}.`)
    } catch (error) {
      say(error.message)
    }
  }
  ask('hello').then(({ theme }) => look(theme))
</script>
```

## From outside: the local API

A script on the same computer can ask for pictures without being an add-on. The routes are in
[API.md](API.md); they may change between versions. `POST /sheet` answers at once with `{job, sheet}`: `job` is an
object, its `id` is what to look for in `GET /jobs`, and `sheet` is the id of the batch.

```python
import json, time, urllib.request

BASE = "http://127.0.0.1:8190/nyxdiffusion"

def ask(path, body=None):
    data = None if body is None else json.dumps(body).encode()
    with urllib.request.urlopen(BASE + path, data) as answer:
        return answer.read()

settings = json.loads(ask("/options"))["settings"]          # the form as it stands
request = dict(settings, prompt="a lighthouse on a rock", count=1, seed=-1)
job = json.loads(ask("/sheet", {"request": request}))["job"]["id"]
while True:
    one = next(one for one in json.loads(ask("/jobs"))["jobs"] if one["id"] == job)
    if one["state"] not in ("waiting", "running"):
        break
    time.sleep(1)
if one["error"]:
    raise SystemExit(one["error"])
for picture in one["pictures"]:
    with open(picture + ".png", "wb") as file:
        file.write(ask("/image/%s/full" % picture))
```

An option of an add-on is asked for in `request["sampling"]` by `<add-on>:<name>`, as
`{"my-kit:cfg-zero": {"scale": 1.0}}`. One that is not there is left out without a word: `sampling` of `GET /options`
lists those there are. A step in the `stack` of `POST /adjust/preview` is
`{"op": "addon:<add-on>:<name>", "on": true, "levels": 4}`, its settings beside `op` and `on`.
