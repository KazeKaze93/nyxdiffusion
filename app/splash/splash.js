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
          return at < 0 ? all : found[at + 1]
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
      var order = []
      english.replace(/\{(\d+)\}/g, function (all, number) {
        order.push(Number(number))
        return all
      })
      var parts = english.split(/\{\d+\}/).map(function (part) {
        return part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      })
      patterns.push({ match: new RegExp('^' + parts.join('(.+?)') + '$'), text: words[english], order: order })
    })
    Array.prototype.forEach.call(document.querySelectorAll('[data-t]'), function (element) {
      element.textContent = T(element.textContent.trim())
    })
    Array.prototype.forEach.call(document.querySelectorAll('[data-t-label]'), function (element) {
      element.setAttribute('aria-label', T(element.getAttribute('aria-label')))
    })
  }

  function show(step) {
    ;['setup', 'start', 'failed', 'report'].forEach(function (name) {
      $(name).hidden = name !== step
    })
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
  }

  function pickInto(select) {
    var opening = tauri.dialog
      ? tauri.dialog.open({ directory: true })
      : invoke('plugin:dialog|open', { options: { directory: true } })
    opening.then(function (folder) {
      if (!folder) return
      var values = Array.prototype.map.call(select.options, function (option) {
        return option.value
      })
      fill(select, values.filter(Boolean), folder)
    })
  }

  function setup(info) {
    show('setup')
    $('root').textContent = info.root
    var saved = info.settings
    var hint = info.nvidia
      ? T("NyxDiffusion's own Python is installed once beside the program: {0}.").replace('{0}', info.python_size)
      : info.cards
        ? T('NyxDiffusion needs an NVIDIA graphics card for now; this computer has {0}.').replace('{0}', info.cards)
        : T('NyxDiffusion needs an NVIDIA graphics card for now, which this computer does not seem to have.')
    if (info.nvidia && info.small) {
      hint += ' ' + T('The {0} has {1} GB of its own memory: pictures come slowly, and large models may not fit.')
        .replace('{0}', info.cards).replace('{1}', String(info.small))
    }
    $('python-hint').textContent = hint
    fill($('models-root'), info.models, saved.models.root)
    if (info.comfyui.length) {
      $('comfyui-field').hidden = false
      fill($('comfyui'), info.comfyui)
    }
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
    var tools = !$('comfyui-field').hidden && $('copy-comfyui').checked
    invoke('save_setup', {
      setup: {
        models_root: $('models-root').value || '',
        copy_tools_from: tools ? $('comfyui').value || '' : '',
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

  // The install's steps, read from uv's lines: which is at work, and how many packages came.
  var STAGES = ['python', 'venv', 'resolve', 'download', 'install', 'engine']
  var now = -1
  var downloading = 0
  var downloaded = 0
  function stagesFrom(lines) {
    now = -1
    downloading = 0
    downloaded = 0
    lines.forEach(stage)
    drawStages()
  }
  function stage(line) {
    var before = now
    if (/^uv python install/.test(line)) now = 0
    else if (/^uv venv/.test(line)) now = 1
    else if (/^uv pip sync/.test(line)) now = 2
    else if (/^Resolved \d+ packages/.test(line)) now = 3
    else if (/^\s*Downloading /.test(line)) downloading++
    else if (/^\s*Downloaded /.test(line)) downloaded++
    else if (/^Prepared \d+ packages/.test(line)) now = 4
    else if (/^(Installed \d+ packages|Audited \d+ packages)/.test(line)) now = 5
    if (now !== before || /^\s*Download/.test(line)) drawStages()
  }
  function drawStages() {
    var list = $('stages')
    list.hidden = now < 0
    Array.prototype.forEach.call(list.children, function (item, index) {
      item.className = index < now ? 'done' : index === now ? 'now' : ''
    })
    $('download-count').textContent =
      now >= 3 && downloading ? T('{0} of {1}').replace('{0}', downloaded).replace('{1}', downloading) : ''
    var bar = $('bar')
    if (now < 0) {
      bar.className = 'line'
      bar.firstElementChild.style.transform = ''
      return
    }
    var part = now === 3 && downloading ? downloaded / downloading : 0
    bar.className = 'line known'
    bar.firstElementChild.style.transform = 'scaleX(' + ((now + part) / STAGES.length).toFixed(3) + ')'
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
    failedOpen = true
    show('failed')
    setFailedDetails(true)
    var installing = /^Installing NyxDiffusion's Python/.test(status.message || '')
    $('failed-title').textContent = installing ? T('Installing Python stopped') : T('The engine stopped')
    $('failed-message').textContent = T(status.message || 'The engine stopped.')
    invoke('engine_lines').then(function (lines) {
      setLines(lines.length ? lines : [T('The engine wrote nothing.')])
      toEnd()
    })
  }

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

  $('save').addEventListener('click', save)
  $('pick-models').addEventListener('click', function () {
    pickInto($('models-root'))
  })
  $('again').addEventListener('click', start)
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
    show('log')
    toEnd()
  })

  var step = window.location.hash.slice(1)
  var inLogWindow = step === 'log' || step === 'report'
  window.addEventListener('hashchange', function () {
    var next = window.location.hash.slice(1)
    if (next === 'report') openReport()
    else if (next === 'log') show('log')
  })
  // The look of the engine's page last time: its theme and how much it moves.
  invoke('look').then(function (look) {
    document.documentElement.dataset.theme = look[0]
    document.documentElement.dataset.motion = look[1]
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
      if (step === 'failed') {
        invoke('engine_status').then(failed)
      } else {
        invoke('setup_info').then(function (info) {
          if (step === 'setup' || !info.configured) setup(info)
          else start()
        })
      }
    })
})()
