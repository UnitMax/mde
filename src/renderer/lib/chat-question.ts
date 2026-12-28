import type { ChatFormField } from '@shared/types'

/** A choice of the open question: an option, or Yes and No for a yes/no question. */
export interface Choice {
  key: string
  label: string
  description?: string
  value: string | boolean
  /** The agent marked it "(Recommended)"; shown as a tag instead. */
  recommended?: boolean
}

const RECOMMENDED = /\s*\(recommended\)\s*$/i

export function choicesOf(field: ChatFormField): Choice[] {
  if (field.type === 'boolean') return [{ key: 'yes', label: 'Yes', value: true }, { key: 'no', label: 'No', value: false }]
  if (field.type !== 'string' && field.type !== 'multiselect') return []
  return field.options.map((option) => {
    const recommended = RECOMMENDED.test(option.label) && option.label.replace(RECOMMENDED, '') !== ''
    return {
      key: option.value,
      label: recommended ? option.label.replace(RECOMMENDED, '') : option.label,
      value: option.value,
      ...(option.description ? { description: option.description } : {}),
      ...(recommended ? { recommended } : {}),
    }
  })
}

/** The words a question is asked in, and the short name it goes by in its line. */
export function wording(field: ChatFormField, index: number): { question: string; name: string | null } {
  if (field.description) return { question: field.description, name: field.title ?? null }
  return { question: field.title ?? `Question ${index + 1}`, name: null }
}
