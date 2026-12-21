import type { Session } from '@shared/types'
import { matchSubsequence, queryTokens } from '@/lib/fuzzy-search'

export interface SessionSearchItem {
  session: Session
  order: number
}

export interface SessionSearchMatch {
  item: SessionSearchItem
  score: number
  matches: Partial<Record<SessionSearchField, number[]>>
}

export type SessionSearchField = 'name' | 'runtime' | 'distro'

interface SearchField {
  key: SessionSearchField
  value: string
  weight: number
}

function fieldsFor(item: SessionSearchItem): SearchField[] {
  const { session } = item
  return [
    { key: 'name', value: session.name, weight: 100 },
    { key: 'runtime', value: session.kind === 'wsl' ? 'WSL' : 'Native', weight: 35 },
    { key: 'distro', value: session.distro ?? '', weight: 40 }
  ]
}

export function searchSessions(items: readonly SessionSearchItem[], query: string): SessionSearchMatch[] {
  const tokens = queryTokens(query)
  if (tokens.length === 0) {
    return items.map((item) => ({ item, score: 0, matches: {} }))
  }

  return items
    .flatMap((item) => {
      const fields = fieldsFor(item)
      const matches: Partial<Record<SessionSearchField, number[]>> = {}
      let score = 0

      for (const token of tokens) {
        const candidates = fields.flatMap((field) => {
          const match = matchSubsequence(token, field.value)
          return match ? [{ field, match }] : []
        })
        const best = candidates.sort(
          (left, right) => right.match.score + right.field.weight - (left.match.score + left.field.weight)
        )[0]
        if (!best) return []

        score += best.match.score + best.field.weight
        const existing = matches[best.field.key] ?? []
        matches[best.field.key] = [...existing, ...best.match.positions]
      }

      return [{ item, score, matches }]
    })
    .sort((left, right) => right.score - left.score || left.item.order - right.item.order)
}
