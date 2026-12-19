// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChatForm, ChatFormValue } from '@shared/types'
import { QuestionCard } from '../src/renderer/components/inbox/ChatQuestionCard'

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

const form: ChatForm = {
  id: 'frm_1', title: 'Questions', unsupported: false,
  fields: [
    { key: 'q0', type: 'string', title: 'Format', description: 'Which format?', required: false, custom: true, options: [
      { value: 'Markdown', label: 'Markdown (Recommended)', description: 'Readable' },
      { value: 'JSON', label: 'JSON' },
    ] },
    { key: 'q1', type: 'multiselect', title: 'Include', description: 'What else?', required: false, custom: true, options: [
      { value: 'Tools', label: 'Tools' },
      { value: 'Reasoning', label: 'Reasoning' },
    ] },
    { key: 'q2', type: 'string', title: 'Location', description: 'Where?', required: false, custom: true, options: [
      { value: 'Ask', label: 'Ask' },
      { value: 'Downloads', label: 'Downloads' },
    ] },
  ],
}

const question = (index: number): HTMLElement => container.querySelector<HTMLElement>(`[data-question="${index}"]`)!
const state = (index: number): string | null => question(index).getAttribute('data-state')
const click = async (element: Element): Promise<void> => act(async () => (element as HTMLElement).click())
const press = async (target: Element, key: string): Promise<void> =>
  act(async () => { target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })) })
const type = async (input: HTMLInputElement, value: string): Promise<void> => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
})
const send = (): HTMLButtonElement => container.querySelector<HTMLButtonElement>('button[type="submit"]')!

describe('question card', () => {
  const render = async (shown: ChatForm = form) => {
    const onReply = vi.fn(async (_answer: Record<string, ChatFormValue>) => undefined)
    await act(async () => root.render(createElement(QuestionCard, { form: shown, onReply })))
    return onReply
  }

  it('stacks the questions, opens the first, and moves on when one choice is picked', async () => {
    await render()
    expect([state(0), state(1), state(2)]).toEqual(['open', 'waiting', 'waiting'])
    expect(container.textContent).toContain('3 questions')
    expect(container.textContent).toContain('0 of 3 answered')
    // "(Recommended)" becomes a tag beside the label.
    const markdown = container.querySelector('[data-testid="chat-option-Markdown"]')!
    expect(markdown.textContent).toContain('Recommended')
    expect(markdown.textContent).not.toContain('(Recommended)')
    await click(markdown)
    expect([state(0), state(1)]).toEqual(['answered', 'open'])
    expect(question(0).textContent).toContain('Markdown')
    expect(question(0).textContent).toContain('Change')
    expect(container.textContent).toContain('1 of 3 answered')
  })

  it('keeps a multi-select question open until Next, and adds what was typed', async () => {
    const onReply = await render()
    await click(container.querySelector('[data-testid="chat-option-JSON"]')!)
    await click(container.querySelector('[data-testid="chat-option-Tools"]')!)
    expect(state(1)).toBe('open')
    await type(question(1).querySelector('input')!, 'Diffs')
    await click(container.querySelector('[data-testid="chat-question-next"]')!)
    expect([state(1), state(2)]).toEqual(['answered', 'open'])
    expect(question(1).textContent).toContain('Tools, “Diffs”')
    await click(container.querySelector('[data-testid="chat-option-Ask"]')!)
    expect(state(2)).toBe('answered')
    await click(send())
    expect(onReply).toHaveBeenCalledWith({ q0: 'JSON', q1: ['Tools', 'Diffs'], q2: 'Ask' })
  })

  it('reopens an answered question with Change, and a typed answer that reads like an option stays typed', async () => {
    const onReply = await render()
    await click(container.querySelector('[data-testid="chat-option-Markdown"]')!)
    await click(question(0).querySelector('button')!)
    expect(state(0)).toBe('open')
    await type(question(0).querySelector('input')!, 'JSON')
    expect(question(0).querySelector('[data-testid="chat-option-JSON"]')!.getAttribute('aria-checked')).toBe('false')
    expect(question(0).querySelector('[data-testid="chat-option-Markdown"]')!.getAttribute('aria-checked')).toBe('false')
    await press(question(0).querySelector('input')!, 'Enter')
    expect(state(0)).toBe('answered')
    expect(question(0).textContent).toContain('“JSON”')
    expect(state(1)).toBe('open')
    await click(send())
    // Questions with options must be answered: the card says which and opens it.
    expect(onReply).not.toHaveBeenCalled()
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('Answer “Location”.')
    expect(state(2)).toBe('open')
  })

  it('answers with number keys and Enter, and sends once every question is answered', async () => {
    const onReply = await render()
    const first = container.querySelector('[data-testid="chat-option-Markdown"]')!
    await press(first, '2')
    expect(state(0)).toBe('answered')
    const tools = container.querySelector('[data-testid="chat-option-Tools"]')!
    await press(tools, '1')
    await press(tools, '2')
    expect(question(1).querySelectorAll('[aria-checked="true"]')).toHaveLength(2)
    await press(tools, 'Enter')
    expect(state(2)).toBe('open')
    // The key after the options goes to the line for a typed answer.
    await press(container.querySelector('[data-testid="chat-option-Ask"]')!, '3')
    expect(document.activeElement).toBe(question(2).querySelector('input'))
    await type(question(2).querySelector('input')!, 'exports/')
    await press(question(2).querySelector('input')!, 'Enter')
    expect(onReply).toHaveBeenCalledWith({ q0: 'JSON', q1: ['Tools', 'Reasoning'], q2: 'exports/' })
  })

  it('shows a lone question open, with Send answer and who asked', async () => {
    const onReply = await render({
      id: 'frm_2', title: 'Questions', unsupported: false, subagent: { sessionId: 'ses_child', title: 'Scan' },
      fields: [{ key: 'q0', type: 'boolean', title: 'Archived?', required: false, custom: false, options: [] }],
    })
    expect(container.textContent).toContain('Subagent “Scan” asks')
    expect(container.querySelector('[data-testid="chat-question-progress"]')).toBeNull()
    await click(container.querySelector('[data-testid="chat-option-no"]')!)
    expect(state(0)).toBe('open')
    expect(send().textContent).toContain('Send answer')
    await click(send())
    expect(onReply).toHaveBeenCalledWith({ q0: false })
  })
})
