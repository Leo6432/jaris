import { homedir } from 'os'
import { join } from 'path'
import { getStorageRoot, storePackageRoot } from './storageRoot'

/**
 * Le dossier où Jaris installe ses moteurs sur la machine (environnement Python, Ollama de Jaris, moteur de dessin) —
 * hors des données de Léo (storageRoot.ts), et remplacé par une jonction quand Léo les « Déplace » (modelsLocation.ts).
 *
 * Installeur habituel : `%LOCALAPPDATA%\Jaris`, comme toujours.
 *
 * Version Store : DIRECTEMENT dans la racine de Jaris, sans aucune jonction (étape 621). Ce dossier est celui que Windows
 * efface à la désinstallation ; un raccourci laissé ailleurs (`~/.ollama/models`, `~/.cache/huggingface`…) ne mènerait plus
 * nulle part et empêcherait un autre logiciel d'y écrire (un Ollama installé plus tard, par exemple).
 *
 * Étape 500 (Léo, version Store : « [WinError 3] Le chemin d'accès spécifié est introuvable: '…\AppData\Local\Jaris\
 * python-runtime\…\INSTALLER91qogle4.tmp' -> '…\INSTALLER' ») : dans un paquet du Store, Windows range à part tout NOUVEAU
 * fichier écrit dans AppData, et le renommage de pip échouait dans cette vue fusionnée. Le dossier privé du paquet, donné
 * par son vrai chemin, n'est pas redirigé : pip y réussit (vérifié à chaque version, scripts/ci-store-uninstall.ps1).
 */
export function jarisLocalDir(
  store: boolean = process.windowsStore === true,
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir()
): string {
  // Racine introuvable (disque débranché) : le dossier du paquet, jamais un dossier que personne n'effacerait.
  if (store) return getStorageRoot() ?? storePackageRoot()
  return join(env.LOCALAPPDATA ?? env.APPDATA ?? home, 'Jaris')
}

/** Où l'Ollama de Jaris range ses modèles : l'emplacement habituel d'Ollama, ou la racine de Jaris (version Store). */
export function ollamaModelsLink(store: boolean = process.windowsStore === true): string {
  return store ? join(jarisLocalDir(true), 'ollama-models') : join(homedir(), '.ollama', 'models')
}

/**
 * Variables données aux programmes Python de la voix. Version Store : leurs modèles dans la racine de Jaris (étape 621),
 * au lieu des dossiers communs de l'utilisateur (`~/.cache`). Les autres réglages de huggingface_hub qui déplaceraient ce
 * cache sont retirés : ils l'emporteraient sur HF_HOME.
 */
export function voiceModelsEnv(env: NodeJS.ProcessEnv = process.env, store: boolean = process.windowsStore === true): NodeJS.ProcessEnv {
  if (!store) return env
  const root = jarisLocalDir(true)
  const { HF_HUB_CACHE: _hub, HUGGINGFACE_HUB_CACHE: _oldHub, HF_XET_CACHE: _xet, HF_ASSETS_CACHE: _assets, HUGGINGFACE_ASSETS_CACHE: _oldAssets, ...rest } = env
  return { ...rest, HF_HOME: join(root, 'huggingface-cache'), SUPERTONIC_CACHE_DIR: join(root, 'supertonic-cache') }
}
