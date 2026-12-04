import assert from 'node:assert/strict'
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { deflateRawSync } from 'node:zlib'
import { loadTsModule } from './load-ts-module.mjs'

/**
 * Étape 548 (Léo : « PDF / Word dans le Chat ») : le texte d'un document, lu sur le PC (documentText.ts) — avec le VRAI
 * pdf.js (pas un faux), sur de vrais fichiers : un PDF avec du texte, un « scan » sans texte, un .docx, un texte brut.
 */
const nodeRequire = createRequire(import.meta.url)
const fixtures = fileURLToPath(new URL('./fixtures/', import.meta.url))
const documentText = loadTsModule('electron/services/documentText.ts', {
  './boundedRead': loadTsModule('electron/services/boundedRead.ts', { 'fs/promises': nodeRequire('fs/promises') }),
  'fs/promises': nodeRequire('fs/promises'),
  path: nodeRequire('path'),
  zlib: nodeRequire('zlib'),
  // Le vrai pdf.js (module ESM), tel que le main compilé l'importe.
  'pdfjs-dist/legacy/build/pdf.mjs': await import('pdfjs-dist/legacy/build/pdf.mjs')
})

test('étape 548 : un vrai PDF — le texte de toutes ses pages, dans l’ordre', async () => {
  const doc = await documentText.extractDocumentText(join(fixtures, 'document-texte.pdf'))
  assert.equal(doc.name, 'document-texte.pdf')
  assert.equal(doc.truncated, false)
  assert.match(doc.text, /Facture n° 42/)
  assert.match(doc.text, /Montant total : 1 250,00 €/)
  assert.match(doc.text, /Échéance : 15 décembre 2026/)
  assert.ok(doc.text.indexOf('Échéance') < doc.text.indexOf('Page deux'), 'pages dans l’ordre')
})

test('étape 548 : un PDF sans texte (image scannée) — la vraie raison', async () => {
  await assert.rejects(documentText.extractDocumentText(join(fixtures, 'document-scan.pdf')), /pas de texte lisible|image scannée/)
})

test('étape 548 : un .docx — paragraphes, tabulations, sauts de ligne et caractères spéciaux', async () => {
  const doc = await documentText.extractDocumentText(join(fixtures, 'document.docx'))
  assert.equal(doc.text, 'Contrat de location\nLoyer :\t650 & charges\nPréavis : 3 mois\nSigné à Laval')
})

