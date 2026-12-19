const { execFileSync, spawnSync } = require('node:child_process')
const { join } = require('node:path')
const { existsSync, rmSync } = require('node:fs')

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

// Run as an electron-builder hook or independently for local development.
module.exports = async function buildVoice(context) {
  if (context && context.electronPlatformName !== process.platform) {
    throw new Error('Build the voice helper on the target operating system.')
  }
  const mac = process.platform === 'darwin'
  const destination = join('resources', 'voice')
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
    cmake('-S', 'native/voice', '-B', build, '-DCMAKE_BUILD_TYPE=Release',
      '-DTRANSCRIBE_METAL=' + (mac && mode === 'gpu' ? 'ON' : 'OFF'),
      '-DTRANSCRIBE_VULKAN=' + (!mac && mode === 'gpu' ? 'ON' : 'OFF'))
    // Serialize MSBuild projects while /MP6 parallelizes compilation within each one.
    cmake('--build', build, '--config', 'Release', '--target', 'voice', '--parallel', process.platform === 'win32' ? '1' : '6')
    cmake('--install', build, '--config', 'Release', '--prefix', join(destination, mode), '--component', 'Voice')
  }
}
module.exports.windowsVulkanSdk = windowsVulkanSdk
if (require.main === module) module.exports()
