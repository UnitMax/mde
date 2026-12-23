import { useEffect, useMemo, useRef } from 'react'
import { saveTodo } from '@/store/todo-panel'
import { useWorkspace } from '@/store/workspace'

const SAVE_DELAY_MS = 500

export interface TodoEdit {
  title?: string
  description?: string
}

/**
 * Saves what is typed into an open to-do a moment after the last key, and at once when it is closed or the window goes,
 * so there is nothing to press and nothing to lose.
 */
export function useTodoEdit(id: string): { change: (edit: TodoEdit) => void; flush: () => void } {
  const pending = useRef<TodoEdit | null>(null)
  const timer = useRef<number | undefined>(undefined)
  const edit = useMemo(() => {
    const flush = (): void => {
      window.clearTimeout(timer.current)
      const patch = pending.current
      pending.current = null
      if (patch) void saveTodo(() => useWorkspace.getState().updateTodoTask(id, patch))
    }
    return {
      flush,
      change: (next: TodoEdit): void => {
        pending.current = { ...pending.current, ...next }
        window.clearTimeout(timer.current)
        timer.current = window.setTimeout(flush, SAVE_DELAY_MS)
      },
    }
  }, [id])
  useEffect(() => {
    window.addEventListener('beforeunload', edit.flush)
    return () => {
      window.removeEventListener('beforeunload', edit.flush)
      edit.flush()
    }
  }, [edit])
  return edit
}
