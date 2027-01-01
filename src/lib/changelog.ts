import type { MessageKey } from '../../shared/i18n'
import release0900 from '@/assets/changelog/0.90.0.webp'
import release0910 from '@/assets/changelog/0.91.0.webp'
import release0920 from '@/assets/changelog/0.92.0.webp'
import release0921 from '@/assets/changelog/0.92.1.webp'
import release0930 from '@/assets/changelog/0.93.0.webp'
import release0931 from '@/assets/changelog/0.93.1.webp'
import release0932 from '@/assets/changelog/0.93.2.webp'
import release0933 from '@/assets/changelog/0.93.3.webp'
import release0934 from '@/assets/changelog/0.93.4.webp'
import release0940 from '@/assets/changelog/0.94.0.webp'
import release0941 from '@/assets/changelog/0.94.1.webp'
import release0942 from '@/assets/changelog/0.94.2.webp'
import release0943 from '@/assets/changelog/0.94.3.webp'
import release0944 from '@/assets/changelog/0.94.4.webp'
import release0945 from '@/assets/changelog/0.94.5.webp'
import release0950 from '@/assets/changelog/0.95.0.webp'
import release0960 from '@/assets/changelog/0.96.0.webp'
import release0970 from '@/assets/changelog/0.97.0.webp'
import release0971 from '@/assets/changelog/0.97.1.webp'
import release0972 from '@/assets/changelog/0.97.2.webp'
import release0980 from '@/assets/changelog/0.98.0.webp'
import release0981 from '@/assets/changelog/0.98.1.webp'
import release0990 from '@/assets/changelog/0.99.0.webp'
import release0991 from '@/assets/changelog/0.99.1.webp'
import release01000 from '@/assets/changelog/0.100.0.webp'
import release01001 from '@/assets/changelog/0.100.1.webp'
import release01002 from '@/assets/changelog/0.100.2.webp'
import release01003 from '@/assets/changelog/0.100.3.webp'
import release01004 from '@/assets/changelog/0.100.4.webp'
import release01005 from '@/assets/changelog/0.100.5.webp'
import release01010 from '@/assets/changelog/0.101.0.webp'
import release01011 from '@/assets/changelog/0.101.1.webp'
import release01012 from '@/assets/changelog/0.101.2.webp'
import release01013 from '@/assets/changelog/0.101.3.webp'
import release01014 from '@/assets/changelog/0.101.4.webp'
import release01020 from '@/assets/changelog/0.102.0.webp'
import release01021 from '@/assets/changelog/0.102.1.webp'
import release01022 from '@/assets/changelog/0.102.2.webp'
import release01023 from '@/assets/changelog/0.102.3.webp'
import release01030 from '@/assets/changelog/0.103.0.webp'
import release01040 from '@/assets/changelog/0.104.0.webp'
import release01041 from '@/assets/changelog/0.104.1.webp'
import release01052 from '@/assets/changelog/0.105.2.webp'
import release01064 from '@/assets/changelog/0.106.4.webp'
import release01072 from '@/assets/changelog/0.107.2.webp'
import release01080 from '@/assets/changelog/0.108.2.webp'
import release01090 from '@/assets/changelog/0.109.1.webp'
import release01100 from '@/assets/changelog/0.110.1.webp'
import release01110 from '@/assets/changelog/0.111.0.webp'
import release01123 from '@/assets/changelog/0.112.3.webp'
import release01132 from '@/assets/changelog/0.113.2.webp'
import release01143 from '@/assets/changelog/0.114.3.webp'
import release01150 from '@/assets/changelog/0.115.0.webp'

/**
 * Étape 546 (Léo : « en bas à gauche, ajoute un changelog avec toutes les mises à jour, avec une image, pour présenter, et
 * ajoute juste la mise à jour qu'on va publier, pour l'instant ») : la page « Nouveautés ».
 *
 * Une entrée par version publiée, la plus récente EN PREMIER (elle décide de la pastille « nouveau »). Les textes passent
 * par le catalogue (24 langues) ; l'image est une vraie capture de Jaris (jamais une capture d'une autre application).
 * À chaque nouvelle version : ajouter son entrée en tête, son image dans src/assets/changelog/, ses textes dans fr.ts et
 * les 23 autres langues.
 */
export interface ChangelogEntry {
  version: string
  /** AAAA-MM-JJ, affichée dans la langue de Jaris. */
  date: string
  image: string
  title: MessageKey
  items: MessageKey[]
}

