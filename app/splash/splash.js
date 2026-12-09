// The app's own start page: setting up, the engine starting, or why it stopped. The shell
// (app/src-tauri) shows the engine's page in this window once it answers.
;(function () {
  'use strict'

  var tauri = window.__TAURI__
  var invoke = tauri.core.invoke
  var $ = function (id) {
    return document.getElementById(id)
  }

  function show(step) {
    ;['setup', 'start', 'failed'].forEach(function (name) {
      $(name).hidden = name !== step
    })
  }

  var NONE = 'None: models from a Stability Matrix folder only'

  function fill(select, values, chosen, none) {
    select.innerHTML = ''
    if (none) {
      var empty = document.createElement('option')
      empty.value = ''
      empty.textContent = NONE
      select.appendChild(empty)
    }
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
    else if (none) select.value = ''
  }

  function checked(name) {
    return document.querySelector('input[name=' + name + ']:checked').value
  }

  // The own Python can run without a ComfyUI (the models then come from a Stability Matrix
  // folder); a ComfyUI's Python needs that ComfyUI.
  function pythonChanged() {
    var own = checked('python') === 'own'
    var select = $('comfyui')
    var hasNone = select.options.length && select.options[0].value === ''
    if (own && !hasNone) {
      var empty = document.createElement('option')
      empty.value = ''
      empty.textContent = NONE
      select.insertBefore(empty, select.firstChild)
    } else if (!own && hasNone) {
      select.removeChild(select.options[0])
    }
    $('comfyui-label').textContent = own ? 'ComfyUI (if you have one)' : 'ComfyUI'
    comfyuiChanged()
  }

  function comfyuiChanged() {
    var without = !$('comfyui').value
    var first = document.querySelector('input[name=models][value=comfyui]')
    first.disabled = without
    $('models-comfyui').classList.toggle('off', without)
    if (without) document.querySelector('input[name=models][value=stability-matrix]').checked = true
    $('models-sm-text').textContent = without
      ? "A folder laid out as Stability Matrix's models"
      : "Also a folder laid out as Stability Matrix's models"
    modelsChanged()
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
      var none = values.indexOf('') >= 0
      fill(select, values.filter(Boolean), folder, none)
      if (select === $('comfyui')) comfyuiChanged()
    })
  }

  function modelsChanged() {
    var layout = document.querySelector('input[name=models]:checked').value
    $('models-row').hidden = layout !== 'stability-matrix'
  }

  function setup(info) {
    show('setup')
    $('root').textContent = info.root
    var saved = info.settings
    $('python-size').textContent = '(downloads ' + info.python_size + ' once)'
    var python = info.nvidia && saved.engine.python !== 'comfyui' ? 'own' : 'comfyui'
    document.querySelector('input[name=python][value=' + python + ']').checked = true
    document.querySelector('input[name=python][value=own]').disabled = !info.nvidia
    if (!info.nvidia) $('python-hint').textContent = 'Needs an NVIDIA graphics card, which this computer does not seem to have: the Python of a ComfyUI runs the engine instead.'
    fill($('comfyui'), info.comfyui, saved.engine.comfyui, python === 'own' && info.configured)
    fill($('models-root'), info.models, saved.models.root)
    var layout = saved.models.layout === 'stability-matrix' ? 'stability-matrix' : 'comfyui'
    document.querySelector('input[name=models][value="' + layout + '"]').checked = true
    pythonChanged()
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
    var layout = checked('models')
    var copy = !$('old-field').hidden && $('copy-old').checked
    invoke('save_setup', {
      setup: {
        python: checked('python'),
        comfyui: $('comfyui').value || '',
        models_layout: layout,
        models_root: layout === 'stability-matrix' ? $('models-root').value || '' : '',
        copy_from: copy ? $('old-data').value : '',
      },
    })
      .then(function () {
        start()
      })
      .catch(function (message) {
        error.textContent = String(message)
        error.hidden = false
        button.disabled = false
      })
  }

  var watching = 0
  function start() {
    show('start')
    $('start-title').textContent = 'Starting the engine'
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
          if (status.message) $('start-title').textContent = status.message
          if (status.lines.length) $('last-line').textContent = status.lines[status.lines.length - 1]
        }
      })
    }, 1000)
  }

  function failed(status) {
    show('failed')
    var installing = /^Installing NyxDiffusion's Python/.test(status.message || '')
    $('failed-title').textContent = installing ? 'Installing Python stopped' : 'The engine stopped'
    $('failed-message').textContent = status.message || 'The engine stopped.'
    $('failed-lines').textContent = status.lines.join('\n') || 'The engine wrote nothing.'
    var pre = $('failed-lines')
    pre.scrollTop = pre.scrollHeight
  }

  tauri.event.listen('engine-line', function (event) {
    if (!$('start').hidden) $('last-line').textContent = event.payload.line
  })

  $('save').addEventListener('click', save)
  $('pick-comfyui').addEventListener('click', function () {
    pickInto($('comfyui'))
  })
  $('pick-models').addEventListener('click', function () {
    pickInto($('models-root'))
  })
  Array.prototype.forEach.call(document.querySelectorAll('input[name=models]'), function (input) {
    input.addEventListener('change', modelsChanged)
  })
  Array.prototype.forEach.call(document.querySelectorAll('input[name=python]'), function (input) {
    input.addEventListener('change', pythonChanged)
  })
  $('comfyui').addEventListener('change', comfyuiChanged)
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
  if (step === 'failed') {
    invoke('engine_status').then(failed)
  } else {
    invoke('setup_info').then(function (info) {
      if (step === 'setup' || !info.configured) setup(info)
      else start()
    })
  }
})()
