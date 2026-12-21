import type { OllamaTool } from './ollama'
import { launchedAppName, openApp } from './appLauncher'
import { computerUseTask } from './computerUse'
import { rememberNote, recallNote } from './memoryStore'
import { cancelReminder, listReminders, scheduleReminder } from './reminders'
import { lookAtScreen } from './vision'
import { searchWebDetailed } from './webSearch'
import { readWebPage } from './webPage'
import { clickMouse, keyPolicy, mediaKey, pressKey, scrollWheel, typeText, waitForForegroundApp } from './inputControl'
import { appWindow, setVolume, windowsSetting } from './pcControl'
import { filesTool } from './fileTools'
import { getSystemStatsText, shutdownPc } from './systemControl'
import { generateImage, type GeneratedImage } from './imageGenerator'
import type { WebActivity } from '../../shared/ipc'
import { t } from '../../shared/i18n'
import { normalizeTaskTime, parseTaskDraft, scheduleLabel, taskDraftProblem, toolWeekday, TASK_TITLE_MAX } from '../../shared/scheduledTasks'
import { saveScheduledTask } from './scheduledTasks'

export const TOOLS: OllamaTool[] = [
  {
    type: 'function',
    function: {
      name: 'open_app',
      description:
        "Ouvre n'importe quelle application ou jeu du PC. Appelle-le toujours avec le nom demandé, même inconnu : il cherche " +
        'lui-même parmi tout ce qui est installé.',
      parameters: {
        type: 'object',
        properties: {
          app_name: { type: 'string', description: "Le nom dit par l'utilisateur" }
        },
        required: ['app_name']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'set_reminder',
      description:
        'Programme un rappel, dit et affiché au moment voulu. Délai en minutes, à calculer toi-même ("dans 2 heures" = 120 ; ' +
        `"à 18 h" = les minutes entre l'heure donnée au début de la demande et 18 h). Si l'utilisateur ne dit pas quand, ` +
        "demande-le-lui au lieu d'inventer.",
      parameters: {
        type: 'object',
        properties: {
          message: { type: 'string', description: 'Le texte du rappel' },
          delay_minutes: { type: 'number', description: 'Délai en minutes, jamais en heures' }
        },
        required: ['message', 'delay_minutes']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'look_at_screen',
      description:
        "Regarde l'écran de l'utilisateur et le décrit, ou répond à une question sur ce qui y est affiché, sans agir.",
      parameters: {
        type: 'object',
        properties: {
          question: { type: 'string', description: "Ce qu'il faut chercher sur l'écran, en français" }
        },
        required: ['question']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'search_web',
      description: "Cherche sur internet une information sur le monde, récente ou que tu ne connais pas avec certitude.",
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Les mots-clés de recherche' }
        },
        required: ['query']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'read_web_page',
      description:
        "Lit une page web en entier, quand les extraits de search_web ne suffisent pas (adresse exacte, horaire, prix...). " +
        'URL donnée par search_web, jamais inventée.',
      parameters: {
        type: 'object',
        properties: {
          url: { type: 'string' }
        },
        required: ['url']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'remember',
      description:
        "Retient pour longtemps une information sur l'utilisateur ou qu'il demande de garder. [[Titre]] dans le contenu fait " +
        'un lien vers une autre note.',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Titre court (ex: "Paul", "Préférences café")' },
          content: { type: 'string', description: 'Ce qu\'il faut retenir' },
          replace: {
            type: 'boolean',
            description:
              "true seulement si l'utilisateur corrige une information déjà notée (\"mon adresse a changé\", " +
              '"en fait ce n\'est plus…") : remplace l\'ancien contenu. Sinon, la nouvelle information s\'ajoute.'
          }
        },
        required: ['title', 'content']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'recall_memory',
      description: "Lit dans la mémoire de Jaris les notes qui parlent d'un sujet (cherche dans les titres ET dans le texte).",
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Titre exact, ou mots-clés (ex: "code wifi", "voiture")' }
        },
        required: ['title']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'type_text',
      description:
        "Tape du texte au clavier, là où est le curseur. À appeler directement quand l'utilisateur demande d'écrire ou de " +
        "taper quelque chose, sans regarder l'écran avant : il sait où il veut que ça s'écrive.",
      parameters: {
        type: 'object',
        properties: {
          text: { type: 'string', description: 'Le texte exact' }
        },
        required: ['text']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'press_key',
      description:
        'Appuie sur une touche (par exemple entrée pour valider après type_text) ou sur un raccourci.',
      parameters: {
        type: 'object',
        properties: {
          key: {
            type: 'string',
            description:
              'entrée, tab, échap, espace, retour arrière, suppr, haut, bas, gauche, droite, début, fin ; ou un raccourci, ' +
              'ex: "ctrl+c", "alt+tab"'
          }
        },
        required: ['key']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'click_mouse',
      description:
        "Clique là où est déjà le curseur. Pour un bouton ou un lien précis, utilise computer_use_task, qui le trouve à " +
        "l'écran. x et y seulement si l'utilisateur donne lui-même une position en pixels.",
      parameters: {
        type: 'object',
        properties: {
          x: { type: 'number' },
          y: { type: 'number' },
          button: { type: 'string', enum: ['left', 'right', 'double'] }
        },
        required: []
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'get_system_stats',
      description: "État actuel du PC : processeur et mémoire vive utilisés (en %), mémoire libre et température de la carte graphique.",
      parameters: { type: 'object', properties: {}, required: [] }
    }
  },
  {
    type: 'function',
    function: {
      name: 'media_control',
      description:
        'Son et lecture : volume (un appel = un cran ; « monte beaucoup » = plusieurs appels), couper le son, lecture/pause, ' +
        'piste suivante ou précédente. Volume précis : set_volume avec percent (0 à 100).',
      parameters: {
        type: 'object',
        properties: {
          action: {
            type: 'string',
            enum: ['volume_up', 'volume_down', 'mute', 'play_pause', 'next', 'previous', 'set_volume']
          },
          percent: { type: 'number' }
        },
        required: ['action']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'computer_use_task',
      description:
        "Pilote la souris et le clavier comme un humain pour atteindre un objectif : aller sur un site, cliquer un bouton ou " +
        "un lien, remplir un formulaire, envoyer un mail (messagerie déjà connectée sur le PC), chercher ou acheter sur un " +
        "site. Donne l'objectif complet en une phrase, pas les étapes : il regarde l'écran et trouve le détail lui-même.",
      parameters: {
        type: 'object',
        properties: {
          goal: {
            type: 'string',
            description:
              'ex: "Envoie un mail à jean@exemple.com avec pour objet \'Réunion\' et pour contenu \'Je confirme demain ' +
              '14h\'", "Va sur youtube.com et cherche des tutos de guitare"'
          }
        },
        required: ['goal']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'generate_image',
      description:
        "Dessine une image (illustration, photo, logo...). Seulement si l'utilisateur demande de CRÉER une image, jamais pour " +
        "regarder l'écran ou décrire une image existante.",
      parameters: {
        type: 'object',
        properties: {
          prompt: {
            type: 'string',
            description:
              "Description détaillée EN ANGLAIS (sujet, décor, style, lumière), " +
              'ex: "a ginger cat sitting on a blue sofa, realistic photo, soft daylight"'
          }
        },
        required: ['prompt']
      }
    }
  },
  // Étape 508 (Léo : « oui tout », pour les outils qui manquaient). Descriptions courtes à dessein : consignes + outils
  // doivent rester sous ~7 500 tokens estimés, sinon chaque demande passe à la fenêtre de 32 768 (ollama.ts,
  // AUTO_CONTEXT_STEPS) et le modèle prend deux fois plus de mémoire (vérifié par test-benchmark-cases).
  {
    type: 'function',
    function: {
      name: 'app_window',
      description: 'Ferme une application ouverte (comme sa croix) ou la remet au premier plan.',
      parameters: {
        type: 'object',
        properties: { action: { type: 'string', enum: ['close', 'focus'] }, app_name: { type: 'string' } },
        required: ['action', 'app_name']
      }
    }
  },
  {
    type: 'function',
    function: {
      // Étape 543 (Léo : « crée-moi une tâche planifiée tous les jours… » → un rappel unique) : la vraie tâche planifiée.
      name: 'create_scheduled_task',
      // Court exprès : chaque caractère d'outil part avec CHAQUE demande (au-delà, la fenêtre de 16 384 tokens double).
      description: "Tâche planifiée : à l'heure dite, Jaris fait seul la demande instruction. Pour ce qui se répète ; rappel unique : set_reminder.",
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          instruction: { type: 'string' },
          frequency: { type: 'string', enum: ['daily', 'weekdays', 'weekly', 'once'] },
          time: { type: 'string', description: 'HH:MM' },
          weekday: { type: 'number', description: '0=dimanche' },
          date: { type: 'string', description: 'AAAA-MM-JJ' }
        },
        required: ['title', 'instruction', 'frequency', 'time']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'manage_reminders',
      description: 'Liste les rappels programmés, ou en annule un (which : son numéro ou des mots de son message).',
      parameters: {
        type: 'object',
        properties: { action: { type: 'string', enum: ['list', 'cancel'] }, which: { type: 'string' } },
        required: ['action']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'files',
      description:
        "Fichiers de l'utilisateur (Documents, Bureau, Téléchargements, Images, Musique, Vidéos) : find cherche par " +
        'name et donne les chemins ; open ouvre ce path ; read lit ce fichier texte.',
      parameters: {
        type: 'object',
        properties: { action: { type: 'string', enum: ['find', 'open', 'read'] }, name: { type: 'string' }, path: { type: 'string' } },
        required: ['action']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'scroll',
      description: 'Fait défiler la fenêtre sous la souris (amount : crans de molette, 3 par défaut).',
      parameters: {
        type: 'object',
        properties: { direction: { type: 'string', enum: ['up', 'down'] }, amount: { type: 'number' } },
        required: ['direction']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'windows_setting',
      description:
        'Réglage de Windows. value : brightness = 0 à 100 ; dark_mode = on ou off ; open_page = wifi, bluetooth, ' +
        'display, sound, colors, battery, updates ou apps.',
      parameters: {
        type: 'object',
        properties: { setting: { type: 'string', enum: ['brightness', 'dark_mode', 'open_page'] }, value: { type: 'string' } },
        required: ['setting', 'value']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'shutdown_pc',
      description:
        "Éteint ou redémarre l'ordinateur. Irréversible : seulement si l'utilisateur l'a demandé clairement, jamais de ta " +
        'propre initiative.',
      parameters: {
        type: 'object',
        properties: {
          restart: { type: 'boolean', description: 'true = redémarrer' }
        },
        required: []
      }
    }
  }
]

/**
 * Début de la réponse d'une image réussie (court-circuit d'assistant.ts : jamais reformulée par le modèle). Le texte
 * affiché suit la langue de Jaris (`reply.imageDone`) ; cette version française reste la référence du simulateur.
 */
export const IMAGE_DONE_REPLY = 'Voilà ton image.'

/**
 * Un booléen d'outil : `true`, ou le texte "true" que renvoient certains modèles. Étape 233 : `Boolean(x)` faisait
 * de "false" (un texte non vide) un VRAI — un modèle qui écrivait `replace: "false"` effaçait la note au lieu de la
 * compléter, et `restart: "false"` redémarrait au lieu d'éteindre. Vu en relisant les outils pour le simulateur.
 */
export function toolFlag(value: unknown): boolean {
  return value === true || (typeof value === 'string' && value.trim().toLowerCase() === 'true')
}

type ReminderFireHandler = (message: string) => void
type LogHandler = (message: string) => void
/** Étape 173 : reçoit chaque image dessinée (le Chat l'affiche, la voix l'ouvre). */
export type ImageHandler = (image: GeneratedImage) => void
/** Étape 273 : une recherche web ou une page lue, pour le bloc « A cherché sur le web » du Chat. */
export type WebActivityHandler = (activity: WebActivity) => void

/**
 * Étape 543 : la tâche demandée à la voix ou dans le Chat, revérifiée comme celle de la page (parseTaskDraft). La réponse
 * est la confirmation exacte (assistant.ts la donne telle quelle) ; une demande incomplète lève la vraie raison.
 */
async function createScheduledTaskFromTool(args: Record<string, unknown>): Promise<string> {
  const weekday = args.weekday === undefined || args.weekday === null || args.weekday === '' ? undefined : toolWeekday(args.weekday)
  const candidate = {
    title: String(args.title ?? '').slice(0, TASK_TITLE_MAX),
    prompt: String(args.instruction ?? ''),
    schedule: {
      frequency: String(args.frequency ?? '').trim().toLowerCase(),
      time: normalizeTaskTime(args.time),
      ...(weekday === undefined ? {} : { weekday }),
      ...(args.date ? { date: String(args.date).trim() } : {})
    },
    enabled: true
  }
  const draft = parseTaskDraft(candidate)
  // Étape 547 (audit) : la vraie raison du refus (jour, date, rythme…), pas un message générique.
  if (!draft) throw new Error(t(taskDraftProblem(candidate) ?? 'scheduled.error.invalid'))
  await saveScheduledTask(draft)
  return t('scheduled.created', { title: draft.title, when: scheduleLabel(draft) })
}

export function createToolExecutor(
  onReminderFire: ReminderFireHandler,
  visionModel: string,
  onLog?: LogHandler,
  signal?: AbortSignal,
  onImage?: ImageHandler,
  onWebActivity?: WebActivityHandler,
  /** Étape 520 : en duel ou depuis le téléphone, toute touche pressée (press_key ET pilotage de l'écran) est seule. */
  options: { singleKeysOnly?: boolean } = {}
) {
  // Étape 346 : l'application ouverte pendant CETTE demande, tant qu'aucun texte n'y a été tapé.
  let openedApp: string | undefined
  return async function executeTool(name: string, args: Record<string, unknown>): Promise<string> {
    if (options.singleKeysOnly) return keyPolicy.run({ singleKeysOnly: true }, () => runOne(name, args))
    return runOne(name, args)
  }
  async function runOne(name: string, args: Record<string, unknown>): Promise<string> {
    switch (name) {
      case 'open_app': {
        const result = await openApp(String(args.app_name ?? ''))
        openedApp = launchedAppName(result) ?? openedApp
        return result
      }
      case 'set_reminder':
        return scheduleReminder(String(args.message ?? ''), Number(args.delay_minutes ?? 0), onReminderFire)
      case 'look_at_screen':
        return lookAtScreen(String(args.question ?? ''), visionModel, signal)
      // Étape 273 : chaque recherche et chaque page lue sont aussi signalées au Chat (bloc dépliable), en
      // échec compris — une recherche qui n'a rien donné doit se voir autant qu'une recherche réussie.
      // Étape 274 : une première fois dès le début (`pending`), pour que la question cherchée s'affiche tout de
      // suite plutôt qu'après les résultats.
      case 'search_web': {
        const query = String(args.query ?? '')
        onWebActivity?.({ kind: 'search', query, results: [], pending: true })
        try {
          const { text, sources } = await searchWebDetailed(query, undefined, signal)
          onWebActivity?.({ kind: 'search', query, results: sources })
          return text
        } catch (err) {
          onWebActivity?.({ kind: 'search', query, results: [], failed: true })
          throw err
        }
      }
      case 'read_web_page': {
        const url = String(args.url ?? '')
        onWebActivity?.({ kind: 'read', url, pending: true })
        try {
          const text = await readWebPage(url)
          // Une adresse refusée (pas http/https) revient en texte, pas en erreur : comptée comme un échec.
          onWebActivity?.({ kind: 'read', url, ...(/^https?:\/\//i.test(url) ? {} : { failed: true }) })
          return text
        } catch (err) {
          onWebActivity?.({ kind: 'read', url, failed: true })
          throw err
        }
      }
      case 'remember':
        return rememberNote(String(args.title ?? ''), String(args.content ?? ''), toolFlag(args.replace))
      case 'recall_memory':
        return recallNote(String(args.title ?? ''))
      case 'computer_use_task':
        return computerUseTask(String(args.goal ?? ''), visionModel, onLog, signal)
      case 'type_text': {
        // Étape 346 : juste après une ouverture, attendre que l'application soit au premier plan — jamais taper dans la
        // fenêtre au hasard qui a le focus. Non confirmée : rien n'est tapé, et Jaris le dit.
        if (openedApp) {
          const app = openedApp
          if (!(await waitForForegroundApp(app))) throw new Error(t('tool.typeText.notForeground', { app }))
          openedApp = undefined
        }
        return typeText(String(args.text ?? ''))
      }
      case 'press_key':
        return pressKey(String(args.key ?? ''))
      case 'click_mouse': {
        const x = args.x === undefined || args.x === null ? null : Number(args.x)
        const y = args.y === undefined || args.y === null ? null : Number(args.y)
        return clickMouse(x, y, String(args.button ?? 'left'))
      }
      case 'get_system_stats':
        return getSystemStatsText()
      case 'media_control':
        // Étape 508 : un volume précis en pourcentage.
        if (String(args.action ?? '').trim().toLowerCase() === 'set_volume') return setVolume(args.percent)
        return mediaKey(String(args.action ?? ''))
      case 'app_window':
        return appWindow(String(args.action ?? '').trim().toLowerCase(), String(args.app_name ?? ''))
      case 'create_scheduled_task':
        return createScheduledTaskFromTool(args)
      case 'manage_reminders': {
        const action = String(args.action ?? '').trim().toLowerCase()
        if (action === 'list') return listReminders()
        if (action === 'cancel') return cancelReminder(String(args.which ?? ''))
        return `Action "${action}" inconnue : list ou cancel.`
      }
      case 'files':
        return filesTool(String(args.action ?? '').trim().toLowerCase(), { name: args.name, path: args.path })
      case 'scroll':
        return scrollWheel(String(args.direction ?? ''), args.amount)
      case 'windows_setting':
        return windowsSetting(String(args.setting ?? '').trim().toLowerCase(), args.value)
      case 'generate_image': {
        const image = await generateImage(String(args.prompt ?? ''), onLog, signal)
        onImage?.(image)
        return t('reply.imageDone')
      }
      case 'shutdown_pc':
        return shutdownPc(toolFlag(args.restart))
      default:
        return `Outil inconnu : ${name}`
    }
  }
}
