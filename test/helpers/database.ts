import { openDatabase, type Database } from '../../src/main/store/database'

/** A database in memory, with a bare row for each thread that something is to be kept for. */
export function memoryDatabase(threads: readonly string[] = []): Database {
  const db = openDatabase(':memory:')
  for (const id of threads) db.run('INSERT INTO thread VALUES (?, ?)', id, '{}')
  return db
}

/** Makes every change to the database fail from now on, as a full disk does, until the returned function is called. */
export function refuseWrites(db: Database): () => void {
  db.exec('PRAGMA query_only = ON')
  return () => db.exec('PRAGMA query_only = OFF')
}

type List = 'sandbox' | 'automation' | 'todo_project' | 'todo_task'

/** What a list's table holds, in its order. */
export function listed<Item = Record<string, any>>(db: Database, table: List): Item[] {
  return db.all<{ data: string }>(`SELECT data FROM ${table} ORDER BY position`).map((row) => JSON.parse(row.data) as Item)
}

/** Replaces what a list's table holds, whatever it is. */
export function fillList(db: Database, table: List, items: readonly unknown[]): void {
  db.run(`DELETE FROM ${table}`)
  items.forEach((item, position) => db.run(`INSERT INTO ${table} VALUES (?, ?, ?)`, (item as { id?: string }).id ?? `row-${position}`, position, JSON.stringify(item)))
}
