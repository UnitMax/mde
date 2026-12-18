/**
 * What a request to a stopped sandbox gets. Looking a sandbox up never starts it: only Start, a message or a new
 * thread does, so a reconnecting event stream cannot undo Stop.
 */
export class SandboxStoppedError extends Error {
  constructor() {
    super('The sandbox is stopped. Start it to continue.')
    this.name = 'SandboxStoppedError'
  }
}
