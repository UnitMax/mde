/** What quitting MDE does with OpenCode's background service: ask, leave it running, or stop it too. */
export const QUIT_OPENCODE_CHOICES = ['ask', 'keep', 'quit'] as const
export type QuitOpenCode = (typeof QUIT_OPENCODE_CHOICES)[number]

export interface QuitSettings {
  openCode: QuitOpenCode
}

export const isQuitOpenCode = (value: unknown): value is QuitOpenCode =>
  QUIT_OPENCODE_CHOICES.some((choice) => choice === value)
