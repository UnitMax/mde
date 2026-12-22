import { useCallback, useEffect, useRef, type ForwardedRef, type RefObject } from 'react'

/** Marks the shield, for code that asks what lies over a place in the window: it is not to be seen. */
export const MENU_SHIELD_SELECTOR = '[data-menu-shield]'

/**
 * For the content of a menu with a shield: not to be touched until Radix says so, with a style of its own on the element
 * (`pointer-events: auto`). A right-click menu is at the window's corner for a moment before it is placed, and on Linux
 * and a Mac it opens as the button goes down, so letting go would choose whatever row was under the pointer just then.
 */
export const MENU_SHIELDED_CLASS = 'pointer-events-none'

/** The ref for a menu's content, which `MenuShield` needs too. */
export function useContentRef<T extends HTMLElement>(forwarded: ForwardedRef<T>): [RefObject<T>, (node: T | null) => void] {
  const own = useRef<T | null>(null)
  const set = useCallback((node: T | null) => {
    own.current = node
    if (typeof forwarded === 'function') forwarded(node)
    else if (forwarded) forwarded.current = node
  }, [forwarded])
  return [own, set]
}

/**
 * Keeps the pointer from what is behind an open menu, so a click outside only closes it. Drawn inside the menu's content.
 *
 * Radix does that by turning off pointer events on `<body>`. Every element of the page inherits that, so opening a menu
 * made Chromium work out the styles of the whole page again, which took longer than drawing the menu. `index.css` keeps
 * that style from applying, and this puts a clear element right behind the menu instead.
 *
 * The element is made by hand rather than drawn by React: a press on it must look to the app like one on the bare page,
 * not bubble up to the component that has the menu. An effect puts it there and takes it away, not the content's ref:
 * Radix's select list does not clear that ref when it closes, and a shield left behind would block the whole window.
 */
export function MenuShield({ content }: { content: RefObject<HTMLElement> }): null {
  useEffect(() => {
    // The menu is drawn into <body>, in a wrapper of its own; anything it was opened from is before that. A closed
    // select list keeps its choices drawn outside the page, and has nothing to shield.
    let layer = content.current
    while (layer && layer.parentElement !== document.body) layer = layer.parentElement
    if (!layer) return undefined
    const shield = document.createElement('div')
    shield.dataset.menuShield = ''
    shield.className = 'fixed inset-0 z-50'
    layer.before(shield)
    return () => shield.remove()
  }, [content])
  return null
}
