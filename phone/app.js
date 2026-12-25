// Page du téléphone (étapes 214-215). Aucune bibliothèque : le code doit rester lisible et ne rien charger
// d'ailleurs (la page interdit tout script extérieur, voir l'en-tête Content-Security-Policy du serveur).
// Quatre onglets : Chat (écrit), Vocal (comme l'Agent vocal du PC), Image et Vidéo (créer + galerie).
// Tout le calcul se fait sur le PC : le téléphone n'envoie que du texte ou un enregistrement, et affiche.
'use strict'
;(function () {
  var TOKEN_KEY = 'jaris.phone.token'
  var TAB_KEY = 'jaris.phone.tab'
  var JOB_KEY = 'jaris.phone.job'
  var STUDIO_KEY = 'jaris.phone.studio'
  var QUALITY_KEY = 'jaris.phone.quality'
  var DURATION_KEY = 'jaris.phone.duration'
  var POLL_MS = 1200
  var MAX_RECORD_MS = 60000
  /** Silence après avoir parlé qui envoie tout seul, comme l'Agent vocal du PC. */
  var SILENCE_MS = 1500
  /** Rien entendu du tout : on arrête au lieu d'écouter le vide indéfiniment. */
  var NOTHING_HEARD_MS = 10000
  var SPEECH_LEVEL = 0.03
  var GALLERY_PAGE = { image: 12, video: 6 }
  var TABS = ['chat', 'voice', 'image', 'video']

  var $ = function (id) {
    return document.getElementById(id)
  }

  // Orbe de Jaris : le même dessin que sur le PC (src/components/JarisOrb.tsx) et que le logo — la courbe ondulée à deux
  // tours, deux cercles et un petit noyau en maillage, dont la couleur et la vitesse suivent ce que fait Jaris. Avant, la page
  // faisait tourner une image du logo, ce qui ne ressemblait pas au PC. Toutes les orbes partagent une seule boucle
  // d'animation ; une orbe cachée (onglet fermé) n'est pas dessinée.
  var ORB_STYLES = {
    idle: { color: '#33e6c8', spinSpeed: 0.05, coreSpin: 0.12, pulse: 0.02 },
    listening: { color: '#37e2ff', spinSpeed: 0.22, coreSpin: 0.3, pulse: 0.045 },
    thinking: { color: '#ffb648', spinSpeed: 0.85, coreSpin: 0.7, pulse: 0.07 },
    happy: { color: '#4dffa6', spinSpeed: 0.3, coreSpin: 0.4, pulse: 0.06 }
  }
  var ORB_MINIMAL = 48
  var ORB_SEGMENTS = 280
  // Forme exacte du logo : copie de LOGO_LOOP (shared/logoOrb.ts), vérifiée identique par scripts/test-logo-orb.mjs.
  var ORB_LOGO = {
    base: 0.7204,
    terms: [[1, 0.0467, -2.7774], [2, 0.0114, 2.35], [3, 0.0173, 0.8974], [5, 0.0358, 1.8313], [6, 0.0215, 3.0089], [7, 0.0366, -3.0107], [8, 0.0187, -0.6346], [9, 0.0143, -2.8129], [10, 0.0116, -1.0467], [11, 0.0108, -2.4242], [12, 0.0076, 2.8719], [13, 0.0136, 2.6271], [14, 0.0061, -2.3486], [15, 0.0212, 0.1378], [19, 0.0135, -1.9902], [21, 0.0107, -0.7244], [23, 0.0055, -0.7461]],
    circles: [0.515, 0.395],
    core: 0.152,
    stroke: 0.034
  }
  var ORB_CORE = (function () {
    var points = []
    var golden = Math.PI * (3 - Math.sqrt(5))
    for (var i = 0; i < 46; i++) {
      var y = 1 - (i / 45) * 2
      var r = Math.sqrt(Math.max(0, 1 - y * y))
      points.push([Math.cos(golden * i) * r, y, Math.sin(golden * i) * r])
    }
    var seen = {}
    var edges = []
    points.forEach(function (p, i) {
      points
        .map(function (q, j) {
          var dx = p[0] - q[0]
          var dy = p[1] - q[1]
          var dz = p[2] - q[2]
          return [j, dx * dx + dy * dy + dz * dz]
        })
        .filter(function (e) {
          return e[0] !== i
        })
        .sort(function (a, b) {
          return a[1] - b[1]
        })
        .slice(0, 3)
        .forEach(function (e) {
          var key = Math.min(i, e[0]) + ':' + Math.max(i, e[0])
          if (!seen[key]) {
            seen[key] = true
            edges.push([i, e[0]])
          }
        })
    })
    return { points: points, edges: edges }
  })()
  var orbs = []
  var orbFrame = 0
  var orbLast = 0
  var reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches

  function orbLoopPath(ctx, scale, breathe, max, rotation, color, alpha) {
    ctx.beginPath()
    for (var i = 0; i <= ORB_SEGMENTS; i++) {
      var theta = (i / ORB_SEGMENTS) * Math.PI * 4
      var offset = 0
      for (var t = 0; t < ORB_LOGO.terms.length; t++) {
        var term = ORB_LOGO.terms[t]
        offset += term[1] * Math.sin((term[0] * theta) / 2 + term[2])
      }
      var r = Math.min(scale * (ORB_LOGO.base * breathe + offset), max)
      var x = Math.cos(theta + rotation) * r
      var y = Math.sin(theta + rotation) * r
      if (i === 0) ctx.moveTo(x, y)
      else ctx.lineTo(x, y)
    }
    ctx.closePath()
    ctx.strokeStyle = color
    ctx.globalAlpha = alpha
    ctx.stroke()
    ctx.globalAlpha = 1
  }

  function orbCircle(ctx, radius, color, alpha) {
    ctx.beginPath()
    ctx.arc(0, 0, radius, 0, Math.PI * 2)
    ctx.strokeStyle = color
    ctx.globalAlpha = alpha
    ctx.stroke()
    ctx.globalAlpha = 1
  }

  function orbCore(ctx, radius, angleY, color, width) {
    var cosY = Math.cos(angleY)
    var sinY = Math.sin(angleY)
    var cosX = Math.cos(0.5)
    var sinX = Math.sin(0.5)
    var projected = ORB_CORE.points.map(function (p) {
      var x1 = p[0] * cosY - p[2] * sinY
      var z1 = p[0] * sinY + p[2] * cosY
      return { x: x1, y: p[1] * cosX - z1 * sinX, depth: (p[1] * sinX + z1 * cosX + 1) / 2 }
    })
    ctx.lineWidth = width || 0.6
    ORB_CORE.edges.forEach(function (e) {
      var a = projected[e[0]]
      var b = projected[e[1]]
      ctx.beginPath()
      ctx.moveTo(a.x * radius, a.y * radius)
      ctx.lineTo(b.x * radius, b.y * radius)
      ctx.strokeStyle = color
      ctx.globalAlpha = 0.15 + ((a.depth + b.depth) / 2) * 0.55
      ctx.stroke()
    })
    ctx.globalAlpha = 1
  }

  function drawOrb(orb, time, dt) {
    var canvas = orb.canvas
    var size = canvas.clientWidth
    if (!size || !canvas.isConnected) return
    var dpr = window.devicePixelRatio || 1
    if (canvas.width !== Math.round(size * dpr)) {
      canvas.width = Math.round(size * dpr)
      canvas.height = Math.round(size * dpr)
    }
    var style = ORB_STYLES[orb.emotion] || ORB_STYLES.idle
    orb.angle += style.spinSpeed * dt
    orb.coreAngle += style.coreSpin * dt
    var ctx = canvas.getContext('2d')
    var center = size / 2
    var color = style.color
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, size, size)
    ctx.save()
    ctx.translate(center, center)
    ctx.globalCompositeOperation = 'lighter'
    ctx.shadowColor = color
    // Même dessin que le logo à toutes les tailles ; en petit, trait d'au moins 1 px et mouvement plus ample.
    var minimal = size < ORB_MINIMAL
    var breathe = 1 + Math.sin(time * 0.0015) * style.pulse * (minimal ? 2 : 1)
    var stroke = Math.max(minimal ? 1 : 1.4, center * ORB_LOGO.stroke)
    ctx.shadowBlur = Math.max(4, center * 0.07)
    ctx.lineWidth = stroke
    orbLoopPath(ctx, center, breathe, center * 0.93 - stroke / 2, orb.angle * (minimal ? 2.5 : 1), color, 0.92)
    ctx.shadowBlur = Math.max(3, center * 0.05)
    ORB_LOGO.circles.forEach(function (radius) {
      orbCircle(ctx, center * radius, color, 0.82)
    })
    orbCore(ctx, center * ORB_LOGO.core, orb.coreAngle * (minimal ? 1.5 : 1), color, Math.max(minimal ? 0.8 : 0.6, center * 0.008))
    ctx.restore()
  }

  function orbLoop(time) {
    var dt = Math.min(0.05, (time - (orbLast || time)) / 1000)
    orbLast = time
    orbs = orbs.filter(function (orb) {
      return orb.canvas.isConnected
    })
    orbs.forEach(function (orb) {
      if (orb.canvas.offsetParent !== null) drawOrb(orb, time, dt)
    })
    orbFrame = orbs.length && !reduceMotion ? requestAnimationFrame(orbLoop) : 0
  }

  /** Transforme un <canvas> en orbe de Jaris. Avec « réduire les animations », elle est dessinée une fois, immobile. */
  function makeOrb(canvas, emotion) {
    var orb = { canvas: canvas, emotion: emotion || 'idle', angle: 0, coreAngle: 0 }
    canvas.jarisOrb = orb
    canvas.setAttribute('data-emotion', orb.emotion)
    orbs.push(orb)
    if (reduceMotion) requestAnimationFrame(function (t) {
      drawOrb(orb, t, 0)
    })
    else if (!orbFrame) orbFrame = requestAnimationFrame(orbLoop)
    return orb
  }

  function setOrbEmotion(canvas, emotion) {
    if (!canvas || !canvas.jarisOrb) return
    canvas.jarisOrb.emotion = emotion
    canvas.setAttribute('data-emotion', emotion)
    if (reduceMotion) requestAnimationFrame(function (t) {
      drawOrb(canvas.jarisOrb, t, 0)
    })
  }

  // Étape 293 : les textes viennent du PC, dans la langue de Jaris (/i18n.js, servi juste avant cette page et gardé
  // avec elle par le service worker). Une clé absente se voit telle quelle plutôt que de laisser un texte vide.
  var I18N = (window.JARIS_I18N && window.JARIS_I18N.messages) || {}
  var LOCALE = (window.JARIS_I18N && window.JARIS_I18N.locale) || 'fr-FR'
  function tr(key, vars) {
    var text = typeof I18N[key] === 'string' ? I18N[key] : key
    if (vars) {
      Object.keys(vars).forEach(function (name) {
        text = text.split('{' + name + '}').join(String(vars[name]))
      })
    }
    return text
  }
  /** Les textes écrits dans index.html (en français) : remplacés une fois, au chargement. */
  function applyStaticTexts() {
    if (window.JARIS_I18N && window.JARIS_I18N.lang) document.documentElement.lang = window.JARIS_I18N.lang
    Array.prototype.forEach.call(document.querySelectorAll('[data-i18n]'), function (node) {
      node.textContent = tr(node.getAttribute('data-i18n'))
    })
    ;['placeholder', 'aria-label', 'title', 'alt'].forEach(function (attribute) {
      Array.prototype.forEach.call(document.querySelectorAll('[data-i18n-' + attribute + ']'), function (node) {
        node.setAttribute(attribute, tr(node.getAttribute('data-i18n-' + attribute)))
      })
    })
    // Une phrase avec un passage en gras : le gras est replacé là où la traduction met {path}.
    Array.prototype.forEach.call(document.querySelectorAll('[data-i18n-strong]'), function (node) {
      var parts = tr(node.getAttribute('data-i18n-strong')).split('{path}')
      var strong = document.createElement('strong')
      strong.textContent = tr(node.getAttribute('data-i18n-strong-value'))
      node.textContent = ''
      node.appendChild(document.createTextNode(parts[0]))
      node.appendChild(strong)
      node.appendChild(document.createTextNode(parts.slice(1).join('{path}')))
    })
  }
  applyStaticTexts()

  function readStorage(storage, key) {
    try {
      return storage.getItem(key)
    } catch (e) {
      return null
    }
  }
  function writeStorage(storage, key, value) {
    try {
      if (value === null) storage.removeItem(key)
      else storage.setItem(key, value)
    } catch (e) {
      // stockage indisponible (navigation privée) : la connexion ne survivra pas à la fermeture de la page
    }
  }

  var token = readStorage(localStorage, TOKEN_KEY)
  var currentTab = 'chat'
  /** Une seule conversation à la fois (Chat OU Vocal) : la même que sur le PC. */
  var conversationBusy = false
  var studioBusy = false

  function deviceName() {
    var ua = navigator.userAgent || ''
    if (/iPhone/.test(ua)) return 'iPhone'
    if (/iPad/.test(ua)) return 'iPad'
    if (/Android/.test(ua)) return 'Android'
    return tr('pwa.deviceName')
  }

  function authHeaders() {
    return token ? { Authorization: 'Bearer ' + token } : {}
  }

  function checkAuth(res, path) {
    if (res.status === 401 && path !== '/api/pair') {
      forgetToken(tr('pwa.disconnected'))
      throw new Error(tr('pwa.notConnected'))
    }
  }

  function api(method, path, body, contentType, timeoutMs) {
    var headers = authHeaders()
    if (body !== undefined) headers['Content-Type'] = contentType || 'application/json'
    var controller = timeoutMs && window.AbortController ? new AbortController() : null
    var timer = controller
      ? setTimeout(function () {
          controller.abort()
        }, timeoutMs)
      : null
    return fetch(path, {
      method: method,
      headers: headers,
      body: body === undefined ? undefined : contentType ? body : JSON.stringify(body),
      cache: 'no-store',
      signal: controller ? controller.signal : undefined
    })
      .catch(function (err) {
        if (controller && controller.signal.aborted) throw new Error(tr('pwa.sendTimeout'))
        // Aucune réponse du tout : le PC est éteint ou injoignable, on le dit plutôt qu'un « Load failed ».
        if (token && path !== '/api/pair') setPc('off')
        throw new Error(tr('pwa.pcNoAnswer'))
      })
      .then(function (res) {
        clearTimeout(timer)
        return handleResponse(res, path)
      })
  }

  function handleResponse(res, path) {
    return res
      .json()
      .catch(function () {
        return {}
      })
      .then(function (data) {
        checkAuth(res, path)
        if (!res.ok) {
          // Le statut HTTP voyage avec le message : c'est sur lui qu'on décide, jamais sur un texte traduit.
          var error = new Error(data.error || tr('pwa.errorStatus', { status: res.status }))
          error.status = res.status
          throw error
        }
        return data
      })
  }

  /** Fichier protégé (voix, image, vidéo) : jamais une adresse publique, toujours avec le jeton. */
  function apiBlobUrl(path) {
    return fetch(path, { headers: authHeaders(), cache: 'no-store' }).then(function (res) {
      checkAuth(res, path)
      if (!res.ok) throw new Error(tr('pwa.fileUnavailable'))
      return res.blob().then(function (blob) {
        return URL.createObjectURL(blob)
      })
    })
  }

  /** Suit un travail du PC jusqu'au bout. Un réseau coupé (4G, tunnel) n'arrête rien : on réessaie. */
  function pollJob(jobId, onRunning, onEnd) {
    var tick = function () {
      api('GET', '/api/jobs/' + jobId)
        .then(function (job) {
          if (job.state === 'running') {
            onRunning(job)
            setTimeout(tick, POLL_MS)
            return
          }
          onEnd(job, null)
        })
        .catch(function (err) {
          if (!token) return onEnd(null, err)
          // Jaris redémarré entre-temps : ce travail n'existe plus sur le PC (404). Décidé sur le statut, jamais sur
          // le message : celui-ci est traduit (« Message introuvable. », « Message not found. »), et hors français le
          // téléphone réessayait sans fin en restant « occupé », même après rechargement de la page.
          if (err.status === 404) return onEnd(null, err)
          setStatus(tr('pwa.retrying'))
          setTimeout(tick, POLL_MS * 3)
        })
    }
    tick()
  }

  // --- Affichage commun ------------------------------------------------------------------------------

  /**
   * Mise en forme d'une ligne : **gras**, *italique* et `code`. Tout passe par textContent, jamais par du
   * HTML : un texte de Jaris (ou d'une page web lue par lui) ne peut rien exécuter dans la page.
   */
  function renderInline(element, text) {
    String(text || '')
      .split(/(\*\*[^*\n]+\*\*|`[^`\n]+`|\*[^*\s][^*\n]*\*)/)
      .forEach(function (part) {
        if (!part) return
        var tag = /^\*\*[^*\n]+\*\*$/.test(part) ? 'strong' : /^`[^`\n]+`$/.test(part) ? 'code' : /^\*[^*\s][^*\n]*\*$/.test(part) ? 'em' : null
        if (!tag) return element.appendChild(document.createTextNode(part))
        var node = document.createElement(tag)
        node.textContent = tag === 'strong' ? part.slice(2, -2) : part.slice(1, -1)
        element.appendChild(node)
      })
  }

  /** Simple ligne de texte (progression, transcription) : seul le gras est mis en forme. */
  function renderText(element, text) {
    element.textContent = ''
    renderInline(element, text)
  }

  /**
   * Étape 217 (Léo : « il met plein de > - ») : les réponses du Chat sont écrites en Markdown, comme sur le
   * PC. Titres, listes, citations et paragraphes sont rendus ici en vrais éléments, sans aucun HTML venu du
   * texte.
   */
  function renderMarkdown(element, text) {
    element.textContent = ''
    var lines = String(text || '').replace(/\r\n?/g, '\n').split('\n')
    var i = 0
    while (i < lines.length) {
      var line = lines[i]
      if (!line.trim()) {
        i++
        continue
      }
      if (/^\s*>/.test(line)) {
        var quoted = []
        while (i < lines.length && /^\s*>/.test(lines[i])) quoted.push(lines[i++].replace(/^\s*>\s?/, ''))
        var quote = document.createElement('blockquote')
        renderMarkdown(quote, quoted.join('\n'))
        element.appendChild(quote)
        continue
      }
      var heading = line.match(/^\s*(#{1,6})\s+(.*)$/)
      if (heading) {
        var h = document.createElement('p')
        h.className = 'md-heading'
        renderInline(h, heading[2].replace(/\s*#+\s*$/, ''))
        element.appendChild(h)
        i++
        continue
      }
      var listKind = /^\s*[-*•]\s+/.test(line) ? 'ul' : /^\s*\d+[.)]\s+/.test(line) ? 'ol' : null
      if (listKind) {
        var pattern = listKind === 'ul' ? /^\s*[-*•]\s+/ : /^\s*\d+[.)]\s+/
        var list = document.createElement(listKind)
        while (i < lines.length && pattern.test(lines[i])) {
          var item = document.createElement('li')
          renderInline(item, lines[i++].replace(pattern, ''))
          list.appendChild(item)
        }
        element.appendChild(list)
        continue
      }
      var paragraph = []
      while (i < lines.length && lines[i].trim() && !/^\s*(>|#{1,6}\s|[-*•]\s+|\d+[.)]\s+)/.test(lines[i])) paragraph.push(lines[i++])
      var p = document.createElement('p')
      paragraph.forEach(function (part, index) {
        if (index) p.appendChild(document.createElement('br'))
        renderInline(p, part)
      })
      element.appendChild(p)
    }
  }

  function setStatus(text) {
    $('top-status').textContent = text || pcStatusText()
  }

  // --- État du PC et extinction (étape 218) -----------------------------------------------------------
  // La page demande au PC s'il répond toutes les 15 s. PC éteint (ou en veille, ou Jaris fermé), la page reste
  // ouverte grâce à sa copie (sw.js) et le dit clairement, au lieu d'échouer à chaque action.

  var STATUS_POLL_MS = 15000
  var STATUS_TIMEOUT_MS = 8000
  var pc = { state: 'unknown', shutdownAt: null }
  var countdownTimer = null

  function formatCountdown(ms) {
    var s = Math.max(0, Math.ceil(ms / 1000))
    return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0')
  }

  function pcStatusText() {
    if (pc.state === 'off') return navigator.onLine === false ? tr('pwa.status.noNetwork') : tr('pwa.status.pcOff')
    if (pc.state === 'unknown') return tr('pwa.status.connecting')
    if (pc.shutdownAt) {
      var left = pc.shutdownAt - Date.now()
      return left > 0 ? tr('pwa.status.shutdownIn', { time: formatCountdown(left) }) : tr('pwa.status.shuttingDown')
    }
    return tr('pwa.status.pcOn')
  }

  function renderPc() {
    var pending = pc.state === 'on' && Boolean(pc.shutdownAt)
    $('pc-dot').className = 'pc-dot' + (pc.state === 'off' ? ' pc-dot--off' : pending ? ' pc-dot--pending' : pc.state === 'on' ? ' pc-dot--on' : '')
    $('power').classList.toggle('power--pending', pending)
    $('power').disabled = pc.state !== 'on'
    $('drawer-power').disabled = pc.state !== 'on'
    var offline = $('offline')
    offline.hidden = pc.state !== 'off'
    if (pc.state === 'off')
      offline.textContent =
        navigator.onLine === false
          ? tr('pwa.offline.noNetwork')
          : pc.shutdownAt
            ? tr('pwa.offline.shutDown')
            : tr('pwa.offline.noAnswer')
    if (!conversationBusy && !studioBusy) setStatus('')
    renderPowerSheet()
  }

  function setPc(state, shutdownAt) {
    var wasOff = pc.state === 'off'
    pc.state = state
    if (state === 'on') pc.shutdownAt = shutdownAt || null
    clearInterval(countdownTimer)
    countdownTimer = pc.state === 'on' && pc.shutdownAt ? setInterval(renderPc, 1000) : null
    renderPc()
    // Le PC revient : la conversation a pu avancer pendant ce temps.
    if (wasOff && state === 'on' && !conversationBusy) loadHistory()
  }

  function checkPc() {
    if (!token) return Promise.resolve()
    var controller = window.AbortController ? new AbortController() : null
    var timer = controller
      ? setTimeout(function () {
          controller.abort()
        }, STATUS_TIMEOUT_MS)
      : null
    return fetch('/api/status', { headers: authHeaders(), cache: 'no-store', signal: controller ? controller.signal : undefined })
      .then(function (res) {
        clearTimeout(timer)
        checkAuth(res, '/api/status')
        if (!res.ok) throw new Error('PC injoignable')
        return res.json()
      })
      .then(function (data) {
        setPc('on', data.shutdownAt)
      })
      .catch(function () {
        clearTimeout(timer)
        if (token) setPc('off')
      })
  }

  function renderPowerSheet() {
    var pending = pc.state === 'on' && Boolean(pc.shutdownAt)
    $('power-confirm').hidden = pending
    $('power-cancel').hidden = !pending
    $('power-text').textContent = pending
      ? tr('pwa.power.pending', { time: formatCountdown(pc.shutdownAt - Date.now()) })
      : tr('pwa.power.text')
  }

  function showPowerError(message) {
    $('power-error').hidden = !message
    $('power-error').textContent = message || ''
  }

  function power(action) {
    showPowerError('')
    $('power-confirm').disabled = true
    $('power-cancel').disabled = true
    api('POST', '/api/power', { action: action })
      .then(function (data) {
        setPc('on', data.shutdownAt)
        if (action === 'cancel') $('power-sheet').hidden = true
      })
      .catch(function (err) {
        showPowerError(err.message)
      })
      .then(function () {
        $('power-confirm').disabled = false
        $('power-cancel').disabled = false
      })
  }

  function refreshBusyLook() {
    setOrbEmotion($('top-orb'), conversationBusy || studioBusy ? 'thinking' : 'idle')
    $('send').disabled = conversationBusy
    if (!conversationBusy && !studioBusy) setStatus('')
  }

  function setConversationBusy(value) {
    conversationBusy = value
    refreshBusyLook()
  }

  function selectTab(name) {
    if (TABS.indexOf(name) < 0) name = 'chat'
    var previous = currentTab
    currentTab = name
    // Étape 584 : une dictée en cours s'arrête si on quitte le Chat (le micro ne reste jamais ouvert en cachette).
    if (name !== 'chat' && typeof dictation !== 'undefined' && dictation && dictation.state === 'recording') {
      releaseDictationMic()
      setDictation('idle')
    }
    writeStorage(localStorage, TAB_KEY, name)
    TABS.forEach(function (tab) {
      $('tab-' + tab).hidden = tab !== name
    })
    Array.prototype.forEach.call(document.querySelectorAll('.tabbar__item'), function (button) {
      var active = button.getAttribute('data-target') === name
      button.classList.toggle('tabbar__item--active', active)
      if (active) button.setAttribute('aria-current', 'page')
      else button.removeAttribute('aria-current')
    })
    // Ce qui a été dit au Vocal fait partie de la conversation : le Chat le montre en y revenant.
    if (name === 'chat' && previous !== 'chat' && !conversationBusy) loadHistory()
    if (name === 'image' || name === 'video') {
      loadStudioStatus()
      loadGallery(name)
    }
  }

  // --- Appairage -------------------------------------------------------------------------------------

  function forgetToken(message) {
    token = null
    writeStorage(localStorage, TOKEN_KEY, null)
    showPair(message)
  }

  function showPair(message, code) {
    $('app').hidden = true
    $('pair').hidden = false
    var error = $('pair-error')
    error.hidden = !message
    error.textContent = message || ''
    if (code) $('pair-code').value = code
  }

  function pair(code) {
    var digits = String(code || '').replace(/\D/g, '')
    if (digits.length !== 8) {
      showPair(tr('pwa.pair.codeLength'))
      return
    }
    $('pair-submit').disabled = true
    api('POST', '/api/pair', { code: digits, name: deviceName() })
      .then(function (data) {
        token = data.token
        writeStorage(localStorage, TOKEN_KEY, token)
        showApp()
      })
      .catch(function (err) {
        showPair(err.message, digits)
      })
      .then(function () {
        $('pair-submit').disabled = false
      })
  }

  function showApp() {
    $('pair').hidden = true
    $('app').hidden = false
    // Le Chat recharge la conversation en s'ouvrant ; ailleurs on la charge quand même, pour reprendre une
    // réponse en cours.
    currentTab = null
    selectTab(readStorage(localStorage, TAB_KEY) || 'chat')
    if (currentTab !== 'chat') loadHistory()
    resumeStudio()
    loadModel('chat')
    loadModel('voice')
    checkPc()
  }

  // --- Chat ------------------------------------------------------------------------------------------

  function addMessage(role, text, options) {
    options = options || {}
    var list = $('messages')
    var empty = list.querySelector('.empty')
    if (empty) empty.remove()
    var item = document.createElement('li')
    item.className = 'message message--' + role + (options.pending ? ' message--pending' : '') + (options.error ? ' message--error' : '')
    var body = document.createElement('div')
    body.className = 'message__body'
    if (role === 'assistant' && !options.pending && !options.error) renderMarkdown(body, text)
    else renderText(body, text)
    if (options.pending) {
      // Carte d'action façon Muse : l'orbe qui tourne, le nom de Jaris, et l'étape en cours (mise à jour en direct).
      var tile = document.createElement('span')
      tile.className = 'message__tile'
      var orb = document.createElement('canvas')
      orb.setAttribute('aria-hidden', 'true')
      tile.appendChild(orb)
      makeOrb(orb, 'thinking')
      var textBox = document.createElement('div')
      textBox.className = 'message__text'
      var title = document.createElement('span')
      title.className = 'message__title'
      title.textContent = 'Jaris'
      textBox.appendChild(title)
      textBox.appendChild(body)
      item.appendChild(tile)
      item.appendChild(textBox)
    } else item.appendChild(body)
    if (options.image && /^data:image\//.test(options.image)) {
      var img = document.createElement('img')
      img.src = options.image
      img.alt = tr('pwa.image.alt')
      item.appendChild(img)
    }
    list.appendChild(item)
    list.scrollTop = list.scrollHeight
    return { item: item, body: body }
  }

  function showEmpty() {
    var list = $('messages')
    list.textContent = ''
    var li = document.createElement('li')
    li.className = 'empty'
    li.textContent = tr('pwa.chat.empty')
    list.appendChild(li)
  }

  function loadHistory() {
    return api('GET', '/api/history')
      .then(function (data) {
        var messages = data.messages || []
        if (!messages.length) showEmpty()
        else {
          $('messages').textContent = ''
          messages.forEach(function (m) {
            addMessage(m.role === 'user' ? 'user' : 'assistant', m.content, { image: m.image })
          })
        }
        var pending = readStorage(sessionStorage, JOB_KEY)
        if (pending && !conversationBusy) followChat(pending, addMessage('assistant', tr('pwa.thinking'), { pending: true }))
      })
      .catch(function (err) {
        if (token) setStatus(err.message)
      })
  }

  function followChat(jobId, pendingBubble) {
    setConversationBusy(true)
    writeStorage(sessionStorage, JOB_KEY, jobId)
    pollJob(
      jobId,
      function (job) {
        renderText(pendingBubble.body, job.status || tr('pwa.thinking'))
        setStatus(job.status || tr('pwa.thinking'))
      },
      function (job, err) {
        writeStorage(sessionStorage, JOB_KEY, null)
        pendingBubble.item.remove()
        setConversationBusy(false)
        if (!job) {
          // La réponse est peut-être déjà dans l'historique (Jaris redémarré entre-temps).
          if (token) loadHistory()
          return
        }
        if (job.state === 'done') addMessage('assistant', job.reply, { image: job.image })
        else addMessage('assistant', job.error || tr('pwa.pcError'), { error: true })
      }
    )
  }

  function sendText() {
    var input = $('input')
    var text = input.value.trim()
    if (!text || conversationBusy) return
    input.value = ''
    autosize()
    var sent = addMessage('user', text)
    var pending = addMessage('assistant', tr('pwa.thinking'), { pending: true })
    setConversationBusy(true)
    api('POST', '/api/message', { text: text })
      .then(function (data) {
        followChat(data.jobId, pending)
      })
      .catch(function (err) {
        pending.item.remove()
        // Le message n'est pas parti : il revient dans le champ (s'il est resté vide), prêt à être renvoyé, au lieu
        // d'être perdu avec la bulle.
        sent.item.remove()
        if (!input.value) {
          input.value = text
          autosize()
        }
        addMessage('assistant', err.message, { error: true })
        setConversationBusy(false)
      })
  }

  function autosize() {
    var input = $('input')
    input.style.height = 'auto'
    input.style.height = Math.min(input.scrollHeight, 140) + 'px'
  }

  // --- Vocal -----------------------------------------------------------------------------------------
  // Étape 216 (Léo, sur iPhone : « ça bloque sur Envoi à ton PC ») : le son du micro est lu DIRECTEMENT,
  // échantillon par échantillon, puis ramené à 16 kHz et mis en WAV ici. Avant, le téléphone l'enregistrait
  // dans son format (MediaRecorder), puis le décodait et le convertissait : trois étapes propres à chaque
  // navigateur, dont une pouvait ne jamais répondre sans rien dire. Désormais chaque étape a une fin visible.
  // La réponse revient en WAV, lue avec la voix de Jaris.

  var UPLOAD_TIMEOUT_MS = 60000
  /** Le micro doit envoyer du son à la page dans ce délai, sinon on le dit au lieu d'attendre. */
  var NO_SOUND_MS = 3000
  /** Trop court pour contenir une phrase : on ne dérange pas le PC pour rien. */
  var MIN_SPEECH_MS = 400

  var voice = {
    state: 'idle', // idle | listening | working | speaking
    ctx: null,
    stream: null,
    nodes: null,
    chunks: [],
    frames: 0,
    rate: 48000,
    timer: null,
    startedAt: 0,
    heard: false,
    lastLoudAt: 0,
    level: 0,
    replyUrl: null
  }
  var silentUrl = null

  function setVoiceState(state, text) {
    voice.state = state
    var orb = $('voice-orb')
    orb.className = 'voice__orb' + (state === 'idle' ? '' : ' voice__orb--' + state)
    setOrbEmotion($('voice-orb-canvas'), { listening: 'listening', working: 'thinking', speaking: 'happy' }[state] || 'idle')
    $('voice-state').textContent = text
    $('voice-cancel').hidden = state !== 'listening'
    $('voice-help').hidden = state !== 'idle'
    $('voice-model').disabled = state !== 'idle'
  }

  /**
   * iPhone : un son ne peut démarrer que pendant un geste. On « ouvre » donc le lecteur au moment du toucher
   * avec un silence, et c'est ce même lecteur qui jouera la réponse quelques secondes plus tard.
   */
  function unlockAudio() {
    var audio = $('voice-audio')
    if (!silentUrl) silentUrl = URL.createObjectURL(encodeWav(new Float32Array(1600), 16000))
    audio.src = silentUrl
    var played = audio.play()
    if (played && played.catch) played.catch(function () {})
  }

  /** Coupe le micro et libère tout ce qui écoutait. Sans effet si rien n'écoute. */
  function releaseMic() {
    clearInterval(voice.timer)
    voice.timer = null
    if (voice.nodes) {
      voice.nodes.processor.onaudioprocess = null
      try {
        voice.nodes.source.disconnect()
        voice.nodes.processor.disconnect()
      } catch (e) {
        // déjà déconnectés
      }
    }
    voice.nodes = null
    if (voice.stream)
      voice.stream.getTracks().forEach(function (t) {
        t.stop()
      })
    voice.stream = null
    if (voice.ctx) voice.ctx.close().catch(function () {})
    voice.ctx = null
    $('voice-orb').style.setProperty('--level', '0')
  }

  function startListening() {
    if (conversationBusy) {
      setVoiceState('idle', tr('pwa.voice.chatBusy'))
      return
    }
    var AudioCtx = window.AudioContext || window.webkitAudioContext
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || !AudioCtx) {
      setVoiceState('idle', tr('pwa.voice.noMic'))
      return
    }
    unlockAudio()
    // Créé et relancé PENDANT le toucher : sinon l'iPhone le laisse en pause et aucun son n'arrive.
    var ctx = new AudioCtx()
    if (ctx.resume) ctx.resume().catch(function () {})
    voice.ctx = ctx
    setVoiceState('listening', tr('pwa.voice.listening'))
    navigator.mediaDevices
      .getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } })
      .then(function (stream) {
        if (voice.state !== 'listening' || voice.ctx !== ctx) {
          stream.getTracks().forEach(function (t) {
            t.stop()
          })
          return
        }
        voice.stream = stream
        voice.chunks = []
        voice.frames = 0
        voice.rate = ctx.sampleRate
        voice.heard = false
        voice.lastLoudAt = 0
        var source = ctx.createMediaStreamSource(stream)
        var processor = ctx.createScriptProcessor(4096, 1, 1)
        processor.onaudioprocess = function (event) {
          if (voice.state !== 'listening') return
          var data = event.inputBuffer.getChannelData(0)
          voice.chunks.push(new Float32Array(data))
          voice.frames += data.length
          var sum = 0
          for (var i = 0; i < data.length; i++) sum += data[i] * data[i]
          voice.level = Math.sqrt(sum / data.length)
          if (voice.level > SPEECH_LEVEL) {
            voice.heard = true
            voice.lastLoudAt = Date.now()
          }
        }
        source.connect(processor)
        // Indispensable pour que le navigateur fasse tourner le traitement ; la sortie reste silencieuse.
        processor.connect(ctx.destination)
        voice.nodes = { source: source, processor: processor }
        voice.startedAt = Date.now()
        voice.timer = setInterval(watchListening, 150)
      })
      .catch(function () {
        releaseMic()
        setVoiceState('idle', tr('pwa.voice.micRefused'))
      })
  }

  /** Volume, pause qui envoie toute seule (comme l'Agent vocal du PC), durée maximale, micro muet. */
  function watchListening() {
    var now = Date.now()
    $('voice-orb').style.setProperty('--level', String(Math.min(1, voice.level * 8)))
    if (!voice.frames && now - voice.startedAt > NO_SOUND_MS) {
      releaseMic()
      setVoiceState('idle', tr('pwa.voice.micSilent'))
      return
    }
    if (now - voice.startedAt >= MAX_RECORD_MS) return finishListening(true)
    if (voice.heard && now - voice.lastLoudAt > SILENCE_MS) return finishListening(true)
    if (!voice.heard && now - voice.startedAt > NOTHING_HEARD_MS) {
      releaseMic()
      setVoiceState('idle', tr('pwa.voice.nothingHeard'))
    }
  }

  function finishListening(send) {
    var chunks = voice.chunks
    var frames = voice.frames
    var rate = voice.rate
    voice.chunks = []
    releaseMic()
    if (!send) return setVoiceState('idle', tr('pwa.voice.tapToTalk'))
    if (frames < (rate * MIN_SPEECH_MS) / 1000) return setVoiceState('idle', tr('pwa.voice.tooShort'))
    sendTalk(encodeWav(downsampleTo16k(chunks, frames, rate), 16000))
  }

  /** Le son du micro (souvent 48 kHz) ramené à 16 kHz, en moyennant chaque groupe d'échantillons. */
  function downsampleTo16k(chunks, frames, rate) {
    var input = new Float32Array(frames)
    var offset = 0
    chunks.forEach(function (chunk) {
      input.set(chunk, offset)
      offset += chunk.length
    })
    if (rate === 16000) return input
    var ratio = rate / 16000
    var output = new Float32Array(Math.floor(frames / ratio))
    for (var i = 0; i < output.length; i++) {
      var start = Math.floor(i * ratio)
      var end = Math.min(frames, Math.floor((i + 1) * ratio))
      var sum = 0
      for (var j = start; j < end; j++) sum += input[j]
      output[i] = end > start ? sum / (end - start) : input[start]
    }
    return output
  }

  function stopSpeaking() {
    var audio = $('voice-audio')
    audio.pause()
    setVoiceState('idle', tr('pwa.voice.tapToTalk'))
  }

  function showVoiceExchange(transcript, reply, image) {
    $('voice-last').hidden = false
    $('voice-transcript').textContent = transcript || '…'
    renderMarkdown($('voice-reply'), reply || '')
    var img = $('voice-image')
    if (image && /^data:image\//.test(image)) {
      img.src = image
      img.hidden = false
    } else {
      img.hidden = true
      img.removeAttribute('src')
    }
  }

  function playReply() {
    var audio = $('voice-audio')
    if (!voice.replyUrl) return
    audio.src = voice.replyUrl
    var played = audio.play()
    setVoiceState('speaking', tr('pwa.voice.speaking'))
    if (played && played.catch)
      played.catch(function () {
        // Lecture refusée par le téléphone (mode silencieux, autre geste) : un bouton pour l'écouter.
        $('voice-replay-label').textContent = tr('pwa.voice.listen')
        $('voice-replay').hidden = false
        setVoiceState('idle', tr('pwa.voice.listenOrTalk'))
      })
  }

  function sendTalk(wav) {
    setConversationBusy(true)
    setVoiceState('working', tr('pwa.voice.sending'))
    $('voice-replay').hidden = true
    showVoiceExchange('…', '', null)
    // Un envoi qui ne répond jamais (réseau, tunnel) finit par un message, jamais par une attente sans fin.
    api('POST', '/api/talk', wav, 'audio/wav', UPLOAD_TIMEOUT_MS)
      .then(function (data) {
        setVoiceState('working', tr('pwa.voice.transcribing'))
        pollJob(
          data.jobId,
          function (job) {
            if (job.transcript) $('voice-transcript').textContent = job.transcript
            setVoiceState('working', job.status || tr('pwa.thinking'))
            setStatus(job.status || tr('pwa.thinking'))
          },
          function (job, err) {
            setConversationBusy(false)
            if (!job) return setVoiceState('idle', (err && err.message) || tr('pwa.pcError'))
            if (job.transcript) $('voice-transcript').textContent = job.transcript
            if (job.state !== 'done') {
              if (!job.transcript) $('voice-last').hidden = true
              return setVoiceState('idle', job.error || tr('pwa.pcError'))
            }
            showVoiceExchange(job.transcript, job.reply, job.image)
            if (!job.audio) return setVoiceState('idle', tr('pwa.voice.noVoice'))
            apiBlobUrl('/api/jobs/' + job.id + '/audio')
              .then(function (url) {
                if (voice.replyUrl) URL.revokeObjectURL(voice.replyUrl)
                voice.replyUrl = url
                $('voice-replay-label').textContent = tr('pwa.voice.replay')
                $('voice-replay').hidden = false
                playReply()
              })
              .catch(function () {
                setVoiceState('idle', tr('pwa.voice.voiceMissing'))
              })
          }
        )
      })
      .catch(function (err) {
        setConversationBusy(false)
        $('voice-last').hidden = true
        setVoiceState('idle', err.message || tr('pwa.sendFailed'))
      })
  }

  function onVoiceOrb() {
    if (voice.state === 'idle') startListening()
    else if (voice.state === 'listening') finishListening(true)
    else if (voice.state === 'speaking') stopSpeaking()
  }

  // --- Dictée du Chat (étape 584) -------------------------------------------------------------------
  // Comme le bouton du champ sur le PC : toucher pour parler, toucher encore pour arrêter ; le PC transcrit et le texte
  // s'ajoute au champ, prêt à être relu puis envoyé. Rien ne part dans la conversation tant qu'on n'envoie pas.
  var dictation = { state: 'idle', ctx: null, stream: null, chunks: [], frames: 0, rate: 0, timer: null }

  function setDictation(state, note) {
    dictation.state = state
    var button = $('dictate')
    button.setAttribute('data-state', state)
    button.setAttribute('aria-pressed', state === 'recording' ? 'true' : 'false')
    button.disabled = state === 'working'
    var label = tr(state === 'recording' ? 'pwa.dictate.stop' : 'pwa.dictate')
    button.setAttribute('aria-label', label)
    button.title = label
    $('input').placeholder = state === 'recording' ? tr('pwa.dictate.listening') : state === 'working' ? tr('pwa.dictate.working') : tr('pwa.chat.placeholder')
    if (note) setStatus(note)
  }

  function releaseDictationMic() {
    if (dictation.timer) clearTimeout(dictation.timer)
    dictation.timer = null
    if (dictation.stream)
      dictation.stream.getTracks().forEach(function (t) {
        t.stop()
      })
    dictation.stream = null
    if (dictation.ctx) dictation.ctx.close().catch(function () {})
    dictation.ctx = null
  }

  function startDictation() {
    var AudioCtx = window.AudioContext || window.webkitAudioContext
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || !AudioCtx) return setStatus(tr('pwa.voice.noMic'))
    // Créé PENDANT le toucher : sinon l'iPhone laisse le son en pause.
    var ctx = new AudioCtx()
    if (ctx.resume) ctx.resume().catch(function () {})
    dictation.ctx = ctx
    setDictation('recording')
    navigator.mediaDevices
      .getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } })
      .then(function (stream) {
        if (dictation.state !== 'recording' || dictation.ctx !== ctx) {
          stream.getTracks().forEach(function (t) {
            t.stop()
          })
          return
        }
        dictation.stream = stream
        dictation.chunks = []
        dictation.frames = 0
        dictation.rate = ctx.sampleRate
        var source = ctx.createMediaStreamSource(stream)
        var processor = ctx.createScriptProcessor(4096, 1, 1)
        processor.onaudioprocess = function (event) {
          if (dictation.state !== 'recording') return
          var data = event.inputBuffer.getChannelData(0)
          dictation.chunks.push(new Float32Array(data))
          dictation.frames += data.length
        }
        source.connect(processor)
        processor.connect(ctx.destination)
        // Une dictée oubliée s'arrête d'elle-même (même durée maximale que le Vocal).
        dictation.timer = setTimeout(function () {
          finishDictation()
        }, MAX_RECORD_MS)
      })
      .catch(function () {
        releaseDictationMic()
        setDictation('idle', tr('pwa.voice.micRefused'))
      })
  }

  function finishDictation() {
    var chunks = dictation.chunks
    var frames = dictation.frames
    var rate = dictation.rate
    dictation.chunks = []
    releaseDictationMic()
    if (!rate || frames < (rate * MIN_SPEECH_MS) / 1000) return setDictation('idle', tr('pwa.voice.tooShort'))
    setDictation('working')
    api('POST', '/api/transcribe', encodeWav(downsampleTo16k(chunks, frames, rate), 16000), 'audio/wav', UPLOAD_TIMEOUT_MS)
      .then(function (data) {
        var text = ((data && data.text) || '').trim()
        if (!text) return setDictation('idle', tr('pwa.dictate.nothing'))
        var input = $('input')
        input.value = input.value.trim() ? input.value.replace(/\s*$/, ' ') + text : text
        autosize()
        setDictation('idle')
        input.focus()
      })
      .catch(function (err) {
        setDictation('idle', err.message || tr('pwa.sendFailed'))
      })
  }

  function onDictate() {
    if (dictation.state === 'idle') startDictation()
    else if (dictation.state === 'recording') finishDictation()
  }

  function encodeWav(samples, rate) {
    var buffer = new ArrayBuffer(44 + samples.length * 2)
    var view = new DataView(buffer)
    var writeString = function (offset, text) {
      for (var i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i))
    }
    writeString(0, 'RIFF')
    view.setUint32(4, 36 + samples.length * 2, true)
    writeString(8, 'WAVE')
    writeString(12, 'fmt ')
    view.setUint32(16, 16, true)
    view.setUint16(20, 1, true)
    view.setUint16(22, 1, true)
    view.setUint32(24, rate, true)
    view.setUint32(28, rate * 2, true)
    view.setUint16(32, 2, true)
    view.setUint16(34, 16, true)
    writeString(36, 'data')
    view.setUint32(40, samples.length * 2, true)
    for (var i = 0; i < samples.length; i++) {
      var s = Math.max(-1, Math.min(1, samples[i]))
      view.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true)
    }
    return new Blob([buffer], { type: 'audio/wav' })
  }

  // --- Modèle et réflexion --------------------------------------------------------------------------
  // Étape 216 (Léo : « on peut pas choisir les modèles, pas comme le PC ») : le même sélecteur que le PC, et le
  // même réglage — choisi ici, il l'est aussi sur le PC. Chat et Vocal ont chacun le leur, comme sur le PC.

  var modelInfo = { chat: null, voice: null }
  var sheetMode = null

  function thinkLabelOf(info) {
    var thinking = info && info.thinking
    if (!thinking || thinking.selected === null || thinking.selected === undefined) return null
    var option = (thinking.options || []).filter(function (o) {
      return o.value === thinking.selected
    })[0]
    return option ? option.label : null
  }

  function modelLabelOf(info) {
    if (!info || info.selected === null || info.selected === undefined) return tr('pwa.auto')
    var role = (info.roles || []).filter(function (r) {
      return r.value === info.selected
    })[0]
    if (role) return role.label
    // Étape 617 : un modèle précis, choisi ici ou sur le PC.
    var model = (info.models || []).filter(function (m) {
      return m.model === info.selected
    })[0]
    return model ? model.title : tr('pwa.custom')
  }

  function renderModelChip(mode) {
    var info = modelInfo[mode]
    var think = thinkLabelOf(info)
    $(mode + '-model').querySelector('.model-chip__label').textContent = modelLabelOf(info) + (think ? ' · ' + think : '')
  }

  function loadModel(mode) {
    return api('GET', '/api/model?mode=' + mode)
      .then(function (info) {
        modelInfo[mode] = info
        renderModelChip(mode)
        if (sheetMode === mode) renderSheet()
      })
      .catch(function (err) {
        if (sheetMode === mode) showSheetError(err.message)
      })
  }

  function showSheetError(message) {
    $('sheet-error').hidden = !message
    $('sheet-error').textContent = message || ''
  }

  function openSheet(mode) {
    sheetMode = mode
    $('sheet-scope').textContent =
      mode === 'chat' ? tr('pwa.sheet.chatScope') : tr('pwa.sheet.voiceScope')
    showSheetError('')
    $('sheet').hidden = false
    renderSheet()
    loadModel(mode)
  }

  function closeSheet() {
    sheetMode = null
    $('sheet').hidden = true
  }

  function sheetRow(label, hint, selected, disabled, onPick) {
    var button = document.createElement('button')
    button.type = 'button'
    button.className = 'sheet__row' + (selected ? ' sheet__row--active' : '')
    button.setAttribute('role', 'radio')
    button.setAttribute('aria-checked', selected ? 'true' : 'false')
    button.disabled = disabled
    var text = document.createElement('span')
    text.className = 'sheet__row-text'
    var name = document.createElement('span')
    name.className = 'sheet__row-label'
    name.textContent = label
    var small = document.createElement('span')
    small.className = 'sheet__row-hint'
    small.textContent = hint
    text.appendChild(name)
    text.appendChild(small)
    button.appendChild(text)
    var check = document.createElement('span')
    check.className = 'sheet__check'
    check.setAttribute('aria-hidden', 'true')
    button.appendChild(check)
    button.addEventListener('click', onPick)
    return button
  }

  function renderSheet() {
    var mode = sheetMode
    var info = modelInfo[mode]
    var list = $('sheet-models')
    list.textContent = ''
    var thinks = $('sheet-thinks')
    thinks.textContent = ''
    var note = $('sheet-think-note')
    if (!info) {
      note.hidden = false
      note.textContent = tr('pwa.loading')
      return
    }
    var offline = info.installed === null
    list.appendChild(
      sheetRow(tr('pwa.auto'), tr('pwa.sheet.autoHint'), info.selected === null, offline, function () {
        choose('/api/model', { mode: mode, model: null })
      })
    )
    ;(info.roles || []).forEach(function (role) {
      list.appendChild(
        sheetRow(role.label, role.model + (role.installed ? '' : tr('pwa.sheet.notInstalled')), info.selected === role.value, offline || !role.installed, function () {
          choose('/api/model', { mode: mode, model: role.value })
        })
      )
    })
    // Étape 617 : comme sur le PC, les autres modèles installés (ceux des trois niveaux sont déjà au-dessus).
    ;(info.models || []).forEach(function (other) {
      var inRole = (info.roles || []).some(function (role) {
        return role.model === other.model
      })
      if (inRole && info.selected !== other.model) return
      list.appendChild(
        sheetRow(other.title, other.model, info.selected === other.model, offline, function () {
          choose('/api/model', { mode: mode, model: other.model })
        })
      )
    })
    var thinking = info.thinking
    note.hidden = false
    if (offline) note.textContent = tr('pwa.sheet.ollamaDown')
    else if (!thinking) note.textContent = tr('pwa.sheet.chooseModelFirst')
    else if (thinking.kind === 'none') note.textContent = tr('pwa.sheet.noThink')
    else if (thinking.kind === 'unknown') note.textContent = tr('pwa.sheet.unknownThink')
    else note.hidden = true
    if (offline || !thinking || !thinking.options || !thinking.options.length) return
    var values = [{ value: null, label: tr('pwa.auto') }].concat(thinking.options)
    values.forEach(function (option) {
      var button = document.createElement('button')
      button.type = 'button'
      var selected = option.value === null ? thinking.selected === null || thinking.selected === undefined : option.value === thinking.selected
      button.className = 'chip' + (selected ? ' chip--active' : '')
      button.setAttribute('role', 'radio')
      button.setAttribute('aria-checked', selected ? 'true' : 'false')
      button.textContent = option.label
      button.addEventListener('click', function () {
        choose('/api/think', { mode: mode, think: option.value })
      })
      thinks.appendChild(button)
    })
  }

  function choose(path, body) {
    showSheetError('')
    api('POST', path, body)
      .then(function (info) {
        modelInfo[body.mode] = info
        renderModelChip(body.mode)
        if (sheetMode === body.mode) renderSheet()
      })
      .catch(function (err) {
        showSheetError(err.message)
      })
  }

  // --- Image et Vidéo --------------------------------------------------------------------------------
  // Le téléphone ne télécharge et n'installe rien : il propose seulement ce qui est DÉJÀ prêt sur le PC.

  var studio = null
  var galleries = {
    image: { items: [], shown: 0, thumbs: {} },
    video: { items: [], shown: 0, thumbs: {} }
  }
  var canPlayWebm = (function () {
    try {
      return Boolean(document.createElement('video').canPlayType('video/webm'))
    } catch (e) {
      return false
    }
  })()

  function loadStudioStatus() {
    return api('GET', '/api/studio')
      .then(function (data) {
        studio = data
        applyStudio('image', data.image)
        applyStudio('video', data.video)
        renderVideoOptions(data.video)
      })
      .catch(function (err) {
        if (token) showStudioError(currentTab === 'video' ? 'video' : 'image', err.message)
      })
  }

  function applyStudio(kind, info) {
    var notice = $(kind + '-unavailable')
    notice.hidden = info.ready
    notice.textContent = info.ready ? '' : info.reason || tr('pwa.studio.notReady')
    $(kind + '-form').hidden = !info.ready
  }

  function chipGroup(container, values, selected, label, onPick) {
    container.textContent = ''
    values.forEach(function (value) {
      var button = document.createElement('button')
      button.type = 'button'
      button.className = 'chip' + (value.id === selected ? ' chip--active' : '')
      button.setAttribute('role', 'radio')
      button.setAttribute('aria-checked', value.id === selected ? 'true' : 'false')
      button.textContent = label(value)
      button.addEventListener('click', function () {
        onPick(value.id)
      })
      container.appendChild(button)
    })
  }

  function renderVideoOptions(info) {
    if (!info.ready) return
    var qualities = info.qualities || []
    var quality = readStorage(localStorage, QUALITY_KEY)
    if (!qualities.some(function (q) { return q.id === quality })) quality = qualities.length ? qualities[0].id : ''
    var durations = info.durations || []
    var duration = Number(readStorage(localStorage, DURATION_KEY))
    if (durations.indexOf(duration) < 0) duration = durations.indexOf(2) >= 0 ? 2 : durations[0]
    chipGroup($('video-qualities'), qualities, quality, function (q) {
      return q.label
    }, function (id) {
      writeStorage(localStorage, QUALITY_KEY, id)
      renderVideoOptions(info)
    })
    chipGroup(
      $('video-durations'),
      durations.map(function (d) {
        return { id: d }
      }),
      duration,
      function (d) {
        return d.id + ' s'
      },
      function (id) {
        writeStorage(localStorage, DURATION_KEY, String(id))
        renderVideoOptions(info)
      }
    )
    $('video-form').setAttribute('data-quality', quality)
    $('video-form').setAttribute('data-duration', String(duration))
  }

  function showStudioError(kind, message) {
    var error = $(kind + '-error')
    error.hidden = !message
    error.textContent = message || ''
  }

  function formatDate(timestamp) {
    try {
      return new Date(timestamp).toLocaleString(LOCALE, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
    } catch (e) {
      return ''
    }
  }

  function mediaPath(kind, fileName) {
    return '/api/' + (kind === 'image' ? 'images/' : 'videos/') + encodeURIComponent(fileName)
  }

  function loadGallery(kind) {
    return api('GET', kind === 'image' ? '/api/images' : '/api/videos')
      .then(function (data) {
        var gallery = galleries[kind]
        gallery.items = data.items || []
        gallery.shown = 0
        $(kind + '-gallery').textContent = ''
        if (!gallery.items.length) {
          var li = document.createElement('li')
          li.className = 'gallery__empty'
          li.textContent = kind === 'image' ? tr('pwa.image.none') : tr('pwa.video.none')
          $(kind + '-gallery').appendChild(li)
        }
        showMore(kind)
      })
      .catch(function (err) {
        if (token) showStudioError(kind, err.message)
      })
  }

  function showMore(kind) {
    var gallery = galleries[kind]
    var next = gallery.items.slice(gallery.shown, gallery.shown + GALLERY_PAGE[kind])
    next.forEach(function (item) {
      $(kind + '-gallery').appendChild(renderTile(kind, item))
    })
    gallery.shown += next.length
    $(kind + '-more').hidden = gallery.shown >= gallery.items.length
  }

  function renderTile(kind, item) {
    var li = document.createElement('li')
    var button = document.createElement('button')
    button.type = 'button'
    button.className = 'tile tile--' + kind
    button.setAttribute('aria-label', tr(kind === 'image' ? 'pwa.image.view' : 'pwa.video.view', { name: item.label }))
    var frame = document.createElement('span')
    frame.className = 'tile__frame'
    button.appendChild(frame)
    if (kind === 'video') {
      var play = document.createElement('span')
      play.className = 'tile__play'
      play.setAttribute('aria-hidden', 'true')
      frame.appendChild(play)
    }
    var caption = document.createElement('span')
    caption.className = 'tile__caption'
    var title = document.createElement('span')
    title.className = 'tile__label'
    title.textContent = item.label
    var date = document.createElement('span')
    date.className = 'tile__date'
    date.textContent = formatDate(item.timestamp)
    caption.appendChild(title)
    caption.appendChild(date)
    button.appendChild(caption)
    button.addEventListener('click', function () {
      openViewer(kind, item)
    })
    li.appendChild(button)
    loadThumbnail(kind, item, frame)
    return li
  }

  function loadThumbnail(kind, item, frame) {
    var thumbs = galleries[kind].thumbs
    var show = function (url) {
      if (kind === 'image') {
        var img = document.createElement('img')
        img.alt = ''
        img.src = url
        frame.insertBefore(img, frame.firstChild)
      } else {
        var video = document.createElement('video')
        video.muted = true
        video.playsInline = true
        video.setAttribute('playsinline', '')
        video.preload = 'metadata'
        // « #t=0.1 » : l'iPhone affiche alors la première image au lieu d'un cadre noir.
        video.src = url + '#t=0.1'
        frame.insertBefore(video, frame.firstChild)
      }
    }
    if (thumbs[item.fileName]) return show(thumbs[item.fileName])
    // Vidéo illisible sur ce téléphone : pas la peine de la télécharger juste pour une vignette noire.
    if (kind === 'video' && !canPlayWebm) return
    apiBlobUrl(kind === 'image' ? mediaPath('image', item.fileName) + '?thumb=1' : mediaPath('video', item.fileName))
      .then(function (url) {
        thumbs[item.fileName] = url
        show(url)
      })
      .catch(function () {})
  }

  /** Image en grand ouverte dans la visionneuse : libérée à la fermeture (les vidéos restent en vignette). */
  var viewerImageUrl = null

  function openViewer(kind, item) {
    var viewer = $('viewer')
    var media = $('viewer-media')
    media.textContent = ''
    $('viewer-title').textContent = item.label
    $('viewer-note').hidden = true
    var save = $('viewer-save')
    save.hidden = true
    viewer.hidden = false
    var loading = document.createElement('p')
    loading.className = 'viewer__loading'
    loading.textContent = tr('pwa.loading')
    media.appendChild(loading)
    var cached = kind === 'video' ? galleries.video.thumbs[item.fileName] : null
    ;(cached ? Promise.resolve(cached) : apiBlobUrl(mediaPath(kind, item.fileName)))
      .then(function (url) {
        if (viewer.hidden) return
        if (kind === 'video') galleries.video.thumbs[item.fileName] = url
        media.textContent = ''
        if (kind === 'image') {
          viewerImageUrl = url
          var img = document.createElement('img')
          img.alt = item.label
          img.src = url
          media.appendChild(img)
        } else {
          var video = document.createElement('video')
          video.controls = true
          video.loop = true
          video.playsInline = true
          video.setAttribute('playsinline', '')
          video.src = url
          media.appendChild(video)
          if (canPlayWebm) {
            var played = video.play()
            if (played && played.catch) played.catch(function () {})
          } else {
            var note = $('viewer-note')
            note.textContent = tr('pwa.video.unsupported')
            note.hidden = false
          }
        }
        save.href = url
        save.setAttribute('download', item.fileName)
        save.hidden = false
      })
      .catch(function (err) {
        media.textContent = ''
        var note = $('viewer-note')
        note.textContent = err.message
        note.hidden = false
      })
  }

  function closeViewer() {
    var media = $('viewer-media')
    var video = media.querySelector('video')
    if (video) video.pause()
    media.textContent = ''
    $('viewer').hidden = true
    if (viewerImageUrl) URL.revokeObjectURL(viewerImageUrl)
    viewerImageUrl = null
  }

  function setStudioBusy(kind, jobId, status) {
    studioBusy = Boolean(jobId)
    ;['image', 'video'].forEach(function (k) {
      $(k + '-create').disabled = studioBusy
      $(k + '-progress').hidden = !(studioBusy && k === kind)
    })
    if (jobId) {
      $(kind + '-status').textContent = status || tr('pwa.preparing')
      $(kind + '-stop').setAttribute('data-job', jobId)
      writeStorage(sessionStorage, STUDIO_KEY, JSON.stringify({ id: jobId, kind: kind }))
    } else writeStorage(sessionStorage, STUDIO_KEY, null)
    refreshBusyLook()
  }

  function followStudio(kind, jobId) {
    setStudioBusy(kind, jobId, tr('pwa.preparing'))
    showStudioError(kind, '')
    pollJob(
      jobId,
      function (job) {
        $(kind + '-status').textContent = job.status || tr('pwa.studio.running')
        if (currentTab === kind) setStatus(tr(kind === 'image' ? 'pwa.image.running' : 'pwa.video.running'))
      },
      function (job, err) {
        setStudioBusy(kind, null)
        if (!job) return showStudioError(kind, err ? err.message : tr('pwa.pcError'))
        if (job.state === 'cancelled') return showStudioError(kind, tr('pwa.studio.cancelled'))
        if (job.state !== 'done') return showStudioError(kind, job.error || tr('pwa.pcError'))
        $(kind + '-prompt').value = ''
        loadGallery(kind).then(function () {
          var made = galleries[kind].items.filter(function (item) {
            return item.fileName === job.fileName
          })[0]
          if (made && currentTab === kind) openViewer(kind, made)
        })
      }
    )
  }

  function resumeStudio() {
    var saved = readStorage(sessionStorage, STUDIO_KEY)
    if (!saved || studioBusy) return
    try {
      var job = JSON.parse(saved)
      if (job && job.id && (job.kind === 'image' || job.kind === 'video')) followStudio(job.kind, job.id)
    } catch (e) {
      writeStorage(sessionStorage, STUDIO_KEY, null)
    }
  }

  function create(kind) {
    if (studioBusy) return
    var prompt = $(kind + '-prompt').value.trim()
    if (!prompt) {
      showStudioError(kind, tr(kind === 'image' ? 'pwa.image.describe' : 'pwa.video.describe'))
      return
    }
    var body = { prompt: prompt }
    if (kind === 'video') {
      body.quality = $('video-form').getAttribute('data-quality')
      body.seconds = Number($('video-form').getAttribute('data-duration'))
    }
    showStudioError(kind, '')
    $(kind + '-create').disabled = true
    api('POST', kind === 'image' ? '/api/image' : '/api/video', body)
      .then(function (data) {
        followStudio(kind, data.jobId)
      })
      .catch(function (err) {
        $(kind + '-create').disabled = studioBusy
        showStudioError(kind, err.message)
      })
  }

  function stopStudio(kind) {
    var jobId = $(kind + '-stop').getAttribute('data-job')
    if (!jobId) return
    $(kind + '-status').textContent = tr('pwa.studio.stopping')
    api('POST', '/api/jobs/' + jobId + '/cancel', {}).catch(function (err) {
      showStudioError(kind, err.message)
    })
  }

  // --- Démarrage -------------------------------------------------------------------------------------

  $('pair-form').addEventListener('submit', function (e) {
    e.preventDefault()
    pair($('pair-code').value)
  })
  $('dictate').addEventListener('click', onDictate)
  $('composer').addEventListener('submit', function (e) {
    e.preventDefault()
    sendText()
  })
  $('input').addEventListener('input', autosize)
  $('input').addEventListener('keydown', function (e) {
    // Entrée envoie sur un clavier physique ; sur téléphone, la touche « retour » ajoute une ligne.
    if (e.key === 'Enter' && !e.shiftKey && !('ontouchstart' in window)) {
      e.preventDefault()
      sendText()
    }
  })
  Array.prototype.forEach.call(document.querySelectorAll('.tabbar__item'), function (button) {
    button.addEventListener('click', function () {
      selectTab(button.getAttribute('data-target'))
    })
  })
  // Étape 582-583 : le menu latéral (façon Muse) liste les conversations du Chat. En ouvrir une la rend active (sur le
  // PC aussi) et affiche le Chat ; jamais pendant une réponse (elle irait dans la mauvaise conversation).
  function showDrawerError(message) {
    $('drawer-error').textContent = message || ''
    $('drawer-error').hidden = !message
  }
  function renderConversations(data) {
    var list = $('drawer-list')
    list.textContent = ''
    var conversations = (data && data.conversations) || []
    $('drawer-empty').hidden = conversations.length > 0
    conversations.forEach(function (c) {
      var li = document.createElement('li')
      var button = document.createElement('button')
      button.type = 'button'
      button.className = 'drawer__conversation' + (c.id === data.activeId ? ' drawer__conversation--active' : '')
      if (c.id === data.activeId) button.setAttribute('aria-current', 'true')
      button.textContent = c.title || tr('pwa.newConversation')
      button.addEventListener('click', function () {
        openConversation(c.id, c.id === data.activeId)
      })
      li.appendChild(button)
      list.appendChild(li)
    })
  }
  function loadConversations() {
    showDrawerError(null)
    return api('GET', '/api/conversations')
      .then(renderConversations)
      .catch(function (err) {
        showDrawerError(err.message)
      })
  }
  function afterConversationChange() {
    closeDrawer()
    $('messages').textContent = ''
    if (currentTab !== 'chat') selectTab('chat')
    else loadHistory()
  }
  function openConversation(id, alreadyActive) {
    if (alreadyActive) {
      closeDrawer()
      if (currentTab !== 'chat') selectTab('chat')
      return
    }
    if (conversationBusy) return showDrawerError(tr('phone.err.conversationBusy'))
    api('POST', '/api/conversations/select', { id: id })
      .then(afterConversationChange)
      .catch(function (err) {
        showDrawerError(err.message)
      })
  }
  function openDrawer() {
    $('drawer').hidden = false
    $('menu').setAttribute('aria-expanded', 'true')
    $('drawer-new').focus()
    loadConversations()
  }
  function closeDrawer() {
    if ($('drawer').hidden) return
    $('drawer').hidden = true
    $('menu').setAttribute('aria-expanded', 'false')
    $('menu').focus()
  }
  $('menu').addEventListener('click', openDrawer)
  $('drawer').addEventListener('click', function (e) {
    if (e.target === $('drawer')) closeDrawer()
  })
  $('drawer-new').addEventListener('click', function () {
    if (conversationBusy) return showDrawerError(tr('phone.err.conversationBusy'))
    api('POST', '/api/conversations/new')
      .then(afterConversationChange)
      .catch(function (err) {
        showDrawerError(err.message)
      })
  })
  $('drawer-power').addEventListener('click', function () {
    closeDrawer()
    $('power').click()
  })
  $('voice-orb').addEventListener('click', onVoiceOrb)
  $('voice-cancel').addEventListener('click', function () {
    finishListening(false)
  })
  $('voice-replay').addEventListener('click', playReply)
  $('voice-audio').addEventListener('ended', function () {
    if (voice.state === 'speaking') setVoiceState('idle', tr('pwa.voice.tapToTalkAgain'))
  })
  ;['image', 'video'].forEach(function (kind) {
    $(kind + '-form').addEventListener('submit', function (e) {
      e.preventDefault()
      create(kind)
    })
    $(kind + '-stop').addEventListener('click', function () {
      stopStudio(kind)
    })
    $(kind + '-more').addEventListener('click', function () {
      showMore(kind)
    })
  })
  $('viewer-close').addEventListener('click', closeViewer)
  ;['chat', 'voice'].forEach(function (mode) {
    $(mode + '-model').addEventListener('click', function () {
      openSheet(mode)
    })
  })
  $('sheet-close').addEventListener('click', closeSheet)
  $('power').addEventListener('click', function () {
    showPowerError('')
    renderPowerSheet()
    $('power-sheet').hidden = false
  })
  $('power-close').addEventListener('click', function () {
    $('power-sheet').hidden = true
  })
  $('power-sheet').addEventListener('click', function (e) {
    if (e.target === $('power-sheet')) $('power-sheet').hidden = true
  })
  $('power-confirm').addEventListener('click', function () {
    power('shutdown')
  })
  $('power-cancel').addEventListener('click', function () {
    power('cancel')
  })
  setInterval(checkPc, STATUS_POLL_MS)
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible') checkPc()
  })
  window.addEventListener('online', checkPc)
  window.addEventListener('offline', function () {
    if (token) setPc('off')
  })
  // Copie de la page sur le téléphone (sw.js) : elle s'ouvre même quand le PC est éteint.
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(function () {})
  // Toucher le fond sombre ferme le panneau, comme sur une appli de téléphone.
  $('sheet').addEventListener('click', function (e) {
    if (e.target === $('sheet')) closeSheet()
  })
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && !$('viewer').hidden) closeViewer()
    if (e.key === 'Escape' && !$('sheet').hidden) closeSheet()
    if (e.key === 'Escape') closeDrawer()
  })

  // Le code du QR voyage après « # » : jamais envoyé au serveur dans l'adresse, effacé dès qu'il est lu.
  function codeFromAddress() {
    var match = location.hash.match(/code=(\d{8})/)
    if (match) history.replaceState(null, '', location.pathname)
    return match ? match[1] : null
  }
  // Lien du QR ouvert alors que la page l'était déjà : le navigateur ne la recharge pas, seul le « # » change.
  window.addEventListener('hashchange', function () {
    var code = codeFromAddress()
    if (code && !token) {
      showPair('', code)
      pair(code)
    }
  })
  makeOrb($('pair-orb'))
  makeOrb($('top-orb'))
  makeOrb($('voice-orb-canvas'))
  var initialCode = codeFromAddress()
  if (token) showApp()
  else if (initialCode) {
    showPair('', initialCode)
    pair(initialCode)
  } else showPair('')
})()
