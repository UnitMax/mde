import { describe, expect, it } from 'vitest'
import type { Session } from '../src/shared/types'
import {
  searchSessions,
  type SessionSearchItem
} from '../src/renderer/lib/session-switcher'

function session(overrides: Partial<Session> = {}): Session {
  return {
    id: 'session-1',
    name: 'Frontend',
    kind: 'native',
    createdAt: '2026-01-01T00:00:00.000Z',
    ...overrides
  }
}

function item(value: Session, order: number): SessionSearchItem {
  return { session: value, order }
}

describe('session search', () => {
  it('matches session names as case-insensitive subsequences', () => {
    const results = searchSessions([item(session(), 0)], 'fed')

    expect(results.map((result) => result.item.session.id)).toEqual(['session-1'])
    expect(results[0]?.matches.name).toEqual([0, 5, 7])
  })

  it('matches runtime and distro fields', () => {
    const results = searchSessions(
      [item(session({ id: 'wsl-session', name: 'Agent', kind: 'wsl', distro: 'Ubuntu-24.04' }), 0)],
      'ubuntu'
    )
    expect(searchSessions([item(session(), 0)], 'native')[0]?.item.session.id).toBe('session-1')
    expect(results[0]?.item.session.id).toBe('wsl-session')
  })

  it('ranks stronger fuzzy matches first and preserves input order for ties', () => {
    const results = searchSessions(
      [
        item(session({ id: 'later', name: 'Frontend library' }), 1),
        item(session({ id: 'first', name: 'Front' }), 0)
      ],
      'fr'
    )

    expect(results.map((result) => result.item.session.id)).toEqual(['first', 'later'])
    expect(searchSessions([item(session({ id: 'a', name: 'Same' }), 0), item(session({ id: 'b', name: 'Same' }), 1)], 'same').map((result) => result.item.session.id)).toEqual(['a', 'b'])
  })

  it('returns all sessions for an empty query and none for an unmatched query', () => {
    const items = [item(session({ id: 'a' }), 0), item(session({ id: 'b' }), 1)]

    expect(searchSessions(items, '').map((result) => result.item.session.id)).toEqual(['a', 'b'])
    expect(searchSessions(items, 'does-not-exist')).toEqual([])
  })
})
