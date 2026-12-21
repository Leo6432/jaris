import assert from 'node:assert/strict'
import { transformSync } from 'esbuild'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import test from 'node:test'

/**
 * Étape 606 : les défauts d'affichage d'une application générée, mesurés dans la page (appAppearance.ts) — dans un vrai
 * navigateur. Deux moitiés aussi importantes l'une que l'autre : chaque défaut planté est relevé, et des pages réussies
 * (menus rangés hors de l'écran, écran de départ, points de suspension, dégradés…) ne font RIEN relever : un faux défaut
 * ferait « corriger » une page qui va bien.
 */
let chromium = null
try {
  ;({ chromium } = await import(process.env.PLAYWRIGHT_MODULE || '/opt/node22/lib/node_modules/playwright/index.mjs'))
} catch {
  chromium = null
}
const options = { skip: chromium ? false : 'Playwright indisponible dans cet environnement' }
const root = fileURLToPath(new URL('..', import.meta.url))

function loadScript() {
  const source = readFileSync(join(root, 'electron/services/appAppearance.ts'), 'utf8')
  const module = { exports: {} }
  vm.runInNewContext(transformSync(source, { loader: 'ts', format: 'cjs' }).code, { module, exports: module.exports })
  return module.exports.APPEARANCE_SCRIPT
}

const page = (css, body, script = '') =>
  `<!DOCTYPE html><html lang="fr"><head><meta charset="utf-8"><style>*{box-sizing:border-box}body{margin:0;font-family:sans-serif}${css}</style></head><body>${body}<script>${script}</script></body></html>`

