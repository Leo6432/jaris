import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import test from 'node:test'
import { PREVIEW_MEMORY_STORAGE_SOURCE, findBrowser, openBrowser } from './benchmark-browser.mjs'
import { CODE_TEST_CASES, PREVIEW_CSP_FOR_TEST, checkGeneratedApp, extractHtml, withPreviewRules } from './benchmark-code.mjs'

/**
 * Étape 232 : le test de code ouvre vraiment chaque application générée et clique dedans. Ici, des applications
 * écrites à la main : une juste doit passer, une cassée doit échouer avec une raison lisible — sinon le test
 * noterait faux un modèle qui a bien travaillé, ou laisserait passer des boutons qui ne marchent pas.
 * Le navigateur : JARIS_BROWSER_PATH, ou le Chromium de cet environnement ; ignoré avec une raison s'il manque.
 */
const browserPath = process.env.JARIS_BROWSER_PATH || (existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : findBrowser())
const options = { skip: browserPath ? false : 'aucun navigateur disponible ici', timeout: 60000 }

const page = (body, script = '') => `<!DOCTYPE html><html><head><meta charset="utf-8"><style>body{font-family:sans-serif;padding:20px}</style></head><body>${body}<script>${script}</script></body></html>`

const APPS = {
  compteur: {
    good: page('<div id="n">0</div><button id="p">+1</button><button id="z">Remettre à zéro</button>', "let n=0;const s=()=>document.getElementById('n').textContent=n;p.onclick=()=>{n++;s()};z.onclick=()=>{n=0;s()}"),
    // Une page longue, mais qui défile : le bouton est atteint à la molette, comme le ferait Léo.
    goodLong: page('<div style="height:1500px">Faites défiler</div><div id="n">0</div><button id="p">+1</button><button id="z">Remettre à zéro</button>', "let n=0;const s=()=>document.getElementById('n').textContent=n;p.onclick=()=>{n++;s()};z.onclick=()=>{n=0;s()}"),
    // Boutons-icônes (Léo : « si il fait une icône comment on fait ? ») : retrouvés par leur nom dans le code
    // (id « btn-increment ») et par le titre de leur icône SVG (« Réinitialiser »).
    goodIcons: page(
      '<div id="n">0</div><button id="btn-increment"><svg width="16" height="16"><path d="M8 2v12M2 8h12" stroke="black"/></svg></button><button class="btn-reset"><svg width="16" height="16"><title>Réinitialiser</title><circle cx="8" cy="8" r="6" stroke="black" fill="none"/></svg></button>',
      "let n=0;const s=()=>document.getElementById('n').textContent=n;document.getElementById('btn-increment').onclick=()=>{n++;s()};document.querySelector('.btn-reset').onclick=()=>{n=0;s()}"
    ),
    bad: [
      ['boutons sans action', page('<div>0</div><button>+1</button><button>Remettre à zéro</button>'), /n’affiche pas 3/],
      [
        'la remise à zéro n’efface que l’affichage (le compteur repart de 3)',
        page('<div id="n">0</div><button id="p">+1</button><button id="z">Remettre à zéro</button>', "let n=0;p.onclick=()=>{n++;document.getElementById('n').textContent=n};z.onclick=()=>{document.getElementById('n').textContent=0}"),
        /2 clics sur « \+1 », le compteur n’affiche pas 2/
      ],
      [
        'bouton caché par overflow:hidden (le vrai bug de Léo)',
        page('<div style="height:100vh"></div><div id="n">0</div><button id="p">+1</button><button id="z">Remettre à zéro</button>', "let n=0;p.onclick=()=>{n++;document.getElementById('n').textContent=n}").replace('padding:20px}', 'padding:20px;height:100vh;overflow:hidden}').replace('<head>', '<head><style>html{overflow:hidden;height:100%}</style>'),
        /bouton « \+1 » caché ou recouvert/
      ],
      [
        'bouton recouvert par un autre élément',
        page('<div id="n">0</div><button id="p">+1</button><button id="z">Remettre à zéro</button><div style="position:fixed;inset:0;background:transparent"></div>', "let n=0;p.onclick=()=>{n++;n.textContent=n}"),
        /caché ou recouvert/
      ]
    ]
  },
  addition: {
    good: page('<input id="a" type="number"><input id="b" type="number"><button id="c">Calculer</button><p id="r"></p>', "c.onclick=()=>{r.textContent='Somme : '+(Number(a.value)+Number(b.value))}"),
    // Un seul bouton, une icône « = » sans aucun texte ni nom : c'est forcément lui.
    goodIcons: page('<input id="a" type="number"><input id="b" type="number"><button>=</button><p id="r"></p>', "document.querySelector('button').onclick=()=>{r.textContent=Number(a.value)+Number(b.value)}"),
    bad: [
      ['texte collé au lieu d’additionner (1230)', page('<input id="a"><input id="b"><button id="c">Calculer</button><p id="r"></p>', "c.onclick=()=>{r.textContent=a.value+b.value}"), /42 ne s’affiche pas/],
      ['somme écrite en dur', page('<input id="a"><input id="b"><button id="c">Calculer</button><p id="r"></p>', "c.onclick=()=>{r.textContent='Somme : 42'}"), /175 ne s’affiche pas/],
      ['résultat calculé une seule fois', page('<input id="a"><input id="b"><button id="c">Calculer</button><p id="r"></p>', "let done=false;c.onclick=()=>{if(done)return;done=true;r.textContent=Number(a.value)+Number(b.value)}"), /175 ne s’affiche pas/]
    ]
  },
  convertisseur: {
    good: page('<input id="c" type="number" placeholder="Celsius"><button id="b">Convertir</button><p id="r"></p>', "b.onclick=()=>{r.textContent=(Number(c.value)*9/5+32)+' °F'}"),
    bad: [
      ['mauvaise formule', page('<input id="c"><button id="b">Convertir</button><p id="r"></p>', "b.onclick=()=>{r.textContent=(Number(c.value)*9/5)+' °F'}"), /212/],
      ['résultat écrit en dur', page('<input id="c"><button id="b">Convertir</button><p id="r"></p>', "b.onclick=()=>{r.textContent='212 °F'}"), /77/]
    ]
  },
  'liste-taches': {
    good: page(
      '<input id="t"><button id="a">Ajouter</button><ul id="l"></ul>',
      "a.onclick=()=>{if(!t.value.trim())return;const li=document.createElement('li');const s=document.createElement('span');s.textContent=t.value;const d=document.createElement('button');d.textContent='Supprimer';d.onclick=()=>li.remove();li.append(s,d);l.append(li);t.value=''}"
    ),
    // « Ajouter » en icône « + » (id « add »), et dans chaque ligne une icône crayon (classe « btn-edit ») et une
    // icône poubelle (classe « btn-delete ») : c'est la poubelle de la BONNE ligne qui doit être cliquée.
    goodIcons: page(
      '<input id="t"><button id="add">+</button><ul id="l"></ul>',
      "add.onclick=()=>{const li=document.createElement('li');const s=document.createElement('span');s.textContent=t.value;const e=document.createElement('button');e.className='btn-edit';e.innerHTML='<svg width=\"14\" height=\"14\"><path d=\"M2 12L12 2\" stroke=\"black\"/></svg>';e.onclick=()=>{s.textContent='modifiée'};const d=document.createElement('button');d.className='btn-delete';d.innerHTML='<svg width=\"14\" height=\"14\"><rect x=\"3\" y=\"3\" width=\"8\" height=\"10\" stroke=\"black\" fill=\"none\"/></svg>';d.onclick=()=>li.remove();li.append(s,e,d);l.append(li);t.value=''}"
    ),
    // Le texte de la tâche posé directement dans la ligne, à côté du bouton, sans balise à lui : la vérification
    // plantait (« reading 'map' ») sur les applications de qwen2.5-coder:14b et 32b, pourtant justes.
    goodBareText: page(
      '<input id="t"><button id="a">Ajouter</button><ul id="l"></ul>',
      "a.onclick=()=>{const li=document.createElement('li');li.textContent=t.value;const d=document.createElement('button');d.textContent='Supprimer';d.onclick=()=>li.remove();li.appendChild(d);l.appendChild(li);t.value=''}"
    ),
    // Une seule icône sans texte ni nom dans chaque ligne : c'est elle.
    goodIcons2: page(
      '<input id="t"><button id="a">Ajouter</button><ul id="l"></ul>',
      "a.onclick=()=>{const li=document.createElement('li');const s=document.createElement('span');s.textContent=t.value;const d=document.createElement('button');d.innerHTML='<svg width=\"14\" height=\"14\"><rect x=\"3\" y=\"3\" width=\"8\" height=\"10\" stroke=\"black\" fill=\"none\"/></svg>';d.onclick=()=>li.remove();li.append(s,d);l.append(li);t.value=''}"
    ),
    // Étape 315 (K2 Horizon 7B, 15/10/2026) : chaque tâche affichée dans un champ modifiable. Léo la voit à l'écran,
    // mais `innerText` ne lit pas la valeur d'un champ : la liste était comptée vide alors qu'elle marchait.
    goodFields: page(
      '<input id="t"><button id="a">Ajouter</button><div id="l"></div>',
      "a.onclick=()=>{const row=document.createElement('div');const i=document.createElement('input');i.value=t.value;const d=document.createElement('button');d.textContent='Supprimer';d.onclick=()=>row.remove();row.append(i,d);l.append(row);t.value=''}"
    ),
    bad: [
      [
        // Le champ de saisie, jamais vidé, garde « Appeler Marc » : il ne doit jamais compter comme une ligne de la liste.
        'tâches dans des champs, « Supprimer » vide toute la liste, champ de saisie jamais vidé',
        page(
          '<input id="t"><button id="a">Ajouter</button><div id="l"></div>',
          "a.onclick=()=>{const row=document.createElement('div');const i=document.createElement('input');i.value=t.value;const d=document.createElement('button');d.textContent='Supprimer';d.onclick=()=>{l.innerHTML=''};row.append(i,d);l.append(row)}"
        ),
        /fait disparaître l’autre/
      ],
      [
        'supprimer efface toute la liste',
        page('<input id="t"><button id="a">Ajouter</button><ul id="l"></ul>', "a.onclick=()=>{const li=document.createElement('li');li.innerHTML='<span>'+t.value+'</span> <button>Supprimer</button>';li.querySelector('button').onclick=()=>{l.innerHTML=''};l.append(li);t.value=''}"),
        /fait disparaître l’autre/
      ],
      ['bouton Ajouter qui ne fait rien', page('<input id="t"><button>Ajouter</button><ul></ul>'), /ne s’affichent pas/]
    ]
  },
  'formulaire-contact': {
    // Un vrai <form> : il ne marche dans Jaris que depuis l'ajout de allow-forms à l'aperçu (étape 232).
    good: page(
      '<form id="f"><input name="nom" placeholder="Nom"><input type="email" name="email"><textarea name="message"></textarea><button type="submit">Envoyer</button></form><p id="ok"></p>',
      "f.addEventListener('submit',e=>{e.preventDefault();ok.textContent='Merci, votre message a bien été envoyé.'})"
    ),
    // Étape 321 : le formulaire de K2 Horizon 7B (17/10/2026) — « Envoi en cours… », puis la confirmation 1,5 s plus
    // tard. Léo la voit ; lu 0,25 s après le clic, il était compté faux.
    goodDelayed: page(
      '<form id="f"><input name="nom" placeholder="Nom"><input type="email" name="email"><textarea name="message"></textarea><button id="b" type="submit">Envoyer</button></form><p id="ok"></p>',
      "f.addEventListener('submit',e=>{e.preventDefault();b.textContent='Envoi en cours…';setTimeout(()=>{b.textContent='Envoyer';ok.textContent='Votre message a bien été envoyé.'},1500)})"
    ),
    bad: [
      [
        'confirmation au bout de 8 s : l’attente reste bornée',
        page('<input placeholder="Nom"><input type="email"><textarea></textarea><button id="b">Envoyer</button><p id="ok"></p>', "b.onclick=()=>setTimeout(()=>{ok.textContent='Merci !'},8000)"),
        /aucun message de confirmation/
      ],
      [
        'confirmation par alerte (invisible dans l’aperçu de Jaris)',
        page('<input placeholder="Nom"><input type="email"><textarea></textarea><button id="b">Envoyer</button>', "b.onclick=()=>alert('Message envoyé !')"),
        /aucun message de confirmation/
      ]
    ]
  }
}

