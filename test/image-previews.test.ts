import { describe, expect, it, vi } from 'vitest'
import { rememberPreviews } from '../src/main/image-previews'

describe('remembered picture previews', () => {
  it('makes the preview of the same picture once, and of a changed one again', () => {
    const make = vi.fn((bytes: Buffer) => `preview of ${bytes.toString()}`)
    const preview = rememberPreviews(make)
    expect(preview(Buffer.from('one'))).toBe('preview of one')
    expect(preview(Buffer.from('one'))).toBe('preview of one')
    expect(make).toHaveBeenCalledTimes(1)
    expect(preview(Buffer.from('two'))).toBe('preview of two')
    expect(make).toHaveBeenCalledTimes(2)
  })

  it('remembers that a picture has no preview', () => {
    const make = vi.fn(() => undefined)
    const preview = rememberPreviews(make)
    expect(preview(Buffer.from('huge'))).toBeUndefined()
    expect(preview(Buffer.from('huge'))).toBeUndefined()
    expect(make).toHaveBeenCalledTimes(1)
  })

  it('tries again after a failure', () => {
    const make = vi.fn(() => 'fine').mockImplementationOnce(() => { throw new Error('decoder') })
    const preview = rememberPreviews(make)
    expect(() => preview(Buffer.from('one'))).toThrow('decoder')
    expect(preview(Buffer.from('one'))).toBe('fine')
  })

  it.each([
    ['their size', { chars: 10, pictures: 100 }],
    ['their number', { chars: 100, pictures: 2 }],
  ])('forgets the one not used for longest once %s passes the limit', (_what, limits) => {
    const make = vi.fn((bytes: Buffer) => bytes.toString().repeat(5))
    const preview = rememberPreviews(make, limits)
    for (const name of ['a', 'b', 'a', 'c']) preview(Buffer.from(name))
    expect(make).toHaveBeenCalledTimes(3)
    preview(Buffer.from('a'))
    expect(make).toHaveBeenCalledTimes(3)
    preview(Buffer.from('b'))
    expect(make).toHaveBeenCalledTimes(4)
  })
})
