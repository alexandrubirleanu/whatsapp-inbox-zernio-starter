import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import { APP_NAME } from './brand'
import './styles/fonts.css'
import './styles/tokens.css'

// Titolo della scheda dal brand configurabile (vedi client/src/brand.ts).
document.title = APP_NAME

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
