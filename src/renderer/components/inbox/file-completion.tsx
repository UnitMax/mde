import { File as FileIcon, Folder } from 'lucide-react'
import type { ChatFileEntry } from '@shared/types'
import type { CompletionItem } from '@/components/inbox/CompletionPicker'
import { describeFile } from '@/lib/file-mentions'

/** A file or folder as a row of the `@` list; `query` is the word it was found for. */
export function fileCompletion(entry: ChatFileEntry, query: string): CompletionItem {
  const { name, folder } = describeFile(entry.path)
  return {
    key: entry.path,
    label: name,
    hint: entry.directory && entry.path === query ? 'this folder' : undefined,
    description: folder || undefined,
    icon: entry.directory ? <Folder aria-hidden className="h-3.5 w-3.5" /> : <FileIcon aria-hidden className="h-3.5 w-3.5" />,
    testId: `file-option-${entry.path}`,
  }
}
