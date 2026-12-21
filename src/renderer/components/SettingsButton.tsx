import { Settings2 } from 'lucide-react'
import { SIDEBAR_FOOTER_BUTTON } from '@/components/inbox/InboxSidebarTools'
import { cn } from '@/lib/utils'
import { useWorkspace } from '@/store/workspace'

/** Opens MDE's settings; it sits at the right end of the left sidebar's foot in every view. */
export function SettingsButton({ className }: { className?: string }): JSX.Element {
  const openSettings = useWorkspace((state) => state.openSettings)
  return (
    <button
      type="button"
      data-testid="settings-open"
      title="Settings"
      aria-label="Open settings"
      onClick={() => openSettings()}
      className={cn(SIDEBAR_FOOTER_BUTTON, className)}
    >
      <Settings2 aria-hidden="true" className="h-4 w-4" />
    </button>
  )
}
