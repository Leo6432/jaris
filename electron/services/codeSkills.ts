import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { mergeSkills, parseUserSkill, USER_SKILLS_MAX, type CodeSkill } from '../../shared/codeSkills'
import { t } from '../../shared/i18n'
import { getDataRoot } from './dataLocation'

/**
 * Étape 590 — les fiches de consignes (« skills ») du mode Code que l'utilisateur ajoute lui-même : un fichier texte
 * (.md ou .txt) par fiche, dans le dossier « code-skills » de ses données (suit « Déplacer » : OWNED_ENTRIES). Relues
 * à chaque travail : une fiche ajoutée ou corrigée sert tout de suite, sans redémarrer Jaris. Le format et le choix
 * des fiches sont dans shared/codeSkills.ts.
 */
export const CODE_SKILLS_DIR = 'code-skills'
/** Le mode d'emploi déposé dans le dossier : commence par « _ », il n'est jamais lu comme une fiche. */
const GUIDE_FILE = '_LISEZ-MOI.txt'
/** Une fiche plus lourde que ça n'est pas lue (ce n'est sans doute pas une fiche). */
const MAX_FILE_BYTES = 200_000

export function codeSkillsDir(): string {
  return join(getDataRoot(), CODE_SKILLS_DIR)
}

/** Les fiches de l'utilisateur (dossier absent ou illisible : aucune), triées par nom. */
export async function readUserSkills(dir = codeSkillsDir()): Promise<CodeSkill[]> {
  let names: string[]
  try {
    names = await readdir(dir)
  } catch {
    return []
  }
  const skills: CodeSkill[] = []
  for (const name of names.filter((entry) => /\.(md|txt)$/i.test(entry) && !entry.startsWith('_')).sort()) {
    if (skills.length >= USER_SKILLS_MAX) break
    try {
      const path = join(dir, name)
      const info = await stat(path)
      if (!info.isFile() || info.size > MAX_FILE_BYTES) continue
      const skill = parseUserSkill(name, await readFile(path, 'utf8'))
      if (skill && !skills.some((entry) => entry.id === skill.id)) skills.push(skill)
    } catch {
      // Une fiche illisible n'empêche pas les autres de servir.
    }
  }
  return skills
}

/** Toutes les fiches pour un travail : celles de l'utilisateur, puis celles fournies avec Jaris. */
export async function loadCodeSkills(): Promise<CodeSkill[]> {
  return mergeSkills(await readUserSkills())
}

/** Crée le dossier des fiches et son mode d'emploi (dans la langue de Jaris), et rend son chemin pour l'ouvrir. */
export async function ensureCodeSkillsDir(): Promise<string> {
  const dir = codeSkillsDir()
  await mkdir(dir, { recursive: true })
  // Réécrit à chaque ouverture : il suit la langue de Jaris et les fiches fournies du moment. Ce n'est pas une donnée.
  await writeFile(join(dir, GUIDE_FILE), t('code.skills.guide', { builtin: mergeSkills([]).map((entry) => entry.id).join(', ') }).replace(/\n/g, '\r\n'), 'utf8').catch(() => {})
  return dir
}