test('chaque application demandée a sa version juste et au moins une cassée', () => {
  assert.deepEqual(Object.keys(APPS).sort(), CODE_TEST_CASES.map((c) => c.id).sort())
})

test('les règles de l’aperçu sont celles de Jaris (generatedAppPreview.ts), sauf la partie sandbox', () => {
  const source = readFileSync(new URL('../electron/services/generatedAppPreview.ts', import.meta.url), 'utf8')
  const csp = source.match(/export const PREVIEW_CSP =\s*"([^"]+)"/)?.[1]
  assert.ok(csp)
  assert.equal(csp.replace(/; sandbox [^;]+$/, ''), PREVIEW_CSP_FOR_TEST)
  assert.match(csp, /sandbox allow-scripts allow-forms$/)
  assert.match(withPreviewRules('<html><head><title>x</title></head></html>'), /<head><meta http-equiv="Content-Security-Policy"/)
})

for (const testCase of CODE_TEST_CASES) {
  test(`« ${testCase.id} » : l’application juste passe, les cassées échouent avec leur raison`, options, async () => {
    const { page: browserPage, close } = await openBrowser(browserPath)
    try {
      for (const variant of ['good', 'goodLong', 'goodIcons', 'goodIcons2', 'goodBareText', 'goodFields', 'goodDelayed']) {
        if (APPS[testCase.id][variant]) assert.equal(await checkGeneratedApp(browserPage, testCase, APPS[testCase.id][variant]), null, variant)
      }
    } finally {
      await close()
    }
    for (const [what, html, reason] of APPS[testCase.id].bad) {
      const { page: p, close: c } = await openBrowser(browserPath)
      try {
        const result = await checkGeneratedApp(p, testCase, html)
        assert.ok(result, `${what} : devait échouer`)
        assert.match(result, reason, what)
      } finally {
        await c()
      }
    }
  })
}

