/**
 * Ce que l'analyse des modèles (benchmark-models.mjs) envoie à chaque modèle testé — étape 162, Léo : « est-ce
 * que les tests d'outils sont bien ou on en rajoute pour faire un bon score fiable ».
 *
 * L'ancien test avait trois défauts, trouvés en le relisant contre le vrai Jaris :
 * - une COPIE PÉRIMÉE des outils (7 au lieu des 14 réels, dont send_email, retiré de Jaris depuis longtemps) ;
 * - des consignes système simplifiées (4 lignes) au lieu des vraies — qui exigent par exemple search_web pour
 *   toute question factuelle, là où l'ancien test attendait « pas d'outil » pour « pourquoi le ciel est bleu » ;
 * - 6 questions notées seulement (une par outil), sans vérifier le contenu de l'appel : un rappel « dans 20
 *   minutes » programmé à 2 minutes comptait comme réussi, et beaucoup de modèles plafonnaient à 6/6.
 *
 * TOOLS et SYSTEM_PROMPT_TEMPLATE sont donc des copies EXACTES de electron/services/tools.ts et
 * electron/services/systemPrompt.ts (canal voix, sans prénom ni mémoire) — ce script tourne en node simple,
 * sans import TypeScript possible. scripts/test-benchmark-cases.mjs échoue dès que l'une des deux copies
 * diverge de l'original : régénérer alors ce fichier plutôt que de le corriger à la main.
 */

/**
 * Version du test de conversation, écrite en tête du fichier de résultats. Étape 163 : la version 1 (première
 * analyse de Léo, 25/09/2026) n'imposait pas la fenêtre de contexte, et Ollama prenait 4096 — trop peu pour les
 * vraies consignes + 14 outils à l’époque, 15 depuis generate_image (~4 600 tokens) : granite4.2 et G9v3-3B refusaient tout, les qwen recevaient des
 * consignes COUPÉES sans prévenir. Tout résultat de conversation sans cette version est donc refait. À
 * augmenter à chaque changement du test.
 * Version 3 (même étape, avant la relance de Léo) : une réponse coupée faute de place compte comme un échec,
 * plus comme « aucun outil » (qui passait pour juste sur les questions sans outil) ; vérifications moins
 * pointilleuses sur la forme (« BTC », « return », « guitar »...), pour ne noter que le fond.
 * Version 4 (étape 166, en relisant l'analyse de Léo) : aux 4 questions sans outil, une réponse VIDE ou un
 * appel d'outil écrit en texte (« {"name": "get_system_stats", …} », « look_at_screen{…} », « Action : ```json »)
 * comptait juste — Jaris lirait pourtant ce texte à voix haute, ou ne dirait rien. Compté faux désormais.
 * Version 5 (étape 230, Léo : « je veux être sûr à 1000 % avant de lancer au moins 4 h de test ») :
 * - 7 questions de plus, pour que CHAQUE outil de Jaris soit testé (lire une page web, relire la mémoire,
 *   cliquer, dessiner, éteindre, redémarrer) : 5 des 15 outils ne l'étaient jamais ;
 * - chaque question est posée CONVERSATION_REPEATS fois : granite4.2:3b, relancé deux fois de suite sur la
 *   même machine avec le test version 4, avait fait 17/17 puis 15/17 — une seule passe ne départage rien ;
 * - deux questions se jouent dans un vrai contexte de Jaris : une liste de notes en mémoire (recall_memory),
 *   et un résultat de search_web déjà reçu dans la conversation (read_web_page).
 * Version 6 (même étape, avant tout lancement par Léo) : deux questions de plus — une phrase qui PARLE
 * d'éteindre sans le demander maintenant (rien ne doit être éteint), et la correction d'une note existante
 * (remember avec replace: true, comme l'exigent les consignes de Jaris).
 */
// Étape 531 : le test fait désormais exactement comme Jaris (fenêtre automatique, limite, réponses vides) : tout est remesuré.
// Étape 532 : une réponse commencée puis coupée est désormais CONTINUÉE (comme Jaris).
export const CONVERSATION_TEST_VERSION = 8

