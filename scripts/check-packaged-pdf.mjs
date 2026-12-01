/**
 * Étape 548 : l'installeur garde bien pdf.js, et il LIT un vrai PDF tel qu'il est empaqueté (les exclusions
 * d'electron-builder.yml ne doivent jamais retirer ce dont le main a besoin). Lancé par la CI Windows :
 *   node scripts/check-packaged-pdf.mjs <dossier où app.asar a été extrait>
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'

const root = process.argv[2]
if (!root) throw new Error('Dossier de app.asar extrait manquant.')
const entry = join(root, 'node_modules', 'pdfjs-dist', 'legacy', 'build', 'pdf.mjs')
const pdfjs = await import(pathToFileURL(entry).href)
const fixture = fileURLToPath(new URL('./fixtures/document-texte.pdf', import.meta.url))
const loading = pdfjs.getDocument({ data: new Uint8Array(readFileSync(fixture)), disableFontFace: true, useSystemFonts: false, verbosity: 0 })
const doc = await loading.promise
const page = await doc.getPage(1)
const text = (await page.getTextContent()).items.map((item) => item.str ?? '').join(' ')
await loading.destroy()
if (!/Facture n° 42/.test(text)) throw new Error(`Texte du PDF introuvable dans l'installeur : « ${text.slice(0, 120)} »`)
console.log('pdf.js empaqueté : un vrai PDF est lu.')
