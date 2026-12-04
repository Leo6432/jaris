import { basename, extname } from 'path'
import { inflateRawSync } from 'zlib'
import { t } from '../../shared/i18n'
import { readFileUpTo } from './boundedRead'

/**
 * Étape 548 (Léo : « PDF / Word dans le Chat ») : le texte d'un document choisi dans le Chat, lu ICI, sur le PC — rien
 * n'est envoyé ailleurs. PDF par pdf.js (Mozilla, Apache-2.0, lecture du texte seulement), Word (.docx) en lisant
 * directement son XML (un .docx est une archive zip), texte brut tel quel.
 *
 * Le texte est plafonné (MAX_DOCUMENT_CHARS) : au-delà, la fenêtre du modèle déborderait ; Jaris dit alors qu'il n'a lu
 * que le début. Chaque refus a sa vraie raison (protégé par un mot de passe, image scannée sans texte, fichier abîmé).
 */

export const DOCUMENT_EXTENSIONS = ['pdf', 'docx', 'txt', 'md', 'csv'] as const
/** Environ 6 000 mots : assez pour un contrat, une facture, un cours ; la fenêtre du modèle suit (ollama.ts). */
export const MAX_DOCUMENT_CHARS = 24_000
const MAX_FILE_BYTES = 50 * 1024 * 1024
/** Un .docx « gonflé » (zip bomb) ne doit jamais remplir la mémoire. */
const MAX_XML_BYTES = 40 * 1024 * 1024

export interface DocumentText {
  name: string
  text: string
  /** Le document était plus long que MAX_DOCUMENT_CHARS : seul le début est lu. */
  truncated: boolean
}

export async function extractDocumentText(path: string): Promise<DocumentText> {
  checkDocumentName(basename(path))
  // Étape 554 : taille vérifiée et lecture par le même descripteur (boundedRead.ts).
  const read = await readFileUpTo(path, MAX_FILE_BYTES)
  if ('tooBig' in read) throw new Error(t('document.error.tooBig', { mb: Math.round(MAX_FILE_BYTES / 1024 / 1024) }))
  if ('notFile' in read) throw new Error(t('document.error.unreadable', { error: basename(path) }))
  return extractDocumentFromBytes(basename(path), read.bytes)
}

/** Un document reconnu à son extension (le seul indice fiable d'un fichier choisi ou déposé). */
export function isDocumentName(name: string): boolean {
  return (DOCUMENT_EXTENSIONS as readonly string[]).includes(extname(name).slice(1).toLowerCase())
}

function checkDocumentName(name: string): void {
  if (!isDocumentName(name)) throw new Error(t('document.error.unsupported'))
}

/**
 * Étape 550 (Léo : un PDF glissé sur le widget du Chat était refusé) : le même texte à partir des octets d'un fichier
 * DÉPOSÉ (l'écran n'a pas son chemin). Nom et taille revérifiés ici : ils viennent de l'écran.
 */
export async function extractDocumentFromBytes(name: string, bytes: Buffer): Promise<DocumentText> {
  checkDocumentName(name)
  if (bytes.length > MAX_FILE_BYTES) throw new Error(t('document.error.tooBig', { mb: Math.round(MAX_FILE_BYTES / 1024 / 1024) }))
  const extension = extname(name).slice(1).toLowerCase()
  let raw: string
  if (extension === 'pdf') raw = await pdfText(bytes)
  else if (extension === 'docx') raw = docxText(bytes)
  else raw = bytes.toString('utf8').replace(/^﻿/, '')
  const text = tidy(raw)
  if (!text) throw new Error(extension === 'pdf' ? t('document.error.noText') : t('document.error.empty'))
  // Le nom seul, jamais un chemin (barres de Windows comprises, quel que soit le système qui lit).
  const shortName = name.split(/[\\/]/).pop() || name
  return { name: shortName, text: text.slice(0, MAX_DOCUMENT_CHARS), truncated: text.length > MAX_DOCUMENT_CHARS }
}

function tidy(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t ]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** pdf.js, importé seulement quand un PDF est lu (il est lourd), sans rendu ni police : le texte seul. */
async function pdfText(bytes: Buffer): Promise<string> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs')
  const loading = pdfjs.getDocument({ data: new Uint8Array(bytes), disableFontFace: true, useSystemFonts: false, verbosity: 0 })
  try {
    let doc: Awaited<typeof loading.promise>
    try {
      doc = await loading.promise
    } catch (err) {
      const name = err instanceof Error ? err.name : ''
      if (name === 'PasswordException') throw new Error(t('document.error.protected'))
      throw new Error(t('document.error.unreadable', { error: err instanceof Error ? err.message : String(err) }))
    }
    const pages: string[] = []
    let length = 0
    for (let number = 1; number <= doc.numPages && length <= MAX_DOCUMENT_CHARS; number++) {
      const page = await doc.getPage(number)
      const content = await page.getTextContent()
      const text = content.items.map((item) => ('str' in item ? item.str + (item.hasEOL ? '\n' : '') : '')).join('')
      pages.push(text)
      length += text.length
    }
    return pages.join('\n\n')
  } finally {
    void loading.destroy()
  }
}

