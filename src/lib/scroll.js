import { useEffect, useLayoutEffect, useRef } from 'react'

/**
 * Back from a record: return to the same place in the list instead of the top.
 * `memory` is a module-level object of the page that keeps `scrollY` between visits.
 *
 * The position is taken when leaving, in a layout effect: that runs before the next page
 * replaces the list, so the browser has not jumped to the top yet. (Scroll events were not
 * reliable: page changes run as transitions, and the jump to the top could be saved first.)
 */
export function useScrollRestore(memory, enabled = true) {
  const restoreY = useRef(enabled ? memory.scrollY : 0)
  useLayoutEffect(() => {
    if (restoreY.current > 0) window.scrollTo(0, restoreY.current)
    return () => {
      memory.scrollY = window.scrollY
    }
  }, [memory])
  // Again after the app's scroll-to-top on page change (it runs before this), and for a
  // moment longer: iOS can ignore a scroll while the page is still being laid out.
  // A touch by the user ends it at once.
  useEffect(() => {
    const y = restoreY.current
    if (!(y > 0)) return
    let raf = 0
    let stop = false
    const end = () => (stop = true)
    window.addEventListener('touchstart', end, { passive: true, once: true })
    window.addEventListener('wheel', end, { passive: true, once: true })
    const started = performance.now()
    const again = () => {
      if (stop) return
      if (Math.abs(window.scrollY - y) > 2) window.scrollTo(0, y)
      if (performance.now() - started < 700) raf = requestAnimationFrame(again)
    }
    again()
    return () => {
      stop = true
      cancelAnimationFrame(raf)
      window.removeEventListener('touchstart', end)
      window.removeEventListener('wheel', end)
    }
  }, [])
}
