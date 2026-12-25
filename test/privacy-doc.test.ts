import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { WINDOW_SETTINGS } from '../src/shared/window-settings'

const root = join(__dirname, '..')
const privacy = readFileSync(join(root, 'PRIVACY.md'), 'utf8')
const sources = (folder: string): string => readdirSync(join(root, folder), { recursive: true, encoding: 'utf8' })
  .filter((name) => /\.tsx?$/.test(name))
  .map((name) => readFileSync(join(root, folder, name), 'utf8'))
  .join('\n')

it('names every local storage key the window uses in PRIVACY.md, and none it no longer uses', () => {
  const used = new Set([...sources('src/renderer').matchAll(/'(mde\.[A-Za-z.-]+)'/g)].map((match) => match[1]!))
  const named = new Set([...privacy.matchAll(/`(mde\.[A-Za-z.-]+)`/g)].map((match) => match[1]!))
  expect(used.size).toBeGreaterThan(30)
  expect([...used].filter((key) => !named.has(key))).toEqual([])
  // The database's files have names of the same shape.
  expect([...named].filter((key) => !used.has(key) && !key.startsWith('mde.db'))).toEqual([])
})

it('uses only settings of the window that are on the list main accepts', () => {
  const used = new Set([...sources('src/renderer').matchAll(/'(mde\.[A-Za-z.-]+)'/g)].map((match) => match[1]!))
  expect([...used].sort()).toEqual([...WINDOW_SETTINGS].sort())
})

it('names every file main keeps in the user-data folder in PRIVACY.md', () => {
  const files = new Set([...sources('src/main').matchAll(/(?:_FILE|_FILE_NAME|FILE_NAME) = '([\w.-]+)'|getPath\('userData'\), '([\w.-]+)'\)/g)].map((match) => (match[1] ?? match[2])!))
  expect([...files]).toEqual(expect.arrayContaining(['mde.db', 'mcp-token']))
  expect([...files].filter((file) => !privacy.includes(file))).toEqual([])
})