/** Le texte d'un .docx : l'entrée `word/document.xml` de l'archive, paragraphes et tabulations gardés. */
export function docxText(bytes: Buffer): string {
  const xml = zipEntry(bytes, 'word/document.xml')
  if (xml === null) throw new Error(t('document.error.unreadable', { error: 'word/document.xml' }))
  let text = xml
    // La mise en page du XML (retours à la ligne entre les balises) n'est pas du texte ; une espace seule dans
    // <w:t xml:space="preserve"> </w:t>, si.
    .replace(/>\s*\n\s*</g, '><')
    .replace(/<w:tab\/>/g, '\t')
    .replace(/<w:(?:br|cr)\/>/g, '\n')
    .replace(/<\/w:p>/g, '\n')
  // Étape 554 (CodeQL « Incomplete multi-character sanitization ») : retirer les balises jusqu'à ce qu'il n'en reste
  // plus — un seul passage pouvait en recoller une avec les morceaux de deux autres (« <<a>b> »).
  for (let previous = ''; previous !== text; ) {
    previous = text
    text = text.replace(/<[^>]+>/g, '')
  }
  return decodeXmlText(text)
}

function decodeXmlText(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (whole, entity: string) => {
    const lower = entity.toLowerCase()
    if (lower === 'amp') return '&'
    if (lower === 'lt') return '<'
    if (lower === 'gt') return '>'
    if (lower === 'quot') return '"'
    if (lower === 'apos') return "'"
    const code = lower.startsWith('#x') ? Number.parseInt(lower.slice(2), 16) : Number.parseInt(lower.slice(1), 10)
    return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole
  })
}

/**
 * Une entrée d'une archive zip, par son répertoire central (la seule source fiable des tailles). Méthodes 0 (stockée) et
 * 8 (deflate), les seules d'un .docx. `null` si l'entrée n'existe pas.
 */
export function zipEntry(zip: Buffer, wanted: string): string | null {
  const unreadable = (detail: string): Error => new Error(t('document.error.unreadable', { error: detail }))
  // Fin du répertoire central : dans les 64 Ko + 22 octets de la fin (commentaire de l'archive compris).
  let end = -1
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 22 - 0xffff); i--) {
    if (zip.readUInt32LE(i) === 0x06054b50) {
      end = i
      break
    }
  }
  if (end < 0) throw unreadable('zip')
  const count = zip.readUInt16LE(end + 10)
  let offset = zip.readUInt32LE(end + 16)
  for (let entry = 0; entry < count; entry++) {
    if (offset + 46 > zip.length || zip.readUInt32LE(offset) !== 0x02014b50) throw unreadable('zip')
    const method = zip.readUInt16LE(offset + 10)
    const compressedSize = zip.readUInt32LE(offset + 20)
    const size = zip.readUInt32LE(offset + 24)
    const nameLength = zip.readUInt16LE(offset + 28)
    const extraLength = zip.readUInt16LE(offset + 30)
    const commentLength = zip.readUInt16LE(offset + 32)
    const localOffset = zip.readUInt32LE(offset + 42)
    const name = zip.toString('utf8', offset + 46, offset + 46 + nameLength)
    offset += 46 + nameLength + extraLength + commentLength
    if (name !== wanted) continue
    if (size > MAX_XML_BYTES) throw new Error(t('document.error.tooBig', { mb: Math.round(MAX_FILE_BYTES / 1024 / 1024) }))
    if (localOffset + 30 > zip.length || zip.readUInt32LE(localOffset) !== 0x04034b50) throw unreadable('zip')
    const start = localOffset + 30 + zip.readUInt16LE(localOffset + 26) + zip.readUInt16LE(localOffset + 28)
    const data = zip.subarray(start, start + compressedSize)
    if (method === 0) return data.toString('utf8')
    if (method === 8) return inflateRawSync(data, { maxOutputLength: MAX_XML_BYTES }).toString('utf8')
    throw unreadable(`zip ${method}`)
  }
  return null
}
