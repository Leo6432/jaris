import { shell } from 'electron'
import { t } from '../../shared/i18n'

/**
 * Étape 616 (rapport d'erreur d'un PC allemand, version Store 0.113.0 : « Failed to open: Der angegebenen Datei ist
 * keine Anwendung zugeordnet. (0x483) ») : ouvrir une page HORS de Jaris — navigateur, Microsoft Store, Paramètres de
 * Windows — peut être refusé par Windows. 0x483 = ERROR_NO_ASSOCIATION : aucune application n'est associée à cette
 * adresse (aucun navigateur par défaut, Microsoft Store ou Paramètres retirés d'un Windows « allégé »). Les boutons
 * concernés jetaient l'échec : la personne cliquait et rien ne se passait.
 *
 * Tout Jaris ouvre ces adresses par ici : l'échec devient une phrase lisible, que chaque appelant montre.
 */

const NO_ASSOCIATION = /\(0x483\)/i

/** La phrase à montrer quand Windows refuse d'ouvrir `url`. Le vrai message de Windows y reste. */
export function openFailureMessage(url: string, err: unknown): string {
  const error = (err instanceof Error ? err.message : String(err)).replace(/^Failed to open: /, '')
  if (url.startsWith('ms-windows-store:')) return t('app.launchFailed', { name: 'Microsoft Store', error })
  if (url.startsWith('ms-settings:')) return t('app.launchFailed', { name: t('outside.windowsSettings'), error })
  return NO_ASSOCIATION.test(error) ? t('browser.noDefault') : t('browser.openFailed', { error })
}

/** Ouvre `url` hors de Jaris ; rejette avec une phrase prête à afficher si Windows refuse. */
export async function openOutside(url: string): Promise<void> {
  try {
    await shell.openExternal(url)
  } catch (err) {
    throw new Error(openFailureMessage(url, err))
  }
}
