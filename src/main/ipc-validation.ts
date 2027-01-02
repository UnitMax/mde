import { JOB_ID } from './opencode/service/client'
import { SANDBOX_LIMITS, SANDBOX_STACKS, isSandboxId, isSandboxStack, sandboxNumberValid } from '@shared/sandbox'
import { REVIEW_SAMPLES, TOOL_REVIEWER_LIMITS } from '@shared/tool-reviewer'
import { MAX_TERMINAL_COUNT } from '@shared/terminal-layouts'
import { IpcChannels } from '@shared/ipc'
import { BROWSER_URL_LIMIT } from '@shared/browser'
import { goalObjectiveProblem } from '@shared/goal'
import { isInboxFolderColor, isInboxFolderEmoji, isInboxFolderMonogram, isInboxFolderSymbol } from '@shared/inbox-folder-icons'
import { MCP_SERVER_NAME } from '@shared/mcp'
import { isThreadPermissionMode } from '@shared/permission-modes'
import { isThreadAskId } from '@shared/thread-links'
import { AUTOMATION_NAME_LIMIT, isAutomationId, isAutomationSchedule } from '@shared/automations'
import { PROMPT_CONTROL_CHARACTERS, PROMPT_TEXT_LIMIT } from '@shared/prompt-text'
import { worktreeBranchProblem } from '@shared/worktree-branch'
import { ATTENTION_COUNT_LIMIT } from '@shared/taskbar-attention'
import { DESKTOP_TOAST_ACTION_LIMIT, DESKTOP_TOAST_CODE_LIMIT, DESKTOP_TOAST_DURATION_LIMIT, DESKTOP_TOAST_LIST_LIMIT, DESKTOP_TOAST_TEXT_LIMIT, TOAST_ICONS, TOAST_TONES } from '@shared/desktop-toasts'
import { USAGE_HISTORY_SPANS } from '@shared/types'
import { isQuitOpenCode } from '@shared/quit'
import { isChord, MAX_SHORTCUT_KEYS, SHORTCUT_COMMANDS } from '@shared/shortcuts'
import { isTerminalRef, TERMINAL_READ_CHAR_LIMIT } from '@shared/terminal-references'
import { EARLIER_PLACES } from '@shared/stored-data'
import { isWindowSetting, WINDOW_SETTING_LIMIT } from '@shared/window-settings'

export type IpcChannel = (typeof IpcChannels)[keyof typeof IpcChannels]
type Validator = (value: unknown) => boolean

/** Limits are UTF-16 code units, except counts and terminal dimensions. */
export const IPC_LIMITS = {
  id: 512,
  label: 4096,
  path: 32_768,
  text: 2 * 1024 * 1024,
  droppedFiles: 256,
  terminalDimension: 4096,
} as const

const controls = /[\u0000-\u001f\u007f-\u009f]/

function string(max: number, allowEmpty = false, allowControls = false): Validator {
  return (value) => typeof value === 'string' && value.length <= max &&
    (allowEmpty || value.trim().length > 0) && (allowControls || !controls.test(value))
}

const id = string(IPC_LIMITS.id)
const label = string(IPC_LIMITS.label)
const path = string(IPC_LIMITS.path)
const optionalPath = string(IPC_LIMITS.path, true)
const text = string(IPC_LIMITS.text, true, true)
const boolean: Validator = (value) => typeof value === 'boolean'
/** Only #rgb or #rrggbb: the value reaches a native API, so no other CSS color syntax is accepted. */
const hexColor: Validator = (value) => typeof value === 'string' && /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(value)
const noPayload: Validator = (value) => value === undefined
const optional = (validate: Validator): Validator => (value) => value === undefined || validate(value)
const nullable = (validate: Validator): Validator => (value) => value === null || validate(value)
const reviewPolicy = {
  customPrompt: optional((value) => typeof value === 'string' && value.trim().length > 0 &&
    value.length <= TOOL_REVIEWER_LIMITS.prompt && !PROMPT_CONTROL_CHARACTERS.test(value)),
  reviewAll: optional(boolean),
  askMediumRisk: boolean,
}
const oneOf = (...values: readonly string[]): Validator => (value) => values.some((entry) => entry === value)

/** Reject extra keys, inherited fields, accessors, symbols and prototype-shaped objects. */
function object(fields: Record<string, Validator>): Validator {
  return (value) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false
    const prototype = Object.getPrototypeOf(value)
    if (prototype !== Object.prototype && prototype !== null) return false
    const keys = Reflect.ownKeys(value)
    if (keys.length > Object.keys(fields).length) return false
    for (const key of keys) {
      if (typeof key !== 'string' || !Object.hasOwn(fields, key)) return false
      const descriptor = Object.getOwnPropertyDescriptor(value, key)
      if (!descriptor || !('value' in descriptor)) return false
    }
    return Object.entries(fields).every(([key, validate]) => {
      const descriptor = Object.getOwnPropertyDescriptor(value, key)
      return validate(descriptor?.value)
    })
  }
}

function array(validate: Validator, max: number): Validator {
  return (value) => {
    if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype || value.length > max) return false
    // Array.every skips holes; malformed/sparse arrays must not bypass validation.
    for (let index = 0; index < value.length; index += 1) {
      const descriptor = Object.getOwnPropertyDescriptor(value, String(index))
      if (!descriptor || !('value' in descriptor) || !validate(descriptor.value)) return false
    }
    return Reflect.ownKeys(value).length === value.length + 1
  }
}

