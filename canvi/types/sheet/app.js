// Sheet: a grid people fill in together. Each row is a document
// (rows/<id>: {pos, a, b, c…}) and the column names are one more
// (meta/sheet: {cols}), so two people editing different cells never collide
// and an agent fills it with `canvi doc`. Cells starting with "=" are formulas.
(async () => {
  const $ = (tag, props = {}, ...kids) => {
    const el = Object.assign(document.createElement(tag), props)
    el.append(...kids.flat().filter(k => k != null && k !== false))
    return el
  }
  const [db, user] = await Promise.all(['db', 'user'].map(n => claude.use(n)))
  if (!db) return void document.body.append('Open this sheet in Canvi.')
  const table = document.getElementById('sheet'), meta = db.doc('meta/sheet')
  const can = ['interact', 'edit', 'owner'].includes((await user.me()).role)
  const key = c => String.fromCharCode(97 + c) // column 0 is stored under "a"
  let cols = [], rows = [], cells = [], sort = null, stale = false

  // ---- values: text and numbers as typed; "=…" computes over A1 references,
  // ranges (A1:B9) and SUM, AVG, MIN, MAX, COUNT, with + - * / and brackets.
  const raw = (c, r) => rows[r]?.[key(c)] ?? ''
  function value(c, r, depth = 0) {
    const v = raw(c, r)
    if (typeof v !== 'string' || v[0] !== '=') return v
    if (depth > 40) return '#LOOP'
    try { return calc(v.slice(1).toUpperCase().replace(/\s+/g, ''), depth + 1) } catch (e) { return typeof e === 'string' ? e : '#ERR' }
  }
  const FN = { SUM: v => v.reduce((a, b) => a + b, 0), AVG: v => FN.SUM(v) / v.length, MIN: v => Math.min(...v), MAX: v => Math.max(...v), COUNT: v => v.length }
  function calc(src, depth) {
    const tok = src.match(/[A-Z]\d+:[A-Z]\d+|[A-Z]\d+|[A-Z]+|\d*\.?\d+|[-+*\/(),]/g) || []
    if (tok.join('') !== src) throw 0
    let i = 0
    const at = t => value(t.charCodeAt(0) - 65, +t.slice(1) - 1, depth)
    const range = t => {
      const [a, b] = t.split(':'), out = []
      for (let c = a.charCodeAt(0); c <= b.charCodeAt(0); c++) for (let r = +a.slice(1); r <= +b.slice(1); r++) out.push(at(String.fromCharCode(c) + r))
      return out
    }
    const atom = () => {
      const t = tok[i++]
      if (t === '(') { const v = expr(); i++; return v }
      if (t === '-') return -atom()
      if (FN[t]) {
        const vals = []
        for (i++; tok[i] !== ')' && i < tok.length; ) tok[i] === ',' ? i++ : tok[i].includes(':') ? vals.push(...range(tok[i++])) : vals.push(expr())
        i++
        return FN[t](vals.filter(v => v !== '' && !isNaN(+v)).map(Number))
      }
      const v = /^[A-Z]\d+$/.test(t) ? at(t) : t
      if (v !== '' && isNaN(+v)) throw String(v)[0] === '#' ? v : 0 // an error in a cell it reads is its error too
      return +v
    }
    const term = () => { let v = atom(); while (tok[i] === '*' || tok[i] === '/') v = tok[i++] === '*' ? v * atom() : v / atom(); return v }
    const expr = () => { let v = term(); while (tok[i] === '+' || tok[i] === '-') v = tok[i++] === '+' ? v + term() : v - term(); return v }
    const out = expr()
    if (i < tok.length || !isFinite(out)) throw 0
    return Math.round(out * 1e9) / 1e9
  }

  // ---- the table. draw builds it; paint only refreshes what cells show, so
  // it is safe while someone is typing in one.
  function paint() {
    for (const [td, c, r] of cells) if (td !== document.activeElement) {
      const v = value(c, r)
      td.textContent = v
      td.className = typeof v === 'number' ? 'num' : String(v)[0] === '#' ? 'err' : ''
    }
  }
  function draw() {
    if (table.contains(document.activeElement) && document.activeElement.tagName === 'TD') return void ((stale = true), paint())
    stale = false
    cells = []
    const order = rows.map((_, r) => r)
    const cmp = (a, b) => (typeof a === 'number' && typeof b === 'number' ? a - b : String(a).localeCompare(String(b)))
    if (sort) order.sort((x, y) => cmp(value(sort.c, x), value(sort.c, y)) * sort.dir)
    table.replaceChildren(
      $('thead', {}, $('tr', {}, $('th'), cols.map((name, c) => $('th', { title: `Column ${key(c).toUpperCase()}. Click to sort.`,
        onclick: () => { sort = sort?.c !== c ? { c, dir: 1 } : sort.dir > 0 ? { c, dir: -1 } : null; draw() } },
        name + (sort?.c === c ? (sort.dir > 0 ? ' ↑' : ' ↓') : ''),
        can && $('button', { textContent: '✎', title: 'Rename', onclick: e => { e.stopPropagation(); const n = prompt('Column name', name); if (n) meta.set({ cols: cols.with(c, n) }) } }))),
        can && cols.length < 26 && $('th', { textContent: '+', title: 'Add a column', onclick: () => meta.set({ cols: [...cols, 'Column ' + key(cols.length).toUpperCase()] }) }))),
      $('tbody', {}, order.map(r => $('tr', {},
        $('th', {}, String(r + 1), can && $('button', { textContent: '×', title: 'Delete this row', onclick: () => confirm(`Delete row ${r + 1}?`) && db.doc('rows/' + rows[r].id).delete() })),
        cols.map((_, c) => cell(c, r))))))
    paint()
  }
  function cell(c, r) {
    const td = $('td')
    cells.push([td, c, r])
    if (!can) return td
    td.contentEditable = 'plaintext-only'
    td.onfocus = () => { td.textContent = raw(c, r); td.className = ''; getSelection().selectAllChildren(td) }
    td.onblur = () => {
      const t = td.textContent.trim(), next = t !== '' && !isNaN(+t) ? +t : t
      if (next !== raw(c, r)) { rows[r][key(c)] = next; db.doc('rows/' + rows[r].id).update({ [key(c)]: next }) }
      setTimeout(() => (stale ? draw() : paint())) // after the focus has landed wherever it is going
    }
    td.onkeydown = e => {
      if (e.key === 'Escape') { td.textContent = raw(c, r); td.blur() }
      if (e.key === 'Enter') { e.preventDefault(); (td.parentNode.nextElementSibling?.children[c + 1] || document.body).focus?.(); td.blur() }
    }
    return td
  }

  document.getElementById('row').hidden = !can
  document.getElementById('row').onclick = () => db.collection('rows').add({ pos: (rows.at(-1)?.pos || 0) + 1 })
  document.getElementById('csv').onclick = () => {
    // Text that a spreadsheet program would run as a formula is exported as text.
    const q = v => ((v = typeof v === 'string' && /^[=+\-@\t\r]/.test(v) && isNaN(v) ? "'" + v : String(v)), /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v)
    const text = [cols, ...rows.map((_, r) => cols.map((_, c) => value(c, r)))].map(l => l.map(q).join(',')).join('\n')
    $('a', { href: URL.createObjectURL(new Blob([text], { type: 'text/csv' })), download: 'sheet.csv' }).click()
  }
  document.getElementById('hint').textContent = can ? 'Type in a cell. Start with = for a formula, such as =SUM(B1:B9) or =B2*C2.' : 'View only'
  meta.onSnapshot(s => { cols = s.data()?.cols || ['A', 'B', 'C']; draw() })
  db.collection('rows').orderBy('pos').onSnapshot(s => { rows = s.docs.map(d => ({ id: d.id, ...d.data() })); draw() })
})()
