import { spawn } from 'child_process'
import { dirname } from 'path'

export function buildFileManagerCommand(
  filepath: string,
  platform: NodeJS.Platform = process.platform,
): { command: string; args: string[] } {
  if (platform === 'win32') {
    return { command: 'explorer.exe', args: ['/select,', filepath] }
  }
  if (platform === 'darwin') {
    return { command: 'open', args: ['-R', filepath] }
  }
  return { command: 'xdg-open', args: [dirname(filepath)] }
}

/** Resolve once the desktop process has accepted the launch request. */
function spawnDesktop(command: string, args: string[]): Promise<void> {
  return new Promise((resolveSpawn, reject) => {
    const child = spawn(command, args, {
      stdio: 'ignore',
      windowsHide: false,
      shell: false,
    })

    child.once('error', reject)
    child.once('spawn', () => {
      child.unref()
      resolveSpawn()
    })
  })
}

/** Open a file manager window with the generated image selected when supported. */
export function openInFileManager(
  filepath: string,
  platform: NodeJS.Platform = process.platform,
): Promise<void> {
  const { command, args } = buildFileManagerCommand(filepath, platform)
  return spawnDesktop(command, args)
}
