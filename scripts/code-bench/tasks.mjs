/**
 * Étape 590 — le banc de mesure du mode Code : de petites tâches de programmation, chacune avec un mini-dépôt, une
 * demande écrite comme le ferait un utilisateur, des tests CACHÉS (plus complets que ceux du dépôt) qui notent le
 * résultat, et une solution de référence (jamais montrée au modèle) qui prouve que la tâche est faisable et que ses
 * tests cachés mordent (scripts/test-code-bench.mjs). Agrandit le match à 4 tâches de l'étape 563 : c'est ce qui
 * permet de chiffrer chaque changement du harness au lieu de le deviner.
 *
 * Une tâche : `files` (le dépôt de départ), `prompt`, `hidden` (remplace le dossier test/ pour la note), `solution`
 * (fichiers de la solution de référence). Tout tourne avec Node seul (`node --test`), sans rien installer.
 */
const pkg = (name) => JSON.stringify({ name, version: '1.0.0', type: 'module', scripts: { test: 'node --test' } }, null, 2) + '\n'
const head = (imports) => `import { test } from 'node:test'\nimport assert from 'node:assert/strict'\n${imports}\n\n`

/** @type {Record<string, { prompt: string, files: Record<string, string>, hidden: Record<string, string>, solution: Record<string, string> }>} */
export const TASKS = {
  somme: {
    prompt: 'sum([1, 2, 3]) renvoie 3 au lieu de 6. Corrige le bug.',
    files: {
      'package.json': pkg('somme'),
      'src/math.js': `export function sum(values) {
  let total = 0
  for (let i = 0; i < values.length - 1; i++) {
    total += values[i]
  }
  return total
}

export function average(values) {
  if (values.length === 0) return 0
  return sum(values) / values.length
}
`,
      'test/math.test.js': head("import { sum, average } from '../src/math.js'") + `test('sum', () => {
  assert.equal(sum([1, 2, 3]), 6)
})

test('average', () => {
  assert.equal(average([2, 4]), 3)
})
`
    },
    hidden: {
      'test/math.test.js': head("import { sum, average } from '../src/math.js'") + `test('sum', () => {
  assert.equal(sum([1, 2, 3]), 6)
  assert.equal(sum([]), 0)
  assert.equal(sum([5]), 5)
})

test('average', () => {
  assert.equal(average([2, 4]), 3)
  assert.equal(average([]), 0)
})
`
    },
    solution: {
      'src/math.js': `export function sum(values) {
  let total = 0
  for (let i = 0; i < values.length; i++) {
    total += values[i]
  }
  return total
}

export function average(values) {
  if (values.length === 0) return 0
  return sum(values) / values.length
}
`
    }
  },

  slug: {
    prompt: "slugify('École été') renvoie 'cole-t' au lieu de 'ecole-ete' : les lettres accentuées doivent devenir les mêmes lettres sans accent. Corrige-le.",
    files: {
      'package.json': pkg('slug'),
      'src/slug.js': `export function slugify(text) {
  return text
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
}
`,
      'test/slug.test.js': head("import { slugify } from '../src/slug.js'") + `test('slugify garde les lettres accentuées', () => {
  assert.equal(slugify('École été'), 'ecole-ete')
})
`
    },
    hidden: {
      'test/slug.test.js': head("import { slugify } from '../src/slug.js'") + `test('slugify garde les lettres accentuées', () => {
  assert.equal(slugify('École été'), 'ecole-ete')
  assert.equal(slugify('  Ça marche !  '), 'ca-marche')
  assert.equal(slugify('Hello World'), 'hello-world')
})
`
    },
    solution: {
      'src/slug.js': `export function slugify(text) {
  return text
    .normalize('NFD')
    .replace(/[\\u0300-\\u036f]/g, '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
}
`
    }
  },

  panier: {
    prompt: 'Le total du panier ignore les quantités : cartTotal([{ price: 2.5, quantity: 2 }, { price: 1, quantity: 3 }]) devrait valoir 8. Un article sans quantité compte pour 1. Corrige.',
    files: {
      'package.json': pkg('panier'),
      'src/cart.js': `import { lineTotal, round2 } from './price.js'

export function cartTotal(items) {
  let total = 0
  for (const item of items) total += lineTotal(item)
  return round2(total)
}
`,
      'src/price.js': `export function lineTotal(item) {
  return item.price
}

export function round2(value) {
  return Math.round(value * 100) / 100
}
`,
      'test/cart.test.js': head("import { cartTotal } from '../src/cart.js'") + `test('le total tient compte des quantités', () => {
  assert.equal(cartTotal([{ price: 2.5, quantity: 2 }, { price: 1, quantity: 3 }]), 8)
})
`
    },
    hidden: {
      'test/cart.test.js': head("import { cartTotal } from '../src/cart.js'\nimport { lineTotal } from '../src/price.js'") + `test('le total tient compte des quantités', () => {
  assert.equal(cartTotal([{ price: 2.5, quantity: 2 }, { price: 1, quantity: 3 }]), 8)
  assert.equal(cartTotal([{ price: 0.1, quantity: 3 }]), 0.3)
  assert.equal(lineTotal({ price: 4 }), 4)
  assert.equal(cartTotal([]), 0)
})
`
    },
    solution: {
      'src/price.js': `export function lineTotal(item) {
  return item.price * (item.quantity ?? 1)
}

export function round2(value) {
  return Math.round(value * 100) / 100
}
`
    }
  },

  texte: {
    prompt: "Ajoute dans src/text.js une fonction exportée titleCase(text) qui met une majuscule au début de chaque mot (titleCase('le petit chat') donne 'Le Petit Chat'), en réutilisant capitalize. Les espaces entre les mots restent tels quels.",
    files: {
      'package.json': pkg('texte'),
      'src/text.js': `export function capitalize(word) {
  if (!word) return ''
  return word[0].toUpperCase() + word.slice(1)
}

export function countWords(text) {
  return text.trim() === '' ? 0 : text.trim().split(/\\s+/).length
}
`,
      'test/text.test.js': head("import { capitalize, countWords } from '../src/text.js'") + `test('capitalize', () => {
  assert.equal(capitalize('bonjour'), 'Bonjour')
})

test('countWords', () => {
  assert.equal(countWords('un deux  trois'), 3)
})
`
    },
    hidden: {
      'test/text.test.js': head("import { capitalize, countWords, titleCase } from '../src/text.js'") + `test('capitalize', () => {
  assert.equal(capitalize('bonjour'), 'Bonjour')
})

test('countWords', () => {
  assert.equal(countWords('un deux  trois'), 3)
})

test('titleCase', () => {
  assert.equal(titleCase('le petit chat'), 'Le Petit Chat')
  assert.equal(titleCase('un  deux'), 'Un  Deux')
  assert.equal(titleCase(''), '')
})
`
    },
    solution: {
      'src/text.js': `export function capitalize(word) {
  if (!word) return ''
  return word[0].toUpperCase() + word.slice(1)
}

export function countWords(text) {
  return text.trim() === '' ? 0 : text.trim().split(/\\s+/).length
}

export function titleCase(text) {
  return text.split(' ').map(capitalize).join(' ')
}
`
    }
  },

  duree: {
    prompt: "formatDuration(3661) affiche '1 min 1 s' : les heures sont perdues. Ça devrait donner '1 h 1 min 1 s'. Répare.",
    files: {
      'package.json': pkg('duree'),
      'src/duration.js': `export function formatDuration(totalSeconds) {
  const minutes = Math.floor(totalSeconds / 60) % 60
  const seconds = totalSeconds % 60
  const parts = []
  if (minutes > 0) parts.push(minutes + ' min')
  parts.push(seconds + ' s')
  return parts.join(' ')
}
`,
      'test/duration.test.js': head("import { formatDuration } from '../src/duration.js'") + `test('minutes et secondes', () => {
  assert.equal(formatDuration(61), '1 min 1 s')
  assert.equal(formatDuration(5), '5 s')
})
`
    },
    hidden: {
      'test/duration.test.js': head("import { formatDuration } from '../src/duration.js'") + `test('durées', () => {
  assert.equal(formatDuration(61), '1 min 1 s')
  assert.equal(formatDuration(5), '5 s')
  assert.equal(formatDuration(3661), '1 h 1 min 1 s')
  assert.equal(formatDuration(7200), '2 h 0 s')
  assert.equal(formatDuration(0), '0 s')
})
`
    },
    solution: {
      'src/duration.js': `export function formatDuration(totalSeconds) {
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor(totalSeconds / 60) % 60
  const seconds = totalSeconds % 60
  const parts = []
  if (hours > 0) parts.push(hours + ' h')
  if (minutes > 0) parts.push(minutes + ' min')
  parts.push(seconds + ' s')
  return parts.join(' ')
}
`
    }
  },

  intervalle: {
    prompt: 'range(1, 5) devrait renvoyer [1, 2, 3, 4, 5] (les deux bornes comprises), mais il manque le 5. Corrige range sans casser le reste.',
    files: {
      'package.json': pkg('intervalle'),
      'src/range.js': `export function range(start, end) {
  const values = []
  for (let i = start; i < end; i++) values.push(i)
  return values
}

export function evens(start, end) {
  return range(start, end).filter((n) => n % 2 === 0)
}
`,
      'test/range.test.js': head("import { range, evens } from '../src/range.js'") + `test('range', () => {
  assert.deepEqual(range(1, 5), [1, 2, 3, 4, 5])
})

test('evens', () => {
  assert.deepEqual(evens(1, 6), [2, 4, 6])
})
`
    },
    hidden: {
      'test/range.test.js': head("import { range, evens } from '../src/range.js'") + `test('range', () => {
  assert.deepEqual(range(1, 5), [1, 2, 3, 4, 5])
  assert.deepEqual(range(3, 3), [3])
  assert.deepEqual(range(4, 2), [])
})

test('evens', () => {
  assert.deepEqual(evens(1, 6), [2, 4, 6])
})
`
    },
    solution: {
      'src/range.js': `export function range(start, end) {
  const values = []
  for (let i = start; i <= end; i++) values.push(i)
  return values
}

export function evens(start, end) {
  return range(start, end).filter((n) => n % 2 === 0)
}
`
    }
  },

  pile: {
    prompt: 'Ajoute à la classe Stack de src/stack.js deux méthodes : peek() qui renvoie le dernier élément sans le retirer (undefined si la pile est vide), et un accesseur size qui donne le nombre d\'éléments.',
    files: {
      'package.json': pkg('pile'),
      'src/stack.js': `export class Stack {
  #items = []

  push(item) {
    this.#items.push(item)
    return this
  }

  pop() {
    return this.#items.pop()
  }

  isEmpty() {
    return this.#items.length === 0
  }
}
`,
      'test/stack.test.js': head("import { Stack } from '../src/stack.js'") + `test('push et pop', () => {
  const stack = new Stack()
  stack.push(1).push(2)
  assert.equal(stack.pop(), 2)
  assert.equal(stack.isEmpty(), false)
})
`
    },
    hidden: {
      'test/stack.test.js': head("import { Stack } from '../src/stack.js'") + `test('push et pop', () => {
  const stack = new Stack()
  stack.push(1).push(2)
  assert.equal(stack.pop(), 2)
  assert.equal(stack.isEmpty(), false)
})

test('peek et size', () => {
  const stack = new Stack()
  assert.equal(stack.peek(), undefined)
  assert.equal(stack.size, 0)
  stack.push('a').push('b')
  assert.equal(stack.peek(), 'b')
  assert.equal(stack.size, 2)
  assert.equal(stack.pop(), 'b')
  assert.equal(stack.size, 1)
})
`
    },
    solution: {
      'src/stack.js': `export class Stack {
  #items = []

  push(item) {
    this.#items.push(item)
    return this
  }

  pop() {
    return this.#items.pop()
  }

  peek() {
    return this.#items[this.#items.length - 1]
  }

  get size() {
    return this.#items.length
  }

  isEmpty() {
    return this.#items.length === 0
  }
}
`
    }
  },

  requete: {
    prompt: "parseQuery('?tag=a&tag=b&q=chat%20noir') doit renvoyer { tag: ['a', 'b'], q: 'chat noir' } : une clé répétée devient un tableau, et les valeurs sont décodées. Aujourd'hui la deuxième valeur écrase la première et rien n'est décodé. Corrige.",
    files: {
      'package.json': pkg('requete'),
      'src/query.js': `export function parseQuery(query) {
  const result = {}
  const text = query.startsWith('?') ? query.slice(1) : query
  if (!text) return result
  for (const pair of text.split('&')) {
    const [key, value = ''] = pair.split('=')
    result[key] = value
  }
  return result
}
`,
      'test/query.test.js': head("import { parseQuery } from '../src/query.js'") + `test('une clé simple', () => {
  assert.deepEqual(parseQuery('?a=1&b=2'), { a: '1', b: '2' })
})
`
    },
    hidden: {
      'test/query.test.js': head("import { parseQuery } from '../src/query.js'") + `test('parseQuery', () => {
  assert.deepEqual(parseQuery('?a=1&b=2'), { a: '1', b: '2' })
  assert.deepEqual(parseQuery('?tag=a&tag=b&q=chat%20noir'), { tag: ['a', 'b'], q: 'chat noir' })
  assert.deepEqual(parseQuery('x=1&x=2&x=3'), { x: ['1', '2', '3'] })
  assert.deepEqual(parseQuery(''), {})
  assert.deepEqual(parseQuery('?vide='), { vide: '' })
})
`
    },
    solution: {
      'src/query.js': `export function parseQuery(query) {
  const result = {}
  const text = query.startsWith('?') ? query.slice(1) : query
  if (!text) return result
  for (const pair of text.split('&')) {
    const [rawKey, rawValue = ''] = pair.split('=')
    const key = decodeURIComponent(rawKey)
    const value = decodeURIComponent(rawValue)
    if (key in result) result[key] = [].concat(result[key], value)
    else result[key] = value
  }
  return result
}
`
    }
  },

  temperature: {
    prompt: "Ajoute les kelvins : dans src/convert.js une fonction celsiusToKelvin(c) (0 °C = 273.15 K), et dans src/format.js l'unité 'K' pour formatTemperature (formatTemperature(300, 'K') donne '300 K', sans le signe degré). Une unité inconnue doit lever une erreur.",
    files: {
      'package.json': pkg('temperature'),
      'src/convert.js': `export function celsiusToFahrenheit(celsius) {
  return (celsius * 9) / 5 + 32
}
`,
      'src/format.js': `export function formatTemperature(value, unit) {
  if (unit === 'C') return value + ' °C'
  if (unit === 'F') return value + ' °F'
  return String(value)
}
`,
      'test/temperature.test.js': head("import { celsiusToFahrenheit } from '../src/convert.js'\nimport { formatTemperature } from '../src/format.js'") + `test('fahrenheit', () => {
  assert.equal(celsiusToFahrenheit(100), 212)
  assert.equal(formatTemperature(20, 'C'), '20 °C')
})
`
    },
    hidden: {
      'test/temperature.test.js': head("import { celsiusToFahrenheit, celsiusToKelvin } from '../src/convert.js'\nimport { formatTemperature } from '../src/format.js'") + `test('conversions', () => {
  assert.equal(celsiusToFahrenheit(100), 212)
  assert.equal(celsiusToKelvin(0), 273.15)
  assert.equal(celsiusToKelvin(-273.15), 0)
})

test('affichage', () => {
  assert.equal(formatTemperature(20, 'C'), '20 °C')
  assert.equal(formatTemperature(68, 'F'), '68 °F')
  assert.equal(formatTemperature(300, 'K'), '300 K')
  assert.throws(() => formatTemperature(1, 'X'))
})
`
    },
    solution: {
      'src/convert.js': `export function celsiusToFahrenheit(celsius) {
  return (celsius * 9) / 5 + 32
}

export function celsiusToKelvin(celsius) {
  return celsius + 273.15
}
`,
      'src/format.js': `export function formatTemperature(value, unit) {
  if (unit === 'C') return value + ' °C'
  if (unit === 'F') return value + ' °F'
  if (unit === 'K') return value + ' K'
  throw new Error('Unité inconnue : ' + unit)
}
`
    }
  },

  stock: {
    prompt: "On peut retirer plus d'articles qu'il n'y en a en stock : le stock devient négatif. removeItem doit lever une erreur « Stock insuffisant » dans ce cas (et aussi pour un article inconnu), sans rien modifier.",
    files: {
      'package.json': pkg('stock'),
      'src/stock.js': `export function createStock(initial = {}) {
  return { ...initial }
}

export function addItem(stock, name, quantity) {
  stock[name] = (stock[name] ?? 0) + quantity
  return stock
}

export function removeItem(stock, name, quantity) {
  stock[name] = (stock[name] ?? 0) - quantity
  return stock
}
`,
      'src/order.js': `import { removeItem } from './stock.js'

export function shipOrder(stock, lines) {
  for (const line of lines) removeItem(stock, line.name, line.quantity)
  return stock
}
`,
      'test/stock.test.js': head("import { createStock, addItem, removeItem } from '../src/stock.js'") + `test('ajouter et retirer', () => {
  const stock = createStock({ vis: 10 })
  addItem(stock, 'vis', 5)
  removeItem(stock, 'vis', 3)
  assert.equal(stock.vis, 12)
})
`
    },
    hidden: {
      'test/stock.test.js': head("import { createStock, addItem, removeItem } from '../src/stock.js'\nimport { shipOrder } from '../src/order.js'") + `test('ajouter et retirer', () => {
  const stock = createStock({ vis: 10 })
  addItem(stock, 'vis', 5)
  removeItem(stock, 'vis', 3)
  assert.equal(stock.vis, 12)
  removeItem(stock, 'vis', 12)
  assert.equal(stock.vis, 0)
})

test('stock insuffisant', () => {
  const stock = createStock({ vis: 2 })
  assert.throws(() => removeItem(stock, 'vis', 3), /Stock insuffisant/)
  assert.equal(stock.vis, 2)
  assert.throws(() => removeItem(stock, 'clou', 1), /Stock insuffisant/)
  assert.throws(() => shipOrder(stock, [{ name: 'vis', quantity: 5 }]), /Stock insuffisant/)
})
`
    },
    solution: {
      'src/stock.js': `export function createStock(initial = {}) {
  return { ...initial }
}

export function addItem(stock, name, quantity) {
  stock[name] = (stock[name] ?? 0) + quantity
  return stock
}

export function removeItem(stock, name, quantity) {
  if ((stock[name] ?? 0) < quantity) throw new Error('Stock insuffisant')
  stock[name] = stock[name] - quantity
  return stock
}
`
    }
  },

  bissextile: {
    prompt: 'isLeapYear(1900) répond vrai alors que 1900 n\'était pas bissextile (une année de siècle ne l\'est que si elle est divisible par 400). Corrige, et daysInFebruary doit suivre.',
    files: {
      'package.json': pkg('bissextile'),
      'src/year.js': `export function isLeapYear(year) {
  return year % 4 === 0
}

export function daysInFebruary(year) {
  return isLeapYear(year) ? 29 : 28
}
`,
      'test/year.test.js': head("import { isLeapYear, daysInFebruary } from '../src/year.js'") + `test('années ordinaires', () => {
  assert.equal(isLeapYear(2024), true)
  assert.equal(isLeapYear(2023), false)
  assert.equal(daysInFebruary(2024), 29)
})
`
    },
    hidden: {
      'test/year.test.js': head("import { isLeapYear, daysInFebruary } from '../src/year.js'") + `test('années', () => {
  assert.equal(isLeapYear(2024), true)
  assert.equal(isLeapYear(2023), false)
  assert.equal(isLeapYear(1900), false)
  assert.equal(isLeapYear(2000), true)
  assert.equal(isLeapYear(2100), false)
  assert.equal(daysInFebruary(1900), 28)
  assert.equal(daysInFebruary(2000), 29)
})
`
    },
    solution: {
      'src/year.js': `export function isLeapYear(year) {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0
}

export function daysInFebruary(year) {
  return isLeapYear(year) ? 29 : 28
}
`
    }
  },

  mediane: {
    prompt: 'median([1, 2, 3, 4]) renvoie 3, alors que la médiane d\'une liste de taille paire est la moyenne des deux valeurs du milieu (ici 2.5). En plus, la fonction trie la liste qu\'on lui donne : elle ne doit pas la modifier. Corrige les deux.',
    files: {
      'package.json': pkg('mediane'),
      'src/stats.js': `export function median(values) {
  if (values.length === 0) return null
  values.sort()
  return values[Math.floor(values.length / 2)]
}
`,
      'test/stats.test.js': head("import { median } from '../src/stats.js'") + `test('liste impaire', () => {
  assert.equal(median([3, 1, 2]), 2)
  assert.equal(median([]), null)
})
`
    },
    hidden: {
      'test/stats.test.js': head("import { median } from '../src/stats.js'") + `test('médiane', () => {
  assert.equal(median([3, 1, 2]), 2)
  assert.equal(median([]), null)
  assert.equal(median([1, 2, 3, 4]), 2.5)
  assert.equal(median([10, 9, 100]), 10)
  assert.equal(median([5]), 5)
})

test('la liste donnée n’est pas modifiée', () => {
  const values = [3, 1, 2]
  median(values)
  assert.deepEqual(values, [3, 1, 2])
})
`
    },
    solution: {
      'src/stats.js': `export function median(values) {
  if (values.length === 0) return null
  const sorted = [...values].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
}
`
    }
  },

  csv: {
    prompt: "parseCsvLine ne gère pas les guillemets : la ligne `1,\"Dupont, Jean\",Paris` doit donner ['1', 'Dupont, Jean', 'Paris'] (la virgule entre guillemets ne sépare pas), et un guillemet doublé \"\" dans un champ entre guillemets vaut un guillemet. Corrige.",
    files: {
      'package.json': pkg('csv'),
      'src/csv.js': `export function parseCsvLine(line) {
  return line.split(',')
}

export function parseCsv(text) {
  return text.split('\\n').filter((line) => line !== '').map(parseCsvLine)
}
`,
      'test/csv.test.js': head("import { parseCsvLine } from '../src/csv.js'") + `test('ligne simple', () => {
  assert.deepEqual(parseCsvLine('a,b,c'), ['a', 'b', 'c'])
})
`
    },
    hidden: {
      'test/csv.test.js': head("import { parseCsvLine, parseCsv } from '../src/csv.js'") + `test('parseCsvLine', () => {
  assert.deepEqual(parseCsvLine('a,b,c'), ['a', 'b', 'c'])
  assert.deepEqual(parseCsvLine('1,"Dupont, Jean",Paris'), ['1', 'Dupont, Jean', 'Paris'])
  assert.deepEqual(parseCsvLine('"il dit ""oui""",x'), ['il dit "oui"', 'x'])
  assert.deepEqual(parseCsvLine('a,,c'), ['a', '', 'c'])
  assert.deepEqual(parseCsvLine('"",b'), ['', 'b'])
})

test('parseCsv', () => {
  assert.deepEqual(parseCsv('a,b\\n"x, y",z\\n'), [['a', 'b'], ['x, y', 'z']])
})
`
    },
    solution: {
      'src/csv.js': `export function parseCsvLine(line) {
  const fields = []
  let field = ''
  let quoted = false
  for (let i = 0; i < line.length; i++) {
    const char = line[i]
    if (quoted) {
      if (char === '"' && line[i + 1] === '"') {
        field += '"'
        i++
      } else if (char === '"') quoted = false
      else field += char
    } else if (char === '"') quoted = true
    else if (char === ',') {
      fields.push(field)
      field = ''
    } else field += char
  }
  fields.push(field)
  return fields
}

export function parseCsv(text) {
  return text.split('\\n').filter((line) => line !== '').map(parseCsvLine)
}
`
    }
  },

  taches: {
    prompt: "Dans src/todo.js, ajoute toggle(list, id), qui inverse le champ done de la tâche qui a cet id (et lève une erreur si elle n'existe pas), et remaining(list), qui renvoie le nombre de tâches pas encore faites.",
    files: {
      'package.json': pkg('taches'),
      'src/todo.js': `let nextId = 1

export function createList() {
  return []
}

export function add(list, text) {
  const item = { id: nextId++, text, done: false }
  list.push(item)
  return item
}

export function remove(list, id) {
  const index = list.findIndex((item) => item.id === id)
  if (index === -1) throw new Error('Tâche introuvable : ' + id)
  list.splice(index, 1)
}
`,
      'test/todo.test.js': head("import { createList, add, remove } from '../src/todo.js'") + `test('ajouter et retirer', () => {
  const list = createList()
  const item = add(list, 'pain')
  add(list, 'lait')
  remove(list, item.id)
  assert.equal(list.length, 1)
  assert.equal(list[0].text, 'lait')
})
`
    },
    hidden: {
      'test/todo.test.js': head("import { createList, add, remove, toggle, remaining } from '../src/todo.js'") + `test('ajouter et retirer', () => {
  const list = createList()
  const item = add(list, 'pain')
  add(list, 'lait')
  remove(list, item.id)
  assert.equal(list.length, 1)
  assert.equal(list[0].text, 'lait')
})

test('toggle et remaining', () => {
  const list = createList()
  const a = add(list, 'a')
  const b = add(list, 'b')
  assert.equal(remaining(list), 2)
  toggle(list, a.id)
  assert.equal(a.done, true)
  assert.equal(remaining(list), 1)
  toggle(list, a.id)
  assert.equal(a.done, false)
  toggle(list, b.id)
  assert.equal(remaining(list), 1)
  assert.throws(() => toggle(list, 99999))
  assert.equal(remaining(createList()), 0)
})
`
    },
    solution: {
      'src/todo.js': `let nextId = 1

export function createList() {
  return []
}

export function add(list, text) {
  const item = { id: nextId++, text, done: false }
  list.push(item)
  return item
}

export function remove(list, id) {
  const index = list.findIndex((item) => item.id === id)
  if (index === -1) throw new Error('Tâche introuvable : ' + id)
  list.splice(index, 1)
}

export function toggle(list, id) {
  const item = list.find((entry) => entry.id === id)
  if (!item) throw new Error('Tâche introuvable : ' + id)
  item.done = !item.done
  return item
}

export function remaining(list) {
  return list.filter((item) => !item.done).length
}
`
    }
  },

  motdepasse: {
    prompt: "checkPassword accepte 'abcdefgh'. Un mot de passe doit avoir au moins 8 caractères, au moins un chiffre et au moins une majuscule. La fonction doit renvoyer la liste des problèmes, parmi 'trop court', 'pas de chiffre', 'pas de majuscule' (dans cet ordre), et une liste vide quand tout va bien. isValid doit continuer de marcher.",
    files: {
      'package.json': pkg('motdepasse'),
      'src/password.js': `export function checkPassword(password) {
  const problems = []
  if (password.length < 8) problems.push('trop court')
  return problems
}

export function isValid(password) {
  return checkPassword(password).length === 0
}
`,
      'test/password.test.js': head("import { checkPassword, isValid } from '../src/password.js'") + `test('longueur', () => {
  assert.deepEqual(checkPassword('abc'), ['trop court'])
})
`
    },
    hidden: {
      'test/password.test.js': head("import { checkPassword, isValid } from '../src/password.js'") + `test('checkPassword', () => {
  assert.deepEqual(checkPassword('abcdefgh'), ['pas de chiffre', 'pas de majuscule'])
  assert.deepEqual(checkPassword('abc'), ['trop court', 'pas de chiffre', 'pas de majuscule'])
  assert.deepEqual(checkPassword('Abcdefgh'), ['pas de chiffre'])
  assert.deepEqual(checkPassword('abcdefg1'), ['pas de majuscule'])
  assert.deepEqual(checkPassword('Abcdefg1'), [])
  assert.deepEqual(checkPassword('A1'), ['trop court'])
})

test('isValid', () => {
  assert.equal(isValid('Abcdefg1'), true)
  assert.equal(isValid('abcdefgh'), false)
})
`
    },
    solution: {
      'src/password.js': `export function checkPassword(password) {
  const problems = []
  if (password.length < 8) problems.push('trop court')
  if (!/[0-9]/.test(password)) problems.push('pas de chiffre')
  if (!/[A-Z]/.test(password)) problems.push('pas de majuscule')
  return problems
}

export function isValid(password) {
  return checkPassword(password).length === 0
}
`
    }
  },

  renommer: {
    prompt: 'Renomme la fonction calc en computeTotal partout dans le projet (sa définition dans src/total.js et tous les fichiers qui s\'en servent). Le comportement ne doit pas changer.',
    files: {
      'package.json': pkg('renommer'),
      'src/total.js': `export function calc(prices, taxRate = 0) {
  const sum = prices.reduce((total, price) => total + price, 0)
  return Math.round(sum * (1 + taxRate) * 100) / 100
}
`,
      'src/invoice.js': `import { calc } from './total.js'

export function invoiceTotal(invoice) {
  return calc(invoice.lines.map((line) => line.price), invoice.taxRate)
}
`,
      'src/report.js': `import { calc } from './total.js'
import { invoiceTotal } from './invoice.js'

export function reportTotal(invoices) {
  return calc(invoices.map(invoiceTotal))
}
`,
      'test/total.test.js': head("import { calc } from '../src/total.js'\nimport { reportTotal } from '../src/report.js'") + `test('total', () => {
  assert.equal(calc([10, 20], 0.2), 36)
  assert.equal(reportTotal([{ lines: [{ price: 10 }], taxRate: 0.1 }, { lines: [{ price: 5 }], taxRate: 0 }]), 16)
})
`
    },
    hidden: {
      'test/total.test.js': head("import * as total from '../src/total.js'\nimport { invoiceTotal } from '../src/invoice.js'\nimport { reportTotal } from '../src/report.js'\nimport { readFileSync } from 'node:fs'") + `test('computeTotal remplace calc', () => {
  assert.equal(typeof total.computeTotal, 'function')
  assert.equal(total.calc, undefined)
  assert.equal(total.computeTotal([10, 20], 0.2), 36)
})

test('le reste marche toujours', () => {
  assert.equal(invoiceTotal({ lines: [{ price: 10 }, { price: 2.5 }], taxRate: 0.2 }), 15)
  assert.equal(reportTotal([{ lines: [{ price: 10 }], taxRate: 0.1 }, { lines: [{ price: 5 }], taxRate: 0 }]), 16)
})

test('plus aucun appel à calc', () => {
  for (const file of ['total.js', 'invoice.js', 'report.js']) {
    assert.doesNotMatch(readFileSync(new URL('../src/' + file, import.meta.url), 'utf8'), /\\bcalc\\b/)
  }
})
`
    },
    solution: {
      'src/total.js': `export function computeTotal(prices, taxRate = 0) {
  const sum = prices.reduce((total, price) => total + price, 0)
  return Math.round(sum * (1 + taxRate) * 100) / 100
}
`,
      'src/invoice.js': `import { computeTotal } from './total.js'

export function invoiceTotal(invoice) {
  return computeTotal(invoice.lines.map((line) => line.price), invoice.taxRate)
}
`,
      'src/report.js': `import { computeTotal } from './total.js'
import { invoiceTotal } from './invoice.js'

export function reportTotal(invoices) {
  return computeTotal(invoices.map(invoiceTotal))
}
`,
      'test/total.test.js': head("import { computeTotal } from '../src/total.js'\nimport { reportTotal } from '../src/report.js'") + `test('total', () => {
  assert.equal(computeTotal([10, 20], 0.2), 36)
  assert.equal(reportTotal([{ lines: [{ price: 10 }], taxRate: 0.1 }, { lines: [{ price: 5 }], taxRate: 0 }]), 16)
})
`
    }
  },

  morceaux: {
    prompt: 'chunk([1, 2, 3, 4, 5], 2) renvoie [[1, 2], [3, 4]] : le dernier morceau, incomplet, est oublié (il faudrait [[1, 2], [3, 4], [5]]). Et une taille de 0 ou négative fait tourner la fonction sans fin : elle doit lever une RangeError. Corrige.',
    files: {
      'package.json': pkg('morceaux'),
      'src/chunk.js': `export function chunk(items, size) {
  const chunks = []
  for (let i = 0; i + size <= items.length; i += size) {
    chunks.push(items.slice(i, i + size))
  }
  return chunks
}
`,
      'test/chunk.test.js': head("import { chunk } from '../src/chunk.js'") + `test('morceaux complets', () => {
  assert.deepEqual(chunk([1, 2, 3, 4], 2), [[1, 2], [3, 4]])
})
`
    },
    hidden: {
      'test/chunk.test.js': head("import { chunk } from '../src/chunk.js'") + `test('chunk', () => {
  assert.deepEqual(chunk([1, 2, 3, 4], 2), [[1, 2], [3, 4]])
  assert.deepEqual(chunk([1, 2, 3, 4, 5], 2), [[1, 2], [3, 4], [5]])
  assert.deepEqual(chunk([], 3), [])
  assert.deepEqual(chunk([1], 5), [[1]])
})

test('taille invalide', () => {
  assert.throws(() => chunk([1, 2], 0), RangeError)
  assert.throws(() => chunk([1, 2], -1), RangeError)
})
`
    },
    solution: {
      'src/chunk.js': `export function chunk(items, size) {
  if (!(size > 0)) throw new RangeError('size doit être supérieur à 0')
  const chunks = []
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size))
  }
  return chunks
}
`
    }
  },

  romain: {
    prompt: "toRoman(4) renvoie 'IIII' et toRoman(9) 'VIIII'. Il faut la vraie écriture romaine : 4 = IV, 9 = IX, 40 = XL, 90 = XC, 400 = CD, 900 = CM (par exemple 1994 = MCMXCIV). Corrige.",
    files: {
      'package.json': pkg('romain'),
      'src/roman.js': `const SYMBOLS = [
  [1000, 'M'],
  [500, 'D'],
  [100, 'C'],
  [50, 'L'],
  [10, 'X'],
  [5, 'V'],
  [1, 'I']
]

export function toRoman(number) {
  let rest = number
  let result = ''
  for (const [value, symbol] of SYMBOLS) {
    while (rest >= value) {
      result += symbol
      rest -= value
    }
  }
  return result
}
`,
      'test/roman.test.js': head("import { toRoman } from '../src/roman.js'") + `test('nombres simples', () => {
  assert.equal(toRoman(3), 'III')
  assert.equal(toRoman(6), 'VI')
  assert.equal(toRoman(2000), 'MM')
})
`
    },
    hidden: {
      'test/roman.test.js': head("import { toRoman } from '../src/roman.js'") + `test('toRoman', () => {
  assert.equal(toRoman(3), 'III')
  assert.equal(toRoman(4), 'IV')
  assert.equal(toRoman(9), 'IX')
  assert.equal(toRoman(14), 'XIV')
  assert.equal(toRoman(40), 'XL')
  assert.equal(toRoman(90), 'XC')
  assert.equal(toRoman(400), 'CD')
  assert.equal(toRoman(1994), 'MCMXCIV')
  assert.equal(toRoman(2024), 'MMXXIV')
  assert.equal(toRoman(3999), 'MMMCMXCIX')
})
`
    },
    solution: {
      'src/roman.js': `const SYMBOLS = [
  [1000, 'M'],
  [900, 'CM'],
  [500, 'D'],
  [400, 'CD'],
  [100, 'C'],
  [90, 'XC'],
  [50, 'L'],
  [40, 'XL'],
  [10, 'X'],
  [9, 'IX'],
  [5, 'V'],
  [4, 'IV'],
  [1, 'I']
]

export function toRoman(number) {
  let rest = number
  let result = ''
  for (const [value, symbol] of SYMBOLS) {
    while (rest >= value) {
      result += symbol
      rest -= value
    }
  }
  return result
}
`
    }
  },

  mots: {
    prompt: "wordCount('Le chat. Le CHAT !') compte 'Le', 'chat.', 'CHAT' et '!' comme des mots différents. Il faut compter sans tenir compte des majuscules ni de la ponctuation : le résultat attendu est { le: 2, chat: 2 }. topWords(text, n) doit ensuite rendre les n mots les plus fréquents (à égalité, par ordre alphabétique).",
    files: {
      'package.json': pkg('mots'),
      'src/words.js': `export function wordCount(text) {
  const counts = {}
  for (const word of text.split(' ')) {
    counts[word] = (counts[word] ?? 0) + 1
  }
  return counts
}

export function topWords(text, n) {
  const counts = wordCount(text)
  return Object.keys(counts)
    .sort((a, b) => counts[b] - counts[a])
    .slice(0, n)
}
`,
      'test/words.test.js': head("import { wordCount } from '../src/words.js'") + `test('mots simples', () => {
  assert.deepEqual(wordCount('a b a'), { a: 2, b: 1 })
})
`
    },
    hidden: {
      'test/words.test.js': head("import { wordCount, topWords } from '../src/words.js'") + `test('wordCount', () => {
  assert.deepEqual(wordCount('a b a'), { a: 2, b: 1 })
  assert.deepEqual(wordCount('Le chat. Le CHAT !'), { le: 2, chat: 2 })
  assert.deepEqual(wordCount('  un,  deux ; un  '), { un: 2, deux: 1 })
  assert.deepEqual(wordCount(''), {})
})

test('topWords', () => {
  assert.deepEqual(topWords('b a b c a b', 2), ['b', 'a'])
  assert.deepEqual(topWords('zoo Ane zoo ane cid', 2), ['ane', 'zoo'])
})
`
    },
    solution: {
      'src/words.js': `export function wordCount(text) {
  const counts = {}
  for (const word of text.toLowerCase().split(/[^\\p{L}\\p{N}]+/u)) {
    if (!word) continue
    counts[word] = (counts[word] ?? 0) + 1
  }
  return counts
}

export function topWords(text, n) {
  const counts = wordCount(text)
  return Object.keys(counts)
    .sort((a, b) => counts[b] - counts[a] || a.localeCompare(b))
    .slice(0, n)
}
`
    }
  },

  compte: {
    prompt: "La classe Account laisse passer n'importe quoi : withdraw peut rendre le solde négatif, et deposit accepte un montant négatif. Corrige : withdraw renvoie false sans rien changer s'il n'y a pas assez d'argent (true sinon), et deposit lève une erreur pour un montant nul ou négatif. Ajoute aussi une méthode history() qui renvoie la liste des opérations réussies, dans l'ordre, sous la forme { type: 'deposit' | 'withdraw', amount }.",
    files: {
      'package.json': pkg('compte'),
      'src/account.js': `export class Account {
  constructor(balance = 0) {
    this.balance = balance
  }

  deposit(amount) {
    this.balance += amount
  }

  withdraw(amount) {
    this.balance -= amount
  }
}
`,
      'test/account.test.js': head("import { Account } from '../src/account.js'") + `test('dépôt et retrait', () => {
  const account = new Account(10)
  account.deposit(5)
  account.withdraw(3)
  assert.equal(account.balance, 12)
})
`
    },
    hidden: {
      'test/account.test.js': head("import { Account } from '../src/account.js'") + `test('dépôt et retrait', () => {
  const account = new Account(10)
  account.deposit(5)
  assert.equal(account.withdraw(3), true)
  assert.equal(account.balance, 12)
})

test('garde-fous', () => {
  const account = new Account(10)
  assert.equal(account.withdraw(11), false)
  assert.equal(account.balance, 10)
  assert.equal(account.withdraw(10), true)
  assert.equal(account.balance, 0)
  assert.throws(() => account.deposit(-5))
  assert.throws(() => account.deposit(0))
  assert.equal(account.balance, 0)
})

test('historique', () => {
  const account = new Account()
  account.deposit(20)
  account.withdraw(50)
  account.withdraw(5)
  assert.deepEqual(account.history(), [{ type: 'deposit', amount: 20 }, { type: 'withdraw', amount: 5 }])
})
`
    },
    solution: {
      'src/account.js': `export class Account {
  #history = []

  constructor(balance = 0) {
    this.balance = balance
  }

  deposit(amount) {
    if (!(amount > 0)) throw new Error('Montant invalide')
    this.balance += amount
    this.#history.push({ type: 'deposit', amount })
  }

  withdraw(amount) {
    if (amount > this.balance) return false
    this.balance -= amount
    this.#history.push({ type: 'withdraw', amount })
    return true
  }

  history() {
    return [...this.#history]
  }
}
`
    }
  },

  fusion: {
    prompt: "deepMerge({ a: { x: 1 } }, { a: { y: 2 } }) renvoie { a: { y: 2 } } : l'objet imbriqué est remplacé au lieu d'être fusionné (on attend { a: { x: 1, y: 2 } }). Corrige pour fusionner en profondeur les objets ; les tableaux, eux, sont remplacés. Aucun des deux objets donnés ne doit être modifié.",
    files: {
      'package.json': pkg('fusion'),
      'src/merge.js': `export function deepMerge(target, source) {
  return Object.assign(target, source)
}
`,
      'test/merge.test.js': head("import { deepMerge } from '../src/merge.js'") + `test('fusion simple', () => {
  assert.deepEqual(deepMerge({ a: 1 }, { b: 2 }), { a: 1, b: 2 })
})
`
    },
    hidden: {
      'test/merge.test.js': head("import { deepMerge } from '../src/merge.js'") + `test('deepMerge', () => {
  assert.deepEqual(deepMerge({ a: 1 }, { b: 2 }), { a: 1, b: 2 })
  assert.deepEqual(deepMerge({ a: { x: 1 } }, { a: { y: 2 } }), { a: { x: 1, y: 2 } })
  assert.deepEqual(deepMerge({ a: { b: { c: 1, d: 2 } } }, { a: { b: { c: 3 } } }), { a: { b: { c: 3, d: 2 } } })
  assert.deepEqual(deepMerge({ list: [1, 2] }, { list: [3] }), { list: [3] })
  assert.deepEqual(deepMerge({ a: { x: 1 } }, { a: 5 }), { a: 5 })
  assert.deepEqual(deepMerge({ a: null }, { a: { x: 1 } }), { a: { x: 1 } })
})

test('rien n’est modifié', () => {
  const target = { a: { x: 1 } }
  const source = { a: { y: 2 } }
  const merged = deepMerge(target, source)
  assert.deepEqual(target, { a: { x: 1 } })
  assert.deepEqual(source, { a: { y: 2 } })
  merged.a.x = 99
  assert.equal(target.a.x, 1)
})
`
    },
    solution: {
      'src/merge.js': `const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

export function deepMerge(target, source) {
  const result = {}
  for (const key of Object.keys(target)) result[key] = isObject(target[key]) ? deepMerge(target[key], {}) : target[key]
  for (const key of Object.keys(source)) {
    const value = source[key]
    result[key] = isObject(value) ? deepMerge(isObject(result[key]) ? result[key] : {}, value) : value
  }
  return result
}
`
    }
  },

  pages: {
    prompt: "paginate(items, page, perPage) est faux de deux façons : la page 1 devrait être la première (aujourd'hui c'est la page 0), et totalPages oublie la dernière page incomplète (7 éléments par pages de 3 = 3 pages, pas 2). Corrige ; hasNext doit rester juste, et une page au-delà de la fin rend une liste vide.",
    files: {
      'package.json': pkg('pages'),
      'src/paginate.js': `export function paginate(items, page, perPage) {
  const totalPages = Math.floor(items.length / perPage)
  const start = page * perPage
  return {
    items: items.slice(start, start + perPage),
    page,
    totalPages,
    hasNext: page < totalPages
  }
}
`,
      'test/paginate.test.js': head("import { paginate } from '../src/paginate.js'") + `test('première page', () => {
  assert.deepEqual(paginate([1, 2, 3, 4, 5, 6], 1, 3).items, [1, 2, 3])
})
`
    },
    hidden: {
      'test/paginate.test.js': head("import { paginate } from '../src/paginate.js'") + `test('paginate', () => {
  const items = [1, 2, 3, 4, 5, 6, 7]
  assert.deepEqual(paginate(items, 1, 3), { items: [1, 2, 3], page: 1, totalPages: 3, hasNext: true })
  assert.deepEqual(paginate(items, 2, 3), { items: [4, 5, 6], page: 2, totalPages: 3, hasNext: true })
  assert.deepEqual(paginate(items, 3, 3), { items: [7], page: 3, totalPages: 3, hasNext: false })
  assert.deepEqual(paginate(items, 4, 3), { items: [], page: 4, totalPages: 3, hasNext: false })
  assert.deepEqual(paginate([1, 2, 3, 4, 5, 6], 2, 3), { items: [4, 5, 6], page: 2, totalPages: 2, hasNext: false })
  assert.deepEqual(paginate([], 1, 3), { items: [], page: 1, totalPages: 0, hasNext: false })
})
`
    },
    solution: {
      'src/paginate.js': `export function paginate(items, page, perPage) {
  const totalPages = Math.ceil(items.length / perPage)
  const start = (page - 1) * perPage
  return {
    items: items.slice(start, start + perPage),
    page,
    totalPages,
    hasNext: page < totalPages
  }
}
`
    }
  },

  remise: {
    prompt: "Ajoute les codes de réduction : dans src/discount.js, une fonction applyDiscount(total, code) — 'BIENVENUE10' retire 10 %, 'MOINS5' retire 5 (sans jamais descendre sous 0), un code inconnu ou absent ne change rien ; le résultat est arrondi au centime. Puis fais en sorte que checkout (src/checkout.js) accepte un code en deuxième paramètre et l'applique au total.",
    files: {
      'package.json': pkg('remise'),
      'src/discount.js': `export const CODES = ['BIENVENUE10', 'MOINS5']
`,
      'src/checkout.js': `export function checkout(items) {
  const total = items.reduce((sum, item) => sum + item.price * item.quantity, 0)
  return { total: Math.round(total * 100) / 100, count: items.length }
}
`,
      'test/checkout.test.js': head("import { checkout } from '../src/checkout.js'") + `test('total sans code', () => {
  assert.deepEqual(checkout([{ price: 10, quantity: 2 }, { price: 0.5, quantity: 1 }]), { total: 20.5, count: 2 })
})
`
    },
    hidden: {
      'test/checkout.test.js': head("import { checkout } from '../src/checkout.js'\nimport { applyDiscount } from '../src/discount.js'") + `test('applyDiscount', () => {
  assert.equal(applyDiscount(100, 'BIENVENUE10'), 90)
  assert.equal(applyDiscount(19.99, 'BIENVENUE10'), 17.99)
  assert.equal(applyDiscount(20, 'MOINS5'), 15)
  assert.equal(applyDiscount(3, 'MOINS5'), 0)
  assert.equal(applyDiscount(50, 'INCONNU'), 50)
  assert.equal(applyDiscount(50), 50)
})

test('checkout', () => {
  const items = [{ price: 10, quantity: 2 }, { price: 0.5, quantity: 1 }]
  assert.deepEqual(checkout(items), { total: 20.5, count: 2 })
  assert.deepEqual(checkout(items, 'MOINS5'), { total: 15.5, count: 2 })
  assert.deepEqual(checkout(items, 'BIENVENUE10'), { total: 18.45, count: 2 })
  assert.deepEqual(checkout(items, 'RIEN'), { total: 20.5, count: 2 })
})
`
    },
    solution: {
      'src/discount.js': `export const CODES = ['BIENVENUE10', 'MOINS5']

export function applyDiscount(total, code) {
  let result = total
  if (code === 'BIENVENUE10') result = total * 0.9
  else if (code === 'MOINS5') result = Math.max(0, total - 5)
  return Math.round(result * 100) / 100
}
`,
      'src/checkout.js': `import { applyDiscount } from './discount.js'

export function checkout(items, code) {
  const total = items.reduce((sum, item) => sum + item.price * item.quantity, 0)
  return { total: applyDiscount(Math.round(total * 100) / 100, code), count: items.length }
}
`
    }
  }
}
