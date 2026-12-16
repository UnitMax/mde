/** The endpoint fake hosts report: Docker on this computer. */
export const LOCAL_DOCKER = 'unix:///var/run/docker.sock'

/**
 * Wraps a fake `run` the way real Docker answers MDE: `docker context inspect` names a local daemon, and the
 * `--host <endpoint>` MDE puts before every other subcommand is taken off before the fake sees the argv.
 */
export function localDocker<H, R>(run: (host: H, argv: string[], ...rest: never[]) => Promise<R>, endpoint: () => string = () => LOCAL_DOCKER) {
  return async (host: H, argv: string[], ...rest: never[]): Promise<R> => {
    if (argv[0] === 'docker' && argv[1] === 'context' && argv[2] === 'inspect') return { code: 0, stdout: `${endpoint()}\n`, stderr: '' } as R
    const plain = argv[0] === 'docker' && argv[1] === '--host' ? ['docker', ...argv.slice(3)] : argv
    return run(host, plain, ...rest)
  }
}

