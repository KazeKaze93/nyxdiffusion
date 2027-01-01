import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'

// Before all: the settings the browser lost are put back.
import './lib/pageSettings'
// Then the texts of the language chosen are read as this module is evaluated, before App's.
import './lib/i18n'
import App from './App'
import { Guard } from './components/Guard'
import { applyTheme, storedChoice } from './lib/theme'
import { applyMotion, storedMotion, watchMotion } from './lib/motion'
import { applyScale, scaleKeys } from './lib/scale'
import { applySplash } from './lib/splash'
import './index.css'

applyTheme(storedChoice())
applyMotion(storedMotion())
applySplash()
watchMotion()
applyScale()
scaleKeys()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Guard place="page">
      <App />
    </Guard>
  </StrictMode>,
)
