import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { matchesSearch } from '../../shared/textSearch'
import type { SearchMode, SearchSource } from '@/lib/shellContext'
import { t } from '@/lib/i18n'

export interface SearchGroup {
  mode: SearchMode
  label: string
  icon: string
}

/** Sans recherche tapée : les plus récents de chaque mode ; avec : tout ce qui correspond (borné). */
const RECENT_PER_GROUP = 5
const MATCHES_PER_GROUP = 50

/**
 * Étape 571 (Léo, capture de ChatGPT : « la barre de recherche doit être toujours présente, peu importe le mode, et ça
 * doit ouvrir une popup qui ne prend pas tout l'écran ; ça prend les conversations, vidéos, images, code, partout ») :
 * UNE recherche pour tout Jaris. Les éléments viennent des listes des écrans eux-mêmes (Workspace les inscrit dans le
 * registre de la coque, shellContext.ts) : mêmes titres, même ouverture qu'un clic dans « Récents ». Titres sans
 * accents ni majuscules (matchesSearch). Flèches haut/bas, Entrée pour ouvrir, Échap ou un clic à côté pour fermer.
 */
export default function SearchDialog({
  groups,
  sources,
  onPick,
  onClose
}: {
  groups: SearchGroup[]
  sources: Partial<Record<SearchMode, SearchSource>>
  onPick: (mode: SearchMode, id: string) => void
  onClose: () => void
}): JSX.Element {
  const [query, setQuery] = useState('')
  const [cursor, setCursor] = useState(0)
  const listRef = useRef<HTMLDivElement>(null)

  const sections = useMemo(
    () =>
      groups
        .map((group) => {
          const items = sources[group.mode]?.items ?? []
          const shown = query.trim()
            ? items.filter((item) => matchesSearch(query, [item.title])).slice(0, MATCHES_PER_GROUP)
            : items.slice(0, RECENT_PER_GROUP)
          return { ...group, items: shown }
        })
        .filter((section) => section.items.length > 0),
    [groups, sources, query]
  )
  const rows = sections.flatMap((section) => section.items.map((item) => ({ mode: section.mode, id: item.id })))

  useEffect(() => setCursor(0), [query])
  useEffect(() => {
    listRef.current?.querySelector('.search-dialog__item--current')?.scrollIntoView({ block: 'nearest' })
  }, [cursor])

  const onKeyDown = (event: React.KeyboardEvent): void => {
    if (event.key === 'Escape') {
      event.stopPropagation()
      onClose()
    } else if (event.key === 'ArrowDown') {
      event.preventDefault()
      setCursor((at) => Math.min(at + 1, Math.max(rows.length - 1, 0)))
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      setCursor((at) => Math.max(at - 1, 0))
    } else if (event.key === 'Enter' && rows[cursor]) {
      event.preventDefault()
      onPick(rows[cursor].mode, rows[cursor].id)
    }
  }

  let index = -1
  return createPortal(
    <div className="search-dialog__backdrop" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div className="search-dialog" role="dialog" aria-modal="true" aria-label={t('workspace.search')} onKeyDown={onKeyDown}>
        <div className="search-dialog__head">
          <input
            type="search"
            className="search-dialog__input"
            placeholder={t('search.placeholder')}
            aria-label={t('workspace.search')}
            value={query}
            autoFocus
            onChange={(event) => setQuery(event.target.value)}
          />
          <button type="button" className="search-dialog__close" onClick={onClose} aria-label={t('common.close')} title={t('common.close')}>
            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
              <path d="M6 6l12 12M18 6 6 18" />
            </svg>
          </button>
        </div>
        <div className="search-dialog__list" ref={listRef}>
          {sections.length === 0 ? (
            <p className="search-dialog__empty" role="status">
              {query.trim() ? t('search.noMatch') : t('search.nothingYet')}
            </p>
          ) : (
            sections.map((section) => (
              <section key={section.mode} className="search-dialog__section">
                <h2 className="search-dialog__section-title">{section.label}</h2>
                {section.items.map((item) => {
                  index++
                  const current = index === cursor
                  const at = index
                  return (
                    <button
                      key={item.id}
                      type="button"
                      className={`search-dialog__item${current ? ' search-dialog__item--current' : ''}`}
                      onMouseEnter={() => setCursor(at)}
                      onClick={() => onPick(section.mode, item.id)}
                      title={item.meta ? `${item.title} · ${item.meta}` : item.title}
                    >
                      <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <path d={section.icon} />
                      </svg>
                      <span className="search-dialog__item-title">{item.title}</span>
                      {item.meta && <span className="search-dialog__item-meta">{item.meta}</span>}
                    </button>
                  )
                })}
              </section>
            ))
          )}
        </div>
      </div>
    </div>,
    document.body
  )
}
