import { spawn } from 'child_process'
import { realpath } from 'fs/promises'

/**
 * Arrête les programmes lancés depuis un dossier de Jaris (et seulement eux : chemin du programme comparé au dossier).
 * Étape 568 : l'Ollama de Jaris resté d'un lancement précédent ; étape 576 (Sentry : « EPERM … unlink
 * python-runtime\tools\python312.dll ») : un Python de Jaris encore ouvert (voix restée d'un lancement précédent)
 * empêchait de réinstaller Python. Le dossier est d'abord résolu (jonction vers un autre disque) : Windows donne le
 * VRAI chemin des programmes. Le chemin passe par une variable d'environnement, jamais dans le texte de la commande.
 */
export async function stopProgramsIn(folder: string): Promise<void> {
  if (process.platform !== 'win32') return
  const root = await realpath(folder).catch(() => folder)
  await new Promise<void>((resolve) => {
    const proc = spawn(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        "Get-Process | Where-Object { $_.Path -and $_.Path.StartsWith($env:JARIS_PROGRAMS_ROOT, [StringComparison]::OrdinalIgnoreCase) } | Stop-Process -Force -ErrorAction SilentlyContinue"
      ],
      { windowsHide: true, stdio: 'ignore', env: { ...process.env, JARIS_PROGRAMS_ROOT: root } }
    )
    proc.on('error', () => resolve())
    proc.on('close', () => resolve())
  })
}