export const CHANGELOG: ChangelogEntry[] = [
  {
    version: '0.115.2', // étape 621 (désinstaller efface tout, les deux versions ; Store : tout dans le dossier du paquet) + 622 (Jaris reste ouvert quand on clique ailleurs) + 623 (changer son prénom dans les Options)
    date: '2027-01-01',
    image: release01150,
    title: 'changelog.v01150.title',
    items: ['changelog.v01150.window', 'changelog.v01150.name', 'changelog.v01150.uninstall', 'changelog.v01150.disk']
  },
  {
    version: '0.114.3', // étape 617 (logo du créateur et liste de tous les modèles installés dans le sélecteur) + 618 (« Mistral 5 Nano Preview ») + 619 (écran noir au clic sur une question) + 620 (page bloquée, calculs sans recherche imposée)
    date: '2026-12-27',
    image: release01143,
    title: 'changelog.v01140.title',
    items: ['changelog.v01140.menu', 'changelog.v01140.phone']
  },
  {
    version: '0.113.2', // étapes 614 et 615 (« Futur Jaris » à la place de « Machine » : notre propre modèle arrive bientôt) + 616 (ouverture refusée par Windows : la raison affichée)
    date: '2026-12-24',
    image: release01132,
    title: 'changelog.v01130.title',
    items: ['changelog.v01130.page', 'changelog.v01130.level']
  },
  {
    version: '0.112.3', // étapes 609 à 612 (jauge du contexte, contexte maximal de chaque modèle)
    date: '2026-12-23',
    image: release01123,
    title: 'changelog.v01120.title',
    items: ['changelog.v01120.gauge', 'changelog.v01120.limits', 'changelog.v01120.memory']
  },
  {
    version: '0.111.0', // étape 608 (contexte plein : avertissements, colonne « Contexte » du Classement)
    date: '2026-12-23',
    image: release01110,
    title: 'changelog.v01110.title',
    items: ['changelog.v01110.limits', 'changelog.v01110.context']
  },
  {
    version: '0.110.1', // étape 607 (Mistral 5 Nano) + 606 (consignes courtes et garde-fous, résumé des longues conversations, notes, affichage des applications, accueils)
    date: '2026-12-21',
    image: release01100,
    title: 'changelog.v01100.title',
    items: ['changelog.v01100.faster', 'changelog.v01100.memory', 'changelog.v01100.notes', 'changelog.v01100.look', 'changelog.v01100.ideas', 'changelog.v01100.nano']
  },
  {
    version: '0.109.1', // étape 604 (naviguer dans le mode Code pendant un travail, conversation arrêtée gardée) + 605 (outils de Muse Glimmer 1.5)
    date: '2026-12-21',
    image: release01090,
    title: 'changelog.v01090.title',
    items: ['changelog.v01090.browse', 'changelog.v01090.kept']
  },
  {
    version: '0.108.2', // 0.108.0 (étape 601) + étapes 602 (poids mesurés, bouton retiré) et 603 (liste du mode Code)
    date: '2026-12-20',
    image: release01080,
    title: 'changelog.v01080.title',
    items: ['changelog.v01080.chart', 'changelog.v01080.names']
  },
  {
    version: '0.107.2', // étapes 599 (Muse Glimmer 1.5 choisi tout seul) et 600 (sa vitesse, mémoire vraiment mesurée)
    date: '2026-12-20',
    image: release01072,
    title: 'changelog.v01070.title',
    items: ['changelog.v01070.muse']
  },
  // Étapes 594 et 595 : les 0.106.1 (nouvel essai toutes les 4 h, PC éteint au milieu) et 0.106.2 (diagnostic du
  // Store) gardent l'entrée de la 0.106.0.
  {
    version: '0.106.4', // étapes 596 (catalogue du Store) et 597 (boutons « Mettre à jour » hors d'Options)
    date: '2026-12-19',
    image: release01064,
    title: 'changelog.v01060.title',
    items: ['changelog.v01060.ollama', 'changelog.v01060.notify', 'changelog.v01060.versions']
  },
  // Étape 592 : une seule entrée pour les 0.105.x (publiées le même jour) — la 0.105.2 retire le bouton « Mes fiches ».
  {
    version: '0.105.2',
    date: '2026-12-19',
    image: release01052,
    title: 'changelog.v01050.title',
    items: ['changelog.v01050.tests', 'changelog.v01050.badge', 'changelog.v01051.mistral']
  },
  {
    version: '0.104.1',
    date: '2026-12-16',
    image: release01041,
    title: 'changelog.v01041.title',
    items: ['changelog.v01041.orb']
  },
  {
    version: '0.104.0',
    date: '2026-12-16',
    image: release01040,
    title: 'changelog.v01040.title',
    items: ['changelog.v01040.pilot']
  },
  {
    version: '0.103.0',
    date: '2026-12-15',
    image: release01030,
    title: 'changelog.v01030.title',
    items: ['changelog.v01030.models']
  },
  {
    version: '0.102.3',
    date: '2026-12-14',
    image: release01023,
    title: 'changelog.v01023.title',
    items: ['changelog.v01023.phone']
  },
  {
    version: '0.102.2',
    date: '2026-12-13',
    image: release01022,
    title: 'changelog.v01022.title',
    items: ['changelog.v01022.nanbeige']
  },
  {
    version: '0.102.1',
    date: '2026-12-12',
    image: release01021,
    title: 'changelog.v01021.title',
    items: ['changelog.v01021.dictate']
  },
  {
    version: '0.102.0',
    date: '2026-12-12',
    image: release01020,
    title: 'changelog.v01020.title',
    items: ['changelog.v01020.phone']
  },
  {
    version: '0.101.4',
    date: '2026-12-12',
    image: release01014,
    title: 'changelog.v01014.title',
    items: ['changelog.v01014.gear']
  },
  {
    version: '0.101.3',
    date: '2026-12-12',
    image: release01013,
    title: 'changelog.v01013.title',
    items: ['changelog.v01013.safe']
  },
  {
    version: '0.101.2',
    date: '2026-12-12',
    image: release01012,
    title: 'changelog.v01012.title',
    items: ['changelog.v01012.memory']
  },
  {
    version: '0.101.1',
    date: '2026-12-12',
    image: release01011,
    title: 'changelog.v01011.title',
    items: ['changelog.v01011.retry']
  },
  {
    version: '0.101.0',
    date: '2026-12-11',
    image: release01010,
    title: 'changelog.v01010.title',
    items: ['changelog.v01010.flux', 'changelog.v01010.edit', 'changelog.v01010.design']
  },
  {
    version: '0.100.5',
    date: '2026-12-10',
    image: release01005,
    title: 'changelog.v01005.title',
    items: ['changelog.v01005.resume']
  },
  {
    version: '0.100.4',
    date: '2026-12-10',
    image: release01004,
    title: 'changelog.v01004.title',
    items: ['changelog.v01004.unpack']
  },
  {
    version: '0.100.3',
    date: '2026-12-09',
    image: release01003,
    title: 'changelog.v01003.title',
    items: ['changelog.v01003.speed']
  },
  {
    version: '0.100.2',
    date: '2026-12-09',
    image: release01002,
    title: 'changelog.v01002.title',
    items: ['changelog.v01002.model']
  },
  {
    version: '0.100.1',
    date: '2026-12-09',
    image: release01001,
    title: 'changelog.v01001.title',
    items: ['changelog.v01001.speed']
  },
  {
    version: '0.100.0',
    date: '2026-12-08',
    image: release01000,
    title: 'changelog.v01000.title',
    items: ['changelog.v01000.search']
  },
  {
    version: '0.99.1',
    date: '2026-12-08',
    image: release0991,
    title: 'changelog.v0991.title',
    items: ['changelog.v0991.voice']
  },
  {
    version: '0.99.0',
    date: '2026-12-08',
    image: release0990,
    title: 'changelog.v0990.title',
    items: ['changelog.v0990.python']
  },
  {
    version: '0.98.1',
    date: '2026-12-08',
    image: release0981,
    title: 'changelog.v0981.title',
    items: ['changelog.v0981.start', 'changelog.v0981.appControl']
  },
  {
    version: '0.98.0',
    date: '2026-12-06',
    image: release0980,
    title: 'changelog.v0980.title',
    items: ['changelog.v0980.choice', 'changelog.v0980.store']
  },
  {
    version: '0.97.2',
    date: '2026-12-06',
    image: release0972,
    title: 'changelog.v0972.title',
    items: ['changelog.v0972.crash', 'changelog.v0972.reports']
  },
  {
    version: '0.97.1',
    date: '2026-12-06',
    image: release0971,
    title: 'changelog.v0971.title',
    items: ['changelog.v0971.disk', 'changelog.v0971.retry']
  },
  {
    version: '0.97.0',
    date: '2026-12-05',
    image: release0970,
    title: 'changelog.v0970.title',
    items: ['changelog.v0970.folder', 'changelog.v0970.summary', 'changelog.v0970.checks']
  },
  {
    version: '0.96.0',
    date: '2026-12-05',
    image: release0960,
    title: 'changelog.v0960.title',
    items: ['changelog.v0960.commands', 'changelog.v0960.explore']
  },
  {
    version: '0.95.0',
    date: '2026-12-05',
    image: release0950,
    title: 'changelog.v0950.title',
    items: ['changelog.v0950.review', 'changelog.v0950.tools', 'changelog.v0950.todo', 'changelog.v0950.runtime', 'changelog.v0950.memory']
  },
  {
    version: '0.94.5',
    date: '2026-12-05',
    image: release0945,
    title: 'changelog.v0945.title',
    items: ['changelog.v0945.sameApp']
  },
  {
    version: '0.94.4',
    date: '2026-12-05',
    image: release0944,
    title: 'changelog.v0944.title',
    items: ['changelog.v0944.codeImage']
  },
  {
    version: '0.94.3',
    date: '2026-12-05',
    image: release0943,
    title: 'changelog.v0943.title',
    items: ['changelog.v0943.speeds']
  },
  {
    version: '0.94.2',
    date: '2026-12-04',
    image: release0942,
    title: 'changelog.v0942.title',
    items: ['changelog.v0942.memory', 'changelog.v0942.display']
  },
  {
    version: '0.94.1',
    date: '2026-12-04',
    image: release0941,
    title: 'changelog.v0941.title',
    items: ['changelog.v0941.images', 'changelog.v0941.updated']
  },
  {
    version: '0.94.0',
    date: '2026-12-04',
    image: release0940,
    title: 'changelog.v0940.title',
    items: ['changelog.v0940.scores', 'changelog.v0940.models', 'changelog.v0940.added', 'changelog.v0940.speed']
  },
  {
    version: '0.93.4',
    date: '2026-12-04',
    image: release0934,
    title: 'changelog.v0934.title',
    items: ['changelog.v0934.codeql', 'changelog.v0934.dictation']
  },
  {
    version: '0.93.3',
    date: '2026-12-03',
    image: release0933,
    title: 'changelog.v0933.title',
    items: ['changelog.v0933.robot', 'changelog.v0933.errors', 'changelog.v0933.libraries']
  },
  {
    version: '0.93.2',
    date: '2026-12-03',
    image: release0932,
    title: 'changelog.v0932.title',
    items: ['changelog.v0932.negation']
  },
  {
    version: '0.93.1',
    date: '2026-12-02',
    image: release0931,
    title: 'changelog.v0931.title',
    items: ['changelog.v0931.anywhere', 'changelog.v0931.widget']
  },
  {
    version: '0.93.0',
    date: '2026-12-01',
    image: release0930,
    title: 'changelog.v0930.title',
    items: ['changelog.v0930.oneButton', 'changelog.v0930.drop']
  },
  {
    version: '0.92.1',
    date: '2026-12-01',
    image: release0921,
    title: 'changelog.v0921.title',
    items: ['changelog.v0921.oneByOne', 'changelog.v0921.why']
  },
  {
    version: '0.92.0',
    date: '2026-12-01',
    image: release0920,
    title: 'changelog.v0920.title',
    items: ['changelog.v0920.readAloud', 'changelog.v0920.documents', 'changelog.v0920.summary']
  },
  {
    version: '0.91.0',
    date: '2026-12-01',
    image: release0910,
    title: 'changelog.v0910.title',
    items: ['changelog.v0910.tasks', 'changelog.v0910.understand', 'changelog.v0910.keyboard', 'changelog.v0910.chat', 'changelog.v0910.polish']
  },
  {
    version: '0.90.0',
    date: '2026-12-01',
    image: release0900,
    title: 'changelog.v0900.title',
    items: ['changelog.v0900.theme', 'changelog.v0900.news', 'changelog.v0900.show', 'changelog.v0900.menu', 'changelog.v0900.fixes']
  }
]

/** La version la plus récente de la page : tant que Léo ne l'a pas ouverte, le bouton porte une pastille. */
export const LATEST_CHANGELOG_VERSION = CHANGELOG[0].version
