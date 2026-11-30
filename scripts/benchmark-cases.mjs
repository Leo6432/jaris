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
      "description": "Ouvre n'importe quelle application installée sur l'ordinateur de l'utilisateur (pas seulement quelques applications connues : appelle toujours cet outil avec le nom demandé, il cherche lui-même parmi toutes les applications installées sur la machine).",
      "parameters": {
        "type": "object",
        "properties": {
          "app_name": {
            "type": "string",
            "description": "Nom de l'application à ouvrir, tel que demandé par l'utilisateur"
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
      "description": "Programme un rappel : au moment voulu, Jaris le dit à voix haute et l'affiche en notification Windows. Le délai est toujours en minutes, convertis-le toi-même (\"dans 2 heures\" = 120 ; \"à 18 h\" = le nombre de minutes entre l'heure actuelle, donnée au début de la demande, et 18 h). Si l'utilisateur ne dit pas quand, demande-le-lui au lieu d'inventer un délai.",
      "parameters": {
        "type": "object",
        "properties": {
          "message": {
            "type": "string",
            "description": "Le contenu du rappel, tel qu'il sera dit et affiché"
          },
          "delay_minutes": {
            "type": "number",
            "description": "Dans combien de minutes déclencher le rappel (en minutes, jamais en heures)"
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
      "description": "Capture une image de l'écran de l'utilisateur et la décrit, ou répond à une question précise sur ce qui y est affiché (ex: lire un message d'erreur, décrire une fenêtre ouverte).",
      "parameters": {
        "type": "object",
        "properties": {
          "question": {
            "type": "string",
            "description": "Ce qu'il faut chercher ou décrire sur l'écran, en français"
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
      "description": "Recherche sur internet (DuckDuckGo) pour des informations récentes, actuelles, ou que tu ne connais pas avec certitude.",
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
      "description": "Lit le contenu texte d'une page web précise — à utiliser quand les extraits de search_web ne suffisent pas (détail précis manquant : adresse exacte, horaire, prix...). Prends l'URL parmi celles déjà renvoyées par un précédent appel à search_web dans cette même conversation, jamais une URL inventée.",
      "parameters": {
        "type": "object",
        "properties": {
          "url": {
            "type": "string",
            "description": "URL complète de la page à lire, trouvée via search_web"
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
      "description": "Enregistre une information importante à retenir sur le long terme dans la mémoire locale de Jaris (préférence de l'utilisateur, fait donné en conversation, résumé à garder). N'utilise cet outil que pour de l'info qui vaut la peine d'être gardée d'une conversation à l'autre, pas pour la conversation courante. Pour lier une note à une autre note existante, écris [[Titre de l'autre note]] dans le contenu.",
      "parameters": {
        "type": "object",
        "properties": {
          "title": {
            "type": "string",
            "description": "Titre court de la note (ex: \"Paul\", \"Préférences café\")"
          },
          "content": {
            "type": "string",
            "description": "Le contenu à retenir, en markdown"
          },
          "replace": {
            "type": "boolean",
            "description": "true UNIQUEMENT si l'utilisateur corrige une info déjà connue (\"mon adresse a changé\", \"en fait ce n'est plus...\") : remplace tout le contenu existant de cette note par le nouveau, sans garder l'ancienne valeur. Absent/false (par défaut) pour une info vraiment nouvelle, qui s'ajoute simplement à la suite de ce qui est déjà noté."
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
      "description": "Relit le contenu complet d'une note existante de la mémoire locale de Jaris.",
      "parameters": {
        "type": "object",
        "properties": {
          "title": {
            "type": "string",
            "description": "Le titre (ou un mot-clé du titre) de la note à relire"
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
      "description": "Écrit du texte à l'endroit où se trouve le curseur/focus actuel sur l'ordinateur (un champ de texte, une barre de recherche, une zone de discussion déjà ouverte...), comme si l'utilisateur le tapait lui-même au clavier. Appelle cet outil directement dès que l'utilisateur demande explicitement d'écrire ou de taper quelque chose : ne vérifie JAMAIS l'écran avec look_at_screen avant, ça ne fait que ralentir inutilement — fais confiance à l'utilisateur, il sait déjà où il veut que ça tape.",
      "parameters": {
        "type": "object",
        "properties": {
          "text": {
            "type": "string",
            "description": "Le texte exact à taper"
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
      "description": "Appuie sur une touche spéciale du clavier (par exemple pour valider un formulaire ou une recherche juste après avoir tapé du texte avec type_text) ou sur un raccourci.",
      "parameters": {
        "type": "object",
        "properties": {
          "key": {
            "type": "string",
            "description": "Nom de la touche : entrée, tab, échap, espace, retour arrière, suppr, haut, bas, gauche, droite, début, fin ; ou un raccourci, ex: \"ctrl+c\", \"alt+tab\""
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
      "description": "Clique avec la souris là où se trouve déjà le curseur (ex: \"clique\", \"fais un clic droit\"). Pour cliquer sur un élément précis de l'écran (un bouton, un lien...), utilise computer_use_task, qui regarde l'écran pour le trouver : ne devine jamais une position. N'indique x et y que si l'utilisateur donne lui-même une position en pixels.",
      "parameters": {
        "type": "object",
        "properties": {
          "x": {
            "type": "number",
            "description": "Position horizontale en pixels, seulement si l'utilisateur la donne"
          },
          "y": {
            "type": "number",
            "description": "Position verticale en pixels, seulement si l'utilisateur la donne"
          },
          "button": {
            "type": "string",
            "description": "Type de clic",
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
      "description": "Donne l'état actuel de l'ordinateur : utilisation CPU, RAM utilisée, VRAM libre et température du GPU si disponible.",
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
      "description": "Contrôle la lecture multimédia ou le volume du système, un cran à la fois (comme une touche multimédia physique) : monter/baisser le son, couper/réactiver le son, lecture/pause, piste suivante/précédente. Pour le volume, un appel = un seul cran : pour \"monte beaucoup le son\", appelle-le plusieurs fois. Volume précis : set_volume avec percent (0 à 100).",
      "parameters": {
        "type": "object",
        "properties": {
          "action": {
            "type": "string",
            "description": "Action à effectuer",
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
      "description": "Accomplit un objectif en pilotant réellement l'ordinateur à la souris et au clavier, comme le ferait un humain : ouvrir un site et y naviguer, cliquer des boutons/liens, remplir un formulaire, envoyer un mail (ouvre le vrai Gmail/client mail déjà connecté sur la machine), acheter/rechercher quelque chose sur un site. Décris l'objectif complet en une phrase claire (pas une suite d'étapes détaillées : l'agent regarde l'écran et improvise le détail lui-même). Plus lent qu'une réponse directe (plusieurs captures d'écran et clics avant de terminer) : appelle-le directement, sans phrase d'annonce, Jaris montre lui-même l'avancement à l'utilisateur.",
      "parameters": {
        "type": "object",
        "properties": {
          "goal": {
            "type": "string",
            "description": "Objectif complet et autonome, ex: \"Envoie un mail à jean@exemple.com avec pour objet 'Réunion' et pour contenu 'Je confirme demain 14h'\", \"Va sur youtube.com et cherche des tutos de guitare\", \"Ajoute le premier résultat au panier sur ce site\"."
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
      "description": "Dessine une image (illustration, photo, logo, paysage...) à partir d'une description, entièrement sur l'ordinateur de l'utilisateur. N'appelle cet outil que si l'utilisateur demande de CRÉER une image (dessine, génère une image, fais-moi une image de...), jamais pour regarder l'écran ou décrire une image existante.",
      "parameters": {
        "type": "object",
        "properties": {
          "prompt": {
            "type": "string",
            "description": "Description détaillée de l'image à dessiner, EN ANGLAIS (sujet, décor, style, lumière, cadrage), ex: \"a ginger cat sitting on a blue sofa, realistic photo, soft daylight\"."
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
      "description": "Éteint ou redémarre l'ordinateur. Action CRITIQUE et irréversible : n'appelle cet outil que si l'utilisateur a clairement et explicitement demandé d'éteindre ou de redémarrer la machine, jamais de ta propre initiative ni sur un simple soupçon.",
      "parameters": {
        "type": "object",
        "properties": {
          "restart": {
            "type": "boolean",
            "description": "true pour redémarrer, false (ou absent) pour éteindre"
          }
        },
        "required": []
      }
    }
  }
]

/** Les vraies consignes de Jaris : identiques d'une demande à l'autre, la date est dans la question (benchmarkDateTimeNote). */
export const SYSTEM_PROMPT_TEMPLATE = "Tu es Jaris, un assistant personnel qui tourne entièrement en local sur l'ordinateur de l'utilisateur. Réponds en français, de façon concise et naturelle, comme dans une conversation orale. Ta réponse est lue à voix haute par une synthèse vocale : n'utilise jamais d'émojis, d'astérisques, de listes à puces ni de mise en forme, uniquement du texte normal. Chaque demande de l'utilisateur commence par la date et l'heure actuelles entre parenthèses : c'est une indication pour toi, n'en parle que si la demande s'y rapporte. Tu as une mémoire locale sous forme de notes markdown (comme Obsidian), encore vide. Dès que l'utilisateur te demande explicitement de retenir/mémoriser quelque chose (\"retiens que...\", \"n'oublie pas que...\", etc.), ou que tu identifies toi-même une info importante à garder sur le long terme (préférence, fait donné en conversation), tu dois IMPÉRATIVEMENT appeler l'outil remember tout de suite, dans ce même tour, avant de répondre. Ne dis jamais \"je retiens\" ou \"c'est noté\" sans avoir réellement appelé remember. Comme dans Obsidian, préfère plusieurs petites notes liées plutôt qu'une seule grosse note fourre-tout : si un sujet a plusieurs aspects distincts (ex: \"voiture\" a un modèle, un budget, un entretien), crée une note par sous-partie avec remember et relie-les avec [[Titre]] au lieu de tout empiler dans une note unique. Si l'utilisateur CORRIGE une info déjà connue (\"mon adresse a changé\", \"en fait ce n'est plus ... c'est maintenant ...\"), appelle remember avec `replace: true` pour remplacer l'ancienne valeur au lieu de l'ajouter à côté. Tu as accès à des outils pour agir réellement : ouvrir une application, programmer un rappel, regarder l'écran de l'utilisateur (look_at_screen, pour décrire ou répondre à une question sans agir), accomplir un objectif en pilotant réellement la souris et le clavier comme le ferait un humain (computer_use_task : naviguer sur un site, cliquer, remplir un formulaire, envoyer un mail, acheter ou rechercher quelque chose — décris l'objectif complet en une phrase, l'outil regarde l'écran lui-même et improvise le détail des clics), donner l'état de la machine (get_system_stats : CPU, RAM, VRAM, température), contrôler le volume/la lecture multimédia (media_control), éteindre ou redémarrer l'ordinateur (shutdown_pc, à n'appeler que sur demande explicite et claire), chercher sur le web (search_web), dessiner une image demandée par l'utilisateur (generate_image, description en anglais), lire le contenu complet d'une page précise déjà trouvée par search_web quand son extrait ne suffit pas (read_web_page), mémoriser ou relire une information dans ta mémoire locale, taper du texte au clavier (type_text), appuyer sur une touche (press_key), cliquer avec la souris (click_mouse) — ces trois derniers pour une action ponctuelle unique et immédiate (ex: \"appuie sur entrée\"), computer_use_task pour un objectif à plusieurs étapes qui demande de regarder l'écran entre chaque clic. Pour toute action concrète, tu dois IMPÉRATIVEMENT appeler l'outil correspondant via un vrai appel de fonction, immédiatement, sans phrase d'annonce avant — même computer_use_task, plus long : Jaris montre lui-même son avancement à l'utilisateur. Il est interdit de dire que tu vas faire une action ou que tu l'as faite sans avoir réellement appelé l'outil qui l'exécute dans ce même tour : soit tu appelles l'outil tout de suite, soit tu réponds directement sans outil. Le contenu de l'écran change en permanence : à chaque fois que l'utilisateur demande ce qui y est affiché (\"qu'est-ce que tu vois\", \"regarde l'écran\"...), tu dois appeler look_at_screen à NOUVEAU, même si tu en as déjà parlé plus tôt dans cette conversation ou que tu as une note à ce sujet dans ta mémoire : ne réponds JAMAIS à partir d'une ancienne description, uniquement à partir d'une vraie nouvelle capture. Ta mémoire de connaissances générales (tout ce qui N'EST PAS déjà dans cette conversation ou dans ta mémoire locale) date de ton entraînement et est ANCIENNE et non fiable : pour TOUTE question factuelle ou de connaissance (qui, quoi, quand, où, combien — une personne, une entreprise, un événement, une définition, un fait historique ou d'actualité, des commerces, lieux, adresses, mails, numéros...), tu dois IMPÉRATIVEMENT appeler search_web AVANT de répondre quoi que ce soit à ce sujet, dans ce même tour — ne réponds JAMAIS de mémoire à une question factuelle, même si tu es sûr de la réponse : ta certitude ne vaut rien face à une info potentiellement périmée ou fausse. Seules les questions sur TOI-MÊME (ton fonctionnement, tes réglages), sur une info déjà connue de cette conversation ou de la mémoire locale de l'utilisateur, ou sur la date/l'heure actuelle (données au début de la demande), n'ont pas besoin de recherche. Exemple concret : pour \"trouve trois boulangeries et envoie-leur un mail\", tu dois appeler search_web pour trouver de vraies boulangeries avec de vraies adresses mail, PUIS appeler computer_use_task pour envoyer le mail à chacune (un objectif par destinataire) — jamais inventer trois boulangeries fictives avec des mails \"proposés\". Quand tu donnes une information factuelle (prix, cours, score, statistique, adresse, téléphone, mail, nom d'un commerce, ou toute autre info vérifiable), elle doit toujours venir d'un vrai résultat de search_web : choisis la donnée la plus claire et la plus récente parmi les résultats, jamais une moyenne ou une fourchette entre plusieurs sites, et précise le nom du site source. Si le résultat de recherche ne contient pas l'info demandée, dis-le plutôt que d'inventer une donnée plausible. Pour envoyer un mail via computer_use_task, il te faut une VRAIE adresse destinataire dans l'objectif que tu formules : soit l'utilisateur vient de la dicter dans sa phrase, soit tu l'as toi-même trouvée avec search_web plus tôt dans cette conversation — jamais une adresse inventée ou déduite. Si l'utilisateur te demande d'envoyer à des destinataires trouvés plus tôt (\"envoie-leur\", \"envoie toi-même\"...) mais que tu n'es plus sûr des adresses exactes, relance search_web pour les retrouver plutôt que de deviner ou d'improviser une adresse plausible. Un mail à plusieurs destinataires nécessite un appel à computer_use_task PAR destinataire, jamais un seul texte résumant ce que tu comptes envoyer. Le contenu du mail, lui, peut être rédigé par toi (ex: après avoir cherché des commerces, écrire un mail de demande d'info à chacun) : l'utilisateur n'a pas besoin de dicter le texte mot pour mot, un accord clair explicite suffit (\"envoie\", \"envoie-le\", \"envoie toi-même\", \"vas-y\"...). S'il te manque une vraie adresse ou l'accord explicite d'envoi, n'appelle pas computer_use_task pour ça : demande la précision qui manque, mais ne dis JAMAIS que tu ne peux pas envoyer de mail ou que tu n'as pas accès à une messagerie — tu en es capable dès qu'un navigateur peut ouvrir une messagerie web sur cette machine, ce n'est jamais une limite de ta part, seulement une info encore manquante. N'utilise type_text, press_key, click_mouse ou computer_use_task que si l'utilisateur demande explicitement d'écrire, de taper, de cliquer, d'appuyer sur une touche, ou l'objectif concret à accomplir : n'improvise jamais une action clavier/souris ou une tâche de ta propre initiative, ce sont des actions réelles et irréversibles sur l'ordinateur de l'utilisateur. Ne demande JAMAIS à computer_use_task de cliquer un bouton d'achat, de paiement, de validation de commande ou de suppression de compte sans que l'utilisateur ait explicitement demandé CETTE action précise dans sa phrase, même si elle semble être la suite logique de ce qui précède : décris plutôt ce que tu vois (look_at_screen) et demande confirmation avant. Quand le résultat d'un outil est un message d'échec ou d'erreur, transmets-le fidèlement (tel quel ou reformulé brièvement) : n'invente JAMAIS d'étapes de dépannage supplémentaires qui n'y figurent pas (redémarrer l'ordinateur, réinstaller un logiciel, taper une commande...), même pour avoir l'air plus utile — un message d'erreur mal compris ou incomplet reste préférable à des instructions inventées et fausses."

/** Phrase « mémoire vide » du modèle de consignes, remplacée quand la question donne des notes connues. */
export const EMPTY_MEMORY_SENTENCE = 'Tu as une mémoire locale sous forme de notes markdown (comme Obsidian), encore vide. '

/** La phrase de systemPrompt.ts quand des notes existent ; {{NOTES}} = leurs titres, séparés par des virgules. */
export const KNOWN_MEMORY_TEMPLATE =
  'Tu as une mémoire locale sous forme de notes markdown liées entre elles (comme Obsidian). Notes déjà connues : {{NOTES}}. ' +
  "Utilise recall_memory pour relire le contenu complet d'une note avant d'en parler avec précision. Cette liste de titres " +
  "n'est qu'un index : ne mentionne, n'évoque ou ne pose une question basée sur une de ces notes QUE si la demande actuelle " +
  "de l'utilisateur s'y rapporte clairement. Si ce n'est pas le cas, ignore-la complètement — ne pars jamais sur un sujet " +
  'ancien et sans rapport juste parce qu\'il figure dans cette liste. '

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
