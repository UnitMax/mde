import { act } from 'react'

/** The Inbox tab's search field, which is always there. */
export async function openInboxSearch(container: ParentNode): Promise<HTMLInputElement> {
  return container.querySelector<HTMLInputElement>('input[aria-label="Search inbox"]')!
}

/** Opens the menu at the end of the Inbox toolbar (projects, sandboxes, automations, usage, settings). */
export async function openInboxMoreMenu(container: ParentNode): Promise<void> {
  await act(async () => void container.querySelector<HTMLElement>('[data-testid="inbox-more"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
}

/** Opens the Inbox tab's filter menu from the keyboard, which Radix does in happy-dom without a pointer. */
export async function openInboxFilterMenu(container: ParentNode): Promise<void> {
  await act(async () => void container.querySelector<HTMLElement>('[aria-label="Filter threads"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
}

/** Picks All, Unread or Parked from the filter menu. */
export async function showInboxThreads(container: ParentNode, label: 'All' | 'Unread' | 'Parked'): Promise<void> {
  await openInboxFilterMenu(container)
  const item = Array.from(document.body.querySelectorAll<HTMLElement>('[role="menuitemradio"]')).find((entry) => entry.textContent === label)
  if (!item) throw new Error(`No filter ${label}`)
  await act(async () => item.click())
}
