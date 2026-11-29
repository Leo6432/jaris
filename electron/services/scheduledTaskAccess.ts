import type { ConverseRestrictions } from './assistant'
import { t } from '../../shared/i18n'

/**
 * Étape 541 : ce qu'une tâche planifiée peut faire. Elle tourne toute seule, peut-être sans personne devant le PC :
 * chercher, lire une page, se souvenir et répondre — jamais ouvrir, taper, cliquer, regarder l'écran ni éteindre le
 * PC. Une LISTE BLANCHE (comme le téléphone, phoneAccess.ts) : un outil ajouté plus tard reste interdit ici tant que
 * personne n'a décidé qu'il était sans risque.
 */
export const SCHEDULED_TASK_TOOLS: ReadonlySet<string> = new Set(['search_web', 'read_web_page', 'remember', 'recall_memory', 'get_system_stats'])

export const SCHEDULED_TASK_RESTRICTIONS: ConverseRestrictions = {
  allowedTools: SCHEDULED_TASK_TOOLS,
  note:
    "Cette demande est une tâche planifiée : elle s'exécute toute seule, à l'heure prévue, sans personne devant le PC. " +
    'Tu peux chercher sur internet, lire des pages et te souvenir, mais ni ouvrir une application, ni taper, ni cliquer, ' +
    "ni regarder l'écran. Fais la tâche et donne directement le résultat, complet, sans poser de question.",
  get refusal() {
    return t('scheduled.refusal')
  },
  journalLabel: 'tâche planifiée'
}
