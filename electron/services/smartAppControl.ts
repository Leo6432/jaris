import { execFile } from 'child_process'
import { join } from 'path'
import { t } from '../../shared/i18n'

/**
 * Étape 568 (deux rapports Sentry du même PC, version Store, Windows 11 : « L'Ollama de Jaris ne démarre pas », puis
 * l'installation de Python : « ImportError: DLL load failed while importing select: Une stratégie de contrôle
 * d'application a bloqué ce fichier ») : le Contrôle intelligent des applications de Windows 11 (Smart App Control).
 * D'après Microsoft (learn.microsoft.com, « Test App Signatures with Smart App Control » ; support.microsoft.com,
 * « Smart App Control has blocked part of this app ») : il « évalue les binaires au moment où ils sont chargés » et bloque
 * un fichier qui « n'est pas correctement signé » ; Off ou On est « une opération à sens unique » depuis les Paramètres ;
 * son état est la valeur `VerifiedAndReputablePolicyState` (0 = désactivé, 1 = activé, 2 = évaluation).
 *
 * Jaris télécharge des fichiers qu'il ne peut pas signer lui-même (Python et ses modules, le moteur d'Ollama) : quand le
 * contrôle est ACTIVÉ, un échec d'installation le dit, avec le chemin pour le désactiver et son avertissement. Rien
 * n'est contourné ni modifié par Jaris : la décision reste à la personne.
 */
export type SmartAppControlState = 'off' | 'on' | 'evaluation'

const POLICY_KEY = 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\CI\\Policy'
const POLICY_VALUE = 'VerifiedAndReputablePolicyState'

/** La sortie de `reg query` → l'état, `null` si la valeur est absente (Windows 10, Windows d'entreprise) ou illisible. */
export function parseSmartAppControl(regOutput: string): SmartAppControlState | null {
  const match = new RegExp(`${POLICY_VALUE}\\s+REG_DWORD\\s+0x([0-9a-f]+)`, 'i').exec(regOutput)
  if (!match) return null
  const value = Number.parseInt(match[1], 16)
  return value === 0 ? 'off' : value === 1 ? 'on' : value === 2 ? 'evaluation' : null
}

type RunText = (file: string, args: string[]) => Promise<string>

const runText: RunText = (file, args) =>
  new Promise((resolve, reject) => {
    execFile(file, args, { windowsHide: true, timeout: 10_000 }, (err, stdout) => (err ? reject(err) : resolve(String(stdout))))
  })

/** L'état du Contrôle intelligent des applications, lu dans le registre (lecture seule). `null` hors Windows ou illisible. */
export async function readSmartAppControl(platform: string = process.platform, run: RunText = runText): Promise<SmartAppControlState | null> {
  if (platform !== 'win32') return null
  try {
    const reg = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'reg.exe')
    return parseSmartAppControl(await run(reg, ['query', POLICY_KEY, '/v', POLICY_VALUE]))
  } catch {
    return null
  }
}

/**
 * Un message d'échec d'installation, complété par l'explication quand le Contrôle intelligent des applications est
 * activé (cause probable : il bloque ce que Jaris télécharge). Inchangé sinon.
 */
export async function explainIfAppControlBlocks(message: string, read: () => Promise<SmartAppControlState | null> = () => readSmartAppControl()): Promise<string> {
  const state = await read().catch(() => null)
  return state === 'on' ? `${message} ${t('setup.appControlBlocks')}` : message
}