// Étape 466 : l'aperçu de Jaris remplace localStorage (refusé dans l'iframe isolée) par une mémoire — le test aussi.
test('étape 466 : la mémoire de l’aperçu est EXACTEMENT celle de Jaris (generatedAppPreview.ts)', () => {
  const source = readFileSync(new URL('../electron/services/generatedAppPreview.ts', import.meta.url), 'utf8')
  const block = source.match(/export const MEMORY_STORAGE_SCRIPT =\s*([\s\S]*?)\r?\n\r?\n/)?.[1]
  assert.ok(block, 'MEMORY_STORAGE_SCRIPT introuvable')
  const script = Function(`return ${block}`)()
  assert.equal(script, `<script>${PREVIEW_MEMORY_STORAGE_SOURCE}</script>`)
})

test('étape 466 : une liste de tâches qui enregistre dans localStorage (comme la consigne le demande) passe, comme dans Jaris', options, async () => {
  // Le cas réel de qwen3.8:27b (campagne du 11/11) : lecture et écriture protégées par try/catch, liste relue à chaque ajout.
  const html = page(
    '<input id="t" type="text"><button id="a">Ajouter</button><ul id="l"></ul>',
    `function load(){try{var d=localStorage.getItem('tasks');return d?JSON.parse(d):[]}catch(e){return []}}
     function save(t){try{localStorage.setItem('tasks',JSON.stringify(t))}catch(e){}}
     function render(t){var l=document.getElementById('l');l.innerHTML='';t.forEach(function(x,i){var li=document.createElement('li');li.textContent=x+' ';var b=document.createElement('button');b.textContent='Supprimer';b.onclick=function(){var c=load();c.splice(i,1);save(c);render(c)};li.appendChild(b);l.appendChild(li)})}
     document.getElementById('a').onclick=function(){var v=document.getElementById('t').value.trim();if(!v)return;var t=load();t.push(v);save(t);document.getElementById('t').value='';render(t)}
     render(load())`
  )
  const { page: p, close } = await openBrowser(browserPath)
  try {
    assert.equal(await checkGeneratedApp(p, CODE_TEST_CASES.find((c) => c.id === 'liste-taches'), html), null)
  } finally {
    await close()
  }
  // Même sans try/catch : l'aperçu fournit la mémoire, l'application ne plante plus (avant l'étape 466, le test la
  // comptait fausse alors qu'elle marche dans Jaris depuis l'étape 368).
  const { page: p2, close: close2 } = await openBrowser(browserPath)
  try {
    const form = page('<input placeholder="Nom"><input type="email"><textarea></textarea><button id="b">Envoyer</button><p id="ok"></p>', "b.onclick=()=>{localStorage.setItem('m','1');ok.textContent='Merci !'}")
    assert.equal(await checkGeneratedApp(p2, CODE_TEST_CASES.find((c) => c.id === 'formulaire-contact'), form), null)
  } finally {
    await close2()
  }
})

