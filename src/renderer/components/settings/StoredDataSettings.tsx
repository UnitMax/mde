import { useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { Bot, Box, FileWarning, History, Globe, Inbox, KeyRound, ListTodo, MessageCircleQuestionMark, PenLine, type LucideIcon } from 'lucide-react'
import type { HostTarget } from '@shared/types'
import type { DamagedCopy, EarlierData, OpenCodeData, StoredData } from '@shared/stored-data'
import { StoredDraftsDialog } from '@/components/settings/StoredDraftsDialog'
import { SettingRow, SettingsGroup, SettingsQueryContext, settingsMatch } from '@/components/settings/settings-ui'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogTitle
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { SwitchRow } from '@/components/ui/switch'
import { formatFileSize } from '@/lib/file-viewer'
import { ipcErrorMessage } from '@/lib/ipc-error'
import { useSideChats } from '@/store/side-chats'
import { useInboxBrowser } from '@/store/inbox-browser'
import { useInboxView } from '@/store/inbox-view'
import { useSandboxOverview } from '@/store/sandbox-overview'
import { useWorkspace, type SettingsSection } from '@/store/workspace'

const plural = (count: number, one: string, many = `${one}s`): string => `${count} ${count === 1 ? one : many}`

/** The parts of the bar, in its order: the largest and most telling ones have a colour of their own. */
const COLORS = {
  drafts: 'var(--color-accent)',
  sideChats: 'color-mix(in oklab, var(--color-accent) 62%, var(--color-panel))',
  browser: 'color-mix(in oklab, var(--color-accent) 34%, var(--color-panel))',
  other: 'color-mix(in oklab, var(--color-fg) 30%, var(--color-panel))',
}

const OPENCODE_TITLE = 'Conversations'
const OPENCODE_WORDS = 'opencode threads messages history transcripts database size disk privacy sensitive data stored'

/** A question before something is deleted for good. It stays open until that is done, so a failure can be read. */
interface Question {
  title: string
  text: string
  action: string
  run: () => Promise<void>
}

function ConfirmDialog({ question, onClose }: { question: Question; onClose: (done: boolean) => void }): JSX.Element {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  return (
    <AlertDialog open onOpenChange={(open) => { if (!open && !busy) onClose(false) }}>
      <AlertDialogContent>
        <AlertDialogTitle>{question.title}</AlertDialogTitle>
        <AlertDialogDescription>{question.text}</AlertDialogDescription>
        {error && <p role="alert" className="mt-3 text-xs text-danger">{error}</p>}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
          <AlertDialogAction
            data-testid="stored-confirm"
            disabled={busy}
            onClick={(event) => {
              event.preventDefault()
              setBusy(true)
              setError(null)
              question.run().then(() => onClose(true), (reason) => {
                setError(ipcErrorMessage(reason, 'Could not delete it.'))
                setBusy(false)
              })
            }}
          >
            {question.action}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

/** What a row has at its right: how much there is, in the colour the bar has for it, and what can be done about it. */
function Amount({ size, color, children }: { size?: string; color?: string; children?: ReactNode }): JSX.Element {
  return (
    <div className="flex items-center gap-3">
      {size && (
        <span className="flex items-center gap-2 whitespace-nowrap text-[12px] tabular-nums text-fg">
          {color && <span aria-hidden className="h-[7px] w-[7px] rounded-full" style={{ backgroundColor: color }} />}
          {size}
        </span>
      )}
      {/* As wide as the widest button, so that the sizes line up down the card. */}
      <div className="flex min-w-[5.75rem] justify-end gap-1.5">{children}</div>
    </div>
  )
}

function RowButton({ children, ...props }: { children: ReactNode; disabled?: boolean; onClick: () => void; 'aria-label'?: string; 'data-testid'?: string }): JSX.Element {
  return <Button type="button" size="sm" variant="secondary" {...props}>{children}</Button>
}

const icon = (Icon: LucideIcon): JSX.Element => <Icon aria-hidden className="h-4 w-4" />
const placeKey = (target: HostTarget): string => target.kind === 'wsl' ? `wsl:${target.distro}` : 'native'

function openCodeText({ state }: OpenCodeData): string {
  if (state === 'stopped') return 'WSL is not running, and is not started only to measure this.'
  if (state === 'unknown') return 'OpenCode’s data folder was not found.'
  return 'All messages, attached files, tool output and logs'
}

/**
 * Settings → Stored data: what is kept on this computer that says something about the person or their work, how much of
 * it there is, and how to remove it. Sizes are measured when the page opens and after each change made here.
 */
export function StoredDataSettings({ onSection }: { onSection: (section: SettingsSection) => void }): JSX.Element {
  const query = useContext(SettingsQueryContext)
  const platform = useWorkspace((state) => state.platform)
  const closeSettings = useWorkspace((state) => state.closeSettings)
  const deleteConversation = useInboxView((state) => state.deleteConversation)
  const setDeleteConversation = useInboxView((state) => state.setDeleteConversation)
  const [data, setData] = useState<StoredData | null>(null)
  const [openCode, setOpenCode] = useState<OpenCodeData[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [question, setQuestion] = useState<Question | null>(null)
  const [reviewing, setReviewing] = useState(false)
  const inbox = platform?.platform === 'darwin' || platform?.platform === 'win32'

  const reads = useRef(0)
  const read = useCallback((): void => {
    const turn = ++reads.current
    window.api.storedData.read().then(
      (value) => { if (turn === reads.current) { setData(value); setError(null) } },
      (reason) => { if (turn === reads.current) setError(ipcErrorMessage(reason, 'Could not read what is stored.')) },
    )
  }, [])
  useEffect(() => {
    read()
    return () => { reads.current += 1 }
  }, [read])
  // It runs a command where OpenCode is, so not for a search that is after something else.
  const measuring = inbox && settingsMatch(query, [OPENCODE_TITLE, OPENCODE_WORDS])
  useEffect(() => {
    if (!measuring) return
    let current = true
    window.api.storedData.openCode().then((value) => { if (current) setOpenCode(value) }, () => { if (current) setOpenCode([]) })
    return () => { current = false }
  }, [measuring])

  const show = (work: Promise<void>): void => {
    setError(null)
    work.catch((reason) => setError(ipcErrorMessage(reason, 'Could not open the folder.')))
  }
  const size = (bytes: number | undefined): string => bytes === undefined ? '…' : bytes === 0 ? 'None' : formatFileSize(bytes)
  const other = data ? data.threads.bytes + data.todo.bytes + [...data.damaged, ...data.earlier].reduce((sum, item) => sum + item.bytes, 0) : 0
  const parts = data ? [
    { color: COLORS.drafts, bytes: data.drafts.bytes },
    { color: COLORS.sideChats, bytes: data.sideChats.bytes },
    { color: COLORS.browser, bytes: data.browser.bytes },
    { color: COLORS.other, bytes: other },
  ] : []
  const total = parts.reduce((sum, part) => sum + part.bytes, 0)
  const keys = data ? data.keys.reviewer + data.keys.sandboxes : 0

  const askDamaged = (copy: DamagedCopy): void => setQuestion({
    title: 'Delete this damaged copy?',
    text: `MDE set ${copy.name} aside when it could not be read, and has not used it since. Nothing can be recovered from it afterwards.`,
    action: 'Delete copy',
    run: () => window.api.storedData.removeDamaged({ name: copy.name }),
  })

  const askEarlier = ({ place }: EarlierData): void => setQuestion({
    title: 'Delete the data of the earlier version?',
    text: place === 'roaming'
      ? 'This deletes the folder %APPDATA%\\mde with everything in it: the threads, unsent messages, to-dos, settings and browser logins of MDE 0.2.1 or earlier. It cannot be undone. What this version keeps stays.'
      : 'This deletes the threads, unsent messages, to-dos and settings in these files and cannot be undone. What this version keeps stays.',
    action: 'Delete data',
    run: () => window.api.storedData.removeEarlier({ place }),
  })

  return (
    <>
      {!query && (
        <div data-testid="stored-total">
          <p className="text-[12px] text-fg-muted">
            <span className="text-[13px] font-semibold tabular-nums text-fg">{data ? formatFileSize(total) : '…'}</span> kept by MDE
          </p>
          <div aria-hidden className="mt-2 flex h-2 gap-0.5 overflow-hidden rounded bg-line">
            {parts.filter((part) => part.bytes > 0).map((part) => (
              <span key={part.color} className="min-w-1" style={{ backgroundColor: part.color, flex: `${part.bytes} 0 0` }} />
            ))}
          </div>
        </div>
      )}
      {error && <p role="alert" className="text-[12px] text-danger">{error}</p>}

      <SettingsGroup title="Kept by MDE" description="Not encrypted by MDE, except for saved keys.">
        <SettingRow
          testId="stored-drafts"
          icon={icon(PenLine)}
          title="Unsent messages"
          description={!data ? 'What you typed and did not send, with copies of the attached files'
            : data.drafts.count === 0 ? 'What you typed and did not send, with copies of the attached files'
              : `${plural(data.drafts.count, 'message')}${data.drafts.files ? ` with copies of ${plural(data.drafts.files, 'file')}` : ''}`}
          keywords="drafts attachments files stored data privacy sensitive delete disk space"
          control={<Amount size={size(data?.drafts.bytes)} color={COLORS.drafts}>
            {!!data?.drafts.count && <RowButton data-testid="stored-drafts-review" onClick={() => setReviewing(true)}>Review…</RowButton>}
          </Amount>}
        />
        <SettingRow
          testId="stored-side-chats"
          icon={icon(MessageCircleQuestionMark)}
          title="Side chats"
          description={data?.sideChats.count
            ? `${data.sideChats.count} in ${plural(data.sideChats.threads, 'thread')}. Each is deleted with its thread.`
            : 'What was asked with /btw, with the answers. Each is deleted with its thread.'}
          keywords="btw side chats questions answers stored data privacy sensitive delete"
          control={<Amount size={size(data?.sideChats.bytes)} color={COLORS.sideChats}>
            {!!data?.sideChats.count && (
              <RowButton data-testid="stored-side-chats-clear" onClick={() => setQuestion({
                title: `Delete ${data.sideChats.count === 1 ? 'the side chat' : `all ${data.sideChats.count} side chats`}?`,
                text: 'This deletes the questions and answers of every thread and cannot be undone. The threads stay.',
                action: 'Delete side chats',
                run: async () => {
                  await window.api.storedData.clearSideChats()
                  useSideChats.getState().forgetAll()
                },
              })}>Delete…</RowButton>
            )}
          </Amount>}
        />
        <SettingRow
          testId="stored-browser"
          icon={icon(Globe)}
          title="MDE browser"
          description="Cookies, logins, cache and history of the pages opened in it"
          keywords="cookies cache history logins storage clear stored data privacy sensitive"
          control={<Amount size={size(data?.browser.bytes)} color={COLORS.browser}>
            {!!data?.browser.bytes && <RowButton data-testid="stored-browser-clear" onClick={() => setQuestion({
              title: 'Clear the MDE browser’s data?',
              text: 'This signs you out of the apps opened in it and forgets the pages opened. The hosts you allowed stay.',
              action: 'Clear data',
              run: async () => {
                if (!await useInboxBrowser.getState().clearData()) throw new Error(useInboxBrowser.getState().error ?? 'Some of the data could not be cleared. Try again.')
              },
            })}>Clear…</RowButton>}
          </Amount>}
        />
        <SettingRow
          testId="stored-threads"
          icon={icon(Inbox)}
          title="Thread details"
          description={`Titles, previews, review decisions and teamwork${data ? ` of ${plural(data.threads.count, 'thread')}` : ''}`}
          keywords="inbox threads titles previews reviews messages agents access stored data privacy"
          control={<Amount size={size(data?.threads.bytes)} color={COLORS.other} />}
        />
        <SettingRow
          testId="stored-todo"
          icon={icon(ListTodo)}
          title="To-dos and automations"
          description={data ? `${plural(data.todo.tasks, 'to-do')} and ${plural(data.todo.automations, 'automation')}` : 'Their texts and schedules'}
          keywords="todo tasks automations stored data privacy"
          control={<Amount size={size(data?.todo.bytes)} color={COLORS.other} />}
        />
        <SettingRow
          testId="stored-keys"
          icon={icon(KeyRound)}
          title="Saved keys"
          description={keys ? `${plural(keys, 'API key or password', 'API keys and passwords')}, encrypted by your system` : 'API keys and passwords, encrypted by your system'}
          keywords="api keys passwords secrets credentials encrypted keychain stored data privacy"
          control={<Amount size={data && keys === 0 ? 'None' : undefined}>
            {!!data?.keys.reviewer && <RowButton onClick={() => onSection('opencode')} aria-label="Show the tool reviewer’s key">{data.keys.sandboxes ? 'Reviewer' : 'Show'}</RowButton>}
            {!!data?.keys.sandboxes && <RowButton onClick={() => onSection('sandboxes')} aria-label="Show the sandboxes’ keys">{data.keys.reviewer ? 'Sandboxes' : 'Show'}</RowButton>}
          </Amount>}
        />
        {data?.damaged.map((copy) => (
          <SettingRow
            key={copy.name}
            testId="stored-damaged"
            icon={icon(FileWarning)}
            title="Damaged copy"
            description={`${copy.name}, set aside because it could not be read`}
            keywords="damaged corrupt backup stored data privacy delete"
            control={<Amount size={formatFileSize(copy.bytes)} color={COLORS.other}>
              <RowButton onClick={() => askDamaged(copy)}>Delete…</RowButton>
            </Amount>}
          />
        ))}
        {data?.earlier.map((item) => (
          <SettingRow
            key={item.place}
            testId="stored-earlier"
            icon={icon(History)}
            title="Data of an earlier version"
            description={item.place === 'roaming'
              ? 'In %APPDATA%\\mde, where MDE 0.2.1 and earlier keep it. This version does not use it.'
              : 'Files of MDE 0.2.1 or earlier in the data folder. This version does not use them.'}
            keywords="old previous version downgrade leftover files roaming appdata stored data privacy delete"
            control={<Amount size={formatFileSize(item.bytes)} color={COLORS.other}>
              <RowButton onClick={() => askEarlier(item)}>Delete…</RowButton>
            </Amount>}
          />
        ))}
      </SettingsGroup>

      {inbox && (
        <SettingsGroup title="Kept by OpenCode" description="OpenCode saves the conversations itself, also those started outside MDE. They are not encrypted.">
          {(openCode?.length ? openCode : [null]).map((place) => (
            <SettingRow
              key={place ? placeKey(place.target) : 'waiting'}
              testId="stored-opencode"
              icon={icon(Bot)}
              title={place?.target.kind === 'wsl' ? `${OPENCODE_TITLE} in ${place.target.distro}` : OPENCODE_TITLE}
              description={place ? openCodeText(place) : 'All messages, attached files, tool output and logs'}
              keywords={OPENCODE_WORDS}
              control={<Amount size={place ? place.state === 'measured' ? formatFileSize(place.bytes) : undefined : openCode ? undefined : '…'}>
                {place?.state === 'measured' && <RowButton onClick={() => show(window.api.storedData.revealOpenCode(place.target))}>Show folder</RowButton>}
              </Amount>}
            />
          ))}
          <SwitchRow
            testId="stored-delete-conversation"
            label="Delete conversations with their threads"
            description="Ticks “Also delete the conversation in OpenCode” when you delete a thread. You can still change it each time."
            keywords="opencode thread remove permanently privacy stored data"
            checked={deleteConversation}
            onClick={() => setDeleteConversation(!deleteConversation)}
          />
          {!!data?.sandboxes && (
            <SettingRow
              testId="stored-sandboxes"
              icon={icon(Box)}
              title="Sandboxes"
              description={`${data.sandboxes === 1 ? 'One, with its' : `${data.sandboxes}, each with its`} own conversations and files in Docker`}
              keywords="docker containers volumes stored data privacy"
              control={<Amount>
                <RowButton onClick={() => { closeSettings(); useSandboxOverview.getState().show() }}>Open</RowButton>
              </Amount>}
            />
          )}
        </SettingsGroup>
      )}

      {question && <ConfirmDialog question={question} onClose={(done) => { setQuestion(null); if (done) read() }} />}
      {reviewing && <StoredDraftsDialog onClose={() => { setReviewing(false); read() }} />}
    </>
  )
}

/** Opens MDE's data folder, for the top of the page. */
export function StoredDataFolderButton(): JSX.Element {
  return <Button type="button" size="sm" variant="secondary" data-testid="stored-folder" onClick={() => void window.api.storedData.reveal().catch(() => undefined)}>Show folder</Button>
}
