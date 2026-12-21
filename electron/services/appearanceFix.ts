import type { OllamaMessage } from './ollama'

/**
 * Étape 606 : corriger ce qui se voit mal dans une application générée — les défauts MESURÉS dans la page
 * (appAppearance.ts). La correction n'est jamais une réécriture du fichier : le modèle n'écrit que quelques règles CSS,
 * ajoutées après celles de la page. Il ne PEUT donc ni perdre une fonctionnalité ni casser le code, et c'est l'affaire de
 * secondes au lieu de minutes. Module pur.
 *
 * Essayé puis retiré : montrer aussi une photo de la page au modèle. Sur 8 pages (qwen3.5:4b), il n'a rien vu que la mesure
 * ne trouve déjà, a manqué un bouton recouvert et un texte blanc sur blanc, et reproché deux défauts à un tableau réussi.
 */

/** Une correction de quelques défauts tient largement là-dedans ; plus long, c'est une refonte non demandée. */
const MAX_CSS_CHARS = 6000

const FIX_SYSTEM_PROMPT =
  "Tu corriges l'apparence d'une application web qui marche déjà. On te donne son fichier et les défauts constatés en " +
  "l'ouvrant. Écris UNIQUEMENT les règles CSS à ajouter à la fin de sa feuille de style pour corriger ces défauts, dans un " +
  'seul bloc ```css. Vise les éléments par leurs identifiants et leurs classes existants, avec `!important` si une règle du ' +
  "fichier l'emporterait. Ne touche à rien d'autre : garde les couleurs et le style de la page. Aucune explication."

export function fixMessages(html: string, defects: string[]): OllamaMessage[] {
  return [
    { role: 'system', content: FIX_SYSTEM_PROMPT },
    { role: 'user', content: `Défauts constatés :\n${defects.map((d) => `- ${d}`).join('\n')}\n\nFichier de l'application :\n\n\`\`\`html\n${html}\n\`\`\`` }
  ]
}

/** Les règles CSS de la réponse, ou `null` : pas de bloc, trop long, autre chose que du CSS, ou une adresse extérieure. */
export function extractCssFix(reply: string): string | null {
  const block = /```(?:css)?[ \t]*\r?\n([\s\S]*?)```/i.exec(reply)?.[1] ?? reply
  const css = block
    .replace(/^\s*<style[^>]*>/i, '')
    .replace(/<\/style\s*>\s*$/i, '')
    .trim()
  if (!css || css.length > MAX_CSS_CHARS || /[<]/.test(css) || !/\{[^{}]*:[^{}]*\}/.test(css)) return null
  if (/@import|@charset|https?:|url\(\s*["']?\/\//i.test(css)) return null
  // Cacher un élément ferait disparaître le défaut mesuré, et la fonctionnalité avec.
  if (/(?:display\s*:\s*none|visibility\s*:\s*(?:hidden|collapse)|opacity\s*:\s*0?\.?0+\s*(?:!|;|\}))/i.test(css)) return null
  // Accolades non appariées : tout ce qui suit serait avalé ou ignoré.
  if ((css.match(/\{/g) ?? []).length !== (css.match(/\}/g) ?? []).length) return null
  return css
}

const FIX_MARK = "/* Corrections d'affichage ajoutées par Jaris */"

/** Les règles ajoutées APRÈS toutes celles de la page : à égalité, la dernière gagne. */
export function addCssFix(html: string, css: string): string {
  const style = `<style>\n${FIX_MARK}\n${css}\n</style>\n`
  const head = html.search(/<\/head\s*>/i)
  const lastStyle = html.toLowerCase().lastIndexOf('<style')
  // Une feuille de style écrite dans le <body> passerait après le <head> : la correction va alors à la fin du <body>.
  if (head !== -1 && lastStyle < head) return html.slice(0, head) + style + html.slice(head)
  const body = html.toLowerCase().lastIndexOf('</body')
  return body === -1 ? html + style : html.slice(0, body) + style + html.slice(body)
}
