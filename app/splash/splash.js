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
    ;['setup', 'start', 'failed'].forEach(function (name) {
      $(name).hidden = name !== step
    })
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
    $('python-hint').textContent = info.nvidia
      ? T("NyxDiffusion's own Python is installed once beside the program: {0}.").replace('{0}', info.python_size)
      : T('NyxDiffusion needs an NVIDIA graphics card for now, which this computer does not seem to have.')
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

  var watching = 0
  function start() {
    show('start')
    $('start-title').textContent = T('Starting the engine')
    $('last-line').innerHTML = '&nbsp;'
    invoke('start_engine')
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

  function failed(status) {
    show('failed')
    var installing = /^Installing NyxDiffusion's Python/.test(status.message || '')
    $('failed-title').textContent = installing ? T('Installing Python stopped') : T('The engine stopped')
    $('failed-message').textContent = T(status.message || 'The engine stopped.')
    $('failed-lines').textContent = status.lines.join('\n') || T('The engine wrote nothing.')
    var pre = $('failed-lines')
    pre.scrollTop = pre.scrollHeight
  }

  tauri.event.listen('engine-line', function (event) {
    if (!$('start').hidden) $('last-line').textContent = event.payload.line
  })

  $('save').addEventListener('click', save)
  $('pick-models').addEventListener('click', function () {
    pickInto($('models-root'))
  })
  $('again').addEventListener('click', start)
  $('to-setup').addEventListener('click', function () {
    invoke('setup_info').then(setup)
  })
  Array.prototype.forEach.call(document.querySelectorAll('[data-open-log]'), function (button) {
    button.addEventListener('click', function () {
      invoke('open_log')
    })
  })

  var step = window.location.hash.slice(1)
  invoke('words')
    .then(learn, function () {})
    .then(function () {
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
