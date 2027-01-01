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
`id` of an installed add-on updates it. `cover.png` (or `.jpg`, `.webp`) beside the manifest is
its picture; a readme and a licence may stand there too.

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

A file of any other kind, or a link, and the whole archive is refused.

## Tools with code

These run Python in the engine, with the rights of the user: such code can read and change the
user's files, the saved keys among them, and use the network. Nothing holds it back, so the user is
told this before it runs. The manifest must say
`"permissions": ["code"]`, and the user is asked to trust the add-on; when its code changes, they are asked again.

The app does not hand its keys to the engine, and `HF_TOKEN` and `CIVITAI_API_KEY` are taken out of
its environment. That keeps a key from being used by mistake and is no protection from code that
looks for it. An add-on that needs a key asks the user for one of its own and says so in its readme.

**A step of Adjust**: `adjust/posterise.json` and the `.py` it names.

```json
{ "name": "posterise", "label": "Posterise", "code": "posterise.py",
  "description": "Fewer tones, as a print.",
  "settings": { "levels": { "default": 0, "min": 0, "max": 16, "label": "Levels" } } }
```

```python
def apply(image, settings, ctx):   # float32 RGB, 0..1, H x W x 3; the same size back
    ...
    return image
```

With every setting at its default the step must change nothing: it is skipped then.

**A tool of Fix**: `fix/ink-wash.json` with the same keys and `"icon"`, `"mask"` (the page gives a
brush), `"words"` (the page asks for a prompt), `"model"` (the code may call `ctx["repaint"]`).

```python
def run(image, mask, settings, ctx):   # mask: bool H x W, or None
    return ctx["repaint"](image, mask, ctx["words"], settings["strength"])
```

**A sampling option**: `sampling/cfg-zero.json`. Either `"node": "nodes_cfg.CFGZeroStar"` names a node
of ComfyUI's core, and no code is needed, or `"code"` names a `.py` with
`patch(model, settings, ctx) -> model`. `"models"` is `unet`, `dit` or `any`.

A setting is a number (`default`, `min`, `max`), a switch (`default` true or false) or a choice
(`default`, `choices`), each with an optional `label`; at most 16.

## A station

`stations/board.json` describes it, `stations/board/index.html` is its page. A station needs
`"permissions": ["code"]` too.

```json
{ "name": "board", "label": "Board", "icon": "grid", "description": "Copies a picked picture.",
  "asks": ["pictures.picked", "picture.read", "picture.add", "notify"] }
```

The page runs in a sandboxed frame without network or storage. It asks the app by messages, and
only for what `asks` lists:

```js
parent.postMessage({ nyxd: 1, id: 1, call: 'pictures.picked' }, '*')
window.addEventListener('message', ({ data }) => {
  if (data?.nyxd === 1 && data.id === 1) console.log(data.ok ? data.value : data.error)
})
```
