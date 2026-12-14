import { useEffect } from 'react'

/**
 * Keeps a mirrored horizontal scrollbar in step with the table scroller.
 *
 * Copying scrollLeft on every scroll event in both directions makes the two
 * surfaces fight: each write fires the other handler, so the thumb drifts or
 * jumps while the user is still moving. Here only the surface the user touches
 * drives the other one, and the copy happens once per animation frame. That
 * keeps the thumb under the pointer and never delays a native drag.
 */
export default function useMirroredHorizontalScroll(primaryRef, mirrorRef, enabled = true) {
  useEffect(() => {
    if (!enabled) return undefined
    const primary = primaryRef.current
    const mirror = mirrorRef.current
    if (!primary || !mirror) return undefined

    // The surface the user last touched. Its scroll events drive the other
    // surface; the other surface's events are echoes and are ignored.
    let active = null
    let idleTimer = 0
    let frame = 0
    let queued = null

    const flush = () => {
      frame = 0
      const next = queued
      queued = null
      if (!next) return
      if (Math.abs(next.element.scrollLeft - next.value) >= 1) {
        next.element.scrollLeft = next.value
      }
    }

    const schedule = (element, value) => {
      queued = { element, value }
      if (!frame) frame = requestAnimationFrame(flush)
    }

    const follow = (source, target) => () => {
      if (active && active !== source) return
      schedule(target, source.scrollLeft)
    }
    const onPrimaryScroll = follow(primary, mirror)
    const onMirrorScroll = follow(mirror, primary)

    const claim = (element) => () => {
      active = element
      window.clearTimeout(idleTimer)
      // A trackpad or wheel gesture has no pointerup, so the claim expires on
      // its own. A scrollbar drag keeps the claim until the pointer is lifted.
      idleTimer = window.setTimeout(() => { active = null }, 200)
    }
    const claimPrimary = claim(primary)
    const claimMirror = claim(mirror)
    const release = () => {
      active = null
      window.clearTimeout(idleTimer)
    }

    primary.addEventListener('scroll', onPrimaryScroll, { passive: true })
    mirror.addEventListener('scroll', onMirrorScroll, { passive: true })
    for (const [element, claimTouch] of [[primary, claimPrimary], [mirror, claimMirror]]) {
      element.addEventListener('wheel', claimTouch, { passive: true })
      element.addEventListener('touchstart', claimTouch, { passive: true })
      element.addEventListener('pointerdown', claimTouch, { passive: true })
    }
    window.addEventListener('pointerup', release, { passive: true })
    window.addEventListener('touchend', release, { passive: true })

    return () => {
      if (frame) cancelAnimationFrame(frame)
      window.clearTimeout(idleTimer)
      primary.removeEventListener('scroll', onPrimaryScroll)
      mirror.removeEventListener('scroll', onMirrorScroll)
      primary.removeEventListener('wheel', claimPrimary)
      mirror.removeEventListener('wheel', claimMirror)
      primary.removeEventListener('touchstart', claimPrimary)
      mirror.removeEventListener('touchstart', claimMirror)
      primary.removeEventListener('pointerdown', claimPrimary)
      mirror.removeEventListener('pointerdown', claimMirror)
      window.removeEventListener('pointerup', release)
      window.removeEventListener('touchend', release)
    }
  }, [primaryRef, mirrorRef, enabled])
}