/** The changed shortcuts: known commands only, each with a few well-formed chords. */
const shortcutOverrides = object(Object.fromEntries(SHORTCUT_COMMANDS.map((command) => [command.id, optional(array(isChord, MAX_SHORTCUT_KEYS))])))
const positiveInteger: Validator = (value) => typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 100_000_000
const attentionCount: Validator = (value) =>
  typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= ATTENTION_COUNT_LIMIT
/** A toast's words reach only the desktop window's text, never a native API, so line breaks (a command) are fine. */
const toastText = string(DESKTOP_TOAST_TEXT_LIMIT, true, true)
const toastCount: Validator = (value) => typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 1_000_000_000
const toastDetails = object({
  ask: optional(toastText),
  text: optional(toastText),
  code: optional(array(toastText, DESKTOP_TOAST_CODE_LIMIT)),
  changes: optional(object({ files: toastCount, additions: toastCount, deletions: toastCount })),
  duration: optional(toastText),
  actions: optional(array(object({ id, label: toastText, primary: optional(boolean) }), DESKTOP_TOAST_ACTION_LIMIT)),
  openThread: optional(boolean),
  state: optional(oneOf('sending', 'answered')),
  said: optional(toastText),
  problem: optional(toastText),
})
const desktopToast = object({
  id,
  tone: oneOf(...TOAST_TONES),
  icon: oneOf(...TOAST_ICONS),
  label: toastText,
  title: toastText,
  detail: optional(toastText),
  duration: (value) => typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= DESKTOP_TOAST_DURATION_LIMIT,
  leaving: optional(boolean),
  openable: boolean,
  details: optional(toastDetails),
})
const distro: Validator = (value) => typeof value === 'string' && value.length <= 128 && !controls.test(value) &&
  /^[A-Za-z0-9][A-Za-z0-9._ -]{0,127}$/.test(value.trim())
const kind = oneOf('native', 'wsl')
const openCodeTarget: Validator = (value) => object({ kind: oneOf('native') })(value) || object({ kind: oneOf('wsl'), distro })(value)
const terminalId = object({ terminalId: id })
const palette = object({
  foreground: (value) => typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value),
  background: (value) => typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value),
})
const dimension: Validator = (value) => typeof value === 'number' && Number.isInteger(value) &&
  value >= 1 && value <= IPC_LIMITS.terminalDimension
const size = object({ cols: dimension, rows: dimension })
/** A full SHA-1 or SHA-256 object name: never an option, a range or a ref name. */
const commitHash: Validator = (value) => typeof value === 'string' && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(value)
const graphLimit: Validator = (value) => typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 5000
/** A moment as milliseconds since the epoch; whether it is in the future is the recorder's to check against its clock. */
const epochMs: Validator = (value) => typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= 8.64e15
/** A stretch of time that ends after it starts. */
const usageSpan: Validator = (value) => object({ from: epochMs, to: epochMs })(value) &&
  (value as { from: number }).from < (value as { to: number }).to
const browserTabId: Validator = (value) => typeof value === 'string' && /^brt_[0-9a-f-]{36}$/.test(value)
const browserAddress = string(BROWSER_URL_LIMIT)
/** A position or size on the window's page, in CSS pixels. */
const pixels: Validator = (value) => typeof value === 'number' && Number.isFinite(value) && value >= -100_000 && value <= 100_000
/** An unsent new thread's draft. */
const draftId: Validator = (value) => typeof value === 'string' && /^drf_[A-Za-z0-9-]{1,64}$/.test(value)
const opencodeSessionId: Validator = (value) => id(value) && /^ses_[A-Za-z0-9_-]+$/.test(value as string)
/** A Git graph root: an Inbox thread or a live terminal, never both and never a path. */
const gitRoot = (fields: Record<string, Validator>): Validator => {
  const thread = object({ threadId: opencodeSessionId, ...fields })
  const terminal = object({ terminalId: id, ...fields })
  return (value) => thread(value) || terminal(value)
}
const ptyRequest = { terminalId: id, sessionId: id, size, palette }
/** Sandbox payloads: shapes and sizes here; what the values mean is checked again where they are saved. */
const sandboxId: Validator = isSandboxId
/** A thread in the sandbox, or the sandbox's ID: exactly one of the two. */
function sandboxRef(fields: Record<string, Validator> = {}): Validator {
  const validate = object({ threadId: optional(opencodeSessionId), sandboxId: optional(sandboxId), ...fields })
  return (value) => validate(value) && ((value as { threadId?: unknown }).threadId === undefined) !== ((value as { sandboxId?: unknown }).sandboxId === undefined)
}
const sandboxEventId: Validator = (value) => typeof value === 'string' && /^c[0-9a-f]{16}$/.test(value)
const sandboxPort: Validator = (value) => typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 65535
const sandboxRule = object({ host: string(SANDBOX_LIMITS.host), port: sandboxPort, private: optional(boolean) })
const sandboxUrl = string(SANDBOX_LIMITS.url, true)
const sandboxCount = (min: number, max: number): Validator => (value) => typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max
const sandboxModel = object({
  id: string(SANDBOX_LIMITS.id),
  name: optional(string(SANDBOX_LIMITS.name, true)),
  contextLimit: optional(sandboxCount(1, 100_000_000)),
  outputLimit: optional(sandboxCount(1, 100_000_000)),
})
const sandboxSettingsUpdate = object({
  endpoints: array(object({
    id: string(SANDBOX_LIMITS.id),
    name: string(SANDBOX_LIMITS.name, true),
    baseUrl: string(SANDBOX_LIMITS.url),
    key: optional(nullable(string(SANDBOX_LIMITS.key))),
    models: array(sandboxModel, SANDBOX_LIMITS.models),
  }), SANDBOX_LIMITS.endpoints),
  allow: array(sandboxRule, SANDBOX_LIMITS.rules),
  deny: array(sandboxRule, SANDBOX_LIMITS.rules),
  upstream: nullable(object({
    url: string(SANDBOX_LIMITS.url),
    username: string(SANDBOX_LIMITS.name, true),
    password: optional(nullable(string(SANDBOX_LIMITS.key))),
    bypass: array(string(SANDBOX_LIMITS.host), SANDBOX_LIMITS.bypass),
  })),
  // PEM is several lines: line breaks and tabs pass, other control characters do not. Main reads each certificate.
  ca: (value) => typeof value === 'string' && value.length <= SANDBOX_LIMITS.ca && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/.test(value),
  images: object({
    base: object(Object.fromEntries(SANDBOX_STACKS.map((stack) => [stack, string(SANDBOX_LIMITS.image)]))),
    buildProxy: sandboxUrl,
    buildNoProxy: string(SANDBOX_LIMITS.url, true),
    aptMirror: sandboxUrl,
    npmRegistry: sandboxUrl,
    pipIndex: sandboxUrl,
    mavenMirror: sandboxUrl,
  }),
  recipes: array(object({
    id: string(SANDBOX_LIMITS.id),
    name: string(SANDBOX_LIMITS.recipeName, true),
    image: string(SANDBOX_LIMITS.image),
    packages: array(string(SANDBOX_LIMITS.package), SANDBOX_LIMITS.packages),
    env: array(object({ name: string(SANDBOX_LIMITS.envName), value: string(SANDBOX_LIMITS.envValue, true) }), SANDBOX_LIMITS.env),
    files: array(object({ path: string(SANDBOX_LIMITS.filePath), content: string(SANDBOX_LIMITS.fileContent, true, true) }), SANDBOX_LIMITS.files),
  }), SANDBOX_LIMITS.recipes),
  askSeconds: (value) => sandboxNumberValid('askSeconds', value),
  uploadLimitMb: (value) => sandboxNumberValid('uploadLimitMb', value),
  memoryMb: (value) => sandboxNumberValid('memoryMb', value),
  cpus: (value) => sandboxNumberValid('cpus', value),
})
const relativePath: Validator = (value) => path(value) && !(value as string).startsWith('/') &&
  !(value as string).includes('\\') && (value as string).split('/').every((segment) => segment !== '' && segment !== '.' && segment !== '..')