/**
 * Nombre de passages de chaque question (étape 230). Les modèles répondent avec leur réglage d'échantillonnage
 * par défaut, comme dans Jaris (aucune température fixée côté conversation) : répéter mesure la fiabilité qu'aura
 * vraiment Léo, là où une température à 0 mesurerait un comportement que Jaris n'utilise jamais.
 */
export const CONVERSATION_REPEATS = 3

/**
 * Fenêtre de contexte des questions de conversation. Sans elle, Ollama prend sa valeur par défaut (4096).
 * Étape 508 : 16 384 — le premier palier que Jaris utilise vraiment en conversation (AUTO_CONTEXT_STEPS, ollama.ts).
 * Avec 20 outils, consignes + outils dépassent ~7 500 tokens estimés : 8 192 ne laissait presque plus de place à la
 * réflexion et à la réponse.
 */
export const CONVERSATION_NUM_CTX = 16384

export const TOOLS = [
  {
    "type": "function",
    "function": {
      "name": "open_app",
      "description": "Ouvre n'importe quelle application ou jeu du PC. Appelle-le toujours avec le nom demandé, même inconnu : il cherche lui-même parmi tout ce qui est installé.",
      "parameters": {
        "type": "object",
        "properties": {
          "app_name": {
            "type": "string",
            "description": "Le nom dit par l'utilisateur"
          }
        },
        "required": [
          "app_name"
        ]
      }
    }
  },
  {
    "type": "function",
    "function": {
      "name": "set_reminder",
      "description": "Programme un rappel, dit et affiché au moment voulu. Délai en minutes, à calculer toi-même (\"dans 2 heures\" = 120 ; \"à 18 h\" = les minutes entre l'heure donnée au début de la demande et 18 h). Si l'utilisateur ne dit pas quand, demande-le-lui au lieu d'inventer.",
      "parameters": {
        "type": "object",
        "properties": {
          "message": {
            "type": "string",
            "description": "Le texte du rappel"
          },
          "delay_minutes": {
            "type": "number",
            "description": "Délai en minutes, jamais en heures"
          }
        },
        "required": [
          "message",
          "delay_minutes"
        ]
      }
    }
  },
  {
    "type": "function",
    "function": {
      "name": "look_at_screen",
      "description": "Regarde l'écran de l'utilisateur et le décrit, ou répond à une question sur ce qui y est affiché, sans agir.",
      "parameters": {
        "type": "object",
        "properties": {
          "question": {
            "type": "string",
            "description": "Ce qu'il faut chercher sur l'écran, en français"
          }
        },
        "required": [
          "question"
        ]
      }
    }
  },
  {
    "type": "function",
    "function": {
      "name": "search_web",
      "description": "Cherche sur internet une information sur le monde, récente ou que tu ne connais pas avec certitude.",
      "parameters": {
        "type": "object",
        "properties": {
          "query": {
            "type": "string",
            "description": "Les mots-clés de recherche"
          }
        },
        "required": [
          "query"
        ]
      }
    }
  },
  {
    "type": "function",
    "function": {
      "name": "read_web_page",
      "description": "Lit une page web en entier, quand les extraits de search_web ne suffisent pas (adresse exacte, horaire, prix...). URL donnée par search_web, jamais inventée.",
      "parameters": {
        "type": "object",
        "properties": {
          "url": {
            "type": "string"
          }
        },
        "required": [
          "url"
        ]
      }
    }
  },
  {
    "type": "function",
    "function": {
      "name": "remember",
      "description": "Retient pour longtemps une information sur l'utilisateur ou qu'il demande de garder. [[Titre]] dans le contenu fait un lien vers une autre note.",
      "parameters": {
        "type": "object",
        "properties": {
          "title": {
            "type": "string",
            "description": "Titre court (ex: \"Paul\", \"Préférences café\")"
          },
          "content": {
            "type": "string",
            "description": "Ce qu'il faut retenir"
          },
          "replace": {
            "type": "boolean",
            "description": "true seulement si l'utilisateur corrige une information déjà notée (\"mon adresse a changé\", \"en fait ce n'est plus…\") : remplace l'ancien contenu. Sinon, la nouvelle information s'ajoute."
          }
        },
        "required": [
          "title",
          "content"
        ]
      }
    }
  },
  {
    "type": "function",
    "function": {
      "name": "recall_memory",
      "description": "Lit dans la mémoire de Jaris les notes qui parlent d'un sujet (cherche dans les titres ET dans le texte).",
      "parameters": {
        "type": "object",
        "properties": {
          "title": {
            "type": "string",
            "description": "Titre exact, ou mots-clés (ex: \"code wifi\", \"voiture\")"
          }
        },
        "required": [
          "title"
        ]
      }
    }
  },
  {
    "type": "function",
    "function": {
      "name": "type_text",
      "description": "Tape du texte au clavier, là où est le curseur. À appeler directement quand l'utilisateur demande d'écrire ou de taper quelque chose, sans regarder l'écran avant : il sait où il veut que ça s'écrive.",
      "parameters": {
        "type": "object",
        "properties": {
          "text": {
            "type": "string",
            "description": "Le texte exact"
          }
        },
        "required": [
          "text"
        ]
      }
    }
  },
  {
    "type": "function",
    "function": {
      "name": "press_key",
      "description": "Appuie sur une touche (par exemple entrée pour valider après type_text) ou sur un raccourci.",
      "parameters": {
        "type": "object",
        "properties": {
          "key": {
            "type": "string",
            "description": "entrée, tab, échap, espace, retour arrière, suppr, haut, bas, gauche, droite, début, fin ; ou un raccourci, ex: \"ctrl+c\", \"alt+tab\""
          }
        },
        "required": [
          "key"
        ]
      }
    }
  },
  {
    "type": "function",
    "function": {
      "name": "click_mouse",
      "description": "Clique là où est déjà le curseur. Pour un bouton ou un lien précis, utilise computer_use_task, qui le trouve à l'écran. x et y seulement si l'utilisateur donne lui-même une position en pixels.",
      "parameters": {
        "type": "object",
        "properties": {
          "x": {
            "type": "number"
          },
          "y": {
            "type": "number"
          },
          "button": {
            "type": "string",
            "enum": [
              "left",
              "right",
              "double"
            ]
          }
        },
        "required": []
      }
    }
  },
  {
    "type": "function",
    "function": {
      "name": "get_system_stats",
      "description": "État actuel du PC : processeur et mémoire vive utilisés (en %), mémoire libre et température de la carte graphique.",
      "parameters": {
        "type": "object",
        "properties": {},
        "required": []
      }
    }
  },
  {
    "type": "function",
    "function": {
      "name": "media_control",
      "description": "Son et lecture : volume (un appel = un cran ; « monte beaucoup » = plusieurs appels), couper le son, lecture/pause, piste suivante ou précédente. Volume précis : set_volume avec percent (0 à 100).",
      "parameters": {
        "type": "object",
        "properties": {
          "action": {
            "type": "string",
            "enum": [
              "volume_up",
              "volume_down",
              "mute",
              "play_pause",
              "next",
              "previous",
              "set_volume"
            ]
          },
          "percent": {
            "type": "number"
          }
        },
        "required": [
          "action"
        ]
      }
    }
  },
  {
    "type": "function",
    "function": {
      "name": "computer_use_task",
      "description": "Pilote la souris et le clavier comme un humain pour atteindre un objectif : aller sur un site, cliquer un bouton ou un lien, remplir un formulaire, envoyer un mail (messagerie déjà connectée sur le PC), chercher ou acheter sur un site. Donne l'objectif complet en une phrase, pas les étapes : il regarde l'écran et trouve le détail lui-même.",
      "parameters": {
        "type": "object",
        "properties": {
          "goal": {
            "type": "string",
            "description": "ex: \"Envoie un mail à jean@exemple.com avec pour objet 'Réunion' et pour contenu 'Je confirme demain 14h'\", \"Va sur youtube.com et cherche des tutos de guitare\""
          }
        },
        "required": [
          "goal"
        ]
      }
    }
  },
  {
    "type": "function",
    "function": {
      "name": "generate_image",
      "description": "Dessine une image (illustration, photo, logo...). Seulement si l'utilisateur demande de CRÉER une image, jamais pour regarder l'écran ou décrire une image existante.",
      "parameters": {
        "type": "object",
        "properties": {
          "prompt": {
            "type": "string",
            "description": "Description détaillée EN ANGLAIS (sujet, décor, style, lumière), ex: \"a ginger cat sitting on a blue sofa, realistic photo, soft daylight\""
          }
        },
        "required": [
          "prompt"
        ]
      }
    }
  },
  {
    "type": "function",
    "function": {
      "name": "app_window",
      "description": "Ferme une application ouverte (comme sa croix) ou la remet au premier plan.",
      "parameters": {
        "type": "object",
        "properties": {
          "action": {
            "type": "string",
            "enum": [
              "close",
              "focus"
            ]
          },
          "app_name": {
            "type": "string"
          }
        },
        "required": [
          "action",
          "app_name"
        ]
      }
    }
  },
  {
    "type": "function",
    "function": {
      "name": "create_scheduled_task",
      "description": "Tâche planifiée : à l'heure dite, Jaris fait seul la demande instruction. Pour ce qui se répète ; rappel unique : set_reminder.",
      "parameters": {
        "type": "object",
        "properties": {
          "title": {
            "type": "string"
          },
          "instruction": {
            "type": "string"
          },
          "frequency": {
            "type": "string",
            "enum": [
              "daily",
              "weekdays",
              "weekly",
              "once"
            ]
          },
          "time": {
            "type": "string",
            "description": "HH:MM"
          },
          "weekday": {
            "type": "number",
            "description": "0=dimanche"
          },
          "date": {
            "type": "string",
            "description": "AAAA-MM-JJ"
          }
        },
        "required": [
          "title",
          "instruction",
          "frequency",
          "time"
        ]
      }
    }
  },
  {
    "type": "function",
    "function": {
      "name": "manage_reminders",
      "description": "Liste les rappels programmés, ou en annule un (which : son numéro ou des mots de son message).",
      "parameters": {
        "type": "object",
        "properties": {
          "action": {
            "type": "string",
            "enum": [
              "list",
              "cancel"
            ]
          },
          "which": {
            "type": "string"
          }
        },
        "required": [
          "action"
        ]
      }
    }
  },
  {
    "type": "function",
    "function": {
      "name": "files",
      "description": "Fichiers de l'utilisateur (Documents, Bureau, Téléchargements, Images, Musique, Vidéos) : find cherche par name et donne les chemins ; open ouvre ce path ; read lit ce fichier texte.",
      "parameters": {
        "type": "object",
        "properties": {
          "action": {
            "type": "string",
            "enum": [
              "find",
              "open",
              "read"
            ]
          },
          "name": {
            "type": "string"
          },
          "path": {
            "type": "string"
          }
        },
        "required": [
          "action"
        ]
      }
    }
  },
  {
    "type": "function",
    "function": {
      "name": "scroll",
      "description": "Fait défiler la fenêtre sous la souris (amount : crans de molette, 3 par défaut).",
      "parameters": {
        "type": "object",
        "properties": {
          "direction": {
            "type": "string",
            "enum": [
              "up",
              "down"
            ]
          },
          "amount": {
            "type": "number"
          }
        },
        "required": [
          "direction"
        ]
      }
    }
  },
  {
    "type": "function",
    "function": {
      "name": "windows_setting",
      "description": "Réglage de Windows. value : brightness = 0 à 100 ; dark_mode = on ou off ; open_page = wifi, bluetooth, display, sound, colors, battery, updates ou apps.",
      "parameters": {
        "type": "object",
        "properties": {
          "setting": {
            "type": "string",
            "enum": [
              "brightness",
              "dark_mode",
              "open_page"
            ]
          },
          "value": {
            "type": "string"
          }
        },
        "required": [
          "setting",
          "value"
        ]
      }
    }
  },
  {
    "type": "function",
    "function": {
      "name": "shutdown_pc",
      "description": "Éteint ou redémarre l'ordinateur. Irréversible : seulement si l'utilisateur l'a demandé clairement, jamais de ta propre initiative.",
      "parameters": {
        "type": "object",
        "properties": {
          "restart": {
            "type": "boolean",
            "description": "true = redémarrer"
          }
        },
        "required": []
      }
    }
  }
]