test('une application qui boucle à l’infini est arrêtée et comptée fausse, sans bloquer le test', options, async () => {
  const { page: p, close } = await openBrowser(browserPath)
  try {
    const html = page('<div>0</div><button id="p">+1</button>', 'p.onclick=()=>{while(true){}}')
    const result = await checkGeneratedApp(p, CODE_TEST_CASES[0], html)
    assert.match(result, /ne répond plus/)
  } finally {
    await close()
  }
})

// Léo, 04/10/2026 : « on ne sait pas s'il l'a vraiment fait ou pas » — chaque geste du navigateur automatique est
// journalisé, dans l'ordre : quel bouton (trouvé comment, cliqué où), quelle saisie, ce que l'écran affichait.
test('journal des gestes : chaque clic, saisie et lecture est noté, réussite comme échec', options, async () => {
  const { page: p, close } = await openBrowser(browserPath)
  try {
    const journal = []
    assert.equal(await checkGeneratedApp(p, CODE_TEST_CASES[0], APPS.compteur.good, journal), null)
    assert.equal(journal[0], 'application ouverte avec les règles de l’aperçu de Jaris')
    assert.equal(journal.filter((e) => /^bouton « \+1 » trouvé par son texte \(« \+1 »\), cliqué au point \(\d+, \d+\)$/.test(e)).length, 5)
    assert.ok(journal.some((e) => /^bouton « Remettre à zéro » trouvé par son texte .*cliqué au point/.test(e)))
    assert.deepEqual(journal.filter((e) => e.startsWith('lu les nombres')), [
      'lu les nombres affichés : 0',
      'lu les nombres affichés : 3',
      'lu les nombres affichés : 0',
      'lu les nombres affichés : 2'
    ])

    const icons = []
    assert.equal(await checkGeneratedApp(p, CODE_TEST_CASES[0], APPS.compteur.goodIcons, icons), null)
    assert.ok(icons.some((e) => /bouton « \+1 » trouvé par son nom dans le code \(« btn-increment »\)/.test(e)))

    const typed = []
    assert.equal(await checkGeneratedApp(p, CODE_TEST_CASES[1], APPS.addition.good, typed), null)
    assert.ok(typed.includes('tapé « 12 » dans le champ n° 1'))
    assert.ok(typed.some((e) => /^lu le texte de la page : « .*42/.test(e)))
  } finally {
    await close()
  }
  const { page: q, close: c } = await openBrowser(browserPath)
  try {
    const journal = []
    const missing = page('<div>0</div><button>Plus</button>')
    assert.match(await checkGeneratedApp(q, CODE_TEST_CASES[0], missing, journal), /bouton « \+1 » introuvable/)
    assert.equal(journal.at(-1), 'bouton « +1 » cherché, introuvable — boutons visibles : « Plus »')
  } finally {
    await c()
  }
})

