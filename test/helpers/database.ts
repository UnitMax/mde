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
