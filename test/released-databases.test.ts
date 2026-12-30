import { createHash } from 'node:crypto'
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { gunzipSync, gzipSync } from 'node:zlib'
import ts from 'typescript'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { version as current } from '../package.json'
import { openDatabase, type Database } from '../src/main/store/database'
import { fillSample, readSample } from './helpers/sample-database'

vi.mock('electron', () => ({ ipcMain: { on: () => undefined } }))

/**
 * A database from every release since 0.3.0, as that release wrote it (`<version>.db.gz`), with what its stores found in
 * it and a fingerprint of the steps it had (`<version>.json`). Neither is changed after the release, except for `data`
 * when a later version takes something away or gives it another meaning on purpose.
 *
 * For a new release, after raising the version: MDE_SAMPLE_DATABASE=1 npx vitest run test/released-databases.test.ts
 */
const SAMPLES = join(__dirname, 'fixtures', 'databases')
interface Sample { steps: string[]; data: Record<string, unknown> }

/** A fingerprint of each step as it is written in the source, whatever compiles it. */
function stepFingerprints(): string[] {
  const text = readFileSync(join(__dirname, '../src/main/store/database.ts'), 'utf8').replaceAll('\r\n', '\n')
  const source = ts.createSourceFile('database.ts', text, ts.ScriptTarget.Latest, true)
  for (const statement of source.statements) {
    if (!ts.isVariableStatement(statement)) continue
    for (const { name, initializer } of statement.declarationList.declarations) {
      if (name.getText() !== 'STEPS' || !initializer || !ts.isArrayLiteralExpression(initializer)) continue
      return initializer.elements.map((step) => createHash('sha256').update(step.getText()).digest('hex'))
    }
  }
  throw new Error('STEPS was not found in database.ts.')
}

let folder = ''
const opened: Database[] = []
const open = (name: string): Database => {
  const db = openDatabase(join(folder, name))
  opened.push(db)
  return db
}
beforeEach(() => { folder = mkdtempSync(join(tmpdir(), 'mde-released-')) })
afterEach(() => {
  for (const db of opened.splice(0)) db.close()
  rmSync(folder, { recursive: true, force: true })
})

if (process.env.MDE_SAMPLE_DATABASE) {
  it(`makes the sample of ${current}`, async () => {
    const db = open('mde.db')
    await fillSample(db)
    const sample: Sample = { steps: stepFingerprints(), data: await readSample(db) }
    db.close()
    // Never over one that is there: a release's sample stays as that release made it.
    writeFileSync(join(SAMPLES, `${current}.db.gz`), gzipSync(readFileSync(join(folder, 'mde.db')), { level: 9 }), { flag: 'wx' })
    writeFileSync(join(SAMPLES, `${current}.json`), `${JSON.stringify(sample, null, 2)}\n`, { flag: 'wx' })
  })
}

const releases = readdirSync(SAMPLES).filter((name) => name.endsWith('.json')).map((name) => name.slice(0, -'.json'.length))
const sampleOf = (release: string): Sample => JSON.parse(readFileSync(join(SAMPLES, `${release}.json`), 'utf8')) as Sample

it('has a sample of everything that is stored', async () => {
  const db = open('mde.db')
  await fillSample(db)
  const tables = db.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").map(({ name }) => name)
  const empty = tables.filter((name) => !db.get(`SELECT 1 FROM ${name}`))
  expect(empty, 'Add it to fillSample and readSample.').toEqual([])
})

describe('the databases of released versions', () => {
  it.skipIf(process.env.MDE_SAMPLE_DATABASE)('include this version\'s', () => {
    expect(releases, 'Raised the version? Make its sample: see the top of this file.').toContain(current)
  })

  it.each(releases)('of %s: its steps are as they were released', (release) => {
    const { steps } = sampleOf(release)
    expect(stepFingerprints().slice(0, steps.length), 'A released step is never changed: people\'s databases have already run it. Add a new one.').toEqual(steps)
  })

  it.each(releases)('of %s: is updated without losing anything', async (release) => {
    const { steps, data } = sampleOf(release)
    writeFileSync(join(folder, 'mde.db'), gunzipSync(readFileSync(join(SAMPLES, `${release}.db.gz`))))
    const db = open('mde.db')
    // More than was there, such as a new field, is fine; less or something else is not.
    expect(await readSample(db)).toMatchObject(data)
    expect(db.all('PRAGMA foreign_key_check')).toEqual([])
    // The same tables as someone new gets.
    const tables = (from: Database): unknown[] => from.all('SELECT type, name, sql FROM sqlite_master ORDER BY name')
    expect(tables(db)).toEqual(tables(open('new.db')))
    expect(db.get<{ user_version: number }>('PRAGMA user_version')!.user_version).toBeGreaterThanOrEqual(steps.length)
  })

  it('of 0.3.0: loses the choices of fancy mode, which is gone', () => {
    writeFileSync(join(folder, 'mde.db'), gunzipSync(readFileSync(join(SAMPLES, '0.3.0.db.gz'))))
    const old = new DatabaseSync(join(folder, 'mde.db'))
    old.exec(`INSERT INTO window_setting VALUES ('mde.fancy-mode', '{"enabled":true}')`)
    const kept = old.prepare("SELECT key FROM window_setting WHERE key != 'mde.fancy-mode' ORDER BY key").all()
    old.close()
    expect(open('mde.db').all('SELECT key FROM window_setting ORDER BY key')).toEqual(kept)
  })

  it.each([
    ['{"theme":"one-light","size":15}', '{"theme":"github-light","size":15}'],
    ['{"theme":"vitesse-light","size":15}', '{"theme":"vscode-light","size":15}'],
    ['{"theme":"nord","size":15}', '{"theme":"nord","size":15}'],
    ['not json', 'not json'],
  ])('of 0.3.0: %s has its theme replaced when that is gone, and nothing else', (before, after) => {
    writeFileSync(join(folder, 'mde.db'), gunzipSync(readFileSync(join(SAMPLES, '0.3.0.db.gz'))))
    const old = new DatabaseSync(join(folder, 'mde.db'))
    old.prepare("UPDATE window_setting SET value = ? WHERE key = 'mde.terminal-settings'").run(before)
    old.close()
    expect(open('mde.db').get("SELECT value FROM window_setting WHERE key = 'mde.terminal-settings'")).toEqual({ value: after })
  })
})
