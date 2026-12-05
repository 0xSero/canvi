// Document: one HTML fragment, project/doc.html, shown as a page and edited in
// place. A person types here; an agent publishes the same file. Whoever saves
// second is told, and the version they replaced stays in the history.
(async () => {
  const [art, user] = await Promise.all(['artifact', 'user'].map(n => claude.use(n)))
  const doc = document.getElementById('doc'), el = id => document.getElementById(id)
  if (!art) return void (doc.textContent = 'Open this document in Canvi.')
  document.head.append(Object.assign(document.createElement('base'), { href: 'project/' })) // img/x.png resolves inside project/
  canvi.pictures = () => [doc] // Save takes the writing, without the bar
  const status = s => (el('status').textContent = s)
  const canEdit = (await user.me()).canEdit
  let version, clean = '', timer, chain = Promise.resolve()
  const queue = fn => (chain = chain.then(fn).catch(e => status('Not saved: ' + e.message)))

  // The caret is remembered as a count of characters, so it survives the
  // document being replaced under it.
  const caretAt = () => {
    const s = getSelection()
    if (!s.rangeCount || !doc.contains(s.anchorNode)) return -1
    const r = document.createRange()
    r.selectNodeContents(doc)
    r.setEnd(s.anchorNode, s.anchorOffset)
    return r.toString().length
  }
  const caretTo = n => {
    const w = document.createTreeWalker(doc, NodeFilter.SHOW_TEXT)
    for (let t = w.nextNode(); t && n >= 0; n -= t.length, t = w.nextNode()) if (n <= t.length) return getSelection().collapse(t, n)
  }

  async function pull() {
    const info = await art.info(), html = await fetch('doc.html', { cache: 'no-store' }).then(r => (r.ok ? r.text() : ''))
    const at = caretAt()
    version = info.version
    document.title = info.title
    doc.innerHTML = html || `<h1>${info.title.replace(/[<&]/g, c => '&#' + c.charCodeAt(0) + ';')}</h1><p><br></p>`
    clean = doc.innerHTML
    caretTo(at)
    status((canEdit ? 'Saved' : 'View only') + ' · v' + version)
  }
  async function save() {
    const html = doc.innerHTML
    if (html === clean) return
    status('Saving…')
    let over = ''
    for (;;) {
      try {
        version = (await art.write({ 'project/doc.html': html }, { base: version })).version
        break
      } catch (e) {
        if (e.code !== 'conflict') throw e
        over = ` over v${(version = (await art.info()).version)}, which is kept in the history`
      }
    }
    clean = html
    status(`Saved · v${version}${over}`)
  }
  art.onVersion(ev => queue(() => (ev.data.head <= version ? null : doc.innerHTML !== clean ? save() : pull())))

  await pull()
  if (!canEdit) return
  el('bar').hidden = false
  doc.contentEditable = 'true'
  const changed = () => { status('Unsaved changes'); clearTimeout(timer); timer = setTimeout(() => queue(save), 800) }
  const run = (cmd, arg) => { doc.focus(); document.execCommand(cmd, false, arg); changed() }
  doc.addEventListener('input', changed)
  for (const b of document.querySelectorAll('[data-cmd]')) b.onclick = () => run(b.dataset.cmd)
  el('block').onchange = e => run('formatBlock', e.target.value)
  el('link').onclick = () => { const url = prompt('Link to', 'https://'); if (/^(https?|mailto):/.test(url || '')) run('createLink', url) }
  el('image').onclick = () => el('file').click()
  el('file').onchange = async e => {
    const f = e.target.files[0], name = 'img/' + f.name.replace(/[^A-Za-z0-9.-]+/g, '-'), bytes = new Uint8Array(await f.arrayBuffer())
    let bin = ''
    for (let i = 0; i < bytes.length; i += 32768) bin += String.fromCharCode(...bytes.subarray(i, i + 32768))
    await queue(async () => (version = (await art.write({ ['project/' + name]: { base64: btoa(bin) } }, { base: version })).version))
    run('insertImage', name)
  }
})()