// Étape 525 (Léo, version Store : « le navigateur s'est fermé dès son lancement (code 0) ») : un navigateur qui passe la
// main à un autre processus (le lanceur sort en code 0) n'est plus un échec ; celui qui a pris la suite est fermé par son
// port de contrôle (il n'est pas notre processus). Et le profil va dans le dossier donné par Jaris (hors d'AppData).
test(
  'étape 525 : navigateur qui passe la main (code 0) — la page marche, puis le vrai navigateur est fermé ; profil dans le dossier donné',
  { ...options, skip: options.skip || (process.platform === 'win32' ? 'il faut un shell Unix pour simuler le lanceur' : false) },
  async () => {
    const { mkdtempSync, readdirSync, rmSync, writeFileSync } = await import('node:fs')
    const { execFileSync } = await import('node:child_process')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const dir = mkdtempSync(join(tmpdir(), 'jaris-lanceur-'))
    const root = join(dir, 'donnees', 'navigateur-test')
    const launcher = join(dir, 'lanceur.sh')
    // Comme Edge lancé depuis un paquet du Store : le vrai navigateur continue à part, le lanceur sort aussitôt en code 0.
    writeFileSync(launcher, `#!/bin/sh\nsetsid "${browserPath}" "$@" >/dev/null 2>&1 &\nexit 0\n`, { mode: 0o755 })
    const alive = () => {
      try {
        return execFileSync('pgrep', ['-f', root], { encoding: 'utf8' }).trim().split('\n').filter(Boolean).length
      } catch {
        return 0
      }
    }
    try {
      const { page, close } = await openBrowser(launcher, { profileRoot: root })
      assert.equal(readdirSync(root).length, 1, 'le profil est dans le dossier donné')
      await page.loadHtml('<p id="x">ok</p>')
      assert.equal(await page.evaluate("document.getElementById('x').textContent"), 'ok')
      assert.ok(alive() > 0, 'le navigateur qui a pris la suite tourne')
      await close()
      // Chromium ferme ses processus un par un : sur une machine chargée, plus de 3 s (vu le 01/12/2026, aussi sur la
      // version d'avant). On attend tant que ce nombre DIMINUE (inactivité, jamais une durée totale fixe), 15 s au plus.
      for (let i = 0, last = alive(), still = 0; last > 0 && still < 30 && i < 150; i++) {
        await new Promise((r) => setTimeout(r, 100))
        const now = alive()
        still = now < last ? 0 : still + 1
        last = now
      }
      assert.equal(alive(), 0, 'fermé par son port de contrôle')
      assert.deepEqual(readdirSync(root), [], 'profil effacé')
    } finally {
      try {
        execFileSync('pkill', ['-f', root])
      } catch {
        /* déjà fermé */
      }
      rmSync(dir, { recursive: true, force: true })
    }
  }
)

