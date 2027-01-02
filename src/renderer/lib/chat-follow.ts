/** Closer to the end than this is at the end: sizes are rounded to whole pixels, scroll places are not. */
export const AT_END_PX = 1
/** Scrolling down to within this distance of the end takes up following it again. */
export const FOLLOW_AGAIN_PX = 24

/** Where the end was when the view was last put at it or reached it. */
export interface ViewEnd {
  top: number
  height: number
}

export const distanceFromEnd = (view: Pick<HTMLElement, 'scrollTop' | 'scrollHeight' | 'clientHeight'>): number =>
  view.scrollHeight - view.scrollTop - view.clientHeight

/**
 * Whether a conversation goes on following its end after a scroll event.
 *
 * Any step up by the person ends it, however small. A trackpad scrolls a few pixels at a time, so a view that went on
 * following until it was some way up was pulled back by every word of a reply before it got there, and seemed stuck.
 * Following starts again only once the view comes down to the end.
 */
export function followsAfterScroll(
  view: Pick<HTMLElement, 'scrollTop' | 'scrollHeight' | 'clientHeight'>,
  was: { following: boolean; top: number; end: ViewEnd },
): boolean {
  const distance = distanceFromEnd(view)
  if (distance <= AT_END_PX) return true
  if (was.following) {
    const moved = view.scrollTop - was.end.top
    // Not moved: the event is late, and the conversation or the room it has changed since.
    if (Math.abs(moved) <= 0.5) return true
    // No higher than the end was, in a conversation that has grown: it was not scrolled away from.
    if (moved > 0 && view.scrollHeight > was.end.height) return true
    return moved > 0 && distance < FOLLOW_AGAIN_PX
  }
  return view.scrollTop > was.top && distance < FOLLOW_AGAIN_PX
}
