// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { SandboxDecision, SandboxQuestion } from '@shared/sandbox'
import { QuestionCard } from '../src/renderer/components/inbox/SandboxChip'

let container: HTMLDivElement
let root: Root
const question: SandboxQuestion = { sandboxId: 'sbx0123456789ab', id: 'c0123456789abcdef', host: 'api.model.example', port: 443, expiresAt: Date.now() + 60_000 }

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

const buttons = () => Array.from(container.querySelectorAll('button'), (item) => item.dataset.testid)

it('warns about a direct model-host connection and offers only Deny or turning the switch on', async () => {
  const onDecide = vi.fn(async (_decision: SandboxDecision) => undefined)
  await act(async () => root.render(createElement(QuestionCard, { question: { ...question, model: true }, onDecide })))
  expect(container.querySelector('[data-testid="sandbox-model-question"]')).toBeTruthy()
  expect(container.textContent).toContain('cannot tell whether you or the agent started it')
  expect(buttons()).toEqual(['sandbox-model-deny', 'sandbox-model-allow'])
  await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="sandbox-model-allow"]')!.click())
  expect(onDecide).toHaveBeenCalledExactlyOnceWith('model')
})

it('keeps the ordinary question for other hosts', async () => {
  await act(async () => root.render(createElement(QuestionCard, { question, onDecide: async () => undefined })))
  expect(container.querySelector('[data-testid="sandbox-model-question"]')).toBeNull()
  expect(buttons()).toContain('sandbox-allow-once')
})

it('asks about a non-inference API call with the call shown, once at a time', async () => {
  const onDecide = vi.fn(async (_decision: SandboxDecision) => undefined)
  await act(async () => root.render(createElement(QuestionCard, { question: { ...question, api: { provider: 'models', method: 'POST', path: '/keys' } }, onDecide })))
  expect(container.querySelector('[data-testid="sandbox-api-question"]')?.textContent).toContain('POST /keys')
  expect(container.textContent).toContain('something other than a model request')
  expect(buttons()).toEqual(['sandbox-api-allow-once', 'sandbox-api-deny'])
  await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="sandbox-api-allow-once"]')!.click())
  expect(onDecide).toHaveBeenCalledExactlyOnceWith('once')
})

it('still asks about API key use when the broker cannot describe the call', async () => {
  const onDecide = vi.fn(async (_decision: SandboxDecision) => undefined)
  await act(async () => root.render(createElement(QuestionCard, { question: { ...question, api: {} }, onDecide })))
  expect(container.textContent).toContain('Unrecognized API request')
  expect(container.textContent).toContain(question.host)
  expect(container.textContent).toContain('use your API key')
  expect(buttons()).toEqual(['sandbox-api-allow-once', 'sandbox-api-deny'])
  expect(onDecide).not.toHaveBeenCalled()
  await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="sandbox-api-deny"]')!.click())
  expect(onDecide).toHaveBeenCalledExactlyOnceWith('deny')
})

it('keeps the data reminder for unlisted hosts and highlights upload services on all approval cards', async () => {
  const onDecide = vi.fn(async () => undefined)
  await act(async () => root.render(createElement(QuestionCard, { question, onDecide })))
  expect(container.textContent).toContain('send code and other data')
  expect(container.textContent).not.toContain('receive uploads')
  for (const extra of [{}, { model: true }, { api: {} }]) {
    await act(async () => root.render(createElement(QuestionCard, { question: { ...question, host: 'github.com', ...extra }, onDecide })))
    expect(container.textContent).toContain('send code and other data')
    expect(container.textContent).toContain('receive uploads through github.com')
  }
  expect(onDecide).not.toHaveBeenCalled()
})
