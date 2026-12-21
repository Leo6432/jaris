/**
 * Étape 606 : ce qui se VOIT mal dans une application générée, mesuré dans la page elle-même (appRuntimeCheck.ts l'ouvre
 * en cachette). Le modèle écrit son code sans jamais le voir : un bouton sous un autre, un texte coupé ou un tableau qui
 * sort de la page passaient toujours. Mesurer plutôt que demander : un défaut relevé ici est certain, et la correction
 * est mesurée de la même façon. Script seul, sans Electron : testé dans un vrai navigateur.
 *
 * Volontairement prudent : au moindre doute (fond en image, menu replié hors de l'écran, écran de départ posé
 * par-dessus la page), rien n'est signalé — un faux défaut ferait abîmer une page réussie.
 */
export const APPEARANCE_SCRIPT = `(() => {
  const found = []
  const add = (text) => { if (found.length < 6 && !found.includes(text)) found.push(text) }
  const root = document.scrollingElement || document.documentElement
  const vw = document.documentElement.clientWidth
  const vh = document.documentElement.clientHeight
  const clean = (text) => (text || '').replace(/\\s+/g, ' ').trim()
  const name = (el) => {
    const tag = el.tagName.toLowerCase()
    const label = el.id ? '#' + el.id : typeof el.className === 'string' && el.className.trim() ? '.' + el.className.trim().split(/\\s+/)[0] : ''
    const text = clean(el.innerText || el.value || el.getAttribute('aria-label')).slice(0, 40)
    return '<' + tag + label + '>' + (text ? ' « ' + text + ' »' : '')
  }
  const all = [...document.body.querySelectorAll('*')].slice(0, 4000)
  const shown = (el) => {
    if (el.closest('script, style, template, noscript')) return false
    if (el.checkVisibility && !el.checkVisibility({ opacityProperty: true, visibilityProperty: true, contentVisibilityAuto: true })) return false
    const box = el.getBoundingClientRect()
    return box.width > 1 && box.height > 1
  }
  const ownText = (el) => [...el.childNodes].some((node) => node.nodeType === 3 && node.textContent.trim())
  const isControl = (el) => el.matches('button, a[href], select, textarea, input:not([type=hidden]), [role=button], [onclick]')
  const matters = (el) => ownText(el) || isControl(el) || el.matches('canvas, img, svg, video')
  /** Le parent qui défile (ou qui cache exprès ce qui sort) entre l'élément et la page. */
  const clipParent = (el, axis) => {
    for (let up = el.parentElement; up && up !== document.body && up !== document.documentElement; up = up.parentElement) {
      const flow = getComputedStyle(up)['overflow' + axis]
      if (flow !== 'visible') return up
    }
    return null
  }
  const visible = all.filter(shown)

  const alone = clean(document.body.innerText) || visible.some((el) => matters(el))
  if (!alone) { add('la page est vide : rien ne s\\'affiche'); return found }

  // 1. Ce qui sort de la page. Entièrement dehors = rangé exprès (menu replié, message pas encore montré).
  const flagged = []
  const outer = (el) => !flagged.some((other) => other.contains(el))
  const pageStyle = [getComputedStyle(document.documentElement), getComputedStyle(document.body)]
  const cannotScroll = pageStyle.some((style) => /hidden|clip/.test(style.overflowY))
  for (const el of visible) {
    if (!matters(el) || el.closest('svg') !== null && el.tagName.toLowerCase() !== 'svg') continue
    const box = el.getBoundingClientRect()
    if (!clipParent(el, 'X') && box.left < vw && box.right > 0 && (box.right > vw + 8 || box.left < -8)) {
      if (outer(el)) {
        flagged.push(el)
        const by = Math.round(Math.max(box.right - vw, -box.left))
        add(name(el) + ' dépasse de la page en largeur (' + by + ' px coupés ou à faire défiler sur le côté)')
      }
    } else if (cannotScroll && !clipParent(el, 'Y') && box.top < vh && box.bottom > vh + 8 && outer(el)) {
      flagged.push(el)
      add(name(el) + ' est coupé en bas, et la page ne défile pas')
    } else if (cannotScroll && !clipParent(el, 'Y') && isControl(el) && box.top >= vh && box.top < vh * 2 && outer(el)) {
      flagged.push(el)
      add(name(el) + ' est sous le bas de la page, qui ne défile pas : impossible à atteindre')
    }
  }

  // 2. Texte coupé par son propre cadre (les points de suspension sont un choix).
  for (const el of visible) {
    if (!ownText(el) && !el.matches('button')) continue
    if (el.matches('input, textarea, select, option, canvas') || el.closest('svg')) continue
    const style = getComputedStyle(el)
    if (style.display === 'inline' || style.textOverflow === 'ellipsis' || style.webkitLineClamp !== 'none') continue
    const boxed = el.matches('button, [role=button]') || (style.display.includes('inline-') && style.backgroundColor !== 'rgba(0, 0, 0, 0)')
    const wide = el.scrollWidth - el.clientWidth
    const tall = el.scrollHeight - el.clientHeight
    if (wide > 3 && el.clientWidth > 0 && (/hidden|clip/.test(style.overflowX) || boxed)) add('le texte de ' + name(el) + ' ne tient pas dans son cadre (coupé ou débordant de ' + wide + ' px)')
    else if (tall > 6 && el.clientHeight > 8 && /hidden|clip/.test(style.overflowY)) add('le texte de ' + name(el) + ' est coupé en hauteur (' + tall + ' px cachés)')
  }

  // 3. Bouton ou champ recouvert par autre chose. Un grand voile (écran de départ, fenêtre ouverte) est un choix.
  for (const el of visible) {
    if (!isControl(el) || el.disabled || getComputedStyle(el).pointerEvents === 'none') continue
    if (el.matches('input[type=checkbox], input[type=radio], input[type=range], input[type=file], input[type=color]')) continue
    const box = el.getBoundingClientRect()
    const x = box.left + box.width / 2
    const y = box.top + box.height / 2
    if (x < 0 || y < 0 || x >= vw || y >= vh) continue
    const top = document.elementFromPoint(x, y)
    if (!top || el.contains(top) || top.contains(el) || top.closest('label')?.contains(el)) continue
    let veil = false
    for (let up = top; up && up !== document.body && !up.contains(el) && !veil; up = up.parentElement) {
      if (!/fixed|absolute/.test(getComputedStyle(up).position) && up !== top) continue
      const area = up.getBoundingClientRect().width * up.getBoundingClientRect().height
      // Posé sur tout un cadre (le jeu, une carte) ou sur une grande partie de la page.
      const frame = up.offsetParent && up.offsetParent !== document.body ? up.offsetParent.getBoundingClientRect() : null
      veil = area > vw * vh * 0.35 || (frame !== null && area > frame.width * frame.height * 0.85)
    }
    if (!veil) add(name(el) + ' est recouvert par ' + name(top) + ' : impossible de cliquer dessus')
  }

  // 4. Texte de la couleur de son fond.
  const rgba = (value) => { const m = /rgba?\\(([^)]+)\\)/.exec(value); if (!m) return null; const p = m[1].split(/[ ,/]+/).map(Number); return p.some(Number.isNaN) ? null : [p[0], p[1], p[2], p.length > 3 ? p[3] : 1] }
  const over = (front, back) => [0, 1, 2].map((i) => front[i] * front[3] + back[i] * (1 - front[3])).concat(1)
  const light = (c) => { const [r, g, b] = c.slice(0, 3).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4 }); return 0.2126 * r + 0.7152 * g + 0.0722 * b }
  for (const el of visible) {
    if (!ownText(el) || el.closest('svg') || el.disabled || el.closest('[aria-hidden=true]')) continue
    const style = getComputedStyle(el)
    if (parseFloat(style.fontSize) < 6 || style.backgroundClip === 'text' || style.webkitBackgroundClip === 'text' || style.textShadow !== 'none' || style.filter !== 'none') continue
    const color = rgba(style.webkitTextFillColor || style.color)
    const box = el.getBoundingClientRect()
    const stack = document.elementsFromPoint(box.left + box.width / 2, box.top + box.height / 2)
    const from = stack.indexOf(el)
    if (!color || from < 0) continue
    // Le fond est cherché sous le texte ; une image, un dégradé ou un dessin : on ne sait pas, on ne dit rien.
    const layers = []
    let sure = true
    for (const under of stack.slice(from)) {
      const look = getComputedStyle(under)
      const back = rgba(look.backgroundColor)
      if (look.backgroundImage !== 'none' || look.backdropFilter !== 'none' || under.matches('canvas, img, svg, video, svg *') || !back || (under !== el && look.opacity !== '1')) { sure = false; break }
      layers.push(back)
      if (back[3] === 1) break
    }
    if (!sure || style.opacity !== '1') continue
    const back = layers.reverse().reduce((base, layer) => over(layer, base), [255, 255, 255, 1])
    const a = light(over(color, back)) + 0.05
    const b = light(back) + 0.05
    const ratio = a > b ? a / b : b / a
    if (ratio < 1.6) add('le texte de ' + name(el) + ' est presque de la couleur de son fond : illisible')
  }
  return found
})()`
