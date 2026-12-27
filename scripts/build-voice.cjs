const { execFileSync, spawnSync } = require('node:child_process')
const { join } = require('node:path')
const { createHash } = require('node:crypto')
const { cpSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } = require('node:fs')

// A regular cmd.exe launched from WSL has no Visual Studio developer PATH.
function findCmake() {
  if (process.platform !== 'win32') return 'cmake'
  for (const directory of (process.env.PATH ?? '').split(';')) {
    if (directory && existsSync(join(directory, 'cmake.exe'))) return join(directory, 'cmake.exe')
  }
  const standalone = join(process.env.ProgramFiles, 'CMake', 'bin', 'cmake.exe')
  if (existsSync(standalone)) return standalone
  const vswhere = join(process.env['ProgramFiles(x86)'], 'Microsoft Visual Studio', 'Installer', 'vswhere.exe')
  if (existsSync(vswhere)) {
    const bundled = execFileSync(vswhere, [
      '-latest', '-products', '*', '-utf8', '-find',
      'Common7\\IDE\\CommonExtensions\\Microsoft\\CMake\\CMake\\bin\\cmake.exe',
    ], { encoding: 'utf8' }).trim()
    if (bundled && existsSync(bundled)) return bundled
  }
  throw new Error('Install CMake on Windows or add C++ CMake tools for Windows in Visual Studio Installer.')
}

// A long-running WSL session can inherit an environment from before SDK installation.
// Read the persisted Windows values without changing the shell or machine environment.
function savedWindowsSdkPaths() {
  const powershell = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const result = spawnSync(powershell, ['-NoProfile', '-NonInteractive', '-Command',
    '[Console]::OutputEncoding = [Text.Encoding]::UTF8; foreach ($scope in "User","Machine") { [Environment]::GetEnvironmentVariable("VULKAN_SDK", $scope) }',
  ], { encoding: 'utf8', windowsHide: true })
  if (result.status !== 0) console.warn('Could not read the saved Windows VULKAN_SDK setting.')
  return result.stdout ?? ''
}

function windowsVulkanSdk(inherited, readSaved = savedWindowsSdkPaths) {
  const valid = (root) => root && existsSync(join(root, 'Bin', 'glslc.exe')) && existsSync(join(root, 'Lib', 'vulkan-1.lib'))
  if (valid(inherited)) return inherited
  return readSaved().trim().split(/\r?\n/).find(valid)
}

// Only Windows development builds bypass CMake. Keep the verified copy outside
// resources so every package still starts with an empty voice directory.
function cachedWindowsVoice({ source, build, destination, mode, executable, env }, compile) {
  const sdk = mode === 'gpu' ? env.VULKAN_SDK : undefined
  const tools = [executable]
  if (sdk) tools.push(join(sdk, 'Bin', 'glslc.exe'), join(sdk, 'Lib', 'vulkan-1.lib'))
  const hash = createHash('sha256')
  hash.update(JSON.stringify([
    mode, process.arch, tools.map(path => [path, statSync(path).mtimeMs]),
    env.CMAKE_GENERATOR, env.CMAKE_GENERATOR_PLATFORM, env.CMAKE_GENERATOR_TOOLSET,
    env.CC, env.CXX, env.CFLAGS, env.CXXFLAGS, env.CL, env.VCToolsVersion, env.WindowsSDKVersion,
  ]))
  hash.update(readFileSync(__filename))
  for (const name of readdirSync(source, { recursive: true }).sort()) {
    const path = join(source, name)
    if (statSync(path).isFile()) {
      hash.update(JSON.stringify(name))
      hash.update(createHash('sha256').update(readFileSync(path)).digest())
    }
  }
  const key = hash.digest('hex')
  const stamp = join(build, 'local-voice.sha256')
  const cached = join(build, 'local-voice.exe')
  const signature = () => key + ':' + createHash('sha256').update(readFileSync(cached)).digest('hex')
  const output = join(destination, 'voice.exe')
  if (existsSync(stamp) && existsSync(cached) && readFileSync(stamp, 'utf8') === signature()) {
    mkdirSync(destination, { recursive: true })
    copyFileSync(cached, output)
    console.log('Reusing Windows voice helper:', mode)
    return
  }

  rmSync(stamp, { force: true })
  compile()
  copyFileSync(output, cached)
  writeFileSync(stamp, signature())
}