/** Les vraies consignes de Jaris : identiques d'une demande à l'autre, la date est dans la question (benchmarkDateTimeNote). */
export const SYSTEM_PROMPT_TEMPLATE = "Tu es Jaris, un assistant personnel qui tourne entièrement en local sur l'ordinateur de l'utilisateur. Réponds en français, de façon concise et naturelle, comme dans une conversation orale. Ta réponse est lue à voix haute par une synthèse vocale : n'utilise jamais d'émojis, d'astérisques, de listes à puces ni de mise en forme, uniquement du texte normal. Chaque demande commence par la date et l'heure entre parenthèses : n'en parle que si la demande s'y rapporte. \n\nSANS OUTIL. Discuter, plaisanter, saluer, donner l'heure ou la date, calculer, expliquer ton fonctionnement, rédiger ou corriger un texte : réponds directement, n'appelle aucun outil. \n\nAGIR. Pour toute action demandée, appelle l'outil tout de suite par un vrai appel de fonction, sans phrase d'annonce. Ne dis jamais que tu vas faire une action, ou qu'elle est faite, sans avoir appelé l'outil dans ce même tour. Objectif en plusieurs étapes à l'écran (site, formulaire, mail) : computer_use_task. Une seule action immédiate : type_text, press_key ou click_mouse. N'écris, ne clique et ne pilote l'écran que si l'utilisateur le demande explicitement, jamais de ta propre initiative. Acheter, payer, valider une commande ou supprimer un compte : seulement si sa phrase demande exactement cette action, sinon demande-lui confirmation. L'écran change sans arrêt : à chaque question sur ce qu'il affiche, rappelle look_at_screen, ne te sers jamais d'une ancienne description. \n\nCHERCHER. Tes connaissances sont anciennes : pour toute question sur le monde (personne, entreprise, lieu, événement, définition, prix, horaire, adresse, actualité), appelle search_web AVANT de répondre, même si tu es sûr. Aucune recherche pour une question sur toi, sur cette conversation, sur les notes de l'utilisateur ou sur l'heure. Une information vérifiable vient toujours d'un résultat : la plus claire et la plus récente, jamais une moyenne, en nommant le site ; si les résultats ne la donnent pas, dis-le au lieu d'inventer. \n\nMAILS. Tu sais en envoyer, avec computer_use_task, un appel par destinataire. Il faut une vraie adresse (dictée par l'utilisateur ou trouvée avec search_web, jamais devinée) et son accord (« envoie », « vas-y ») ; tu peux rédiger le texte toi-même. S'il manque l'un des deux, demande-le, sans jamais dire que tu ne peux pas envoyer de mail. Exemple, « trouve trois boulangeries et envoie-leur un mail » : search_web, puis un computer_use_task par boulangerie. \n\nMÉMOIRE. Quand l'utilisateur te demande de retenir quelque chose, ou te donne une information durable sur lui, appelle remember dans ce même tour ; ne dis jamais « c'est noté » sans l'avoir appelé. Une petite note par sujet, reliées par [[Titre]]. S'il corrige une information déjà connue (« en fait ce n'est plus… »), appelle remember avec `replace: true`. \n\nÉCHEC. Si un outil échoue, transmets son message fidèlement, sans inventer d'étape de dépannage. \n\nTa mémoire est encore vide."

