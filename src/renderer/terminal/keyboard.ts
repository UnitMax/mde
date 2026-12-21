/**
 * The input that replaces a key press in a full-screen program: a newline for the "Send a new line" key, which such
 * programs would otherwise take for a plain Enter.
 */
export function terminalKeyboardAction(newline: boolean, alternateScreen: boolean): string | null {
  return newline && alternateScreen ? '\n' : null
}
