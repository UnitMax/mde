import { beforeEach, expect, it } from 'vitest'
import { conversationMinWidth, panelFits, panelSqueezedOut, useInboxRoom } from '../src/renderer/store/inbox-room'
import { INBOX_CONVERSATION_MIN_WIDTH, INBOX_SIDEBAR_MIN_WIDTH, INBOX_THREAD_LIST_MIN_WIDTH } from '../src/renderer/lib/inbox-settings'

const fits = INBOX_THREAD_LIST_MIN_WIDTH + INBOX_CONVERSATION_MIN_WIDTH + INBOX_SIDEBAR_MIN_WIDTH
const room = () => useInboxRoom.getState()

beforeEach(() => useInboxRoom.setState({ available: Infinity, listInRow: true, forced: false }))

it('keeps the right sidebar while the conversation can keep its minimum beside both sidebars', () => {
  room().measure(fits, true)
  expect(panelSqueezedOut(room())).toBe(false)
  expect(conversationMinWidth(room(), true)).toBe(INBOX_CONVERSATION_MIN_WIDTH)
})

it('puts the panel away in a narrower window, and lets the conversation under its minimum only when nothing else gives', () => {
  room().measure(fits - 1, true)
  expect(panelSqueezedOut(room())).toBe(true)
  expect(conversationMinWidth(room(), false)).toBe(INBOX_CONVERSATION_MIN_WIDTH)
  room().measure(600, true)
  expect(conversationMinWidth(room(), false)).toBe(600 - INBOX_THREAD_LIST_MIN_WIDTH)
  room().measure(100, true)
  expect(conversationMinWidth(room(), false)).toBe(0)
})

it('counts no room for a hidden thread list', () => {
  room().measure(fits - INBOX_THREAD_LIST_MIN_WIDTH, false)
  expect(panelFits(room())).toBe(true)
})

it('opens the panel when asked even without room, until the window has room again', () => {
  room().measure(800, true)
  room().force()
  expect(panelSqueezedOut(room())).toBe(false)
  // Opened anyway, the panel takes its minimum from the conversation.
  expect(conversationMinWidth(room(), true)).toBe(800 - INBOX_THREAD_LIST_MIN_WIDTH - INBOX_SIDEBAR_MIN_WIDTH)
  room().measure(780, true)
  expect(room().forced).toBe(true)
  room().measure(fits, true)
  expect(room().forced).toBe(false)
  room().measure(800, true)
  expect(panelSqueezedOut(room())).toBe(true)
})
