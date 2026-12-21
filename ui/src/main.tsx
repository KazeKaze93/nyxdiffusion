import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'

// First: the texts of the language chosen are read as this module is evaluated, before App's.
import './lib/i18n'
import App from './App'
import { applyTheme, storedChoice } from './lib/theme'
import { applyMotion, storedMotion, watchMotion } from './lib/motion'
import { applySplash } from './lib/splash'
import './index.css'

applyTheme(storedChoice())
applyMotion(storedMotion())
applySplash()
watchMotion()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