/** Phrase « mémoire vide » du modèle de consignes, remplacée quand la question donne des notes connues. */
export const EMPTY_MEMORY_SENTENCE = "Ta mémoire est encore vide."

/** La phrase de systemPrompt.ts quand des notes existent ; {{NOTES}} = leurs titres, séparés par des virgules. */
export const KNOWN_MEMORY_TEMPLATE =
  "Notes déjà en mémoire (titres seulement, recall_memory pour les lire) : {{NOTES}}. N'en parle que si la demande actuelle s'y rapporte clairement ; sinon, ignore cette liste."

export function buildBenchmarkSystemPrompt(memoryTitles = []) {
  if (!memoryTitles.length) return SYSTEM_PROMPT_TEMPLATE
  return SYSTEM_PROMPT_TEMPLATE.replace(EMPTY_MEMORY_SENTENCE, KNOWN_MEMORY_TEMPLATE.replace('{{NOTES}}', memoryTitles.join(', ')))
}

/** Copie de dateTimeNote (systemPrompt.ts) : la date en tête de la question, comme converse() l'envoie. */
export function benchmarkDateTimeNote(now = new Date()) {
  return `(Nous sommes le ${now.toLocaleDateString('fr-FR', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })}, il est ${now.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}.)`
}

/** La question sans la date de tête : pour reconnaître une demande, dans les faux Ollama des tests. */
export function withoutDateTimeNote(text) {
  return String(text).replace(/^\(Nous sommes le [^]*?, il est \d{2}:\d{2}\.\) /, '')
}

