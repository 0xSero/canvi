// Easel shell: the gallery and the viewer. It uses only the public API, and
// it is the gatekeeper between an artifact's page and that API.

const $ = (tag, props = {}, ...kids) => {
  const el = document.createElement(tag)
  for (const [k, v] of Object.entries(props)) {
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v)
    else if (v != null && v !== false) k in el ? (el[k] = v) : el.setAttribute(k, v)
  }
  el.append(...kids.flat().filter(k => k != null && k !== false))
  return el
}

async function api(method, path, body) {
  const res = await fetch('/api' + path, {
    method, headers: { 'X-Easel': '1', ...(body && { 'Content-Type': 'application/json' }) },
    body: body && JSON.stringify(body),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw Object.assign(new Error(data.error || res.statusText), data, { status: res.status })
  return data
}

const fill = (el, ...kids) => el.replaceChildren(...kids.flat(2).filter(k => k != null && k !== false))
const app = document.getElementById('app')
const ago = t => {
  const s = (Date.now() - new Date(t)) / 1000
  return s < 90 ? 'just now' : s < 5400 ? Math.round(s / 60) + ' min ago' : s < 129600 ? Math.round(s / 3600) + ' h ago' : Math.round(s / 86400) + ' d ago'
}
const logo = () => $('a', { className: 'logo', href: '/', onclick: nav }, $('i'), 'Easel')
const kind = a => a.type || 'page'
let me, stop = () => {}

function nav(e) {
  e.preventDefault()
  go(e.currentTarget.getAttribute('href'))
}
function go(path) {
  history.pushState(null, '', path)
  route()
}
async function route() {
  stop()
  stop = () => {}
  me ??= await api('GET', '/me')
  const m = location.pathname.match(/^\/a\/([^/]+)/)
  try {
    await (m ? viewer(m[1]) : gallery())
  } catch (e) {
    fill(app, $('header', { className: 'top' }, logo()), $('p', { className: 'empty', textContent: e.status === 404 ? 'Nothing here, or it is not shared with you.' : e.message }))
  }
}
addEventListener('popstate', route)
route()

// ---- gallery

async function gallery() {
  document.title = 'Easel'
  const all = await api('GET', '/a')
  const types = all.filter(a => a.type === 'type'), list = all.filter(a => a.type !== 'type')
  let filter = ''
  const create = async t => {
    const title = prompt(`Name the new ${t.title.toLowerCase()}`)
    if (title) go('/a/' + (await api('POST', '/a', { title, type: t.id })).artifact.id)
  }
  const draw = () => fill(app, 
    $('header', { className: 'top' }, logo(), $('span', { className: 'grow' }), $('span', { className: 'dim', textContent: me.login }),
      $('select', { className: 'btn primary', title: 'Create', onchange: e => { const t = types.find(t => t.id === e.target.value); e.target.value = ''; if (t) create(t) } },
        $('option', { value: '', textContent: 'New…' }), types.map(t => $('option', { value: t.id, textContent: t.title })))),
    $('nav', { className: 'chips' }, ['', 'page', ...types.map(t => t.id)].map(f =>
      $('button', { className: 'chip' + (f === filter ? ' on' : ''), textContent: f || 'All', onclick: () => ((filter = f), draw()) }))),
    $('main', { className: 'grid' }, list.filter(a => !filter || kind(a) === filter).map(a =>
      $('a', { className: 'card', href: '/a/' + a.id, onclick: nav },
        $('b', { textContent: a.title }),
        $('span', { className: 'dim', textContent: `${kind(a)} · v${a.head} · ${ago(a.updated)}` }),
        $('span', { className: 'dim', textContent: a.owner === me.login ? (a.access === 'tailnet' ? 'shared with the tailnet' : 'private') : 'from ' + a.owner })))),
    !list.length && $('p', { className: 'empty', textContent: 'No artifacts yet. An agent publishes one with: easel publish page.html' }))
  draw()
}

// ---- viewer

async function viewer(id) {
  let a = await api('GET', '/a/' + id)
  let view, versions = [], threads = [], seen = 0, live = false, railOpen = false, anchor = '', here = [], link = ''
  const own = new Set() // versions this page wrote without asking for a reload
  const canEdit = () => a.role === 'edit' || a.role === 'owner'
  const frame = $('iframe', { className: 'frame', sandbox: 'allow-scripts allow-forms allow-modals allow-downloads', allow: 'fullscreen', title: a.title })
  const bar = $('header', { className: 'top' }), rail = $('aside', { className: 'rail' })
  fill(app, bar, $('div', { className: 'stage' }, frame, rail))

  const load = async v => {
    view = await api('GET', `/a/${id}/view` + (v ? '?v=' + v : ''))
    seen = view.v
    live = false
    frame.src = view.src
    versions = await api('GET', `/a/${id}/v`)
    drawBar()
  }
  const loadThreads = async () => {
    threads = (await api('GET', `/a/${id}/d/_comments/`)).sort((x, y) => x.data.resolved - y.data.resolved || (x.time < y.time ? 1 : -1))
    drawBar()
    drawRail()
  }
  const post = msg => frame.contentWindow?.postMessage(msg, '*')

  // The bridge. A page may only use what its version declared, only on this
  // artifact, and the server still checks the viewer's role on every call.
  // A page names paths; they go into API URLs, so every segment must be a
  // plain name ("..", "?", "#" and "%" would address something else).
  const at = (kind, p) => {
    if (typeof p !== 'string' || !p.split('/').every(s => /^[A-Za-z0-9_~:@+-][A-Za-z0-9_.~:@+ -]*$/.test(s))) throw { status: 400, message: 'bad path' }
    return `/a/${id}/${kind}/${p}`
  }
  const bridge = {
    sys: { caps: () => view.caps || [] },
    db: {
      get: p => api('GET', at('d', p)).catch(e => (e.status === 404 ? { id: p.split('/').pop(), v: 0 } : Promise.reject(e))),
      list: p => api('GET', at('d', p) + '/'),
      set: (p, data) => api('PUT', at('d', p), data),
      update: (p, data) => api('PATCH', at('d', p), data),
      delete: p => api('DELETE', at('d', p)),
    },
    artifact: {
      write: async (files, opt = {}) => {
        const r = await api('POST', `/a/${id}/v?base=${opt.base ?? seen}`, { files })
        seen = r.version.n
        if (!opt.reload) own.add(seen)
        return { version: seen, files: r.version.files }
      },
      read: async p => {
        const r = await fetch('/api' + at('f', p))
        if (!r.ok) throw { status: r.status, message: 'no such file' }
        return r.text()
      },
      info: async () => ((a = await api('GET', '/a/' + id)), { id, title: a.title, version: a.head, role: a.role, type: a.type || 'page', files: a.files || {} }),
      live: () => void (live = true),
    },
    user: { me: () => ({ id: me.login, name: me.login.split('@')[0], email: me.login, role: a.role, isOwner: a.role === 'owner', canEdit: canEdit() }) },
  }
  const codes = { 409: 'conflict', 403: 'not_writer', 404: 'not_found', 400: 'invalid_content' }
  const onMessage = async e => {
    const m = e.data
    if (e.source !== frame.contentWindow || !m) return
    if (m.easel === 'open' && /^(https?|mailto):/.test(m.url)) return (link = String(m.url).slice(0, 2000)), drawBar()
    if (m.easel === 'picked') {
      anchor = m.text
      railOpen = true
      drawRail()
    }
    if (m.easel !== 'call') return
    const reply = r => post({ easel: 'reply', id: m.id, ...r })
    const fn = bridge[m.cap]?.[m.method]
    if (!fn || (m.cap !== 'sys' && !bridge.sys.caps().includes(m.cap))) return reply({ error: { code: 'not_declared', message: `this page did not declare ${m.cap}` } })
    if (m.cap === 'db' && !/^[A-Za-z0-9]/.test(String(m.args?.[0]))) return reply({ error: { code: 'read_only_path', message: 'pages cannot touch system collections' } })
    try {
      reply({ result: await fn(...[].concat(m.args)) })
    } catch (err) {
      reply({ error: { code: codes[err.status] || 'unavailable', message: err.message || String(err), head: err.head } })
    }
  }
  addEventListener('message', onMessage)

  const events = new EventSource(`/api/events?a=${id}&here`)
  events.onmessage = async e => {
    const ev = JSON.parse(e.data)
    if (ev.type === 'delete') return go('/')
    if (ev.type === 'here') return (here = ev.data.filter(l => l !== me.login)), drawBar()
    if (ev.type === 'doc' && ev.data.path.startsWith('_comments/')) return loadThreads()
    if (ev.type === 'doc') return post({ easel: 'event', event: ev })
    a = await api('GET', '/a/' + id)
    if (ev.type !== 'version') return drawBar()
    versions = await api('GET', `/a/${id}/v`)
    drawBar()
    if (view.v !== view.head) return // looking at an old version: leave it alone
    view.head = view.v = a.head
    if (live) post({ easel: 'event', event: ev })
    else if (!own.has(a.head)) load()
  }
  stop = () => {
    events.close()
    removeEventListener('message', onMessage)
  }

  function drawBar() {
    const old = view.v !== a.head
    document.title = a.title + ' · Easel'
    const last = versions[0]?.actor?.host
    fill(bar, logo(),
      $('button', { className: 'title', textContent: a.title, title: canEdit() ? 'Rename' : '', disabled: !canEdit(), onclick: async () => {
        const title = prompt('Title', a.title)
        if (title) await api('PATCH', '/a/' + id, { title })
      } }),
      $('select', { className: 'btn', title: 'Versions', onchange: e => load(+e.target.value === a.head ? 0 : +e.target.value) },
        versions.map(v => $('option', { value: v.n, selected: v.n === view.v, textContent: `v${v.n} · ${ago(v.time)} · ${v.actor?.host || v.by}${v.msg ? ' · ' + v.msg : ''}` }))),
      old && canEdit() && $('button', { className: 'btn', textContent: 'Restore this version', onclick: async () => {
        await api('POST', `/a/${id}/v?base=${a.head}&from=${view.v}&msg=${encodeURIComponent('Restored v' + view.v)}`)
        load()
      } }),
      $('span', { className: 'grow' }),
      here.map(l => $('span', { className: 'who', title: l + ' is here', textContent: l[0].toUpperCase() })),
      last && $('span', { className: 'dim', textContent: 'last published from ' + last }),
      $('button', { className: 'btn' + (railOpen ? ' on' : ''), textContent: `Comments ${threads.filter(t => !t.data.resolved).length || ''}`, onclick: () => ((railOpen = !railOpen), drawBar(), drawRail()) }),
      a.role === 'owner' && $('button', { className: 'btn primary', textContent: 'Share', onclick: share }),
      // A page cannot open links itself. The viewer sees where one leads, then decides.
      link && $('div', { className: 'linkbar' }, $('span', { className: 'dim', textContent: 'This page links to' }),
        $('a', { href: link, target: '_blank', rel: 'noopener noreferrer', textContent: link, onclick: () => setTimeout(() => ((link = ''), drawBar())) }),
        $('button', { className: 'btn', textContent: 'Dismiss', onclick: () => ((link = ''), drawBar()) })))
  }

  // ---- comments: documents in the _comments collection
  const save = (t, data) => api('PUT', `/a/${id}/d/_comments/${t.id}`, data).catch(e => alert(e.message))
  const say = text => ({ by: me.login, text, time: new Date().toISOString() })
  function drawRail() {
    rail.hidden = !railOpen
    if (!railOpen) return
    const box = $('textarea', { placeholder: 'Add a comment…', rows: 2 })
    fill(rail, 
      $('div', { className: 'thread' },
        anchor && $('blockquote', { textContent: anchor }),
        box,
        $('div', { className: 'row' },
          $('button', { className: 'btn', textContent: anchor ? 'Pick again' : 'Point at something', onclick: () => post({ easel: 'pick' }) }),
          $('span', { className: 'grow' }),
          $('button', { className: 'btn primary', textContent: 'Comment', onclick: async () => {
            if (!box.value.trim()) return
            const tid = Math.random().toString(36).slice(2, 12)
            await save({ id: tid }, { anchor: anchor ? { text: anchor } : undefined, msgs: [say(box.value.trim())], resolved: false })
            anchor = ''
          } }))),
      threads.map(t => {
        const d = t.data, reply = $('input', { placeholder: 'Reply…' })
        const state = { requested: 'Waiting for the agent’s machine', delivered: 'Sent to the agent' }[d.agent]
        return $('div', { className: 'thread' + (d.resolved ? ' done' : '') },
          d.anchor?.text && $('blockquote', { textContent: d.anchor.text, title: 'Show in page', onclick: () => post({ easel: 'show', text: d.anchor.text }) }),
          d.msgs.map(m => $('p', {}, $('b', { textContent: (m.agent ? 'Agent via ' : '') + m.by.split('@')[0] + ' ' }), m.text)),
          state && $('span', { className: 'dim', textContent: state }),
          !d.resolved && $('div', { className: 'row' }, reply,
            $('button', { className: 'btn', textContent: 'Reply', onclick: () => reply.value.trim() && save(t, { ...d, msgs: [...d.msgs, say(reply.value.trim())] }) })),
          $('div', { className: 'row' },
            $('button', { className: 'btn', textContent: d.resolved ? 'Reopen' : 'Resolve', onclick: () => save(t, { ...d, resolved: !d.resolved }) }),
            $('span', { className: 'grow' }),
            !d.resolved && canEdit() && $('button', { className: 'btn primary', textContent: 'Send to agent', disabled: !a.subs?.length, title: a.subs?.length ? '' : 'No agent session has published this artifact', onclick: () => save(t, { ...d, agent: 'requested' }) })))
      }))
  }

  // ---- sharing: the owner sets tailnet-wide access and per-person roles
  function share() {
    const dlg = $('dialog', { className: 'dialog' })
    const patch = async body => ((a = await api('PATCH', '/a/' + id, body)), draw())
    const roles = (value, onchange) => $('select', { className: 'btn', onchange }, ['view', 'comment', 'interact', 'edit'].map(r => $('option', { value: r, textContent: r, selected: r === value })))
    const draw = () => {
      const who = $('input', { placeholder: 'tailnet login (email)' }), as = roles('view')
      fill(dlg, 
        $('h3', { textContent: `Share “${a.title}”` }),
        $('label', { className: 'row' }, 'Everyone on the tailnet', $('span', { className: 'grow' }),
          $('select', { className: 'btn', onchange: e => patch({ access: e.target.value }) },
            $('option', { value: 'private', textContent: 'no access', selected: a.access === 'private' }),
            $('option', { value: 'tailnet', textContent: 'can view', selected: a.access === 'tailnet' }))),
        $('div', { className: 'row' }, $('span', { textContent: a.owner }), $('span', { className: 'grow' }), $('span', { className: 'dim', textContent: 'owner' })),
        Object.entries(a.grants || {}).map(([login, r]) => $('div', { className: 'row' }, $('span', { textContent: login }), $('span', { className: 'grow' }),
          roles(r, e => patch({ grants: { [login]: e.target.value } })),
          $('button', { className: 'btn', textContent: 'Remove', onclick: () => patch({ grants: { [login]: null } }) }))),
        $('div', { className: 'row' }, who, as, $('button', { className: 'btn primary', textContent: 'Add', onclick: () => who.value.trim() && patch({ grants: { [who.value.trim()]: as.value } }) })),
        $('div', { className: 'row' }, $('input', { value: a.url, readOnly: true }), $('button', { className: 'btn', textContent: 'Copy link', onclick: () => navigator.clipboard?.writeText(a.url) })),
        $('div', { className: 'row' }, $('span', { className: 'grow' }), $('button', { className: 'btn', textContent: 'Done', onclick: () => dlg.close() })))
    }
    draw()
    dlg.addEventListener('close', () => (dlg.remove(), drawBar()))
    document.body.append(dlg)
    dlg.showModal()
  }

  await load()
  await loadThreads()
}
