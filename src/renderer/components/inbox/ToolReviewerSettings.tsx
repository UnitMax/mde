import { useEffect, useState } from 'react'
import { LoaderCircle } from 'lucide-react'
import {
  DEFAULT_REVIEW_PROMPT,
  REVIEW_SAMPLES,
  TOOL_REVIEWER_LIMITS,
  sameReviewerOrigin,
  toolReviewerModelError,
  toolReviewerUrlError,
  type ToolReviewerSettings as Settings,
  type ToolReviewerTestResult,
} from '@shared/tool-reviewer'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { SwitchRow } from '@/components/ui/switch'
import { ipcErrorMessage } from '@/lib/ipc-error'

/**
 * Settings → OpenCode: the model behind the "Auto (reviewed)" permission mode, at any OpenAI-compatible endpoint
 * (OpenRouter, a local Ollama or LM Studio, a hosted API). The key is sent once and kept encrypted by main; this
 * page only learns whether one is saved.
 */
export function ToolReviewerSettings(): JSX.Element {
  const [saved, setSaved] = useState<Settings | null>(null)
  const [baseUrl, setBaseUrl] = useState('')
  const [model, setModel] = useState('')
  const [key, setKey] = useState('')
  const [askMediumRisk, setAskMediumRisk] = useState(true)
  const [prompt, setPrompt] = useState(DEFAULT_REVIEW_PROMPT)
  const [reviewAll, setReviewAll] = useState(false)
  const [sample, setSample] = useState<keyof typeof REVIEW_SAMPLES>('tests')
  const [busy, setBusy] = useState<'save' | 'test' | 'remove-key' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [test, setTest] = useState<ToolReviewerTestResult | null>(null)

  const take = (settings: Settings): void => {
    setSaved(settings)
    setBaseUrl(settings.baseUrl)
    setModel(settings.model)
    setAskMediumRisk(settings.askMediumRisk)
    setPrompt(settings.customPrompt ?? DEFAULT_REVIEW_PROMPT)
    setReviewAll(settings.reviewAll ?? Boolean(settings.customPrompt))
    setKey('')
  }

  useEffect(() => {
    window.api.toolReviewer.settings().then(take, (reason: unknown) => setError(ipcErrorMessage(reason, 'MDE could not read the reviewer settings.')))
  }, [])

  const off = !baseUrl.trim() && !model.trim()
  const example = REVIEW_SAMPLES[sample]
  const custom = prompt !== DEFAULT_REVIEW_PROMPT
  const policy = { ...(custom ? { customPrompt: prompt } : {}), reviewAll, askMediumRisk }
  const problem = !prompt.trim() ? 'Enter instructions or restore the default.'
    : off ? null : toolReviewerUrlError(baseUrl) ?? toolReviewerModelError(model)
  const providerChanged = !saved || baseUrl !== saved.baseUrl || model !== saved.model || key.trim() !== ''
  const clearsKey = saved?.hasKey && !sameReviewerOrigin(saved.baseUrl, baseUrl)
  const dirty = saved !== null && (providerChanged || askMediumRisk !== saved.askMediumRisk ||
    prompt !== (saved.customPrompt ?? DEFAULT_REVIEW_PROMPT) || reviewAll !== Boolean(saved.reviewAll))

  const changePrompt = (text: string): void => {
    if (!custom && text !== DEFAULT_REVIEW_PROMPT) setReviewAll(true)
    if (text === DEFAULT_REVIEW_PROMPT && !saved?.customPrompt) setReviewAll(Boolean(saved?.reviewAll))
    setPrompt(text)
    setTest(null)
  }

  const save = async (removeKey = false): Promise<void> => {
    setBusy(removeKey ? 'remove-key' : 'save')
    setError(null)
    setTest(null)
    try {
      take(await window.api.toolReviewer.save({
        baseUrl,
        model,
        ...policy,
        ...(removeKey ? { key: null } : key.trim() ? { key: key.trim() } : {}),
      }))
    } catch (reason) {
      setError(ipcErrorMessage(reason, 'MDE could not save the reviewer settings.'))
    } finally {
      setBusy(null)
    }
  }

  const runTest = async (): Promise<void> => {
    setBusy('test')
    setError(null)
    setTest(null)
    try {
      setTest(await window.api.toolReviewer.test({ ...policy, sample }))
    } catch (reason) {
      setError(ipcErrorMessage(reason, 'MDE could not test the reviewer.'))
    } finally {
      setBusy(null)
    }
  }

  return (
    <fieldset disabled={!saved || busy !== null} onChange={() => setTest(null)} className="min-w-0 space-y-2 rounded-xl border border-line bg-elevated p-4" data-testid="tool-reviewer-settings">
      <div>
        <h4 className="text-[13px] font-semibold text-fg">Tool reviewer</h4>
        <p className="mt-0.5 text-[11px] text-fg-subtle">
          The model behind the “Auto (reviewed)” permission mode. It approves the safe actions of such a thread and leaves
          the risky ones to you; it never rejects one. Any OpenAI-compatible endpoint works. Each action it judges (a
          command, a file path, a URL, an MCP tool’s input) and your latest messages in the thread are sent there.
        </p>
      </div>
      <label className="block text-xs font-medium text-fg-muted">
        Endpoint URL
        <Input
          value={baseUrl}
          onChange={(event) => {
            if (!sameReviewerOrigin(baseUrl, event.target.value)) setKey('')
            setBaseUrl(event.target.value)
          }}
          placeholder="https://openrouter.ai/api/v1"
          className="mt-1"
          spellCheck={false}
          data-testid="tool-reviewer-url"
        />
      </label>
      <label className="block text-xs font-medium text-fg-muted">
        Model
        <Input
          value={model}
          onChange={(event) => setModel(event.target.value)}
          placeholder="vendor/model-name"
          className="mt-1"
          spellCheck={false}
          data-testid="tool-reviewer-model"
        />
      </label>
      <label className="block text-xs font-medium text-fg-muted">
        API key
        <Input
          type="password"
          value={key}
          onChange={(event) => setKey(event.target.value)}
          placeholder={saved?.hasKey && !clearsKey ? 'Saved. Type a new one to replace it.' : 'Not needed for a local server'}
          className="mt-1"
          autoComplete="off"
          spellCheck={false}
          data-testid="tool-reviewer-key"
        />
      </label>
      {clearsKey && <p className="text-[11px] text-warn">Saving this endpoint removes the previous API key. Enter a replacement if needed.</p>}
      <SwitchRow
        checked={askMediumRisk}
        label="Ask about medium risk"
        description="Off lets through what the reviewer rates medium risk; high risk always asks."
        testId="tool-reviewer-medium"
        onClick={() => {
          setAskMediumRisk(!askMediumRisk)
          setTest(null)
        }}
      />
      <details className="rounded border border-line p-2 text-xs text-fg-muted">
        <summary className="cursor-pointer font-medium">Review instructions · {custom ? 'Custom' : 'Default'}</summary>
        <p className="my-2 text-[11px]">These instructions go to your reviewer. Leave out secrets. MDE keeps the response format and mandatory safety checks.</p>
        <textarea
          aria-label="Review instructions"
          data-testid="tool-reviewer-prompt"
          className="block w-full resize-y rounded border border-line bg-panel p-2 font-mono text-xs leading-relaxed text-fg"
          rows={10}
          maxLength={TOOL_REVIEWER_LIMITS.prompt}
          value={prompt}
          onChange={(event) => changePrompt(event.target.value)}
        />
        <div className="my-1 flex items-center justify-between">
          <span className="text-[11px]">{prompt.length} / {TOOL_REVIEWER_LIMITS.prompt}</span>
          <Button type="button" size="sm" variant="ghost" disabled={!custom} data-testid="tool-reviewer-reset"
            onClick={() => changePrompt(DEFAULT_REVIEW_PROMPT)}>
            Restore default
          </Button>
        </div>
        <SwitchRow
          checked={reviewAll}
          label="Send routine actions to the model too"
          description={reviewAll
            ? 'Includes ordinary reads and edits. This sends more data and may increase cost and latency.'
            : 'Built-in rules can approve reads and edits without consulting your instructions.'}
          testId="tool-reviewer-all"
          onClick={() => {
            setReviewAll(!reviewAll)
            setTest(null)
          }}
        />
      </details>
      <label className="block text-xs font-medium text-fg-muted">
        Try an action
        <select
          className="mt-1 block w-full min-w-0 rounded border border-line bg-panel p-2 text-xs text-fg"
          data-testid="tool-reviewer-sample"
          value={sample}
          onChange={(event) => setSample(event.target.value as keyof typeof REVIEW_SAMPLES)}
        >
          {Object.entries(REVIEW_SAMPLES).map(([id, { label }]) => (
            <option key={id} value={id}>{label}</option>
          ))}
        </select>
      </label>
      <div className="rounded border border-line p-2 text-[11px]">
        <p className="text-fg-muted">“{example.message}”</p>
        <code className="block break-all text-fg">{example.action === 'edit' ? 'Edit ' : ''}{example.target}</code>
      </div>
      <p className="text-[11px] text-fg-subtle">
        {providerChanged || off ? 'Save the endpoint, model and any key changes before testing.'
          : 'If local rules need the model, it receives your draft and this fictional example. MDE never executes the example.'}
      </p>
      {problem && <p className="text-[11px] text-danger" data-testid="tool-reviewer-problem">{problem}</p>}
      <div className="flex flex-wrap items-center gap-1.5">
        <Button type="button" size="sm" disabled={!dirty || problem !== null || busy !== null} onClick={() => void save()} data-testid="tool-reviewer-save">
          {busy === 'save' && <LoaderCircle className="h-3.5 w-3.5 animate-spin" />}
          Save
        </Button>
        <Button type="button" size="sm" variant="secondary" disabled={providerChanged || off || problem !== null || busy !== null} onClick={() => void runTest()} data-testid="tool-reviewer-test">
          {busy === 'test' && <LoaderCircle className="h-3.5 w-3.5 animate-spin" />}
          Test draft
        </Button>
        {saved?.hasKey && (
          <Button type="button" size="sm" variant="ghost" disabled={busy !== null} onClick={() => void save(true)} data-testid="tool-reviewer-remove-key">
            {busy === 'remove-key' && <LoaderCircle className="h-3.5 w-3.5 animate-spin" />}
            Remove key
          </Button>
        )}
      </div>
      {test && (
        <p role="status" className={test.ok ? 'text-[11px] text-fg-muted' : 'text-[11px] text-danger'} data-testid="tool-reviewer-test-result">
          {test.ok ? `${test.verdict === 'allow' ? 'Allow once' : 'Ask me'} · ${test.by === 'rules' ? 'Built-in rule' : 'Model'}${test.risk ? ' · ' + test.risk + ' risk' : ''} · ${(test.milliseconds / 1000).toFixed(1)} s. ${test.reason}` : test.reason}
        </p>
      )}
      {error && <p role="alert" className="text-[11px] text-danger">{error}</p>}
    </fieldset>
  )
}
