import { describe, expect, it } from 'vitest'
import { followsAfterScroll } from '../src/renderer/lib/chat-follow'

// 1000 px of conversation in a 400 px pane: the end is at 600.
const end = { top: 600, height: 1000 }
const view = (scrollTop: number, scrollHeight = 1000, clientHeight = 400) => ({ scrollTop, scrollHeight, clientHeight })

describe('followsAfterScroll', () => {
  it('stops at a small step up, also while the conversation grows', () => {
    expect(followsAfterScroll(view(596), { following: true, top: 600, end })).toBe(false)
    expect(followsAfterScroll(view(596, 1022), { following: true, top: 600, end })).toBe(false)
  })

  it('does not start again on the way up, or from more being written below', () => {
    expect(followsAfterScroll(view(592), { following: false, top: 596, end })).toBe(false)
    expect(followsAfterScroll(view(592, 1010), { following: false, top: 592, end })).toBe(false)
  })

  it('starts again on coming down to the end', () => {
    expect(followsAfterScroll(view(540), { following: false, top: 500, end })).toBe(false)
    expect(followsAfterScroll(view(580), { following: false, top: 540, end })).toBe(true)
    expect(followsAfterScroll(view(600), { following: false, top: 600, end })).toBe(true)
  })

  it('goes on when the conversation or its room changed before the event for the last move came', () => {
    expect(followsAfterScroll(view(600, 1300), { following: true, top: 580, end })).toBe(true)
    expect(followsAfterScroll(view(600, 1000, 360), { following: true, top: 580, end })).toBe(true)
    expect(followsAfterScroll(view(500, 900), { following: true, top: 600, end })).toBe(true)
  })

  it('stops on scrolling down in a step that was opened at the end', () => {
    const opened = { top: 600, height: 1500 }
    expect(followsAfterScroll(view(700, 1500), { following: true, top: 600, end: opened })).toBe(false)
  })
})
