# Textes d'explication retirés de l'écran (gardés ici, pas affichés dans Jaris)

Léo (étape 534) : « tu mets partout plein de petits textes, tu peux les enlever de tout Jaris, mais tu les gardes pour
toi dans le GitHub, pas visibles ». On garde à l'écran : les erreurs, les avertissements, l'accord des rapports
d'erreurs et la citation d'UGI. Chaque texte retiré est recopié ici (en français), avec l'écran où il était — utile pour
une IA qui reprend le code, ou pour remettre un texte si Léo le redemande.

## Options → Modèles et installation — « Mémoire des modèles » (étape 534)

- Sous le titre : « Plus de mémoire permet de plus gros modèles, mais ils répondent plus lentement. »
- Le plus rapide : « Seulement la carte graphique : réponses rapides, modèles plus petits. »
- Équilibré : « Faible et Moyen sur la carte graphique ; Élevé, Vision et Code peuvent aussi utiliser la RAM. »
- Le plus de modèles : « Carte graphique et RAM pour tous les rôles : modèles plus gros, réponses plus lentes. »

## Étape 534 bis — le reste de Jaris (« garder les importants » : erreurs, avertissements, accord des rapports d'erreurs, citation d'UGI)

Chaque ligne : la clé du catalogue (shared/i18n) et le texte français qui s'affichait.


### Options (sous-titres des pages, explications sous les réglages)

- `language.description` : « Langue des écrans, des réponses et de la voix de Jaris. »
- `options.tab.voice.subtitle` : « La voix de Jaris, les périphériques qu'il utilise, et les façons de le réveiller. »
- `options.tab.models.subtitle` : « Ce que ta machine fait tourner, et combien Jaris garde en tête pendant une conversation. »
- `options.tab.phone.subtitle` : « Parle à Jaris loin de ton PC : depuis ton téléphone dès maintenant, et bientôt sur Discord, Telegram ou par un simple appel. »
- `options.tab.mcp.subtitle` : « Branche des serveurs MCP pour donner de nouveaux outils à Jaris (fichiers, GitHub, agenda…), dans le Chat et le Vocal. »
- `options.tab.general.subtitle` : « L'application elle-même : langue, version, fichiers, historique. »
- `options.voice.hint` : « Chaque voix est écoutée dès qu'elle est choisie. Le cercle prend sa couleur pour que tu la reconnaisses d'un coup d'œil. »
- `options.sound.mic.hint` : « Changer de micro relance l'écoute : quelques secondes. »
- `options.sound.speaker.hint` : « Là où Jaris parle. »
- `options.sound.beeps.hint` : « Un son court à l'écoute, la réflexion, un clic. »
- `options.sound.correct.hint` : « Remet les noms mal compris (applications, Jaris, ton prénom, tes notes) avant que Jaris réponde. »
- `options.sound.micTest.hint` : « Vérifie que Jaris capte bien ta voix. »
- `options.wake.group.hint` : « Les trois façons sont indépendantes : garde celles que tu utilises. »
- `options.wake.key.hint` : « La façon la plus fiable, même en jeu. »
- `options.wake.orb.hint` : « Sur la page Agent vocal comme sur le widget. »
- `options.wake.word.hint` : « Pas toujours parfait : « Jarvis » peut aussi le réveiller. »
- `options.wakeTest.hint` : « Dis « Jaris » plusieurs fois : Jaris affiche ce qu'il a compris, sans se réveiller. »
- `options.retest.hint` : « Redétecte la VRAM/RAM (utile après un changement matériel, par exemple une nouvelle carte graphique) et télécharge directement les modèles déjà connus pour cette nouvelle configuration, sans repasser par une analyse comparative complète. »
- `options.codeModel.hint` : « Choisi et téléchargé automatiquement selon ta configuration, comme les modèles ci-dessus. »
- `options.startup.hint` : « Dès que tu allumes ton PC, la fenêtre de Jaris s'ouvre en grand, à la place du bureau. »
- `options.folder.hint` : « Tout ce que Jaris installe et enregistre — le programme, tes conversations, Ollama et ses modèles, la voix — peut vivre ailleurs que sur C (un autre disque, par exemple). « Déplacer » emporte TOUT d'un coup, ou rien si quelque chose l'en empêche. »
- `options.history.folder.hint` : « Ouvre le fichier où tout est enregistré, ou efface-le complètement. »
- `options.journal.hint` : « Pour chaque demande, à la voix ou dans le Chat, Jaris note les étapes et le temps que chacune a pris. Utile pour comprendre une demande qui traîne : tu peux m'envoyer ce fichier. »