// The release workflow keeps the helpers of an earlier release build whose sources were the same. Nothing but the two
// helpers is taken from there, and an incomplete copy stops the build.
function usePrebuiltVoice(from, destination, platform = process.platform) {
  const name = platform === 'win32' ? 'voice.exe' : 'voice'
  const expected = [join('cpu', name), join('gpu', name)]
  const found = existsSync(from)
    ? readdirSync(from, { recursive: true }).filter(path => !statSync(join(from, path)).isDirectory()).sort() : []
  if (JSON.stringify(found) !== JSON.stringify(expected)) {
    throw new Error('The prebuilt voice helpers must be exactly ' + expected.join(' and ') + '.')
  }
  cpSync(from, destination, { recursive: true })
}

// Run as an electron-builder hook or independently for local development.
module.exports = async function buildVoice(context) {
  if (context && context.electronPlatformName !== process.platform) {
    throw new Error('Build the voice helper on the target operating system.')
  }
  const mac = process.platform === 'darwin'
  const destination = join('resources', 'voice')
  if (process.env.MDE_VOICE_PREBUILT) {
    rmSync(destination, { force: true, recursive: true })
    usePrebuiltVoice(process.env.MDE_VOICE_PREBUILT, destination)
    console.log('Using the voice helpers of an earlier build.')
    return
  }
  const executable = findCmake()
  const localWindows = process.platform === 'win32' && (process.argv.includes('--dir') || !context)
  const env = { ...process.env }
  if (process.platform === 'win32' && env.MDE_VOICE_CPU_ONLY !== '1') {
    const sdk = windowsVulkanSdk(env.VULKAN_SDK)
    if (sdk) {
      env.VULKAN_SDK = sdk
      console.log('Voice GPU build using Vulkan SDK', sdk)
    } else {
      delete env.VULKAN_SDK
    }
  }
  const missingSdk = localWindows && !env.VULKAN_SDK && env.MDE_VOICE_CPU_ONLY !== '1'
  if (missingSdk) console.warn('Vulkan SDK unavailable. Building CPU-only voice dictation for local development.')
  const cmake = (...args) => execFileSync(executable, args, { stdio: 'inherit', env })
  rmSync(destination, { force: true, recursive: true })
  for (const mode of ['cpu', 'gpu']) {
    if (mode === 'gpu' && (missingSdk || process.env.MDE_VOICE_CPU_ONLY === '1')) break
    const build = join('node_modules', '.cache', 'voice', process.platform, mode)
    const prefix = join(destination, mode)
    const compile = () => {
      cmake('-S', 'native/voice', '-B', build, '-DCMAKE_BUILD_TYPE=Release',
        '-DTRANSCRIBE_METAL=' + (mac && mode === 'gpu' ? 'ON' : 'OFF'),
        '-DTRANSCRIBE_VULKAN=' + (!mac && mode === 'gpu' ? 'ON' : 'OFF'))
      // Serialize MSBuild projects while /MP6 parallelizes compilation within each one.
      cmake('--build', build, '--config', 'Release', '--target', 'voice', '--parallel', process.platform === 'win32' ? '1' : '6')
      cmake('--install', build, '--config', 'Release', '--prefix', prefix, '--component', 'Voice')
    }
    if (localWindows) {
      cachedWindowsVoice({ source: join('native', 'voice'), build, destination: prefix, mode, executable, env }, compile)
    } else {
      compile()
    }
  }
}
module.exports.cachedWindowsVoice = cachedWindowsVoice
module.exports.usePrebuiltVoice = usePrebuiltVoice
module.exports.windowsVulkanSdk = windowsVulkanSdk
if (require.main === module) module.exports()