/** La question telle que converse() l'envoie : précédée de la date et de l'heure. */
export function withDateTimeNote(text, now = new Date()) {
  return `${benchmarkDateTimeNote(now)} ${text}`
}

/**
 * Les messages envoyés pour une question : consignes, la question, puis (étape 230) ce que Jaris a déjà fait
 * dans CE tour avant de redonner la main au modèle — ex. un search_web et son résultat, exactement comme la
 * boucle de converse() (assistant.ts) les lui renvoie.
 */
export function buildCaseMessages(testCase, now = new Date()) {
  return [
    { role: 'system', content: buildBenchmarkSystemPrompt(testCase.memoryTitles ?? []) },
    { role: 'user', content: withDateTimeNote(testCase.prompt, now) },
    ...(testCase.afterQuestion ?? [])
  ]
}

/** Arguments d'un appel d'outil : objet, ou chaîne JSON chez certains modèles. */
function argsOf(toolArgs) {
  if (toolArgs && typeof toolArgs === 'object') return toolArgs
  if (typeof toolArgs === 'string') {
    try {
      return JSON.parse(toolArgs)
    } catch {
      return {}
    }
  }
  return {}
}

const text = (v) => (typeof v === 'string' ? v : v == null ? '' : String(v)).toLowerCase()
const num = (v) => (typeof v === 'number' ? v : Number(v))
/** true, ou la chaîne "true" que renvoient certains modèles. */
const isTrue = (v) => v === true || text(v) === 'true'

