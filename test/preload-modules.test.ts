import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { expect, it } from 'vitest'

const src = join(__dirname, '..', 'src')

/** The project's own files whose code a file brings along, itself left out; what it takes only types from is not there. */
function modules(file: string, seen = new Set<string>()): Set<string> {
  const text = readFileSync(file, 'utf8')
  for (const [, names, from] of text.matchAll(/^(?:import|export) (?!type\b)([^;]*?) from '([^']+)'/gms)) {
    if (names!.startsWith('{') && names!.replace(/[{}\s]/g, ' ').split(',').every((name) => !name.trim() || name.trim().startsWith('type '))) continue
    const target = from!.startsWith('@shared/') ? join(src, 'shared', from!.slice('@shared/'.length)) : from!.startsWith('.') ? join(dirname(file), from!) : null
    if (!target || seen.has(`${target}.ts`)) continue
    seen.add(`${target}.ts`)
    modules(`${target}.ts`, seen)
  }
  return seen
}

it('shares no code between the two preloads, since the build would put it into a file that a sandboxed one cannot load', () => {
  const main = modules(join(src, 'preload', 'index.ts'))
  const toasts = modules(join(src, 'preload', 'toasts.ts'))
  expect(main).toContain(join(src, 'shared', 'window-settings.ts'))
  expect(toasts).toContain(join(src, 'shared', 'desktop-toasts.ts'))
  expect([...main].filter((file) => toasts.has(file))).toEqual([])
})
