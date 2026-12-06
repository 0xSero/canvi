// The public viewer: one published artifact, shown to someone Canvi does not
// know. It frames the page and answers what the page asks, as the shell does,
// but every answer is a read: the server behind it has nothing that writes.
(async () => {
  const id = location.pathname.split('/')[2], base = '/p/' + id
  const el = name => document.getElementById(name), frame = el('frame')
  const get = async path => {
    const r = await fetch(base + path)
    if (!r.ok) throw { status: r.status, message: r.status === 404 ? 'not found' : 'unavailable' }
    return r
  }
  let info
  try {
    info = await (await get('/info')).json()
  } catch {
    return void document.body.replaceChildren(Object.assign(document.createElement('p'), { id: 'empty', textContent: 'Nothing here.' }))
  }
  document.title = info.title
  frame.title = el('title').textContent = info.title
  el('kind').textContent = info.type || 'page'
  if (!info.type) Object.assign(el('dl'), { hidden: false, href: base + '/dl', download: (info.title.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '') || 'canvi') + '.html' })

  // A page names paths; they go into addresses, so every segment is a plain name.
  const at = p => {
    if (typeof p !== 'string' || !p.split('/').every(s => /^[A-Za-z0-9_~:@+-][A-Za-z0-9_.~:@+ -]*$/.test(s))) throw { status: 400, message: 'bad path' }
    return p
  }
  const refuse = async () => { throw { status: 403, message: 'this view is read-only' } }
  const bridge = {
    sys: { caps: () => info.caps },
    db: {
      get: p => get('/d/' + at(p)).then(r => r.json()).catch(e => (e.status === 404 ? { id: p.split('/').pop(), v: 0 } : Promise.reject(e))),
      list: p => get('/d/' + at(p) + '/').then(r => r.json()),
      set: refuse, update: refuse, delete: refuse,
    },
    artifact: {
      read: p => get('/c/' + at(p)).then(r => r.text()),
      info: () => ({ id, title: info.title, version: info.version, role: 'view', type: info.type || 'page', files: info.files }),
      write: refuse, live: () => {},
    },
    user: { me: () => ({ id: '', name: 'guest', email: '', role: 'view', isOwner: false, canEdit: false }) },
  }
  const codes = { 403: 'not_writer', 404: 'not_found', 400: 'invalid_content' }
  addEventListener('message', async e => {
    const m = e.data
    if (e.source !== frame.contentWindow || !m) return
    // A page cannot open links itself. The viewer sees where one leads, then decides.
    if (m.canvi === 'open' && /^(https?|mailto):/.test(m.url)) {
      const url = String(m.url).slice(0, 2000)
      Object.assign(el('link'), { href: url, textContent: url })
      return void (el('note').hidden = false)
    }
    if (m.canvi !== 'call') return
    const reply = r => frame.contentWindow?.postMessage({ canvi: 'reply', id: m.id, ...r }, '*')
    const fn = bridge[m.cap]?.[m.method]
    if (!fn || (m.cap !== 'sys' && !info.caps.includes(m.cap))) return reply({ error: { code: 'not_declared', message: `this page did not declare ${m.cap}` } })
    if (m.cap === 'db' && !/^[A-Za-z0-9]/.test(String(m.args?.[0]))) return reply({ error: { code: 'read_only_path', message: 'pages cannot touch system collections' } })
    try {
      reply({ result: await fn(...[].concat(m.args)) })
    } catch (err) {
      reply({ error: { code: codes[err.status] || 'unavailable', message: err.message || String(err) } })
    }
  })
  el('dismiss').onclick = el('link').onclick = () => setTimeout(() => (el('note').hidden = true))
  frame.src = base + '/c/index.html'
})()