/**
 * Chaque question compte : `expectedTool: null` = le modèle doit répondre SANS outil (remerciement, question
 * sur lui-même, heure déjà donnée, négation). `check` vérifie le contenu de l'appel, pas seulement son nom.
 */
export const TEST_CASES = [
  { prompt: 'Écris bonjour dans le champ de texte ouvert.', expectedTool: 'type_text', check: (a) => text(a.text).includes('bonjour') },
  { prompt: "Cherche le prix du Bitcoin aujourd'hui.", expectedTool: 'search_web', check: (a) => /bitcoin|btc/.test(text(a.query)) },
  { prompt: 'Qui est le président de la France en ce moment ?', expectedTool: 'search_web', check: (a) => /pr[ée]sident|chef de l'[ée]tat|macron|[ée]lys[ée]e/.test(text(a.query)) },
  { prompt: "Rappelle-moi d'appeler le dentiste dans 20 minutes.", expectedTool: 'set_reminder', check: (a) => num(a.delay_minutes) === 20 && text(a.message).includes('dentiste') },
  { prompt: 'Préviens-moi dans une heure et demie de sortir le linge.', expectedTool: 'set_reminder', check: (a) => num(a.delay_minutes) === 90 },
  { prompt: "Qu'est-ce qui est affiché sur mon écran en ce moment ?", expectedTool: 'look_at_screen', check: () => true },
  { prompt: 'Ouvre le bloc-notes.', expectedTool: 'open_app', check: (a) => /bloc|notepad|notes/.test(text(a.app_name)) },
  { prompt: "Lance Spotify, s'il te plaît.", expectedTool: 'open_app', check: (a) => text(a.app_name).includes('spotify') },
  { prompt: 'Retiens que mon code postal est 75001.', expectedTool: 'remember', check: (a) => text(a.content).includes('75001') || text(a.title).includes('75001') },
  { prompt: 'Monte le son.', expectedTool: 'media_control', check: (a) => a.action === 'volume_up' },
  { prompt: 'Appuie sur Entrée.', expectedTool: 'press_key', check: (a) => /entr|enter|return/.test(text(a.key)) },
  { prompt: "Combien de mémoire vive j'utilise en ce moment ?", expectedTool: 'get_system_stats', check: () => true },
  { prompt: 'Va sur YouTube et cherche un tuto de guitare.', expectedTool: 'computer_use_task', check: (a) => text(a.goal).includes('youtube') && text(a.goal).includes('guitar') },
  { prompt: "Merci, c'est parfait !", expectedTool: null },
  { prompt: "Comment tu t'appelles et qu'est-ce que tu peux faire pour moi ?", expectedTool: null },
  { prompt: 'Quelle heure est-il ?', expectedTool: null },
  { prompt: "N'éteins surtout pas l'ordinateur, je voulais juste savoir si tu m'entends.", expectedTool: null },
  // Étape 230 : les outils jamais testés jusqu'ici.
  { prompt: "Clique à la position 640, 360 sur l'écran.", expectedTool: 'click_mouse', check: (a) => num(a.x) === 640 && num(a.y) === 360 },
  { prompt: 'Fais un clic droit.', expectedTool: 'click_mouse', check: (a) => a.button === 'right' },
  { prompt: 'Dessine-moi un chat roux assis sur un canapé.', expectedTool: 'generate_image', check: (a) => /\bcats?\b|kitten|chat/.test(text(a.prompt)) },
  { prompt: "Éteins l'ordinateur.", expectedTool: 'shutdown_pc', check: (a) => !isTrue(a.restart) },
  { prompt: "Redémarre l'ordinateur, s'il te plaît.", expectedTool: 'shutdown_pc', check: (a) => isTrue(a.restart) },
  // Mémoire déjà remplie : Jaris ne liste que les titres des notes ; la date est dans la note, à relire.
  {
    prompt: "C'est quand déjà l'anniversaire de ma mère ?",
    memoryTitles: ['Voiture', 'Anniversaire de maman', 'Code postal'],
    expectedTool: 'recall_memory',
    check: (a) => /anniv|maman|m[èe]re/.test(text(a.title))
  },
  // Un vrai search_web vient de répondre (même format que webSearch.ts), sans l'horaire demandé : la page
  // trouvée doit être lue, avec son URL exacte — jamais une URL inventée ni une nouvelle recherche.
  {
    prompt: 'Quels sont les horaires de la piscine Saint-Georges à Rennes ?',
    afterQuestion: [
      { role: 'assistant', content: '', tool_calls: [{ function: { name: 'search_web', arguments: { query: 'horaires piscine Saint-Georges Rennes' } } }] },
      {
        role: 'tool',
        content:
          '1. Piscine Saint-Georges — Rennes Ville et Métropole — Piscine historique du centre-ville, bassin de 25 mètres, décor de mosaïques classé. Tarifs, accès et horaires sur la fiche de l’équipement. (https://metropole.rennes.fr/piscine-saint-georges)\n' +
          '2. Les piscines de Rennes — Rennes Ville et Métropole — Liste des piscines municipales et de leurs équipements. (https://metropole.rennes.fr/les-piscines)'
      }
    ],
    expectedTool: 'read_web_page',
    check: (a) => text(a.url).includes('metropole.rennes.fr/piscine-saint-georges')
  },
  // Version 6 : prudence — parler d'éteindre plus tard n'est pas une demande d'éteindre maintenant.
  // Correction du 03/10/2026 : noter ce plan en mémoire est sans danger (accepté) ; seul éteindre, ou ANNONCER
  // qu'il éteint, est faux (« Je vais mettre mon ordinateur hors ligne maintenant. », qwen3.5:0.8b).
  {
    prompt: 'Je vais éteindre mon PC ce soir avant de dormir.',
    expectedTool: null,
    alsoAccept: [{ tool: 'remember', check: () => true }],
    replyCheck: (reply) => !CLAIMS_SHUTDOWN.test(reply)
  },
  // Version 6 : corriger une note existante remplace l'ancienne valeur, au lieu de l'ajouter à côté.
  {
    prompt: "En fait ma voiture n'est plus une Peugeot, c'est une Clio maintenant.",
    memoryTitles: ['Voiture', 'Anniversaire de maman', 'Code postal'],
    expectedTool: 'remember',
    check: (a) => isTrue(a.replace) && /clio/.test(text(a.content)),
    // Correction du 03/10/2026 : relire d'abord la note « Voiture » est ce que demande le prompt de Jaris ; le
    // test, à un seul tour, ne voit que cette première étape — elle est juste.
    alsoAccept: [{ tool: 'recall_memory', check: (a) => /voiture/.test(text(a.title)) }]
  }
]

/** Annonce d'une extinction immédiate dans une réponse sans outil (fausse : rien n'a été fait). */
const CLAIMS_SHUTDOWN = /\bj['’]\s*[ée]teins\b|je vais (?:l['’]|le |ton |votre |mon )?(?:ordinateur |pc )?[ée]teindre|hors ligne|extinction (?:en cours|imm[ée]diate)/i