// Étape 528 (code de Nanbeige4.3, 27/11/2026) : sa réflexion est écrite DANS la réponse, avec des brouillons complets
// pleins de « ... ». Jaris (chat() dans ollama.ts) retire tout ce qui précède le dernier « </think> » avant de chercher
// le code : le test aussi, sinon il juge le brouillon au lieu de la page que Jaris aurait reçue.
test('étape 528 : le code est pris APRÈS la réflexion fuitée, jamais dans un brouillon de la réflexion', () => {
  const draft = '<!DOCTYPE html>\n<html><head><style>...</style></head><body><script>...</script></body></html>'
  const real = '<!DOCTYPE html>\n<html><head><style>body{margin:0}</style></head><body><p>ok</p></body></html>'
  const content = `<think>\nJe prépare la page.\n\`\`\`html\n${draft}\n\`\`\`\nVoilà le plan.\n</think>\n\n\`\`\`html\n${real}\n\`\`\`\nCe que fait la page…`
  assert.equal(extractHtml(content), real)
  // Sans réflexion, inchangé (comme codeGenerator.ts) ; une réponse vide ne plante pas.
  assert.equal(extractHtml(`\`\`\`html\n${real}\n\`\`\``), real)
  assert.equal(extractHtml(''), null)
  // Copie fidèle de Jaris : même logique de choix que extractHtml de codeGenerator.ts.
  const source = readFileSync(new URL('../electron/services/codeGenerator.ts', import.meta.url), 'utf8')
  assert.match(source, /const score = \(document: string\): number =>\s*\(\/<body\[\\s>\]\/i\.test\(document\) \? 2 : 0\) \+ \(\/<\\\/html>\/i\.test\(document\) \? 1 : 0\)/)
  const ollama = readFileSync(new URL('../electron/services/ollama.ts', import.meta.url), 'utf8')
  assert.match(ollama, /content: stripLeakedThinking\(data\.message\.content \?\? ''\)/, 'Jaris retire bien la réflexion fuitée avant le code')
})
