// Whiteboard: notes, boxes, text and arrows on a pan-and-zoom surface. Every
// shape is one document in the `shapes` collection, so several people can
// move things at once and an agent draws with `canvi doc`.
(async () => {
  const $ = id => document.getElementById(id)
  const [db, user] = await Promise.all(['db', 'user'].map(n => claude.use(n)))
  if (!db) return void document.body.append('Open this whiteboard in Canvi.')
  const view = $('view'), world = $('world'), col = db.collection('shapes')
  const can = ['interact', 'edit', 'owner'].includes((await user.me()).role)
  const shapes = new Map(), els = new Map() // id -> data, id -> element
  let zoom = 1, px = 40, py = 40, sel = null, from = null, busy = null
  const hint = t => ($('hint').textContent = t || (can ? 'Drag to move, double-click to write, drag the corner to resize.' : 'View only'))

  function draw() {
    world.style.transform = `translate(${px}px,${py}px) scale(${zoom})`
    for (const [id, el] of els) if (!shapes.has(id)) { el.remove(); els.delete(id) }
    for (const [id, s] of shapes) {
      if (s.kind === 'arrow' || id === busy) continue
      let el = els.get(id)
      if (!el) { el = document.createElement('div'); wire(id, el); world.append(el); els.set(id, el) }
      el.className = `shape ${s.kind} ${s.fill || (s.kind === 'box' ? 'white' : 'yellow')}${id === sel ? ' sel' : ''}${id === from ? ' from' : ''}`
      Object.assign(el.style, { left: s.x + 'px', top: s.y + 'px', width: (s.w || 180) + 'px', height: s.h ? s.h + 'px' : '' })
      if (el.textContent !== (s.text || '')) el.textContent = s.text || ''
    }
    arrows()
  }
  // An arrow runs between two shapes, from edge to edge.
  function arrows() {
    const box = id => { const e = els.get(id); return e && { x: e.offsetLeft, y: e.offsetTop, w: e.offsetWidth, h: e.offsetHeight } }
    const mid = b => [b.x + b.w / 2, b.y + b.h / 2]
    const edge = (b, [tx, ty]) => {
      const [cx, cy] = mid(b), dx = tx - cx, dy = ty - cy, k = Math.min(b.w / 2 / Math.abs(dx || 1e-9), b.h / 2 / Math.abs(dy || 1e-9))
      return [cx + dx * k, cy + dy * k]
    }
    $('lines').replaceChildren(...[...shapes].flatMap(([id, s]) => {
      const a = s.kind === 'arrow' && box(s.from), b = a && box(s.to)
      if (!b) return []
      const [x1, y1] = edge(a, mid(b)), [x2, y2] = edge(b, mid(a)), line = document.createElementNS('http://www.w3.org/2000/svg', 'line')
      for (const [k, v] of Object.entries({ x1, y1, x2, y2, 'marker-end': 'url(#head)', class: id === sel ? 'sel' : '' })) line.setAttribute(k, v)
      line.onpointerdown = e => { e.stopPropagation(); select(id) }
      return [line]
    }))
  }
  const select = id => { sel = id; hint(); draw() }

  function wire(id, el) {
    el.onpointerdown = e => {
      if (el.isContentEditable) return
      e.stopPropagation()
      const s = shapes.get(id), x0 = e.clientX, y0 = e.clientY, ox = s.x, oy = s.y, w0 = el.offsetWidth, h0 = el.offsetHeight
      const corner = id === sel && e.offsetX > w0 - 16 && e.offsetY > h0 - 16
      let moved = false
      const move = m => {
        const dx = (m.clientX - x0) / zoom, dy = (m.clientY - y0) / zoom
        if (!can || (!moved && Math.hypot(dx, dy) * zoom < 4)) return
        moved = true
        busy = id
        if (corner) Object.assign(el.style, { width: (s.w = Math.max(60, Math.round(w0 + dx))) + 'px', height: (s.h = Math.max(30, Math.round(h0 + dy))) + 'px' })
        else Object.assign(el.style, { left: (s.x = Math.round(ox + dx)) + 'px', top: (s.y = Math.round(oy + dy)) + 'px' })
        arrows()
      }
      const up = () => {
        removeEventListener('pointermove', move)
        removeEventListener('pointerup', up)
        busy = null
        if (moved) col.doc(id).update(corner ? { w: s.w, h: s.h } : { x: s.x, y: s.y })
        else if (from && from !== id) { col.add({ kind: 'arrow', from, to: id }); from = null; select(id) }
        else select(id)
      }
      addEventListener('pointermove', move)
      addEventListener('pointerup', up)
    }
    el.ondblclick = () => {
      if (!can) return
      busy = id
      el.contentEditable = 'plaintext-only'
      el.focus()
      el.onblur = () => { el.removeAttribute('contenteditable'); busy = null; col.doc(id).update({ text: el.innerText.trim() }) }
    }
  }

  // ---- toolbar and keys
  const remove = () => {
    if (!can || !sel) return
    for (const [id, s] of shapes) if (id === sel || s.from === sel || s.to === sel) col.doc(id).delete()
    select(null)
  }
  for (const b of document.querySelectorAll('[data-add]')) b.onclick = () => col.add({
    kind: b.dataset.add, text: b.dataset.add === 'text' ? 'Text' : '', fill: b.dataset.add === 'note' ? $('fill').value : 'white',
    x: Math.round((view.clientWidth / 2 - px) / zoom - 90 + shapes.size % 5 * 24), y: Math.round((view.clientHeight / 2 - py) / zoom - 50 + shapes.size % 5 * 24), w: 180,
  })
  $('arrow').onclick = () => { from = shapes.get(sel)?.kind !== 'arrow' && sel; hint(from ? 'Now click the shape the arrow points to.' : 'Select a shape first, then press Arrow.'); draw() }
  $('fill').onchange = e => sel && shapes.get(sel)?.kind !== 'arrow' && col.doc(sel).update({ fill: e.target.value })
  $('del').onclick = remove
  $('fit').onclick = fit
  for (const id of ['arrow', 'fill', 'del']) $(id).hidden = !can
  for (const b of document.querySelectorAll('[data-add]')) b.hidden = !can
  addEventListener('keydown', e => {
    if (e.target.isContentEditable) return void (e.key === 'Escape' && e.target.blur())
    if (e.key === 'Delete' || e.key === 'Backspace') remove()
    if (e.key === 'Escape') { from = null; select(null) }
  })

  // ---- view: pan and zoom
  function fit() {
    const bs = [...els.values()].map(e => [e.offsetLeft, e.offsetTop, e.offsetLeft + e.offsetWidth, e.offsetTop + e.offsetHeight])
    if (!bs.length) return
    const x0 = Math.min(...bs.map(b => b[0])), y0 = Math.min(...bs.map(b => b[1])), x1 = Math.max(...bs.map(b => b[2])), y1 = Math.max(...bs.map(b => b[3]))
    zoom = Math.min(1, (view.clientWidth - 80) / (x1 - x0), (view.clientHeight - 80) / (y1 - y0))
    px = (view.clientWidth - (x1 - x0) * zoom) / 2 - x0 * zoom
    py = (view.clientHeight - (y1 - y0) * zoom) / 2 - y0 * zoom
    draw()
  }
  const zoomBy = (k, cx, cy) => {
    const z = Math.min(4, Math.max(0.1, zoom * k))
    px = cx - (cx - px) * (z / zoom)
    py = cy - (cy - py) * (z / zoom)
    zoom = z
    draw()
  }
  view.addEventListener('wheel', e => {
    e.preventDefault()
    if (e.ctrlKey || e.metaKey) zoomBy(Math.exp(-e.deltaY * 0.002), e.offsetX, e.offsetY)
    else { px -= e.deltaX; py -= e.deltaY; draw() }
  }, { passive: false })
  // Two fingers anywhere on the canvas move and scale it, as on a map. While
  // they are down, nothing under them is dragged.
  const fingers = new Map()
  let grip, pinched
  view.addEventListener('pointerdown', e => e.pointerType === 'touch' && (fingers.set(e.pointerId, e), fingers.size === 2 && (pinched = true), (grip = null)), true)
  addEventListener('pointermove', e => {
    if (!fingers.has(e.pointerId)) return
    fingers.set(e.pointerId, e)
    if (pinched) e.stopPropagation()
    if (fingers.size !== 2) return
    const [a, b] = [...fingers.values()], r = view.getBoundingClientRect()
    const now = { d: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) || 1, x: (a.clientX + b.clientX) / 2 - r.left, y: (a.clientY + b.clientY) / 2 - r.top }
    if (grip) { px += now.x - grip.x; py += now.y - grip.y; zoomBy(now.d / grip.d, now.x, now.y) }
    grip = now
  }, true)
  for (const t of ['pointerup', 'pointercancel']) addEventListener(t, e => { fingers.delete(e.pointerId); grip = null; pinched &&= fingers.size > 0 }, true)
  canvi.pictures = () => [view] // Save takes the board as it stands
  view.onpointerdown = e => {
    const x0 = e.clientX - px, y0 = e.clientY - py
    const move = m => { px = m.clientX - x0; py = m.clientY - y0; draw() }
    const up = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', up) }
    addEventListener('pointermove', move)
    addEventListener('pointerup', up)
    from = null
    select(null)
  }

  hint()
  let first = true
  col.onSnapshot(s => {
    shapes.clear()
    for (const d of s.docs) shapes.set(d.id, d.data())
    draw()
    if (first && shapes.size) { first = false; fit() }
  })
})()