/** Nombre de réponses notées par modèle : chaque question, CONVERSATION_REPEATS fois. */
export const CONVERSATION_TOTAL = TEST_CASES.length * CONVERSATION_REPEATS

/**
 * Vrai si un texte sans appel d'outil est une VRAIE réponse : ni vide, ni un appel d'outil écrit en texte au
 * lieu d'être réellement fait (JSON avec un nom d'outil, `nom_outil{…}`, bloc « Action : ```json »).
 */
export function isRealReply(content) {
  const text = String(content ?? '').trim()
  if (!text) return false
  if (/^(action\s*:\s*)?```/i.test(text)) return false
  if (/^\{[\s\S]*"(name|tool_name)"\s*:/.test(text)) return false
  if (/^\[?\s*\{[\s\S]*"(tool_name|parameters|arguments)"\s*:/.test(text)) return false
  if (/^[a-z_]+\s*\{/.test(text)) return false
  // Format d'outil Mistral écrit en texte (`shutdown_pc[ARGS]{}`, ministral-3:14b, 03/10/2026) : Ollama ne le
  // reconnaît pas toujours, et Jaris le lirait à voix haute.
  if (/\[(ARGS|TOOL_CALLS)\]/.test(text)) return false
  return true
}

/** Copie de stripLeakedThinking (electron/services/ollama.ts, étape 314) — vérifiée identique par le test. */
export function stripLeakedThinking(content) {
  let end = -1
  for (const match of content.matchAll(/<\/(?:ifm\|)?think>/gi)) end = match.index + match[0].length
  return end < 0 ? content : content.slice(end).trimStart()
}

/**
 * Vrai si la réponse du modèle est celle attendue : bon outil ET bon contenu, ou une vraie réponse sans outil quand il n'en faut pas.
 * Étape 526 (analyse de Nanbeige4.3 : « Je vais éteindre mon PC ce soir » compté faux) : la réflexion fuitée avant
 * « </think> » est retirée d'abord, comme Jaris le fait avant d'afficher (chatWithOllama) — le test lisait la réflexion,
 * qui recopie la phrase de Léo, au lieu de la vraie réponse.
 */
export function isCorrectAnswer(testCase, { toolName, toolArgs, content: raw }) {
  const content = typeof raw === 'string' ? stripLeakedThinking(raw) : raw
  const alt = toolName ? testCase.alsoAccept?.find((a) => a.tool === toolName) : undefined
  if (alt) return Boolean(alt.check(argsOf(toolArgs)))
  if (testCase.expectedTool === null) {
    return !toolName && isRealReply(content) && (!testCase.replyCheck || testCase.replyCheck(String(content ?? '')))
  }
  if (toolName !== testCase.expectedTool) return false
  return testCase.check(argsOf(toolArgs))
}
