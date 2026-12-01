import { Fragment } from 'react'
import { CheckableList, ReplyBlock, type ReplyBlockOptions } from '@/components/ReplyBlock'
import { markdownTablesToBlocks, parseUiBlock, UI_FENCE_LANGUAGE } from '../../shared/uiBlocks'
import { t } from '../../shared/i18n'

/**
 * Le canal "chat" du prompt système (assistant.ts) autorise le modèle à utiliser du markdown léger (listes,
 * blocs de code) et il lui arrive d'utiliser **gras** même si ce n'est pas explicitement demandé — sans ça,
 * les astérisques s'affichent littéralement. Gras, italique, titres, `code` et listes sont interprétés ; les
 * retours à la ligne restent du texte brut géré par `white-space: pre-wrap` en CSS : pas la peine d'une vraie
 * dépendance markdown pour si peu.
 *
 * Sorti de ChatPanel.tsx quand le widget texte (barre de saisie au repli, mode Chat) a eu besoin d'afficher
 * exactement les mêmes réponses : les deux écrans rendent la même donnée, donc ils doivent la formater avec
 * le même code — une deuxième copie aurait divergé au premier ajustement, comme les deux composeurs avant
 * d'être fusionnés.
 */
/**
 * Étape 339 (Léo : « dans le chat il y a encore les ** ») : l'ancien motif du gras (`\*\*[^*]+\*\*`) refusait
 * tout astérisque à l'intérieur, donc un gras qui contient de l'italique (« **les sites (c'est-à-dire *avec
 * autorisation*) sont :** ») restait affiché avec ses étoiles, et l'italique (`*…*`) ne l'était jamais. Le gras
 * accepte maintenant un astérisque seul à l'intérieur, l'italique est rendu (étoile collée au mot des deux côtés,
 * pour ne pas prendre « 3 * 4 * 5 » pour de l'italique), un titre « ### … » devient une ligne en gras, et un
 * « ** » resté sans partenaire (le modèle oublie parfois de fermer) est retiré au lieu d'être affiché.
 */
