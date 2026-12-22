// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from '../src/renderer/components/ui/context-menu'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '../src/renderer/components/ui/dropdown-menu'
import { Select, SelectContent, SelectItem, SelectTrigger } from '../src/renderer/components/ui/select'

let root: Root
const shields = (): Element[] => Array.from(document.querySelectorAll('[data-menu-shield]'))
const popup = (role: string): HTMLElement | null => document.querySelector(`[role="${role}"]`)
const bodyChild = (element: Element): Element => {
  let at = element
  while (at.parentElement && at.parentElement !== document.body) at = at.parentElement
  return at
}
const render = async (element: JSX.Element): Promise<void> => {
  await act(async () => root.render(element))
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
}
const dropdown = (open: boolean, onOpenChange: (open: boolean) => void, modal?: boolean): JSX.Element =>
  h(DropdownMenu, { open, onOpenChange, ...(modal === undefined ? {} : { modal }), children: [
    h(DropdownMenuTrigger, { key: 'trigger' }, 'Open'),
    h(DropdownMenuContent, { key: 'content' }, h(DropdownMenuItem, null, 'One')),
  ] })

describe('menu shield', () => {
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
  })
  afterEach(async () => {
    await act(async () => root.unmount())
    document.body.innerHTML = ''
    vi.unstubAllGlobals()
  })

  it('lies right behind an open menu and goes with it', async () => {
    await render(dropdown(true, () => undefined))
    expect(shields()).toHaveLength(1)
    expect(shields()[0]!.nextElementSibling).toBe(bodyChild(popup('menu')!))
    // The class holds the menu untouchable until Radix, which has by now, turns it on.
    expect(popup('menu')!.className).toContain('pointer-events-none')
    expect(popup('menu')!.style.pointerEvents).toBe('auto')
    await render(dropdown(false, () => undefined))
    expect(popup('menu')).toBeNull()
    expect(shields()).toHaveLength(0)
  })

  it('closes the menu when pressed, without the press reaching what the menu is in', async () => {
    const onOpenChange = vi.fn()
    const around = vi.fn()
    await render(h('div', { onPointerDown: around, onClick: around }, dropdown(true, onOpenChange)))
    await act(async () => {
      shields()[0]!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' }))
      shields()[0]!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(onOpenChange).toHaveBeenCalledWith(false)
    expect(around).not.toHaveBeenCalled()
  })

  it('is left out for a menu that leaves the page usable', async () => {
    await render(dropdown(true, () => undefined, false))
    expect(popup('menu')!.className).not.toContain('pointer-events-none')
    expect(shields()).toHaveLength(0)
  })

  it('is behind a right-click menu, and goes when a press on it closes that', async () => {
    await render(h(ContextMenu, null, h(ContextMenuTrigger, { 'data-testid': 'area' } as object, 'Area'), h(ContextMenuContent, null, h(ContextMenuItem, null, 'One'))))
    await act(async () => { document.querySelector('[data-testid="area"]')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })) })
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
    expect(shields()[0]?.nextElementSibling).toBe(bodyChild(popup('menu')!))
    await act(async () => { shields()[0]!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' })) })
    expect(popup('menu')).toBeNull()
    expect(shields()).toHaveLength(0)
  })

  it('is behind a select list only while that is open, each time', async () => {
    const list = (open: boolean): JSX.Element =>
      h(Select, { open, value: 'a' }, h(SelectTrigger), h(SelectContent, null, h(SelectItem, { value: 'a' }, 'A')))
    await render(list(false))
    expect(shields()).toHaveLength(0)
    for (let time = 0; time < 2; time += 1) {
      await render(list(true))
      expect(shields()).toHaveLength(1)
      expect(shields()[0]!.nextElementSibling).toBe(bodyChild(popup('listbox')!))
      expect(popup('listbox')!.style.pointerEvents).toBe('auto')
      await render(list(false))
      expect(popup('listbox')).toBeNull()
      expect(shields()).toHaveLength(0)
    }
  })

  it('takes over from the inherited styles on <body>, which stay as they are', () => {
    const css = readFileSync('src/renderer/index.css', 'utf8')
    expect(css).toMatch(/body \{\s*pointer-events: auto !important;\s*--removed-body-scroll-bar-size: 0px !important;/)
  })
})