test('étape 548 : texte brut, trop long, vide, format inconnu, archive abîmée', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'jaris-doc-'))
  try {
    const long = join(dir, 'long.txt')
    writeFileSync(long, '﻿' + 'mot '.repeat(documentText.MAX_DOCUMENT_CHARS))
    const doc = await documentText.extractDocumentText(long)
    assert.equal(doc.truncated, true)
    assert.equal(doc.text.length, documentText.MAX_DOCUMENT_CHARS)
    assert.ok(!doc.text.startsWith('﻿'))
    writeFileSync(join(dir, 'vide.md'), '  \n\n ')
    await assert.rejects(documentText.extractDocumentText(join(dir, 'vide.md')), /vide/)
    writeFileSync(join(dir, 'programme.exe'), 'MZ')
    await assert.rejects(documentText.extractDocumentText(join(dir, 'programme.exe')), /PDF, les documents Word/)
    writeFileSync(join(dir, 'abime.docx'), 'pas une archive')
    await assert.rejects(documentText.extractDocumentText(join(dir, 'abime.docx')), /illisible/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// Une « bombe zip » (quelques Ko qui se décompressent en Go) ne doit jamais remplir la mémoire.
test('étape 548 : un .docx qui se décompresserait en énorme est refusé avant d’être lu', () => {
  const huge = 50 * 1024 * 1024
  const compressed = deflateRawSync(Buffer.alloc(1024))
  const name = Buffer.from('word/document.xml')
  const local = Buffer.alloc(30)
  local.writeUInt32LE(0x04034b50, 0)
  local.writeUInt16LE(8, 8)
  local.writeUInt32LE(compressed.length, 18)
  local.writeUInt32LE(huge, 22)
  local.writeUInt16LE(name.length, 26)
  const central = Buffer.alloc(46)
  central.writeUInt32LE(0x02014b50, 0)
  central.writeUInt16LE(8, 10)
  central.writeUInt32LE(compressed.length, 20)
  central.writeUInt32LE(huge, 24)
  central.writeUInt16LE(name.length, 28)
  central.writeUInt32LE(0, 42)
  const centralOffset = local.length + name.length + compressed.length
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(1, 8)
  end.writeUInt16LE(1, 10)
  end.writeUInt32LE(central.length + name.length, 12)
  end.writeUInt32LE(centralOffset, 16)
  const zip = Buffer.concat([local, name, compressed, central, name, end])
  assert.throws(() => documentText.zipEntry(zip, 'word/document.xml'), /trop gros/)
  assert.equal(documentText.zipEntry(zip, 'absent.xml'), null)
})

test('étape 548 : pdf.js reste lu dans sa version « legacy » (Node), et l’installeur garde ce qu’il faut', () => {
  const builder = readFileSync(new URL('../electron-builder.yml', import.meta.url), 'utf8')
  assert.match(builder, /'!node_modules\/pdfjs-dist\/\{web,build,image_decoders,types,wasm,iccs\}\/\*\*'/)
  assert.doesNotMatch(builder, /!node_modules\/pdfjs-dist\/legacy\/build/, 'le build « legacy » lu par le main doit rester')
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  assert.ok(pkg.dependencies['pdfjs-dist'], 'dépendance de l’appli (gardée hors du paquet compilé, empaquetée par electron-builder)')
})

// Étape 550 : un document DÉPOSÉ (l'écran n'a que ses octets) — même lecture, nom et taille revérifiés.
test('étape 550 : un document déposé est lu depuis ses octets ; nom inconnu ou fichier trop gros refusés', async () => {
  const pdf = readFileSync(join(fixtures, 'document-texte.pdf'))
  const doc = await documentText.extractDocumentFromBytes('C:\\Users\\Léo\\facture.pdf', pdf)
  assert.equal(doc.name, 'facture.pdf', 'jamais un chemin, seulement le nom')
  assert.match(doc.text, /Facture n° 42/)
  await assert.rejects(documentText.extractDocumentFromBytes('programme.exe', Buffer.from('MZ')), /PDF, les documents Word/)
  await assert.rejects(documentText.extractDocumentFromBytes('enorme.txt', Buffer.alloc(51 * 1024 * 1024)), /trop gros/)
  assert.equal(documentText.isDocumentName('Rapport.DOCX'), true)
  assert.equal(documentText.isDocumentName('photo.png'), false)
})

// Étape 554 (CodeQL « file system race condition ») : la taille vérifiée est celle du fichier LU, par le même descripteur.
test('étape 554 : lecture bornée — le contenu exact, « trop gros » au-delà de la limite, un dossier n’est pas un fichier', async (t) => {
  const { readFileUpTo } = loadTsModule('electron/services/boundedRead.ts', { 'fs/promises': nodeRequire('fs/promises') })
  const { mkdtempSync, writeFileSync, rmSync, mkdirSync } = nodeRequire('fs')
  const { join } = nodeRequire('path')
  const dir = mkdtempSync(join(nodeRequire('os').tmpdir(), 'jaris-borne-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'a.txt')
  writeFileSync(file, 'x'.repeat(200_000))
  const read = await readFileUpTo(file, 200_000)
  assert.equal(read.bytes.length, 200_000)
  assert.equal(read.bytes.toString(), 'x'.repeat(200_000))
  assert.deepEqual(await readFileUpTo(file, 199_999), { tooBig: true })
  mkdirSync(join(dir, 'dossier'))
  const folder = await readFileUpTo(join(dir, 'dossier'), 10).catch((err) => ({ error: err.code }))
  assert.ok('notFile' in folder || folder.error === 'EISDIR', JSON.stringify(folder))
})
