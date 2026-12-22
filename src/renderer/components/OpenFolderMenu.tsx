import { ChevronDown, Code, FolderOpen } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/utils'
import { useWorkspace } from '@/store/workspace'

/**
 * Opens the folder of an Inbox thread (`ses_…`) or project (`fld_…`). Only the ID goes to the main process, which finds
 * and verifies the folder. VS Code is offered only for a WSL folder, from Windows with WSL installed.
 */
export function useOpenFolder(inboxId: string, kind: 'native' | 'wsl', distro: string | undefined): {
  canOpenInVsCode: boolean
  openInVsCode: () => void
  reveal: () => void
} {
  const isWindows = useWorkspace((state) => state.platform?.isWindows === true)
  const wslAvailable = useWorkspace((state) => state.wslAvailable)
  return {
    canOpenInVsCode: isWindows && wslAvailable && kind === 'wsl' && Boolean(distro),
    openInVsCode: () => { void window.api.paths.openInboxInVsCode(inboxId) },
    reveal: () => { void window.api.paths.revealInbox(inboxId) },
  }
}

/**
 * One "Open" button for a thread's header: it opens the folder in the file manager, and where main can also hand
 * the folder to VS Code, a chevron beside it offers that too.
 */
export function OpenFolderMenu({
  inboxId,
  kind,
  distro
}: {
  inboxId: string
  kind: 'native' | 'wsl'
  distro?: string
}): JSX.Element {
  const { canOpenInVsCode, openInVsCode, reveal } = useOpenFolder(inboxId, kind, distro)
  return (
    <div className="flex shrink-0 items-center" data-testid="open-folder-menu">
      <Button
        variant="ghost"
        size="sm"
        className={cn('h-6', canOpenInVsCode && 'rounded-r-none pr-1.5')}
        onClick={reveal}
        title="Open folder in File Explorer"
        aria-label="Open folder in File Explorer"
      >
        <FolderOpen className="h-3.5 w-3.5" />
        <span className="@max-[38rem]/thread:hidden">Open</span>
      </Button>
      {canOpenInVsCode && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon-sm" className="w-5 rounded-l-none" aria-label="More ways to open the folder" title="More ways to open the folder">
              <ChevronDown className="h-3 w-3" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={reveal}>
              <FolderOpen />
              Open folder in File Explorer
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={openInVsCode}>
              <Code />
              Open folder in VS Code
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  )
}