const listPath: Validator = (value) => value === '' || relativePath(value)
const automationId: Validator = isAutomationId
const automationName: Validator = (value) => typeof value === 'string' && value.trim().length > 0 && value.length <= AUTOMATION_NAME_LIMIT && !/[\u0000-\u001f\u007f-\u009f]/.test(value)
const inboxFolderId: Validator = (value) => typeof value === 'string' && /^fld_[A-Za-z0-9-]{1,64}$/.test(value)
/** What a project is called; the handler trims it and the store holds it to the same length as a thread title. */
const projectName = string(512)
/**
 * One of the built-in pictures with an optional tint, exactly one emoji, or a monogram with optional letters and tint.
 * Nothing else, and no extra keys.
 */
const inboxFolderIcon: Validator = (value) =>
  object({ kind: oneOf('symbol'), id: isInboxFolderSymbol, color: optional(isInboxFolderColor) })(value) ||
  object({ kind: oneOf('emoji'), emoji: isInboxFolderEmoji })(value) ||
  object({ kind: oneOf('monogram'), text: optional(isInboxFolderMonogram), color: optional(isInboxFolderColor) })(value)
const agentId: Validator = (value) => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(value)
/** A branch name as the picker shows it; main matches it against the refs Git itself lists. */
const worktreeBase = string(256)
const newSandbox = object({ base: worktreeBase, stack: isSandboxStack })
const existingSandbox = object({ existing: sandboxId })
const sandboxTarget: Validator = (value) => newSandbox(value) || existingSandbox(value)
const unresolvedSandbox = object({ unresolved: (value) => value === true })
/** A branch name the person chose for the new worktree; main checks the same rules again with a message. */
const worktreeBranch: Validator = (value) => typeof value === 'string' && worktreeBranchProblem(value) === null
const modelRef = object({ id: string(512), providerId: string(512), variant: optional(string(512)) })
/**
 * How a new thread's draft would start. The branch is only remembered text, so it is not held to the rules
 * for a real branch name while it is being typed; creating the thread checks it as it does any other.
 */
const permissionMode: Validator = (value) => isThreadPermissionMode(value)
const draftChoiceFields = object({
  permissionMode: optional((value) => isThreadPermissionMode(value) && value !== 'default'),
  agent: optional(agentId),
  model: optional(modelRef),
  worktree: optional(object({ base: worktreeBase, branch: optional(string(256)) })),
  sandbox: optional((value) => sandboxTarget(value) || unresolvedSandbox(value)),
})
const draftChoice: Validator = (value) => draftChoiceFields(value) &&
  !('sandbox' in (value as object) && 'worktree' in (value as object))
/** Prompt text: newlines and tabs are fine, other control characters are not. */
const promptText: Validator = (value) => typeof value === 'string' && value.length <= PROMPT_TEXT_LIMIT &&
  !PROMPT_CONTROL_CHARACTERS.test(value)
