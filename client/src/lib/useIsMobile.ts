import { useEffect, useState } from 'react'

// Hook responsive condiviso. IMPORTANTE: come ogni hook, va chiamato SEMPRE in cima al
// componente, prima di qualsiasi early-return, altrimenti l'ordine degli hook cambia tra
// i render e React crasha (Rules of Hooks) — è successo davvero sulla Rubrica (2026-07-08).
export function useIsMobile(breakpoint = 820): boolean {
  const query = `(max-width:${breakpoint}px)`
  const [isMobile, setIsMobile] = useState(() => typeof window !== 'undefined' && window.matchMedia(query).matches)
  useEffect(() => {
    const mq = window.matchMedia(query)
    const handler = (e: MediaQueryListEvent) => setIsMobile(e.matches)
    mq.addEventListener('change', handler)
    setIsMobile(mq.matches)
    return () => mq.removeEventListener('change', handler)
  }, [query])
  return isMobile
}
