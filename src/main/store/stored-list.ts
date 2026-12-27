import { parsed, type Database } from './database'

/**
 * A short list a store holds in memory, kept in a table of its own in the same order. Saving compares each item with
 * what the table has, so only the rows that differ are written, whichever way the list was changed.
 */
export class StoredList<Item extends { id: string }> {
  /** What the table holds. */
  private rows = new Map<string, { position: number; data: string }>()

  constructor(private readonly db: Database, private readonly table: 'automation' | 'sandbox' | 'todo_project' | 'todo_task') {}

  /** The items' values, to be checked by the store. */
  load(): unknown[] {
    const rows = this.db.all<{ id: string; position: number; data: string }>(`SELECT id, position, data FROM ${this.table} ORDER BY position`)
    this.rows = new Map(rows.map(({ id, position, data }) => [id, { position, data }]))
    return rows.map((row) => parsed(row.data))
  }

  /** Makes the table hold exactly these items, or throws and leaves it as it was. */
  save(items: readonly Item[]): void {
    const next = new Map(items.map((item, position) => [item.id, { position, data: JSON.stringify(item) }]))
    this.db.transaction(() => {
      for (const id of this.rows.keys()) if (!next.has(id)) this.db.run(`DELETE FROM ${this.table} WHERE id = ?`, id)
      for (const [id, { position, data }] of next) {
        const row = this.rows.get(id)
        if (row?.position === position && row.data === data) continue
        this.db.run(`INSERT INTO ${this.table} (id, position, data) VALUES (?, ?, ?)
          ON CONFLICT (id) DO UPDATE SET position = excluded.position, data = excluded.data`, id, position, data)
      }
    })
    // Another save in the same transaction must see these changes, but a retry after rollback must not.
    const previous = this.rows
    this.db.onRollback(() => { this.rows = previous })
    this.rows = next
  }
}