const chatThread = object({ threadId: opencodeSessionId })
/** An IANA time zone name, such as `Europe/Berlin`. */
const timezone: Validator = (value) => typeof value === 'string' && /^[A-Za-z][A-Za-z0-9_+/-]{0,63}$/.test(value)
/** A goal's objective; OpenCode's own limit and its reserved words are checked here as well as there. */
const goalObjective: Validator = (value) => promptText(value) && goalObjectiveProblem(String(value)) === null
/** A request about a folder (new thread) or a thread names exactly one of them. */
const exactlyOnePlace: Validator = (value) =>
  ((value as { folderId?: unknown }).folderId === undefined) !== ((value as { threadId?: unknown }).threadId === undefined)
/**
 * A draft of OpenCode's configuration: its shape and sizes, field by field (no extra keys, no accessors). Whether
 * the values make sense is `validateDraft`'s question, which the service asks with a message the person can read.
 */
const configModel = object({
  id: string(200), name: string(200, true), context: nullable(positiveInteger), output: nullable(positiveInteger),
  tools: boolean, imageInput: boolean,
})
const configDraft = object({
  permissions: array(object({ action: string(200), resource: string(2000), effect: oneOf('allow', 'ask', 'deny') }), 500),
  customProviders: array(object({
    id: string(64), name: string(200, true), baseUrl: string(2048), apiKeyEnv: string(128, true), models: array(configModel, 200),
  }), 50),
  disabledProviders: array(string(200), 200),
})
const mcpServerName: Validator = (value) => typeof value === 'string' && MCP_SERVER_NAME.test(value)
const messageId: Validator = (value) => typeof value === 'string' && /^msg_[A-Za-z0-9_-]{1,200}$/.test(value)
/** MDE's own ID of a side chat; those of 0.2.1 and earlier can be any text. */
const sideChatId = string(200)
const formValue: Validator = (value) =>
  (typeof value === 'string' && value.length <= 20_000) ||
  (typeof value === 'number' && Number.isFinite(value)) ||
  typeof value === 'boolean' ||
  array(string(2000, true), 100)(value)
/** A form answer is a plain object of up to 50 field keys. */
const formAnswer: Validator = (value) => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  if (prototype !== Object.prototype && prototype !== null) return false
  const keys = Reflect.ownKeys(value)
  if (keys.length > 50) return false
  return keys.every((key) => {
    if (typeof key !== 'string' || !/^[^\u0000-\u001f\u007f-\u009f]{1,200}$/.test(key)) return false
    const descriptor = Object.getOwnPropertyDescriptor(value, key)
    return Boolean(descriptor && 'value' in descriptor && formValue(descriptor.value))
  })
}

