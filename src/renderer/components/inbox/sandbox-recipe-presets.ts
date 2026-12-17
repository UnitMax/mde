import { SANDBOX_PROXY_HOST, SANDBOX_PROXY_PORT, type SandboxRecipe } from '@shared/sandbox'

/** Starting points for a new image recipe; the person changes them in place. */
export interface SandboxRecipePreset {
  key: string
  label: string
  description: string
  recipe: SandboxRecipe
}

const gradleProperties = [
  '# Gradle and its wrapper do not read HTTPS_PROXY; this sends them through the sandbox proxy.',
  `systemProp.http.proxyHost=${SANDBOX_PROXY_HOST}`,
  `systemProp.http.proxyPort=${SANDBOX_PROXY_PORT}`,
  `systemProp.https.proxyHost=${SANDBOX_PROXY_HOST}`,
  `systemProp.https.proxyPort=${SANDBOX_PROXY_PORT}`,
  'systemProp.http.nonProxyHosts=localhost',
  '',
].join('\n')

export const SANDBOX_RECIPE_PRESETS: SandboxRecipePreset[] = [
  {
    key: 'empty',
    label: 'Empty',
    description: 'Any Debian or Ubuntu image.',
    recipe: { id: 'custom', name: 'Custom', image: 'debian:bookworm-slim', packages: [], env: [], files: [] },
  },
  {
    key: 'go',
    label: 'Go',
    description: 'The official Go image; point GOPROXY at your module proxy.',
    recipe: {
      id: 'go',
      name: 'Go',
      image: 'golang:1-bookworm',
      packages: [],
      env: [
        { name: 'GOPROXY', value: 'https://proxy.golang.org' },
        // The Go in the image, rather than one go.mod asks to download.
        { name: 'GOTOOLCHAIN', value: 'local' },
      ],
      files: [],
    },
  },
  {
    key: 'gradle',
    label: 'Java with Gradle',
    description: 'A JDK, with Gradle sent through the sandbox proxy.',
    recipe: {
      id: 'java-gradle',
      name: 'Java (Gradle)',
      image: 'eclipse-temurin:21-jdk-noble',
      packages: ['unzip'],
      env: [],
      files: [{ path: '/home/agent/.gradle/gradle.properties', content: gradleProperties }],
    },
  },
]