### Options → Téléphone

- `phone.group.hint` : « Écris ou parle à Jaris depuis ton téléphone, et crée des images et des vidéos, même loin de chez toi en 4G. C'est la même conversation que le Chat. »
- `phone.access.hint` : « Chiffré de bout en bout par Tailscale (gratuit) : personne d’autre ne lit tes messages, pas même Tailscale. Rien à installer sur le téléphone. »
- `phone.logout.hint` : « Oublie ce PC sur ton compte Tailscale et déconnecte tous les téléphones. À refaire depuis le début ensuite. »

### Options → Outils MCP

- `mcp.add.description` : « Colle ce que donne la page du serveur : le bloc JSON « mcpServers », une commande (npx -y …) ou une adresse https://… »

### Mes modèles, Classement, installation

- `app.newModels.hint` : « Ouvre Options → Modèles puis « Retester la configuration » pour voir s'ils conviennent mieux à ta config. »
- `picks.calc.hint` : « Chaque note = la note UGI du modèle × la force de tes duels (×1 sans vote). Jaris garde la meilleure note de chaque rôle ; une note ne se compare qu'à celles du même rôle. »
- `picks.legend` : « Pour chaque rôle, Jaris compare les modèles qui tiennent dans ta machine. La note de départ est la note UGI du modèle (un classement public des connaissances générales) ; tes duels la corrigent, comme sur Arena : tous les modèles partent de 0 point, et 400 points de plus multiplient la note par 10. Un modèle sans note UGI est pris seulement quand ses duels prouvent qu'il est meilleur. Faible prend la meilleure note parmi les plus rapides, Moyen la meilleure qui tient sur ta carte graphique, Élevé et Code la meilleure même si elle déborde sur la RAM. Vision prend la meilleure note parmi ceux qui lisent les images (ses propres duels), Image le seul modèle de dessin s'il tient sur ta machine, Vidéo la meilleure qualité que ta machine peut faire tourner. Vitesse : mesurée par Jaris avec le test de vitesse (les mêmes questions pour tous les modèles). »
- `models.candidates.hint` : « Tous les modèles que Jaris connaît, dans une seule liste. Pour chaque rôle, Jaris cherche dans toute la liste. Il part de la note UGI de chaque modèle, puis ce sont tes duels qui décident : chaque modèle part de 0 point, et tes votes le font monter ou descendre. Un modèle sans note UGI est choisi seulement quand ses duels prouvent qu'il est meilleur. Faible et Moyen tiennent aussi compte de la vitesse. La catégorie sert seulement à repérer les modèles rapides ou puissants. »
- `setup.intro` : « Jaris a regardé ta machine et choisi, pour chaque rôle, le meilleur modèle qui y tient — voici ce qu'il va installer. »
- `setup.hint` : « Jaris choisit automatiquement le modèle le plus adapté à chaque question. Modifiable plus tard depuis Options → Modèles. »
- `runtime.intro` : « Jaris télécharge ce dont il a besoin pour fonctionner entièrement sur ton ordinateur : le moteur de conversation et la reconnaissance vocale. Ça prend quelques minutes la première fois, et tu n'as rien à faire. »

### Accueil vocal

- `app.voice.hint` : « Clique sur l’orbe pour parler. Ou dis « Jaris », ou appuie sur + du pavé numérique (ou Ctrl+Alt+J), depuis n'importe quelle appli. »

### Chat, Code, Image, Vidéo (champ de saisie, menus, écrans d'installation)

- `composer.attachImage.hint` : « Depuis ton ordinateur, ou Ctrl+V pour coller »
- `composer.menu.draw.hint` : « Jaris la dessine sur ton PC »
- `composer.menu.web.hint` : « Des infos à jour »
- `composer.menu.screen.hint` : « Jaris lit ce qui est affiché »
- `composer.menu.reminder.hint` : « À une heure précise ou dans un moment »
- `composer.menu.service.hint` : « Avec ton compte {name} »
- `image.install.lead` : « Décris l'image que tu veux : Jaris la dessine sur ton PC (Z-Image-Turbo), sans rien envoyer sur internet. »
- `video.install.lead` : « Décris une scène, ou joins une image à animer : Jaris crée une courte vidéo (de 1 à 5 secondes) sur ton PC avec Wan 2.2, sans rien envoyer sur internet. »
- `picker.auto.hint` : « Jaris choisit le bon modèle pour chaque demande »
- `github.login.intro` : « Connecte ton compte GitHub : Jaris pourra lire tes dépôts, y faire des changements et les enregistrer. »
- `repo.commit.note` : « Un seul enregistrement sur la branche {branch}. Rien n'est envoyé à GitHub avant ce clic. »