const BROKEN = {
  'page vide': [page('', ''), /la page est vide/],
  'barre d’outils plus large que la page': [
    page('.bar{display:flex;gap:8px}.bar button{flex:0 0 160px;height:40px}', `<div class="bar">${'<button>Une action</button>'.repeat(9)}</div>`),
    /dépasse de la page en largeur/
  ],
  'jeu plus large que l’aperçu': [page('', '<h1>Snake</h1><canvas id="jeu" width="1400" height="400"></canvas>'), /<canvas#jeu> dépasse de la page en largeur \(\d+ px/],
  'bouton sous le bas d’une page qui ne défile pas': [
    page('html,body{height:100%;overflow:hidden}.zone{height:900px;background:#eee}', '<div class="zone"></div><button id="jouer">Jouer</button>'),
    /<button#jouer> « Jouer » est sous le bas de la page/
  ],
  'texte coupé dans une étiquette': [
    page('.pill{width:70px;height:28px;overflow:hidden;white-space:nowrap;background:#ddd;display:block}', '<p>Catégorie</p><span class="pill">Produits d’entretien</span>'),
    /le texte de <span\.pill> .* ne tient pas dans son cadre/
  ],
  'texte de bouton qui déborde': [
    page('button{width:60px;white-space:nowrap}', '<h1>Liste</h1><button id="add">Ajouter une tâche</button>'),
    /le texte de <button#add> .* ne tient pas dans son cadre/
  ],
  'texte coupé en hauteur': [
    page('.carte{width:200px;height:40px;overflow:hidden;line-height:20px;background:#eee}', '<div class="carte">Un long texte qui prend au moins cinq lignes dans cette carte trop petite pour lui, et dont on ne voit que le début.</div>'),
    /est coupé en hauteur/
  ],
  'bouton recouvert': [
    page('.score{position:absolute;top:0;left:0;width:200px;height:60px;background:#fff}button{height:40px;width:120px}', '<button id="start">Démarrer</button><div class="score">Score : 0</div>'),
    /<button#start> « Démarrer » est recouvert par <div\.score>/
  ],
  'texte blanc sur blanc': [page('.t{color:#fff}', '<h1>Météo</h1><p class="t">Il fait 21 degrés</p>'), /<p\.t> .* est presque de la couleur de son fond/],
  'texte gris sur une carte grise': [page('.c{background:#8a8a8a;padding:20px}.c p{color:#999}', '<h1>Notes</h1><div class="c"><p>Acheter du pain</p></div>'), /presque de la couleur de son fond/]
}

const CLEAN = {
  'liste de tâches': page(
    'body{background:linear-gradient(135deg,#667eea,#764ba2);min-height:100vh;padding:24px}.app{max-width:480px;margin:auto;background:#fff;border-radius:16px;padding:24px;box-shadow:0 10px 30px #0003}h1{margin:0 0 16px}form{display:flex;gap:8px}input[type=text]{flex:1;min-width:0;padding:10px;border:1px solid #ccc;border-radius:8px}button{padding:10px 16px;border:0;border-radius:8px;background:#667eea;color:#fff}li{display:flex;align-items:center;gap:8px;padding:10px 0}.vide{color:#777}',
    '<div class="app"><h1>Mes tâches</h1><form><input type="text" placeholder="Nouvelle tâche"><button>Ajouter</button></form><ul><li><input type="checkbox"> Acheter du pain <button class="x">×</button></li></ul><p class="vide">Encore une tâche à faire</p></div>'
  ),
  'jeu avec écran de départ par-dessus': page(
    'body{background:#111;color:#eee;display:grid;place-items:center;min-height:100vh}.jeu{position:relative}canvas{background:#000;max-width:100%}.depart{position:absolute;inset:0;background:#000c;display:grid;place-items:center}.pad button{width:56px;height:56px}',
    '<div class="jeu"><canvas width="400" height="400"></canvas><div class="pad"><button>◀</button><button>▶</button></div><div class="depart"><div><h2>Snake</h2><button>Jouer</button></div></div></div>'
  ),
  'menu rangé à gauche, message rangé en bas': page(
    'nav{position:fixed;left:0;top:0;bottom:0;width:240px;transform:translateX(-100%);background:#222;color:#fff}.toast{position:fixed;bottom:-80px;left:20px;background:#222;color:#fff;padding:12px}header{display:flex;justify-content:space-between;padding:16px}',
    '<nav><a href="#">Accueil</a><a href="#">Réglages</a></nav><header><button>☰</button><b>Recettes</b></header><p>Choisis une recette.</p><div class="toast">Enregistré</div>'
  ),
  'tableau qui défile dans son cadre': page(
    '.cadre{overflow-x:auto;max-width:100%}td,th{padding:8px 40px;white-space:nowrap;border:1px solid #ddd}',
    `<h1>Budget</h1><div class="cadre"><table><tr>${'<th>Colonne</th>'.repeat(14)}</tr><tr>${'<td>12,50 €</td>'.repeat(14)}</tr></table></div>`
  ),
  'points de suspension et lignes limitées': page(
    '.t{width:120px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.d{width:200px;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}',
    '<h1>Films</h1><div class="t">Le seigneur des anneaux, la communauté</div><div class="d">Un hobbit reçoit un anneau et doit traverser tout le pays pour le détruire, avec ses amis et ses ennemis.</div>'
  ),
  'panneau replié, fenêtre cachée, case à cocher dessinée': page(
    '.pan{max-height:0;overflow:hidden}.modal{display:none;position:fixed;inset:0}.sw{position:relative;display:inline-block;width:44px;height:24px}.sw input{opacity:0;position:absolute}.sw span{position:absolute;inset:0;background:#ccc;border-radius:12px}',
    '<h2>Réglages</h2><button>Voir plus</button><div class="pan"><p>Un texte replié.</p></div><div class="modal"><button>Fermer</button></div><label class="sw"><input type="checkbox"><span></span></label>'
  ),
  'titre blanc sur dégradé, bouton désactivé, texte en dégradé': page(
    '.hero{background:linear-gradient(90deg,#0f2027,#2c5364);color:#fff;padding:60px}.g{background:linear-gradient(90deg,#f00,#00f);-webkit-background-clip:text;color:transparent}button:disabled{color:#ddd;background:#eee}',
    '<div class="hero"><h1>Bienvenue</h1><p>Un convertisseur simple.</p></div><h2 class="g">Convertir</h2><button disabled>Valider</button>'
  ),
  'décor flou qui sort de la page': page(
    'body{overflow-x:hidden;background:#0b0b12;color:#fff}.halo{position:absolute;right:-200px;top:-100px;width:500px;height:500px;border-radius:50%;background:#50f8;filter:blur(80px)}main{position:relative;padding:40px}',
    '<div class="halo"></div><main><h1>Minuteur</h1><p>25:00</p><button>Démarrer</button></main>'
  ),
  'calculatrice': page(
    '.calc{width:300px;margin:40px auto;background:#222;padding:16px;border-radius:16px}.e{height:60px;color:#fff;text-align:right;font-size:32px;overflow:hidden}.g{display:grid;grid-template-columns:repeat(4,1fr);gap:8px}.g button{height:56px;font-size:20px;border:0;border-radius:10px;background:#444;color:#fff}',
    `<div class="calc"><div class="e">0</div><div class="g">${['C', '±', '%', '÷', '7', '8', '9', '×', '4', '5', '6', '−', '1', '2', '3', '+', '0', '.', '='].map((k) => `<button>${k}</button>`).join('')}</div></div>`
  )
}

test('chaque défaut planté est relevé, et aucune page réussie ne l’est', options, async () => {
  const script = loadScript()
  const browser = await chromium.launch()
  try {
    const context = await browser.newContext({ viewport: { width: 1024, height: 720 } })
    const tab = await context.newPage()
    for (const [name, [html, expected]] of Object.entries(BROKEN)) {
      await tab.setContent(html)
      const found = await tab.evaluate(script)
      assert.ok(found.some((text) => expected.test(text)), `${name} : pas relevé (${JSON.stringify(found)})`)
      assert.ok(found.length <= 6, name)
    }
    for (const width of [1024, 520]) {
      await tab.setViewportSize({ width, height: 720 })
      for (const [name, html] of Object.entries(CLEAN)) {
        await tab.setContent(html)
        const found = await tab.evaluate(script)
        assert.equal(JSON.stringify(found), '[]', `${name} (${width} px) : faux défaut`)
      }
    }
  } finally {
    await browser.close()
  }
})