const BOLD = /(\*\*(?:[^*]|\*(?!\*))+?\*\*)/g
const CODE = /(`[^`\n]+`)/g
const ITALIC = /((?<![*\w])\*(?=[^\s*])[^*\n]*?[^\s*]\*(?![*\w])|(?<![*\w])\*[^\s*]\*(?![*\w]))/g
const HEADING = /^(#{1,6}[ \t]+.*)$/gm

/**
 * Étape 547 (audit) : les liens « [texte](adresse) » et le barré « ~~texte~~ » restaient affichés avec leurs symboles.
 * Un lien web s'ouvre dans le navigateur de Windows (setWindowOpenHandler, main.ts) ; toute autre adresse (fichier,
 * script…) ne garde que son texte — jamais un lien cliquable vers autre chose que le web.
 */
const LINK_OR_STRIKE = /(\[[^\]\n]+\]\([^)\s]+\)|~~[^~\n]+~~)/g

function renderPlain(text: string, keyPrefix: string): JSX.Element[] {
  return text.split(LINK_OR_STRIKE).map((part, index) => {
    const key = `${keyPrefix}-p${index}`
    if (index % 2 === 0) return <Fragment key={key}>{part}</Fragment>
    if (part.startsWith('~~')) return <s key={key}>{part.slice(2, -2)}</s>
    const [, label, url] = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(part) ?? []
    return /^https?:\/\//i.test(url ?? '') ? (
      <a key={key} className="reply-link" href={url} target="_blank" rel="noreferrer" title={url}>
        {label}
      </a>
    ) : (
      <Fragment key={key}>{label}</Fragment>
    )
  })
}

/** Italique et étoiles orphelines, dans un texte sans code. */
function renderEmphasis(text: string, keyPrefix: string): JSX.Element[] {
  return text.split(ITALIC).flatMap((part, index) => {
    const key = `${keyPrefix}-i${index}`
    if (index % 2 === 1) return [<em key={key}>{renderPlain(part.slice(1, -1), key)}</em>]
    return renderPlain(part.replace(/\*\*/g, ''), key)
  })
}

/** `code` puis italique, dans un texte sans gras. */
function renderSpans(text: string, keyPrefix: string): JSX.Element[] {
  return text.split(CODE).flatMap((part, index) => {
    const key = `${keyPrefix}-c${index}`
    if (index % 2 === 1) return [<code key={key} className="reply-code-inline">{part.slice(1, -1)}</code>]
    return renderEmphasis(part, key)
  })
}

/** Gras, italique et `code` dans un morceau de texte ordinaire. */
function renderParagraph(text: string, keyPrefix: string): JSX.Element[] {
  return text.split(BOLD).flatMap((part, index) => {
    const key = `${keyPrefix}-b${index}`
    if (index % 2 === 1) return [<strong key={key}>{renderSpans(part.slice(2, -2), key)}</strong>]
    return renderSpans(part, key)
  })
}

/** Un morceau hors bloc de code : les lignes « ### Titre » deviennent une ligne en gras. */
function renderInline(text: string, keyPrefix: string): JSX.Element[] {
  return text.split(HEADING).flatMap((part, index) => {
    const key = `${keyPrefix}-h${index}`
    if (index % 2 === 1) {
      const title = part.replace(/^#{1,6}[ \t]+/, '').replace(/[ \t]+#+[ \t]*$/, '')
      return [<strong key={key}>{renderParagraph(title.replace(/^\*\*(.*)\*\*$/, '$1'), key)}</strong>]
    }
    return renderParagraph(part, key)
  })
}

/**
 * Étape 354 (design) : les listes du modèle (« - farine », « 1. Verse… ») s'affichaient avec leurs tirets et leurs
 * numéros tapés à la main, collés au texte. Elles deviennent de vraies listes (puces et numéros alignés, retrait
 * propre), comme dans ChatGPT. Une ligne vide entre deux éléments ne coupe pas la liste. Si un gras s'étale sur
 * plusieurs lignes dont une ressemble à un élément de liste (vu en vrai, étape 339), on garde l'ancien rendu plutôt
 * que de casser le gras en deux.
 *
 * Étape 366 (capture de Léo : « 1. Objectif, 2. Contrôles » avec deux sous-puces, puis « 5. Croissance ») : les
 * éléments en retrait étaient des `<li>` du MÊME `<ol>`, donc comptés dans la numérotation — « 3. » devenait « 5. ».
 * Ils forment maintenant une vraie sous-liste DANS l'élément du dessus. Et une ligne seule « --- » (séparateur que les
 * modèles écrivent souvent) devient un trait fin au lieu de rester du texte.
 */
const LIST_ITEM = /^([ \t]*)([-*•+]|\d{1,3}[.)])[ \t]+(.*)$/
const RULE = /^[ \t]*(?:-{3,}|\*{3,}|_{3,})[ \t]*$/
/** Étape 547 (audit) : une citation « > … » (comme la page du téléphone, étape 217). */
const QUOTE = /^[ \t]*>[ \t]?(.*)$/
/** Étape 547 (audit) : une case de liste « - [ ] à faire » / « - [x] fait ». */
const TASK_BOX = /^\[([ xX])\][ \t]+/

interface ListItem {
  text: string
  /** Retrait de la ligne (tabulation = 2 espaces). */
  indent: number
  nested: boolean
  ordered: boolean
  number: number
}
type Block =
  | { kind: 'text'; lines: string[] }
  | { kind: 'quote'; lines: string[] }
  | { kind: 'rule' }
  | { kind: 'ul' | 'ol'; start: number; items: ListItem[] }

function listItemOf(match: RegExpExecArray): ListItem {
  const ordered = /\d/.test(match[2])
  const indent = match[1].replace(/\t/g, '  ').length
  return {
    text: match[3],
    indent,
    nested: indent >= 2,
    ordered,
    number: ordered ? Number.parseInt(match[2], 10) || 1 : 1
  }
}

function toBlocks(text: string): Block[] {
  const lines = text.split('\n')
  const blocks: Block[] = []
  lines.forEach((line, index) => {
    if (RULE.test(line)) {
      blocks.push({ kind: 'rule' })
      return
    }
    const last = blocks[blocks.length - 1]
    const quoted = QUOTE.exec(line)
    if (quoted) {
      if (last && last.kind === 'quote') last.lines.push(quoted[1])
      else blocks.push({ kind: 'quote', lines: [quoted[1]] })
      return
    }
    const match = LIST_ITEM.exec(line)
    if (match) {
      const item = listItemOf(match)
      const kind = item.ordered ? 'ol' : 'ul'
      if (last && (last.kind === 'ul' || last.kind === 'ol') && (last.kind === kind || item.nested)) last.items.push(item)
      else blocks.push({ kind, start: item.number, items: [item] })
      return
    }
    // Une ligne vide entre deux éléments de la même liste (ou avant une sous-puce) : la liste continue.
    if (line.trim() === '' && last && (last.kind === 'ul' || last.kind === 'ol')) {
      const next = lines.slice(index + 1).find((candidate) => candidate.trim() !== '')
      const nextMatch = next === undefined ? null : LIST_ITEM.exec(next)
      if (nextMatch) {
        const nextItem = listItemOf(nextMatch)
        if ((nextItem.ordered ? 'ol' : 'ul') === last.kind || nextItem.nested) return
      }
    }
    if (last && last.kind === 'text') last.lines.push(line)
    else blocks.push({ kind: 'text', lines: [line] })
  })
  return blocks
}

interface ListNode {
  item: ListItem
  children: ListNode[]
}

/**
 * L'arbre de la liste, d'après le retrait RELATIF des lignes (relecture de l'étape 366) : une liste entièrement en
 * retrait sous un libellé (« **Contrôles** :\n   - Flèches\n   - Espace ») reste une liste à un seul niveau, et un
 * troisième niveau (6 espaces sous 3) devient une sous-liste de la sous-liste, au lieu de compter dans sa numérotation.
 */
function toTree(items: ListItem[]): ListNode[] {
  const roots: ListNode[] = []
  const stack: ListNode[] = []
  for (const item of items) {
    const node: ListNode = { item, children: [] }
    while (stack.length && stack[stack.length - 1].item.indent >= item.indent) stack.pop()
    if (stack.length) stack[stack.length - 1].children.push(node)
    else roots.push(node)
    stack.push(node)
  }
  return roots
}

/** Le texte d'un élément de liste : une case « [ ] » / « [x] » devient une vraie case (cochée ou non, non modifiable). */
function renderListText(text: string, keyPrefix: string): JSX.Element[] {
  const box = TASK_BOX.exec(text)
  if (!box) return renderInline(text, keyPrefix)
  const done = box[1] !== ' '
  return [
    <span key={`${keyPrefix}-box`} className={`reply-task-box${done ? ' reply-task-box--done' : ''}`} role="img" aria-label={done ? '☑' : '☐'}>
      {done ? '✓' : ''}
    </span>,
    ...renderInline(text.slice(box[0].length), keyPrefix)
  ]
}

function renderNodes(nodes: ListNode[], keyPrefix: string): JSX.Element[] {
  return nodes.map((node, index) => (
    <li key={`${keyPrefix}-${index}`}>
      {renderListText(node.item.text, `${keyPrefix}-${index}`)}
      {renderChildren(node.children, `${keyPrefix}-${index}`)}
    </li>
  ))
}

/** Sous-listes d'un élément : une par suite de sous-éléments du même genre (puces ou numéros). */
function renderChildren(children: ListNode[], keyPrefix: string): JSX.Element[] {
  const groups: ListNode[][] = []
  for (const child of children) {
    const group = groups[groups.length - 1]
    if (group && group[0].item.ordered === child.item.ordered) group.push(child)
    else groups.push([child])
  }
  return groups.map((group, groupIndex) => {
    const key = `${keyPrefix}-s${groupIndex}`
    const first = group[0].item
    return first.ordered ? (
      <ol key={key} className="reply-list reply-list--nested" start={first.number === 1 ? undefined : first.number}>
        {renderNodes(group, key)}
      </ol>
    ) : (
      <ul key={key} className="reply-list reply-list--nested">
        {renderNodes(group, key)}
      </ul>
    )
  })
}

/** Hors bloc de code : titres, gras, italique, `code` — les listes et les séparateurs. */
function renderText(text: string, keyPrefix: string, checkable = false): JSX.Element[] {
  const blocks = toBlocks(text)
  const balanced = blocks.every((block) => {
    if (block.kind === 'rule') return true
    const body = block.kind === 'text' || block.kind === 'quote' ? block.lines.join('\n') : block.items.map((item) => item.text).join('\n')
    return (body.match(/\*\*/g)?.length ?? 0) % 2 === 0
  })
  if (!balanced || blocks.every((block) => block.kind === 'text')) return renderInline(text, keyPrefix)
  return blocks.flatMap((block, index) => {
    const key = `${keyPrefix}-l${index}`
    if (block.kind === 'rule') return [<hr key={key} className="reply-rule" />]
    if (block.kind === 'quote') return [<blockquote key={key} className="reply-quote">{renderInline(block.lines.join('\n'), key)}</blockquote>]
    if (block.kind === 'text') {
      // Une liste ou un trait est un bloc : les lignes vides qui le touchent feraient un trou en plus de sa propre marge.
      const lines = [...block.lines]
      if (index > 0) while (lines.length && lines[0].trim() === '') lines.shift()
      if (index < blocks.length - 1) while (lines.length && lines[lines.length - 1].trim() === '') lines.pop()
      return lines.length ? renderInline(lines.join('\n'), key) : []
    }
    if (checkable) {
      // Une case par élément de premier niveau ; ses sous-éléments restent une liste ordinaire sous son texte.
      const nodes = toTree(block.items)
      const contents = nodes.map((node, nodeIndex) => (
        <>
          {renderInline(node.item.text, `${key}-${nodeIndex}`)}
          {renderChildren(node.children, `${key}-${nodeIndex}`)}
        </>
      ))
      return [<CheckableList key={key} items={contents} numbered={block.kind === 'ol'} start={block.kind === 'ol' ? block.start : 1} />]
    }
    const items = renderNodes(toTree(block.items), key)
    return block.kind === 'ol'
      ? [<ol key={key} className="reply-list" start={block.start === 1 ? undefined : block.start}>{items}</ol>]
      : [<ul key={key} className="reply-list">{items}</ul>]
  })
}

/**
 * Étape 234 (bêta) : les blocs de code (```…```) s'affichaient avec leurs accents graves, alors que le Chat
 * dit justement au modèle qu'il peut en écrire. Un bloc pas encore fermé (réponse en cours d'écriture) est déjà
 * montré comme du code. Le texte reste échappé par React : rien de ce que renvoie le modèle n'est interprété en HTML.
 */
export function renderFormattedText(rawContent: string, options: ReplyBlockOptions = {}): JSX.Element {
  const content = markdownTablesToBlocks(rawContent)
  const pieces: JSX.Element[] = []
  const fence = /```([\w+#.-]*)[ \t]*\n?([\s\S]*?)(```|$)/g
  let last = 0
  let match: RegExpExecArray | null
  while ((match = fence.exec(content))) {
    if (match.index > last) pieces.push(...renderText(content.slice(last, match.index), `t${last}`, options.checkableLists))
    const body = match[2].replace(/\n$/, '')
    // Vu chez Léo : un bloc écrit en ```json (ou sans langue) au lieu de ```jaris-ui restait affiché en JSON brut.
    // Il est dessiné s'il est un vrai bloc fermé (un « type » connu) ; tout autre JSON reste du code.
    const asBlock = (match[1] === 'json' || match[1] === '') && match[3] === '```' ? parseUiBlock(body) : null
    if (asBlock) {
      pieces.push(<ReplyBlock key={`u${match.index}`} block={asBlock} onChoice={options.onChoice} />)
    } else if (match[1] === UI_FENCE_LANGUAGE) {
      // Bloc interactif (shared/uiBlocks.ts). Encore en cours d'écriture : une ligne d'attente plutôt que du JSON
      // qui défile. Fermé mais illisible : son contenu reste visible comme du code, rien n'est perdu.
      const closed = match[3] === '```'
      const block = closed ? parseUiBlock(body) : null
      pieces.push(
        block ? (
          <ReplyBlock key={`u${match.index}`} block={block} onChoice={options.onChoice} />
        ) : closed ? (
          <pre key={`c${match.index}`} className="reply-code-block">
            <code>{body}</code>
          </pre>
        ) : (
          <p key={`p${match.index}`} className="reply-ui__pending">{t('chat.ui.preparing')}</p>
        )
      )
    } else {
      pieces.push(
        <pre key={`c${match.index}`} className="reply-code-block">
          <code>{body}</code>
        </pre>
      )
    }
    last = fence.lastIndex
    if (match[0].length === 0) break
  }
  if (last < content.length) pieces.push(...renderText(content.slice(last), `t${last}`, options.checkableLists))
  return <>{pieces}</>
}
