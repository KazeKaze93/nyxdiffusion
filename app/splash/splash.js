// The app's own start page: setting up, the engine starting, or why it stopped. The shell
// (app/src-tauri) shows the engine's page in this window once it answers.
;(function () {
  'use strict'

  var tauri = window.__TAURI__
  var invoke = tauri.core.invoke
  var $ = function (id) {
    return document.getElementById(id)
  }

  // The texts in the page's language (app/src-tauri/src/words.rs): exact, or with values put in
  // where the English has {0}, {1}…
  // A value may be a text of its own: T('about 3 GB'), T('about 500 MB'), T('up to 1 GB').
  var words = {}
  var patterns = []
  function T(text) {
    if (!text) return text
    if (words[text]) return words[text]
    for (var i = 0; i < patterns.length; i++) {
      var found = patterns[i].match.exec(text)
      if (found) {
        return patterns[i].text.replace(/\{(\d+)\}/g, function (all, number) {
          var at = patterns[i].order.indexOf(Number(number))
          return at < 0 ? all : words[found[at + 1]] || found[at + 1]
        })
      }
    }
    return text
  }
  function learn(answer) {
    words = answer.strings || {}
    document.documentElement.lang = answer.code || 'en'
    Object.keys(words).forEach(function (english) {
      if (!/\{\d+\}/.test(english)) return
      // "{0} of {1}" is a count drawn here, not a sentence somebody sends: it would fit any error with an "of" in it.
      if (english.replace(/\{\d+\}/g, '').replace(/[^A-Za-z]/g, '').length < 10) return
      var order = []
      english.replace(/\{(\d+)\}/g, function (all, number) {
        order.push(Number(number))
        return all
      })
      var parts = english.split(/\{\d+\}/).map(function (part) {
        return part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      })
      patterns.push({ match: new RegExp('^' + parts.join('(.+?)') + '$'), text: words[english], order: order, said: parts.join('').length })
    })
    // "Downloading {0}" would fit "Downloading the installer: ..." too: the one that says more first.
    patterns.sort(function (a, b) {
      return b.said - a.said
    })
    Array.prototype.forEach.call(document.querySelectorAll('[data-t]'), function (element) {
      element.textContent = T(element.textContent.trim())
    })
    Array.prototype.forEach.call(document.querySelectorAll('[data-t-label]'), function (element) {
      element.setAttribute('aria-label', T(element.getAttribute('aria-label')))
    })
  }

  function show(step) {
    ;['setup', 'start', 'failed', 'report', 'library'].forEach(function (name) {
      $(name).hidden = name !== step
    })
    // The first start fills the window: a picture on one side, the choices on the other.
    document.body.classList.toggle('first', step === 'setup')
    // The log goes under the start (when asked for) and the failure (open at first, it says
    // why), and fills the log window.
    $('console-box').hidden = !(step === 'log' || (step === 'failed' && failedOpen) || (step === 'start' && detailsOpen))
  }

  function fill(select, values, chosen) {
    select.innerHTML = ''
    values.forEach(function (value) {
      var option = document.createElement('option')
      option.value = value
      option.textContent = value
      select.appendChild(option)
    })
    if (chosen && values.indexOf(chosen) < 0) {
      var own = document.createElement('option')
      own.value = chosen
      own.textContent = chosen
      select.insertBefore(own, select.firstChild)
    }
    if (chosen) select.value = chosen
    drawPicker(select)
  }

  // A list of the app's own look over each <select> of the setup: the select keeps the value,
  // the picker shows it and opens a list of its options under it.
  function pickerOf(select) {
    return document.querySelector('.picker[data-for="' + select.id + '"]')
  }

  // The folder made for somebody who has no models: what it is for is said under the list.
  var offered = ''
  function drawPicker(select) {
    var picker = pickerOf(select)
    if (!picker) return
    if (select.id === 'models-root') {
      $('models-hint').textContent = offered && select.value === offered
        ? T('No models were found, so NyxDiffusion makes this folder for them. The models you download go there. You can choose another folder.')
        : T('The models folder of Stability Matrix, ComfyUI, A1111, Forge or reForge, or an empty folder. The models in it stay as they are; what you download goes there too.')
    }
    picker.innerHTML = ''
    var button = document.createElement('button')
    button.type = 'button'
    button.className = 'picker-button'
    button.setAttribute('aria-haspopup', 'listbox')
    button.setAttribute('aria-expanded', 'false')
    var value = document.createElement('span')
    value.className = 'picker-value'
    value.textContent = select.value || T('Nothing found: choose a folder')
    button.appendChild(value)
    var chevron = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    chevron.setAttribute('viewBox', '0 0 16 16')
    chevron.setAttribute('class', 'chevron')
    chevron.innerHTML = '<path d="M4 6l4 4 4-4" />'
    button.appendChild(chevron)
    var list = document.createElement('ul')
    list.className = 'picker-list'
    list.setAttribute('role', 'listbox')
    list.hidden = true
    Array.prototype.forEach.call(select.options, function (option, index) {
      var item = document.createElement('li')
      item.setAttribute('role', 'option')
      item.textContent = option.value
      item.dataset.index = String(index)
      if (option.value === select.value) item.setAttribute('aria-selected', 'true')
      item.addEventListener('mousedown', function (event) {
        event.preventDefault()
        choose(index)
      })
      list.appendChild(item)
    })
    picker.appendChild(button)
    picker.appendChild(list)
    var active = Math.max(0, select.selectedIndex)
    function mark() {
      Array.prototype.forEach.call(list.children, function (item, index) {
        item.classList.toggle('active', index === active)
      })
      if (list.children[active]) list.children[active].scrollIntoView({ block: 'nearest' })
    }
    function open(on) {
      if (on && !select.options.length) return
      list.hidden = !on
      button.setAttribute('aria-expanded', on ? 'true' : 'false')
      picker.classList.toggle('open', on)
      if (on) {
        active = Math.max(0, select.selectedIndex)
        mark()
      }
    }
    function choose(index) {
      select.selectedIndex = index
      open(false)
      drawPicker(select)
      pickerOf(select).querySelector('.picker-button').focus()
    }
    button.addEventListener('click', function () {
      open(list.hidden)
    })
    button.addEventListener('blur', function () {
      open(false)
    })
    button.addEventListener('keydown', function (event) {
      var count = select.options.length
      if (event.key === 'Escape') {
        open(false)
      } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        if (list.hidden) return open(true)
        active = (active + (event.key === 'ArrowDown' ? 1 : count - 1)) % count
        mark()
      } else if ((event.key === 'Enter' || event.key === ' ') && !list.hidden) {
        event.preventDefault()
        choose(active)
      }
    })
  }

  // The system's folder dialog, one at a time: on Linux it does not hold the window behind it, and
  // a second click would open a second one.
  var asking = false
  function askFolder() {
    if (asking) return Promise.resolve(null)
    asking = true
    var opening = tauri.dialog
      ? tauri.dialog.open({ directory: true })
      : invoke('plugin:dialog|open', { options: { directory: true } })
    var over = function () {
      asking = false
    }
    opening.then(over, over)
    return opening
  }

  function pickInto(select) {
    askFolder().then(function (folder) {
      if (!folder) return
      var values = Array.prototype.map.call(select.options, function (option) {
        return option.value
      })
      fill(select, values.filter(Boolean), folder)
    })
  }

  // The installs to copy from. Those found are ticked at the first set-up only: later their boxes
  // would copy again what was once left out. One added by hand is ticked.
  function addSource(folder, kind, ticked) {
    var list = $('sources')
    var known = Array.prototype.some.call(list.querySelectorAll('input'), function (box) {
      return box.value.toLowerCase() === folder.toLowerCase()
    })
    if (known) return
    var item = document.createElement('li')
    var label = document.createElement('label')
    label.className = 'choice check'
    var box = document.createElement('input')
    box.type = 'checkbox'
    box.checked = ticked
    box.value = folder
    var what = document.createElement('span')
    what.className = 'what'
    var name = document.createElement('span')
    name.className = 'kind'
    name.textContent = kind === 'comfyui' ? 'ComfyUI' : T('A1111, Forge or reForge')
    var gives = document.createElement('span')
    gives.className = 'gives'
    gives.textContent = kind === 'comfyui' ? T("Style Grid's packs and pictures, the tools' models") : T("Style Grid's packs and pictures")
    var path = document.createElement('span')
    path.className = 'path'
    path.textContent = folder
    what.appendChild(name)
    what.appendChild(gives)
    what.appendChild(path)
    label.appendChild(box)
    label.appendChild(what)
    item.appendChild(label)
    list.appendChild(item)
    $('no-sources').hidden = true
  }

  function pickSource() {
    var error = $('source-error')
    askFolder()
      .then(function (folder) {
        if (!folder) return
        return invoke('source_kind', { folder: folder }).then(function (kind) {
          error.hidden = !!kind
          if (kind) addSource(folder, kind, true)
          else error.textContent = T('That folder is neither ComfyUI nor an A1111, Forge or reForge with Style Grid.')
        })
      })
  }

  // The step in the address. The shell opens a step by it, and an address it has already changes
  // nothing: while the engine starts it is empty, so "Restart the engine" is heard again.
  function at(step) {
    history.replaceState(null, '', step ? '#' + step : window.location.pathname + window.location.search)
  }

  function setup(info) {
    clearInterval(watching)
    at('setup')
    $('save').disabled = false
    show('setup')
    $('root').textContent = info.root
    var saved = info.settings
    // Without an NVIDIA card the processor is the only way; with one it can be chosen (a card too
    // old for the packages, or kept for something else).
    $('processor-field').hidden = !info.nvidia
    $('processor').checked = !!info.nvidia && saved.engine !== undefined && saved.engine.device === 'processor'
    function onWhat() {
      var processor = !info.nvidia || $('processor').checked
      $('download-size').textContent = T('{0}, once').replace('{0}', processor ? T('about 500 MB') : T('about 3 GB'))
      var hint = ''
      if (!info.nvidia) {
        hint = info.cards
          ? T('NyxDiffusion can use only NVIDIA graphics cards for now; this computer has {0}.').replace('{0}', info.cards)
          : T('No NVIDIA graphics card was found.')
      }
      if (processor) {
        hint += ' ' + T('Pictures will be made on the processor: that takes minutes for each one. SD 1.5 models are the quickest.')
      } else if (info.small) {
        hint = T('The {0} has {1} GB of its own memory: pictures come slowly, and large models may not fit.')
          .replace('{0}', info.cards).replace('{1}', String(info.small))
      }
      hint = hint.trim()
      $('python-hint').textContent = hint
      $('python-hint').hidden = !hint
    }
    $('processor').onchange = onWhat
    onWhat()
    // With nothing found the folder offered for models is chosen already; it is made on "Set up and start".
    offered = info.models.length ? '' : info.new_models || ''
    fill($('models-root'), offered ? [offered] : info.models, saved.models.root || offered)
    $('sources').innerHTML = ''
    $('no-sources').hidden = false
    $('source-error').hidden = true
    info.comfyui.forEach(function (folder) {
      addSource(folder, 'comfyui', !info.configured)
    })
    info.webui.forEach(function (folder) {
      addSource(folder, 'webui', !info.configured)
    })
    if (info.old_data.length && !info.library_has_data) {
      $('old-field').hidden = false
      fill($('old-data'), info.old_data)
    }
  }

  function save() {
    var button = $('save')
    var error = $('setup-error')
    error.hidden = true
    button.disabled = true
    var copy = !$('old-field').hidden && $('copy-old').checked
    var tools = Array.prototype.filter
      .call($('sources').querySelectorAll('input'), function (box) {
        return box.checked
      })
      .map(function (box) {
        return box.value
      })
    invoke('save_setup', {
      setup: {
        models_root: $('models-root').value || '',
        processor: !$('processor-field').hidden && $('processor').checked,
        copy_tools_from: tools,
        copy_from: copy ? $('old-data').value : '',
      },
    })
      .then(function () {
        start()
      })
      .catch(function (message) {
        error.textContent = T(String(message))
        error.hidden = false
        button.disabled = false
      })
  }

  // The log: every line of this start, as the engine and the install write them.
  var MOST_LINES = 5000
  var shown = []
  var following = true
  var detailsOpen = localStorage.getItem('nyxd-details') === 'open'
  var pre = $('console')

  function atEnd() {
    return pre.scrollTop + pre.clientHeight >= pre.scrollHeight - 8
  }
  function toEnd() {
    pre.scrollTop = pre.scrollHeight
    following = true
    $('to-end').hidden = true
  }
  function setLines(lines) {
    shown = lines.slice(-MOST_LINES)
    pre.textContent = shown.join('\n')
    stagesFrom(shown)
    if (following) toEnd()
  }
  function addLine(line) {
    shown.push(line)
    if (shown.length > MOST_LINES * 1.2) {
      setLines(shown)
    } else {
      pre.appendChild(document.createTextNode((shown.length > 1 ? '\n' : '') + line))
      if (following) pre.scrollTop = pre.scrollHeight
    }
    stage(line)
  }
  pre.addEventListener('scroll', function () {
    following = atEnd()
    $('to-end').hidden = following
  })

  // The steps of a start, read from its lines: the install's from uv's (only when there is an
  // install), then the engine's own. Which is at work, how long the done ones took (seen live
  // only), and how many packages came.
  var STAGES = ['python', 'venv', 'resolve', 'download', 'install', 'gpu', 'models', 'tools', 'page']
  var ENGINE = 5
  var now = -1
  var installing = false
  var replaying = false
  var began = {}
  var took = {}
  var downloading = 0
  var downloaded = 0
  // The bytes that came and all that come (python.rs, Arriving); null until they are told.
  var came = null
  function stagesFrom(lines) {
    now = -1
    installing = false
    began = {}
    took = {}
    downloading = 0
    downloaded = 0
    came = null
    replaying = true
    lines.forEach(stage)
    replaying = false
    drawStages()
  }
  function stageOf(line) {
    if (/^uv python install/.test(line)) return 0
    if (/^uv venv/.test(line)) return 1
    if (/^uv pip sync/.test(line)) return 2
    if (/^Resolved \d+ packages/.test(line)) return 3
    if (/^Prepared \d+ packages/.test(line)) return 4
    if (/^(Installed \d+ packages|Audited \d+ packages)/.test(line)) return ENGINE
    if (/^\[INFO\] (Detail log|Found comfy_kitchen|Total VRAM|pytorch version|Device:)/.test(line)) return ENGINE
    if (/Adding extra search path/.test(line)) return ENGINE + 1
    if (/^\[nyxdiffusion\.|^NyxDiffusion: (preprocessors|the core|own engine|models of)|^DWPose|Import times for custom nodes/.test(line)) return ENGINE + 2
    if (/^NyxDiffusion: https?:\/\//.test(line)) return ENGINE + 3
    return -1
  }
  function stage(line) {
    var before = now
    var at = stageOf(line)
    if (/^\s*Downloading /.test(line)) downloading++
    else if (/^\s*Downloaded /.test(line)) downloaded++
    if (at >= 0 && at < ENGINE) installing = true
    // Steps only go forward: a late line of an earlier step changes nothing.
    if (at > now) {
      var time = Date.now()
      if (!replaying && now >= 0 && began[now]) took[now] = time - began[now]
      now = at
      began[now] = replaying ? 0 : time
    }
    if (!replaying && (now !== before || /^\s*Download/.test(line))) drawStages()
  }
  function drawStages() {
    var root = document.documentElement
    var list = $('stages')
    // Only the steps: on the path the figure lives in the list too.
    var items = Array.prototype.slice.call(list.querySelectorAll('li'))
    // Before its first line a start is at its first step: the install's when one is coming.
    var current = Math.max(now, installing ? 0 : ENGINE)
    var shown = []
    items.forEach(function (item, index) {
      item.hidden = index < ENGINE && !installing
      if (!item.hidden) shown.push(index)
      item.className = index < current ? 'done' : index === current ? 'now' : ''
      var seconds = took[index] ? Math.max(1, Math.round(took[index] / 1000)) : 0
      item.querySelector('.took').textContent = seconds && index < current ? T('{0} s').replace('{0}', seconds) : ''
      var own = item.querySelector('.step-line')
      own.classList.remove('roam')
      own.firstElementChild.style.width = index < current ? '100%' : ''
    })
    var megabytes = function (bytes) {
      return Math.round(bytes / 1048576).toLocaleString(document.documentElement.lang || 'en')
    }
    var count = ''
    if (current === 3 && came) count = T('about {0} of {1} MB').replace('{0}', megabytes(came.came)).replace('{1}', megabytes(came.all))
    else if (current === 3 && downloading) count = T('{0} of {1}').replace('{0}', downloaded).replace('{1}', downloading)
    $('download-count').textContent = count
    var part = current !== 3 ? -1 : came ? came.came / came.all : downloading ? downloaded / downloading : -1
    var line = items[current].querySelector('.step-line')
    line.classList.toggle('roam', part < 0)
    line.firstElementChild.style.width = part < 0 ? '' : (part * 100).toFixed(1) + '%'
    var at = shown.indexOf(current)
    // The whole start's share: a step whose own share is not known counts as half done.
    var share = (at + (part < 0 ? 0.5 : part)) / shown.length
    list.style.setProperty('--parts', String(shown.length))
    // Nine parts leave no room for their names on the path: the one at work is named above it.
    list.classList.toggle('many', shown.length > 6)
    $('progress').setAttribute('aria-valuenow', String(Math.round(share * 100)))
    $('progress').setAttribute('aria-valuetext', items[current].querySelector('.name').textContent)
    $('step-of').textContent = T('Step {0} of {1}').replace('{0}', at + 1).replace('{1}', shown.length)
    $('now-name').textContent = items[current].querySelector('.name').textContent + (count ? '  ' + count : '')
    $('ring-fill').style.strokeDashoffset = (100 - share * 100).toFixed(1)
    // The light: on the list it runs along the step at work (to and fro while its share is not
    // known), on the path and the ring it stands where the whole start is.
    var figure = $('figure')
    var look = root.dataset.splash
    var host = look === 'path' ? list : look === 'ring' ? $('orbit') : line
    if (figure.parentNode !== host) host.appendChild(figure)
    var roaming = look !== 'path' && look !== 'ring' && part < 0
    figure.classList.toggle('roam', roaming)
    figure.style.left = roaming || look === 'ring' ? '' : ((look === 'path' ? share : part) * 100).toFixed(1) + '%'
    $('orbit').style.transform = 'rotate(' + (share * 360).toFixed(1) + 'deg)'
  }

  function setDetails(open) {
    detailsOpen = open
    localStorage.setItem('nyxd-details', open ? 'open' : 'closed')
    $('details').textContent = open ? T('Hide the details') : T('Show the details')
    $('details').setAttribute('aria-expanded', String(open))
    if (!$('start').hidden) $('console-box').hidden = !open
    if (open) toEnd()
  }

  function copy(text, button) {
    var done = function () {
      var label = button.textContent
      button.textContent = T('Copied')
      setTimeout(function () {
        button.textContent = label
      }, 1500)
    }
    // The shell copies: the page's own copying needs focus and a click, which may be missing.
    return invoke('copy_text', { text: text }).then(done)
  }

  var watching = 0
  function start() {
    at('')
    show('start')
    $('start-title').textContent = T('Starting the engine')
    $('last-line').innerHTML = '&nbsp;'
    setLines([])
    // An install already under way keeps its lines: they are read back after asking to start.
    invoke('start_engine')
      .then(function () {
        return invoke('engine_lines')
      })
      .then(setLines)
    watch()
  }

  // The shell goes to the engine's page itself; this only follows the start and a failure.
  function watch() {
    clearInterval(watching)
    watching = setInterval(function () {
      invoke('engine_status').then(function (status) {
        if (status.phase === 'failed') {
          clearInterval(watching)
          failed(status)
        } else {
          if (status.message) $('start-title').textContent = T(status.message)
          // Nothing starts yet while an unfinished install is asked about or made again.
          $('start').classList.toggle('waiting', status.phase === 'stopped' && !!status.message)
          // An install about to begin shows its steps before its first line.
          if (!installing && /^(Installing NyxDiffusion's own Python|Updating NyxDiffusion's Python packages)/.test(status.message || '')) {
            installing = true
            drawStages()
          }
          if (status.lines.length) $('last-line').textContent = status.lines[status.lines.length - 1]
        }
      })
    }, 1000)
  }

  // A failure's details: open when it comes, closed by the user for this failure only.
  var failedOpen = true
  function setFailedDetails(open) {
    failedOpen = open
    $('failed-details').textContent = open ? T('Hide the details') : T('Show the details')
    $('failed-details').setAttribute('aria-expanded', String(open))
    if (!$('failed').hidden) $('console-box').hidden = !open
    if (open) toEnd()
  }

  function failed(status) {
    clearInterval(watching)
    at('failed')
    failedOpen = true
    show('failed')
    setFailedDetails(true)
    var installing = /^(Installing NyxDiffusion's Python|The Python packages need|The engine does not start on the old Python packages)/.test(status.message || '')
    $('failed-title').textContent = installing ? T('Installing Python stopped') : T('The engine stopped')
    $('failed-message').textContent = T(status.message || 'The engine stopped.')
    $('proxy').hidden = true
    $('again').disabled = false
    invoke('engine_lines').then(function (lines) {
      setLines(lines.length ? lines : [T('The engine wrote nothing.')])
      toEnd()
      if (installing && lines.some(notReached)) invoke('proxy_state').then(drawProxy)
    })
  }

  // uv could not reach the web, or was not let through (its own words): the proxy is asked for here,
  // since the Settings that hold it open only once the engine has run.
  function notReached(line) {
    return /error sending request|client error \(Connect\)|tunnel error|operation timed out|response body/.test(line)
  }
  var passwordTyped = false
  function proxyMode() {
    return document.querySelector('[name="proxy-mode"]:checked').value
  }
  function drawProxyMode() {
    $('proxy-own').hidden = proxyMode() !== 'own'
    $('proxy-system').hidden = proxyMode() !== 'system'
    $('proxy-error').hidden = true
  }
  function drawProxy(kept) {
    var system = kept.system
    document.querySelector('[name="proxy-mode"][value="' + kept.mode + '"]').checked = true
    $('proxy-address').value = kept.address
    $('proxy-name').value = kept.name
    $('proxy-password').value = ''
    $('proxy-password').placeholder = kept.password ? T('A password is kept') : kept.lost && kept.name ? T('Type the password in again') : ''
    passwordTyped = false
    $('proxy-system').textContent = system.address
      ? (system.from === 'windows' ? T('Set in Windows: {0}') : T('Set in the environment variables: {0}')).replace('{0}', system.address)
      : system.script
        ? T('Windows finds its proxy by a setup script, which is not read here. If downloads fail, write the address under “Own address”.')
        : T('The system has no proxy set: downloads go straight.')
    drawProxyMode()
    $('proxy').hidden = false
  }
  /** "Start again": with the proxy as it stands in the fields, when they are asked for. */
  function again() {
    if ($('proxy').hidden) return start()
    var chosen = { mode: proxyMode() }
    if (chosen.mode === 'own') {
      chosen.address = $('proxy-address').value.trim()
      chosen.name = $('proxy-name').value.trim()
      if (passwordTyped) chosen.password = $('proxy-password').value
    }
    $('again').disabled = true
    $('proxy-error').hidden = true
    invoke('proxy_set', { proxy: chosen }).then(start, function (why) {
      $('again').disabled = false
      $('proxy-error').textContent = T(String(why))
      $('proxy-error').hidden = false
      if (chosen.mode === 'own') $('proxy-address').focus()
    })
  }

  // The library moved, or gone from its place (app/src-tauri/src/library.rs). The shell starts the
  // app anew when it is settled; this only shows it and takes the answers.
  var following_move = 0
  function stepWords(step) {
    if (step === 'copy') return T('Copying: {0} of {1} files, {2} of {3} GB')
    if (step === 'compare') return T('Comparing the copy with the original: {0} of {1} files, {2} of {3} GB')
    return step === 'switch' ? T('Changing over to the new folder…') : T('Looking through the library…')
  }
  function gb(bytes) {
    return (bytes / 1073741824).toFixed(bytes < 1073741824 ? 2 : 1)
  }
  function values(text, all) {
    return text.replace(/\{(\d)\}/g, function (whole, at) {
      return at in all ? all[at] : whole
    })
  }
  function drawLibrary(state) {
    show('library')
    var gone = state.run === 'gone'
    var moving = state.at_work
    $('library-title').textContent = gone ? T('The library is not in its place') : moving ? T('Moving the library') : T('The library was not moved')
    $('library-lead').textContent = gone
      ? values(T('It was in {0}. If it is on a disk that is not connected, connect the disk and look again. Nothing has been changed.'), [state.from])
      : moving
        ? T('Everything is copied and compared first; the old folder stays as it is. This may take a while.')
        : T('It is whole in its old folder and nothing in it has changed. Go on from where the move stopped, or stay.')
    var error = $('library-error')
    error.textContent = T(state.trouble || '')
    error.hidden = !state.trouble || moving
    $('library-facts').hidden = gone
    $('library-from').textContent = state.from
    $('library-to').textContent = state.to
    $('library-progress').hidden = !moving
    if (moving) {
      var now = state.progress
      var share = now.of_bytes ? now.bytes / now.of_bytes : -1
      // The copying is the first half of the way, the comparing the second.
      var whole = now.step === 'copy' ? share / 2 : now.step === 'compare' ? 0.5 + share / 2 : now.step === 'switch' ? 1 : -1
      $('library-line').classList.toggle('roam', whole < 0)
      $('library-line').firstElementChild.style.width = whole < 0 ? '' : (Math.min(1, whole) * 100).toFixed(1) + '%'
      if (whole >= 0) $('library-progress').setAttribute('aria-valuenow', String(Math.round(Math.min(1, whole) * 100)))
      $('library-count').textContent = values(stepWords(now.step), [now.files, now.of, gb(now.bytes), gb(now.of_bytes)])
    }
    $('library-go').hidden = gone || moving
    $('library-stay').hidden = gone
    $('library-stay').textContent = moving ? T('Stop and stay in the old folder') : T('Stay in the old folder')
    ;['library-again', 'library-choose', 'library-anew'].forEach(function (id) {
      $(id).hidden = !gone
    })
  }
  function library() {
    clearInterval(following_move)
    var look = function () {
      invoke('library_state').then(function (state) {
        drawLibrary(state)
        if (!state.at_work) clearInterval(following_move)
      })
    }
    look()
    following_move = setInterval(look, 400)
  }
  /** An answer given: its buttons rest until the app starts anew or says why not. */
  function settle(command, args) {
    var buttons = $('library').querySelectorAll('button')
    var rest = function (on) {
      Array.prototype.forEach.call(buttons, function (button) {
        button.disabled = on
      })
    }
    rest(true)
    $('library-error').hidden = true
    return invoke(command, args).then(
      function (answer) {
        if (command === 'library_again' && answer === false) {
          rest(false)
          say(T('It is still not there.'))
        }
      },
      function (why) {
        rest(false)
        say(String(why))
      },
    )
  }
  function say(why) {
    $('library-error').textContent = T(why)
    $('library-error').hidden = false
  }
  $('library-go').addEventListener('click', function () {
    invoke('library_go').then(library)
  })
  $('library-stay').addEventListener('click', function () {
    clearInterval(following_move)
    settle('library_stay')
  })
  $('library-again').addEventListener('click', function () {
    settle('library_again')
  })
  $('library-choose').addEventListener('click', function () {
    askFolder().then(function (folder) {
      if (folder) settle('library_choose', { folder: folder })
    })
  })
  function sure(open) {
    $('library-sure').hidden = !open
    $('library-actions').hidden = open
    $(open ? 'library-sure-no' : 'library-anew').focus()
  }
  $('library-anew').addEventListener('click', function () {
    sure(true)
  })
  $('library-sure-no').addEventListener('click', function () {
    sure(false)
  })
  $('library-sure-yes').addEventListener('click', function () {
    settle('library_anew').then(function () {
      if (!$('library-error').hidden) sure(false)
    })
  })

  // The report of a problem, in the log window: what the user says first, then the app's part.
  var reportPart = ''
  function reportBody() {
    var what = $('report-what').value.trim()
    return '### What happened\n' + (what || '(not said)') + '\n\n' + reportPart
  }
  function openReport() {
    show('report')
    $('report-done').hidden = true
    $('report-text').textContent = T('Gathering…')
    invoke('problem_report').then(function (text) {
      reportPart = text
      $('report-text').textContent = text
    })
    $('report-title').focus()
  }
  function sendReport() {
    var title = $('report-title').value.trim() || T('A problem')
    var body = reportBody()
    invoke('report_fits', { body: body }).then(function (fits) {
      // The whole report is on the clipboard before the browser opens, when it does not fit.
      return (fits ? Promise.resolve() : copy(body, $('copy-report')))
        .then(function () {
          return invoke('open_issue', { title: title, body: body })
        })
        .then(function () {
          return fits
        })
    }).then(function (fits) {
      var done = $('report-done')
      done.textContent = fits
        ? T('The issue is open in the browser: check it and press Create there.')
        : T('The issue is open in the browser, with the start of the report; the whole of it is on the clipboard. Paste it there, then press Create.')
      done.hidden = false
    })
  }

  tauri.event.listen('engine-line', function (event) {
    if (!$('start').hidden) $('last-line').textContent = event.payload.line
    addLine(event.payload.line)
  })

  tauri.event.listen('install-came', function (event) {
    if (!(event.payload.all > 0)) return
    came = event.payload
    if (now === 3) drawStages()
  })

  $('save').addEventListener('click', save)
  $('pick-source').addEventListener('click', pickSource)
  $('pick-models').addEventListener('click', function () {
    pickInto($('models-root'))
  })
  $('proxy').addEventListener('submit', function (event) {
    event.preventDefault()
    again()
  })
  $('proxy').addEventListener('change', function (event) {
    if (event.target.name === 'proxy-mode') drawProxyMode()
  })
  $('proxy-password').addEventListener('input', function () {
    passwordTyped = true
  })
  $('failed-details').addEventListener('click', function () {
    setFailedDetails(!failedOpen)
  })
  $('to-setup').addEventListener('click', function () {
    invoke('setup_info').then(setup)
  })
  $('details').addEventListener('click', function () {
    setDetails(!detailsOpen)
  })
  $('to-end').addEventListener('click', toEnd)
  $('copy-log').addEventListener('click', function () {
    copy(shown.join('\n'), $('copy-log'))
  })
  Array.prototype.forEach.call(document.querySelectorAll('[data-report]'), function (button) {
    button.addEventListener('click', function () {
      if (inLogWindow) openReport()
      else invoke('open_log_window', { report: true })
    })
  })
  $('send-report').addEventListener('click', sendReport)
  $('copy-report').addEventListener('click', function () {
    copy(reportBody(), $('copy-report'))
  })
  $('save-report').addEventListener('click', function () {
    invoke('save_report', { text: reportBody() }).then(function (file) {
      $('report-done').textContent = T('Saved: {0}').replace('{0}', file)
      $('report-done').hidden = false
    })
  })
  $('back-to-log').addEventListener('click', function () {
    at('log')
    show('log')
    toEnd()
  })

  var step = window.location.hash.slice(1)
  var inLogWindow = step === 'log' || step === 'report'
  window.addEventListener('hashchange', function () {
    var next = window.location.hash.slice(1)
    if (next === 'report') openReport()
    else if (next === 'log') show('log')
    else if (next === 'setup') invoke('setup_info').then(setup)
    else if (next === 'start') start()
    else if (next === 'failed') invoke('engine_status').then(failed)
  })
  // The look of the engine's page last time: its theme, how much it moves, how the start shows
  // its steps and what runs along. An older shell says only the first two.
  invoke('look').then(function (look) {
    var root = document.documentElement
    root.dataset.theme = look[0]
    root.dataset.motion = look[1]
    root.dataset.splash = look[2] || 'list'
    root.dataset.figure = look[3] || 'spark'
    drawStages()
  }, function () {})
  invoke('words')
    .then(learn, function () {})
    .then(function () {
      setDetails(detailsOpen)
      if (inLogWindow) {
        document.body.classList.add('wide')
        document.title = T('NyxDiffusion: the log')
        $('log-report').hidden = false
        $('back-to-log').hidden = false
        invoke('engine_lines').then(setLines)
        if (step === 'report') openReport()
        else show('log')
        return
      }
      $('back-to-log').hidden = true
      invoke('library_state').then(function (state) {
        if (state && state.run !== 'usual') {
          library()
        } else if (step === 'failed') {
          invoke('engine_status').then(failed)
        } else {
          invoke('setup_info').then(function (info) {
            if (step === 'setup' || !info.configured) setup(info)
            else start()
          })
        }
      })
    })
})()