### Machine louée

- `machine.lead` : « Loue une carte graphique en ligne (Hostinger, RunPod…). Tant qu'elle est connectée, le Duel et l'Analyse font tourner leurs modèles dessus, beaucoup plus vite. Chat, Vocal, Code, ta voix, l'image et la vidéo restent sur ton PC, qui doit rester allumé. »
- `machine.connectedHint` : « Lance un duel ou un test (Analyse) : il se fera sur cette machine. Chat, Vocal et Code restent sur ton PC. Déconnecte-la pour tout refaire sur ton PC. »

### Duel

- `duel.lead` : « Deux modèles anonymes répondent à la même demande, tu votes pour le meilleur, puis leurs noms sont révélés. Comme sur Arena, tous les modèles partent de 0 point : tes votes les classent et choisissent les modèles de Jaris. »
- `duel.category.conversation.hint` : « Questions, conseils, rédaction et actions sur ton PC. »
- `duel.category.agent.hint` : « Une vraie tâche en plusieurs étapes, jouée sur un PC simulé. »
- `duel.category.code.hint` : « Une petite application à essayer dans l'aperçu. »
- `duel.category.vision.hint` : « Une image, sans question : les deux modèles la décrivent. »
- `duel.spoken.hint` : « Comme à l'Agent vocal : des réponses courtes, lues par la voix de Jaris. »
- `duel.agent.note` : « Des dizaines de tâches en français (ouvrir, écrire, chercher, rappels, mémoire…), la même pour les deux modèles. Rien ne se passe sur ton vrai PC : tout est simulé. Ces votes comptent pour Moyen et Élevé, avec ceux de la Discussion. »
- `duel.agent.lead` : « Choisis une tâche, ou laisse Jaris en tirer une au hasard. Les deux modèles la font sur un PC simulé, puis tu votes. »
- `duel.vision.hint` : « Pas de question : les deux modèles décrivent la même image, puis tu votes pour la meilleure description. »
- `duel.anonymous` : « Les modèles restent anonymes (A et B) jusqu'à ton vote : leurs noms sont révélés juste après. »
- `duel.ranking.legend` : « Tous les modèles partent de 0 point. ± : marge à 95 %, elle se réduit avec les votes. Le rang tient compte de cette marge. »
- `duel.ask.hint` : « Le modèle A répond d'abord. Le modèle B répond quand tu as vérifié ce qu'a fait A. »
- `duel.batch.lead` : « Écris une demande par duel. Jaris les fait tourner pendant que tu attends, plusieurs modèles à la fois quand la carte graphique a la place, puis tu votes duel par duel. »
- `duel.batch.hint` : « Ouvre un duel terminé pour voter. Les noms sont révélés après chaque vote. »
- `duel.series.lead` : « Jaris enchaîne les duels tout seul, sur des applications tirées au hasard. Chaque modèle est téléchargé juste avant ses duels, puis supprimé après le dernier (sauf ceux déjà sur ton PC et ceux dont Jaris se sert). Tu votes quand tu veux, même le lendemain. »
- `duel.series.leadVision` : « Jaris enchaîne les duels tout seul, sur des images tirées au hasard parmi les images proposées. Chaque modèle est téléchargé juste avant ses duels, puis supprimé après le dernier (sauf ceux déjà sur ton PC et ceux dont Jaris se sert). Tu votes quand tu veux, même le lendemain. »
- `duel.series.leadAgent` : « Jaris enchaîne les duels tout seul, sur des tâches tirées au hasard et jouées sur un PC simulé. Chaque modèle est téléchargé juste avant ses duels, puis supprimé après le dernier (sauf ceux déjà sur ton PC et ceux dont Jaris se sert). Tu votes quand tu veux, même le lendemain. »
- `duel.summary.lead` : « Les noms des modèles sont révélés. »
- `judge.lead` : « Claude (Sonnet 5.5) écrit chaque demande, Jaris fait répondre A puis B pour de vrai sur ton PC, puis Claude vote. Rien ne compte tant que tu n'as pas vérifié : à la fin, tu valides ou refuses chaque vote. »
- `judge.screens.hint` : « 3 captures par duel »
- `judge.review.lead` : « Valide le vote s'il est juste : il comptera dans le classement. Sinon, refuse-le : il disparaît. »
- `duel.history.lead` : « Tous tes duels votés, du plus récent au plus ancien. »