/** Exhaustive registry: a new channel cannot compile without a runtime contract. */
export const ipcPayloadValidators = {
  [IpcChannels.voiceModel]: oneOf('current', 'import', 'forget'),
  [IpcChannels.voiceGpuStatus]: noPayload,
  [IpcChannels.voiceDevices]: noPayload,
  [IpcChannels.voiceStart]: object({
    device: string(512, true),
    backend: oneOf('auto', 'cpu', 'gpu'),
    language: (value) => typeof value === 'string' && /^(?:[a-z]{2,3})?$/.test(value),
    idle: oneOf('0', '5', '15'),
  }),
  [IpcChannels.voiceLevel]: noPayload,
  [IpcChannels.voiceStop]: noPayload,
  [IpcChannels.voiceCancel]: noPayload,
  [IpcChannels.appInfo]: noPayload,
  [IpcChannels.platformInfo]: noPayload,
  [IpcChannels.workspaceList]: noPayload,
  [IpcChannels.todoProjectsCreate]: object({ name: label }),
  [IpcChannels.todoProjectsUpdate]: object({ id, patch: object({ name: optional(label) }) }),
  [IpcChannels.todoProjectsRemove]: id,
  [IpcChannels.todoTasksCreate]: object({ todoProjectId: id, columnId: id, title: label, description: text }),
  [IpcChannels.todoTasksUpdate]: object({ id, patch: object({ title: optional(label), description: optional(text), columnId: optional(id), threadId: optional(nullable(opencodeSessionId)), draftId: optional(nullable(draftId)) }) }),
  [IpcChannels.todoTasksMove]: object({ id, columnId: id, beforeId: nullable(id) }),
  [IpcChannels.todoTasksRemove]: id,
  [IpcChannels.ptyEnsure]: object(ptyRequest),
  [IpcChannels.ptyConfigureInbox]: object({ distro: nullable(distro) }),
  [IpcChannels.ptyRestart]: object(ptyRequest),
  [IpcChannels.ptyWrite]: object({ terminalId: id, data: text }),
  [IpcChannels.ptyResize]: object({ terminalId: id, size }),
  [IpcChannels.ptyPalette]: object({ terminalId: id, palette }),
  [IpcChannels.ptyDispose]: id,
  [IpcChannels.ptyStatuses]: noPayload,
  [IpcChannels.ptyDirectories]: noPayload,
  [IpcChannels.ptyStartInFolder]: object({ terminalId: id, sessionId: id, folder: object({ sessionId: id, path: listPath }) }),
  [IpcChannels.ptyDropFiles]: object({
    terminalId: id,
    files: array(object({ name: optionalPath, nativePath: optional(path), fileUri: optional(path) }), IPC_LIMITS.droppedFiles),
    treeEntry: optional(object({ sessionId: id, path: relativePath })),
    mode: oneOf('shell', 'tui'),
  }),
  [IpcChannels.clipboardWriteText]: text,
  [IpcChannels.clipboardWriteImage]: (value) => value instanceof Uint8Array && value.byteLength > 0 && value.byteLength <= 64 * 1024 * 1024,
  [IpcChannels.clipboardPaste]: noPayload,
  [IpcChannels.wslAvailable]: noPayload,
  [IpcChannels.wslDistros]: noPayload,
  [IpcChannels.wslResourcesWatch]: object({ enabled: boolean }),
  [IpcChannels.pathBrowse]: noPayload,
  [IpcChannels.pathResolve]: object({ kind, distro: optional(distro), rawPath: optionalPath }),
  [IpcChannels.pathValidate]: object({ kind, distro: optional(distro), path: optionalPath }),
  [IpcChannels.pathListWslDirectories]: object({ distro, path: optional(path), hidden: optional(boolean) }),
  [IpcChannels.pathRevealTerminal]: id,
  [IpcChannels.pathOpenTerminalInVsCode]: id,
  [IpcChannels.pathRevealInbox]: id,
  [IpcChannels.pathOpenInboxInVsCode]: id,
  [IpcChannels.pathRevealTreeFolder]: object({ sessionId: id, path: listPath }),
  [IpcChannels.gitTerminalInfo]: terminalId,
  [IpcChannels.filesList]: object({ sessionId: id, path: listPath }),
  [IpcChannels.filesRead]: object({ sessionId: id, path: relativePath }),
  [IpcChannels.filesImage]: object({ sessionId: id, path: relativePath }),
  [IpcChannels.inboxList]: noPayload,
  [IpcChannels.inboxSetRead]: object({ id: opencodeSessionId, read: boolean }),
  [IpcChannels.inboxSetArchived]: object({ id: opencodeSessionId, archived: boolean }),
  [IpcChannels.inboxSetPinned]: object({ id: opencodeSessionId, pinned: boolean }),
  [IpcChannels.inboxPreviews]: object({ enabled: boolean, ids: array(opencodeSessionId, 200) }),
  [IpcChannels.inboxSetSnoozed]: object({ id: opencodeSessionId, until: nullable(epochMs) }),
  [IpcChannels.inboxSetCustomTitle]: object({ id: opencodeSessionId, customTitle: nullable(string(512)) }),
  [IpcChannels.inboxRemove]: object({ id: opencodeSessionId, removeWorktree: optional(boolean), deleteConversation: optional(boolean) }),
  [IpcChannels.inboxFolders]: noPayload,
  [IpcChannels.inboxFoldersAdd]: object({ kind, distro: optional(distro), path, name: optional(projectName), icon: optional(inboxFolderIcon) }),
  [IpcChannels.inboxFoldersUpdate]: object({ id: inboxFolderId, name: optional(projectName), icon: optional(nullable(inboxFolderIcon)) }),
  [IpcChannels.inboxFoldersRemove]: object({ id: inboxFolderId }),
  [IpcChannels.inboxComposerSet]: object({
    folderId: optional(inboxFolderId),
    agent: optional(agentId),
    model: optional(modelRef),
    sandbox: optional(object({ agent: optional(agentId), model: optional(modelRef) })),
  }),
  [IpcChannels.inboxGitInfo]: object({ folderId: inboxFolderId }),
  [IpcChannels.inboxFolderStatus]: object({ folderId: inboxFolderId }),
  [IpcChannels.inboxWorktrees]: noPayload,
  [IpcChannels.inboxWorktreeRemove]: object({ target: openCodeTarget, root: path, force: optional(boolean), deleteBranch: optional(boolean) }),
  [IpcChannels.inboxChangeDiff]: object({ threadId: opencodeSessionId, path }),
  [IpcChannels.inboxChanges]: object({ threadId: opencodeSessionId, details: optional(boolean) }),
  [IpcChannels.gitGraph]: gitRoot({ limit: graphLimit, scope: oneOf('all', 'local', 'head'), threads: optional(boolean) }),
  [IpcChannels.gitCommit]: gitRoot({ hash: commitHash }),
  [IpcChannels.gitFetch]: (value) => gitRoot({})(value) || object({ folderId: inboxFolderId })(value),
  [IpcChannels.gitChanges]: gitRoot({}),
  [IpcChannels.gitChangeDiff]: gitRoot({ path }),
  [IpcChannels.gitCommitDiff]: gitRoot({ hash: commitHash, path }),
  [IpcChannels.opencodeConfigRead]: object({ kind, distro: optional(distro) }),
  [IpcChannels.opencodeConfigPreview]: object({ kind, distro: optional(distro), draft: configDraft }),
  [IpcChannels.automationsList]: noPayload,
  // No attachments and no branch name: every run starts from the text alone, and names its own branch.
  [IpcChannels.automationsSave]: object({ id: optional(automationId), name: optional(automationName), folderId: inboxFolderId, text: (value) => promptText(value) && String(value).trim().length > 0, agent: agentId, model: modelRef, permissionMode: optional(permissionMode), worktree: optional(object({ base: worktreeBase })), sameThread: optional((value) => value === true), schedule: isAutomationSchedule }),
  [IpcChannels.automationsRemove]: object({ id: automationId }),
  [IpcChannels.automationsSetEnabled]: object({ id: automationId, enabled: boolean }),
  [IpcChannels.automationsRun]: object({ id: automationId }),
  [IpcChannels.mdeMcpStatus]: object({ kind, distro: optional(distro) }),
  [IpcChannels.mdeMcpInstall]: object({ kind, distro: optional(distro) }),
  [IpcChannels.mdeMcpRemove]: object({ kind, distro: optional(distro) }),
  [IpcChannels.mdeMcpTerminalSettings]: noPayload,
  [IpcChannels.mdeMcpThreadSettings]: noPayload,
  [IpcChannels.mdeMcpSetThreadSettings]: object({
    start: optional(oneOf('allow', 'never')), read: optional(oneOf('ask', 'never')), messages: optional(oneOf('ask', 'send', 'never')),
    allowedUntil: optional((value) => value === null),
  }),
  [IpcChannels.mdeMcpRevokeThreadReads]: object({ threadId: optional(opencodeSessionId), readId: optional(opencodeSessionId) }),
  [IpcChannels.chatDecideThreadAsk]: object({ threadId: opencodeSessionId, askId: isThreadAskId, decision: oneOf('allow', 'allow-all', 'allow-hour', 'deny') }),
  [IpcChannels.chatCancelThreadLink]: object({ threadId: opencodeSessionId, kind: oneOf('mail', 'watch'), id: (value) => isThreadAskId(value) || opencodeSessionId(value) }),
  [IpcChannels.quitSettings]: noPayload,
  [IpcChannels.quitSettingsSave]: object({ openCode: isQuitOpenCode }),
  [IpcChannels.storedData]: noPayload,
  [IpcChannels.storedDrafts]: noPayload,
  [IpcChannels.storedOpenCode]: noPayload,
  [IpcChannels.storedReveal]: noPayload,
  [IpcChannels.storedOpenCodeReveal]: object({ kind, distro: optional(distro) }),
  [IpcChannels.storedSideChatsClear]: noPayload,
  [IpcChannels.storedDamagedRemove]: object({ name: string(200) }),
  [IpcChannels.storedEarlierRemove]: object({ place: oneOf(...EARLIER_PLACES) }),
  [IpcChannels.toolReviewerSettings]: noPayload,
  [IpcChannels.toolReviewerTest]: object({ ...reviewPolicy, sample: oneOf(...Object.keys(REVIEW_SAMPLES)) }),
  [IpcChannels.mdeMcpSetTerminalSettings]: object({ commands: oneOf('ask', 'run'), allowedUntil: optional((value) => value === null) }),
  [IpcChannels.sandboxSettings]: noPayload,
  [IpcChannels.sandboxSave]: sandboxSettingsUpdate,
  [IpcChannels.sandboxAvailability]: object({ folderId: id }),
  [IpcChannels.sandboxList]: noPayload,
  [IpcChannels.sandboxState]: sandboxRef(),
  [IpcChannels.sandboxDecide]: sandboxRef({ id: sandboxEventId, decision: oneOf('once', 'sandbox', 'always', 'deny', 'deny-always', 'model') }),
  [IpcChannels.sandboxSetRules]: sandboxRef({ allow: array(sandboxRule, SANDBOX_LIMITS.rules) }),
  [IpcChannels.sandboxSetDirectModel]: sandboxRef({ on: boolean }),
  [IpcChannels.sandboxExport]: sandboxRef({ newBranch: optional(boolean) }),
  [IpcChannels.sandboxDiskUsage]: object({ sandboxId }),
  [IpcChannels.sandboxModels]: object({ sandboxId }),
  [IpcChannels.sandboxUpdateModels]: object({ sandboxId, restart: boolean }),
  [IpcChannels.sandboxStart]: sandboxRef(),
  [IpcChannels.sandboxStop]: sandboxRef(),
  [IpcChannels.sandboxRemove]: object({ sandboxId }),
  [IpcChannels.toolReviewerSave]: object({
    baseUrl: string(TOOL_REVIEWER_LIMITS.baseUrl, true),
    model: string(TOOL_REVIEWER_LIMITS.model, true),
    ...reviewPolicy,
    key: optional((value) => value === null || (typeof value === 'string' && value.length <= TOOL_REVIEWER_LIMITS.key)),
  }),
  [IpcChannels.agentTerminalClaim]: object({ requestId: id, terminalId: id, palette }),
  [IpcChannels.agentTerminalRefuse]: object({ requestId: id, reason: string(1000) }),
  [IpcChannels.agentTerminalDecide]: object({ terminalId: id, decision: oneOf('run', 'run-for-hour', 'cancel') }),
  [IpcChannels.terminalReferenceCreate]: object({ terminalId: id, title: string(1000, true) }),
  [IpcChannels.terminalReferenceResolve]: object({ ref: isTerminalRef }),
  [IpcChannels.terminalReferenceForget]: object({ terminalIds: array(id, MAX_TERMINAL_COUNT) }),
  [IpcChannels.terminalReadAnswer]: (value) =>
    object({ requestId: id, error: string(1000) })(value) ||
    object({
      requestId: id,
      reading: object({
        title: string(1000, true),
        directory: nullable(path),
        running: boolean,
        totalLines: (v) => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 10_000_000,
        // Terminal text keeps tabs; the agent reads it as it is.
        text: string(TERMINAL_READ_CHAR_LIMIT * 2, true, true),
      }),
    })(value),
  [IpcChannels.opencodeConfigSave]: object({ kind, distro: optional(distro), draft: configDraft, revision: string(128) }),
  [IpcChannels.chatConfigure]: object({ executable: path }),
  [IpcChannels.chatOptions]: (value) => object({ folderId: optional(inboxFolderId), threadId: optional(opencodeSessionId) })(value) &&
    exactlyOnePlace(value),
  [IpcChannels.chatDraft]: (value) => {
    const key: Validator = (v) => typeof v === 'string' && /^(?:thread:ses_[A-Za-z0-9_-]{1,200}|draft:drf_[A-Za-z0-9-]{1,64})$/.test(v)
    // The folder a new-thread draft is for, and how it would start, ride along with every change to it.
    const folderId = optional(inboxFolderId)
    const choice = optional(draftChoice)
    return object({ key, action: oneOf('load', 'flush', 'clear'), folderId, choice })(value) ||
      object({ key, action: oneOf('text'), text: promptText, folderId, choice })(value) ||
      object({ key, action: oneOf('prepend'), text: promptText, folderId, choice })(value) ||
      object({ key, action: oneOf('add'), name: string(512), mime: string(200), data: (v) => v instanceof Uint8Array && v.byteLength <= 20 * 1024 * 1024, folderId, choice })(value) ||
      object({ sessionId: id, key, action: oneOf('tree'), path: relativePath, folderId, choice })(value) ||
      object({ key, action: oneOf('remove'), attachmentId: string(64), folderId, choice })(value) ||
      object({ key, action: oneOf('order'), ids: array(string(64), 10), folderId, choice })(value)
  },
  [IpcChannels.chatImage]: (value) => {
    const key: Validator = (v) => typeof v === 'string' && /^(?:thread:ses_[A-Za-z0-9_-]{1,200}|draft:drf_[A-Za-z0-9-]{1,64})$/.test(v)
    const index: Validator = (v) => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < 1000
    const place = { threadId: opencodeSessionId, sessionId: optional(opencodeSessionId), messageId, index }
    return object({ kind: oneOf('draft'), key, attachmentId: string(64) })(value) ||
      object({ kind: oneOf('message'), ...place })(value) ||
      object({ kind: oneOf('tool'), ...place, partId: string(256) })(value)
  },
  [IpcChannels.chatDrafts]: noPayload,
  [IpcChannels.chatCreate]: object({ attachmentIds: optional(array(string(64), 10)), draftRevision: optional((v) => Number.isSafeInteger(v) && Number(v) >= 0), draftId: optional(draftId), folderId: inboxFolderId, text: promptText, agent: agentId, model: modelRef, worktree: optional(object({ base: worktreeBase, branch: optional(worktreeBranch) })), sandbox: optional(sandboxTarget), permissionMode: optional(permissionMode), goal: optional((value) => value === true) }),
  [IpcChannels.chatMessages]: object({
    threadId: opencodeSessionId,
    sessionId: optional(opencodeSessionId),
    cursor: optional((value) => typeof value === 'string' && /^[A-Za-z0-9_=.-]{1,2048}$/.test(value)),
  }),
  [IpcChannels.chatSearch]: object({ query: string(200, true), includeParked: optional((v) => typeof v === 'boolean'), only: optional(array(opencodeSessionId, 5000)) }),
  [IpcChannels.chatFiles]: (value) => object({ folderId: optional(inboxFolderId), threadId: optional(opencodeSessionId), query: string(300, true), search: optional((v) => typeof v === 'boolean') })(value) &&
    exactlyOnePlace(value),
  [IpcChannels.chatFilesCheck]: (value) => object({ folderId: optional(inboxFolderId), threadId: optional(opencodeSessionId), paths: array(string(1000), 20) })(value) &&
    exactlyOnePlace(value),
  [IpcChannels.chatSend]: object({ attachmentIds: optional(array(string(64), 10)), draftRevision: optional((v) => Number.isSafeInteger(v) && Number(v) >= 0), threadId: opencodeSessionId, text: promptText, agent: optional(agentId), model: optional(modelRef), delivery: optional(oneOf('steer', 'queue')) }),
  [IpcChannels.chatDiscardPending]: object({ threadId: opencodeSessionId, messageId }),
  [IpcChannels.chatSetDelivery]: object({ threadId: opencodeSessionId, messageId, delivery: oneOf('steer', 'queue') }),
  [IpcChannels.chatSideAsk]: object({ threadId: opencodeSessionId, chatId: sideChatId, question: (value) => promptText(value) && String(value).trim().length > 0, messageId: optional(messageId), sourceId: optional(messageId) }),
  [IpcChannels.chatSideStop]: object({ threadId: opencodeSessionId, chatId: sideChatId }),
  [IpcChannels.chatSideTurns]: chatThread,
  [IpcChannels.chatSideDelete]: object({ threadId: opencodeSessionId, chatId: sideChatId }),
  [IpcChannels.chatSuggest]: object({ threadId: opencodeSessionId }),
  [IpcChannels.chatMcp]: (value) => object({ folderId: optional(inboxFolderId), threadId: optional(opencodeSessionId) })(value) &&
    exactlyOnePlace(value),
  [IpcChannels.chatMcpSet]: (value) => object({ folderId: optional(inboxFolderId), threadId: optional(opencodeSessionId), server: mcpServerName, enabled: boolean })(value) &&
    exactlyOnePlace(value),
  [IpcChannels.chatUsage]: object({ folderId: inboxFolderId, since: optional(epochMs), timezone: optional(timezone) }),
  [IpcChannels.chatUsageHistory]: object({ folderId: inboxFolderId, spans: array(usageSpan, USAGE_HISTORY_SPANS) }),
  [IpcChannels.chatInterrupt]: chatThread,
  [IpcChannels.chatCompact]: chatThread,
  [IpcChannels.chatGoal]: chatThread,
  [IpcChannels.chatBackgroundStop]: object({ threadId: opencodeSessionId, taskId: (value) => typeof value === 'string' && JOB_ID.test(value) }),
  [IpcChannels.chatBackground]: chatThread,
  [IpcChannels.chatGoalSet]: (value) => object({ threadId: opencodeSessionId, action: oneOf('set'), objective: goalObjective, agent: optional(agentId), model: optional(modelRef) })(value) ||
    object({ threadId: opencodeSessionId, action: oneOf('pause', 'resume', 'clear') })(value),
  [IpcChannels.chatRedo]: chatThread,
  [IpcChannels.chatRevert]: object({ threadId: opencodeSessionId, messageId, files: optional(boolean) }),
  [IpcChannels.chatFork]: object({ threadId: opencodeSessionId, messageId: optional(messageId), sideChatId: optional(sideChatId) }),
  [IpcChannels.chatPermissionMode]: object({ threadId: opencodeSessionId, mode: permissionMode }),
  [IpcChannels.chatRegenerateTitle]: chatThread,
  [IpcChannels.chatRequests]: chatThread,
  [IpcChannels.chatPermissionReply]: object({
    threadId: opencodeSessionId,
    requestId: (value) => typeof value === 'string' && /^per_[A-Za-z0-9_-]{1,200}$/.test(value),
    decision: oneOf('once', 'always', 'reject'),
    revision: optional((value) => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value)),
    sessionId: optional(opencodeSessionId),
  }),
  [IpcChannels.chatSavedPermissions]: (value) => object({ folderId: optional(inboxFolderId), threadId: optional(opencodeSessionId) })(value) &&
    exactlyOnePlace(value),
  [IpcChannels.chatSavedPermissionRemove]: (value) => object({
    folderId: optional(inboxFolderId),
    threadId: optional(opencodeSessionId),
    id: (v) => typeof v === 'string' && /^psv_[A-Za-z0-9_-]{1,200}$/.test(v),
  })(value) && exactlyOnePlace(value),
  [IpcChannels.chatFormReply]: object({
    threadId: opencodeSessionId,
    formId: (value) => typeof value === 'string' && /^frm_[A-Za-z0-9_-]{1,200}$/.test(value),
    answer: formAnswer,
    sessionId: optional(opencodeSessionId),
  }),
  [IpcChannels.chatSubscribe]: chatThread,
  [IpcChannels.chatUnsubscribe]: chatThread,
  [IpcChannels.chatWatchSubagent]: object({ threadId: opencodeSessionId, sessionId: opencodeSessionId }),
  [IpcChannels.chatUnwatchSubagent]: object({ threadId: opencodeSessionId, sessionId: opencodeSessionId }),
  [IpcChannels.chatStopSubagent]: object({ threadId: opencodeSessionId, sessionId: opencodeSessionId }),
  [IpcChannels.windowChromeSet]: object({ color: hexColor, symbolColor: hexColor }),
  [IpcChannels.attentionUpdate]: object({
    indicator: nullable(object({ tone: oneOf('done', 'input', 'failed'), count: attentionCount })),
    flash: optional(oneOf('none', 'brief', 'continuous')),
  }),
  [IpcChannels.attentionBeep]: noPayload,
  [IpcChannels.desktopToastsState]: noPayload,
  [IpcChannels.desktopToastsUpdate]: object({ toasts: array(desktopToast, DESKTOP_TOAST_LIST_LIMIT) }),
  [IpcChannels.terminalKeyActive]: object({ active: boolean }),
  [IpcChannels.inboxComposerKeyActive]: object({ active: boolean }),
  [IpcChannels.todoKeyActive]: object({ active: boolean }),
  [IpcChannels.liveWatch]: object({ active: boolean }),
  [IpcChannels.fileViewerOpen]: object({ open: boolean }),
  [IpcChannels.shortcutsSet]: object({ overrides: shortcutOverrides }),
  [IpcChannels.shortcutsRecording]: object({ active: boolean }),
  [IpcChannels.windowSettingsSave]: object({
    setting: isWindowSetting,
    value: nullable((value) => typeof value === 'string' && value.length <= WINDOW_SETTING_LIMIT),
  }),
  [IpcChannels.browserState]: noPayload,
  [IpcChannels.browserSetEnabled]: object({ enabled: boolean }),
  [IpcChannels.browserSetWebRTC]: object({ allowed: boolean }),
  [IpcChannels.browserOpen]: object({ url: browserAddress }),
  [IpcChannels.browserNewTab]: noPayload,
  [IpcChannels.browserNavigate]: object({ tabId: browserTabId, url: browserAddress }),
  [IpcChannels.browserAction]: object({ tabId: browserTabId, action: oneOf('back', 'forward', 'reload', 'stop', 'devtools') }),
  [IpcChannels.browserSelect]: object({ tabId: browserTabId }),
  [IpcChannels.browserClose]: object({ tabId: browserTabId }),
  [IpcChannels.browserBounds]: object({ bounds: nullable(object({ x: pixels, y: pixels, width: pixels, height: pixels })) }),
  [IpcChannels.browserAllowHost]: object({ host: string(2048) }),
  [IpcChannels.browserRemoveHost]: object({ host: string(2048) }),
  [IpcChannels.browserClearData]: noPayload,
  [IpcChannels.browserHistory]: noPayload,
} satisfies Record<IpcChannel, Validator>

export function assertIpcPayload(channel: IpcChannel, payload: unknown): void {
  if (!ipcPayloadValidators[channel](payload)) {
    // Report the contract, never the payload (which can contain terminal input/secrets).
    throw new Error(`Invalid IPC payload for ${channel}.`)
  }
}
