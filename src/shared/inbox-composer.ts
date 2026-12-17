import type { InboxComposerChoice, InboxComposerState } from './types'

/** The agent and model remembered for host threads, or for sandbox threads. */
export function composerChoice(composer: InboxComposerState, sandboxed: boolean): InboxComposerChoice {
  const source = sandboxed ? composer.sandbox ?? {} : composer
  return {
    ...(source.agent ? { agent: source.agent } : {}),
    ...(source.model ? { model: source.model } : {}),
  }
}

/** Remembers the parts of a choice that are set, in the host or the sandbox slot, leaving the other slot alone. */
export function rememberChoice(composer: InboxComposerState, sandboxed: boolean, choice: InboxComposerChoice): InboxComposerState {
  const picked = {
    ...(choice.agent ? { agent: choice.agent } : {}),
    ...(choice.model ? { model: choice.model } : {}),
  }
  if (!picked.agent && !picked.model) return composer
  return sandboxed ? { ...composer, sandbox: { ...composer.sandbox, ...picked } } : { ...composer, ...picked }
}
