import { describe, expect, it } from 'vitest'
import { findOffsets, foldCase, markTerms, matchTerms, narrowsSearch, searchTerms } from '../src/shared/text-search'

const quality = (text: string, query: string): number | null => matchTerms(foldCase(text), searchTerms(query)!)?.quality ?? null
const marked = (text: string, query: string): string =>
  markTerms(text, searchTerms(query)).map((piece) => (piece.marked ? `[${piece.text}]` : piece.text)).join('')

describe('foldCase', () => {
  it('keeps every letter in its place, also one that grows when lowercased', () => {
    expect(foldCase('Über İX')).toBe('über İx')
    expect(findOffsets('İX x', 'x')).toEqual([1, 3])
  })
})

describe('searchTerms', () => {
  it('has each word once, the longest first, and nothing for blanks', () => {
    expect(searchTerms('  The  gate the DNS ')).toEqual({ phrase: 'the gate the dns', words: ['gate', 'the', 'dns'] })
    expect(searchTerms('  ')).toBeNull()
  })

  it('knows when a query only narrows the one before', () => {
    const narrows = (a: string, b: string): boolean => narrowsSearch(searchTerms(a)!, searchTerms(b)!)
    expect(narrows('ga', 'gate')).toBe(true)
    expect(narrows('gate', 'gate d')).toBe(true)
    expect(narrows('gate', 'gat')).toBe(false)
    expect(narrows('gate dns', 'dns')).toBe(false)
  })
})

describe('matchTerms', () => {
  it('puts the phrase over its words apart, and whole words over parts', () => {
    const order = ['open port now', 'open ports now', 'reopen ports', 'port is open', 'ports open', 'reopen the report']
      .map((text) => quality(text, 'open port')!)
    expect(order).toEqual([5, 4, 3, 2, 1, 0])
    expect(quality('open', 'open port')).toBeNull()
  })

  it('finds the best place, not the first', () => {
    expect(matchTerms('reports and ports, one port', searchTerms('port')!)).toMatchObject({ quality: 5, at: 23, length: 4 })
  })

  it('knows letters outside ASCII from the end of a word', () => {
    expect(quality('größe', 'gr')).toBe(4)
    expect(quality('größe', 'öße')).toBe(3)
  })
})

describe('markTerms', () => {
  it('marks every word, joining what touches, and keeps the text as it is', () => {
    expect(marked('Gate DNS gates', 'dns gate')).toBe('[Gate] [DNS] [gate]s')
    expect(marked('sandbox', 'sand box')).toBe('[sandbox]')
    expect(marked('banana', 'ana nan')).toBe('b[anan]a')
    expect(marked('a.b (c)', '.b (')).toBe('a[.b] [(]c)')
    expect(markTerms('text', null)).toEqual([{ text: 'text', marked: false }])
  })
})
