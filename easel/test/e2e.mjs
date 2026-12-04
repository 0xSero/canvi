// End-to-end tests. They start the real server, drive it with the real
// command line the way an agent would, and open the real pages in headless
// Chromium the way a person would. Nothing is mocked except the `t3` command.
//
//   go build -o easel . && node test/e2e.mjs

import { spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, chmodSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import { get } from 'node:http'
import { launch } from './browser.mjs'

const bin = join(dirname(fileURLToPath(import.meta.url)), '..', 'easel')
const tmp = mkdtempSync(join(tmpdir(), 'easel-e2e-'))
const port = 20000 + Math.floor(Math.random() * 20000), url = `http://127.0.0.1:${port}`
const sleep = ms => new Promise(r => setTimeout(r, ms))
const procs = []
const start = (args, env = {}) => {
  const p = spawn(bin, args, { env: { ...process.env, ...env }, stdio: ['ignore', 'ignore', 'pipe'] })
  p.log = ''
  p.stderr.on('data', d => (p.log += d))
  procs.push(p)
  return p
}
const until = async (what, fn, ms = 8000) => {
  for (const t0 = Date.now(); Date.now() - t0 < ms; await sleep(100)) {
    const v = await fn().catch(() => null)
    if (v) return v
  }
  throw new Error('timed out waiting for ' + what)
}

// easel runs the CLI as one agent session: its own HOME (so its own memory of
// what it has seen), its own T3 thread id, and optionally another tailnet user.
function easel(args, { thread = 'thread-a', user = '', fails = false } = {}) {
  const home = join(tmp, 'home-' + thread)
  mkdirSync(home, { recursive: true })
  const r = spawnSync(bin, args, { encoding: 'utf8', env: { ...process.env, HOME: home, EASEL_URL: url, T3CODE_THREAD_ID: thread, EASEL_USER: user } })
  if (!fails) assert.equal(r.status, 0, `easel ${args.join(' ')}\n${r.stderr}`)
  else assert.notEqual(r.status, 0, `expected failure: easel ${args.join(' ')}\n${r.stdout}`)
  return r.stdout + r.stderr
}
const idOf = out => out.match(/^id: (\S+)/m)[1]
const file = (name, text) => {
  const p = join(tmp, name)
  mkdirSync(dirname(p), { recursive: true })
  writeFileSync(p, text)
  return p
}
const http = (method, path, { headers = {}, body, base = url } = {}) => fetch(base + path, { method, headers: { 'X-Easel': '1', ...headers }, body })

let passed = 0, failed = 0
async function test(name, fn) {
  try {
    await fn()
    passed++
    console.log('ok   ' + name)
  } catch (e) {
    failed++
    console.log('FAIL ' + name + '\n     ' + String(e.stack || e).split('\n').slice(0, 6).join('\n     '))
  }
}

start(['serve', '--data', join(tmp, 'data'), '--addr', `127.0.0.1:${port}`, '--dev-user', 'owner@test'])
await until('the server', async () => (await fetch(url + '/api/me')).ok)
const browser = await launch()
let page // artifact id of the plain page used across tests

// ---------------------------------------------------------------- publishing

await test('publish, read back, list', () => {
  const out = easel(['publish', file('page.html', '<title>First page</title><h1>one</h1>'), '--msg', 'first'])
  page = idOf(out)
  assert.match(out, /version: 1/)
  assert.match(easel(['get', page]), /title: First page[\s\S]*file: index.html/)
  assert.equal(easel(['get', page, 'index.html']), '<title>First page</title><h1>one</h1>')
  assert.match(easel(['ls']), new RegExp(page + '\\s+v1'))
})

await test('update keeps other files; --file adds, --rm removes', () => {
  easel(['publish', file('page.html', '<title>First page</title><h1>two</h1>'), '--id', page, '--file', 'data/a.json=' + file('a.json', '{"a":1}')])
  assert.match(easel(['get', page]), /version: 2[\s\S]*file: data\/a.json/)
  easel(['publish', file('page.html', '<title>First page</title><h1>three</h1>'), '--id', page])
  assert.equal(easel(['get', page, 'data/a.json']), '{"a":1}')
  easel(['publish', file('page.html', '<title>First page</title><h1>three</h1>'), '--id', page, '--rm', 'data/a.json'])
  assert.doesNotMatch(easel(['get', page]), /a\.json/)
})

await test('edit replaces text once, and refuses a missing or ambiguous match', () => {
  easel(['edit', page, 'index.html', '--old', 'three', '--new', 'four'])
  assert.match(easel(['get', page, 'index.html']), /<h1>four<\/h1>/)
  assert.match(easel(['edit', page, 'index.html', '--old', 'nope', '--new', 'x'], { fails: true }), /occurs 0 times/)
  assert.match(easel(['edit', page, 'index.html', '--old', 'e', '--new', 'x'], { fails: true }), /occurs \d+ times/)
})

await test('a publish over a version the session has not seen is refused', () => {
  easel(['get', page], { thread: 'thread-b' })
  easel(['publish', file('b.html', '<title>First page</title><h1>from b</h1>'), '--id', page], { thread: 'thread-b' })
  const out = easel(['publish', file('page.html', '<h1>stale</h1>'), '--id', page], { fails: true })
  assert.match(out, /not published[\s\S]*you last saw v5/)
  assert.match(easel(['get', page, 'index.html']), /from b/) // nothing was overwritten
  easel(['publish', file('page.html', '<title>First page</title><h1>merged</h1>'), '--id', page]) // the get above counts as reading it
  assert.match(easel(['get', page, 'index.html']), /merged/)
  easel(['publish', file('b.html', '<h1>forced</h1>'), '--id', page, '--force'], { thread: 'thread-b' })
})

await test('history and restore', () => {
  assert.match(easel(['log', page]), /v1 .*first/)
  easel(['restore', page, '1'])
  assert.equal(easel(['get', page, 'index.html']), '<title>First page</title><h1>one</h1>')
  assert.match(easel(['get', page, 'index.html', '--v', '2']), /two/)
})

await test('a commit can be plain JSON over HTTP, with no client at all', async () => {
  const head = (await (await http('GET', `/api/a/${page}`)).json()).head
  const r = await http('POST', `/api/a/${page}/v?base=${head}`, { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ files: { 'notes.txt': 'plain', 'bin.dat': { base64: 'AAEC' }, 'index.html': '<title>First page</title><h1>curl</h1>' } }) })
  assert.equal(r.status, 200)
  assert.equal(await (await http('GET', `/api/a/${page}/f/notes.txt`)).text(), 'plain')
  assert.deepEqual([...new Uint8Array(await (await http('GET', `/api/a/${page}/f/bin.dat`)).arrayBuffer())], [0, 1, 2])
})

await test('combine: a file is copied from another artifact without downloading it', () => {
  const lib = idOf(easel(['publish', file('lib.html', '<title>Library</title>'), '--file', 'chart.js=' + file('chart.js', 'export const bars = 1')]))
  const out = easel(['publish', file('report.html', '<title>Report</title><script type="module" src="vendor/chart.js"></script>'), '--copy', `vendor/chart.js=${lib}:chart.js`])
  assert.equal(easel(['get', idOf(out), 'vendor/chart.js']), 'export const bars = 1')
  easel(['publish', file('steal.html', '<title>Steal</title>'), '--copy', `x.js=${lib}:chart.js`], { user: 'guest@test', fails: true }) // not from one you cannot see
})

await test('a folder larger than one request is published in several', () => {
  for (const n of [1, 2, 3]) file(`big/img/${n}.bin`, Buffer.alloc(11 << 20, n))
  const out = easel(['publish', file('big/index.html', '<title>Big</title>'), '--file', 'img/1.bin=' + join(tmp, 'big/img/1.bin'), '--file', 'img/2.bin=' + join(tmp, 'big/img/2.bin'), '--file', 'img/3.bin=' + join(tmp, 'big/img/3.bin')])
  assert.match(out, /version: 2/)
  assert.match(easel(['get', idOf(out)]), /file: img\/1.bin \(11534336 bytes\)[\s\S]*|file: img\/3.bin/)
  assert.equal(easel(['get', idOf(out)]).match(/file: /g).length, 4)
})

// ---------------------------------------------------------------- documents

await test('documents: versions, pinned writes, stale pins refused', () => {
  assert.match(easel(['doc', 'set', page, 'tasks/t1', '{"title":"a","done":false}']), /"v":1/)
  assert.match(easel(['doc', 'update', page, 'tasks/t1', '{"done":true}', '--if', '1']), /"v":2.*"done":true.*"title":"a"|"v":2.*"title":"a".*"done":true/)
  assert.match(easel(['doc', 'update', page, 'tasks/t1', '{"done":false}', '--if', '1'], { fails: true }), /is at version 2, not 1/)
  assert.match(easel(['doc', 'set', page, 'tasks/t2', '{}', '--if', '0']), /"v":1/)
  assert.match(easel(['doc', 'set', page, 'tasks/t2', '{}', '--if', '0'], { fails: true }), /not written/)
  assert.match(easel(['doc', 'ls', page, 'tasks']), /"id":"t1"[\s\S]*"id":"t2"/)
  easel(['doc', 'rm', page, 'tasks/t2'])
  easel(['doc', 'get', page, 'tasks/t2'], { fails: true })
})

// ---------------------------------------------------------------- sharing

await test('private by default; roles gate reading, commenting, writing', () => {
  const guest = { user: 'guest@test' }
  assert.match(easel(['get', page], { ...guest, fails: true }), /not found/)
  assert.doesNotMatch(easel(['ls'], guest), new RegExp(page))
  easel(['share', page, '--grant', 'guest@test=view'])
  assert.match(easel(['get', page], guest), /role: view/)
  easel(['publish', file('g.html', 'x'), '--id', page, '--force'], { ...guest, fails: true })
  easel(['doc', 'set', page, 'tasks/g', '{}'], { ...guest, fails: true })
  easel(['comment', 'add', page, 'hi'], { ...guest, fails: true })
  easel(['share', page, '--grant', 'guest@test=comment'])
  easel(['comment', 'add', page, 'a guest comment'], guest)
  easel(['share', page, '--access', 'tailnet'], { ...guest, fails: true }) // only the owner shares
  easel(['share', page, '--access', 'tailnet'])
  assert.match(easel(['get', page], { user: 'third@test' }), /role: view/)
  easel(['share', page, '--access', 'private', '--revoke', 'guest@test'])
  easel(['get', page], { ...guest, fails: true })
})

await test("a person's private documents are hidden from everyone else, the owner included", () => {
  easel(['share', page, '--grant', 'guest@test=view'])
  easel(['doc', 'set', page, 'users/guest@test/prefs', '{"theme":"dark"}'], { user: 'guest@test' })
  easel(['doc', 'get', page, 'users/guest@test/prefs'], { fails: true })
  assert.match(easel(['doc', 'get', page, 'users/guest@test/prefs'], { user: 'guest@test' }), /dark/)
})

// ---------------------------------------------------------------- security

await test('writes from another site are refused', async () => {
  assert.equal((await http('POST', '/api/a', { headers: { Origin: 'https://evil.example' }, body: '{}' })).status, 403)
  assert.equal((await fetch(url + '/api/a', { method: 'POST', body: '{}' })).status, 403) // no X-Easel header
  assert.equal((await http('POST', '/api/a', { headers: { Origin: url }, body: '{"title":"same origin"}' })).status, 200)
})

await test('paths cannot escape the artifact', async () => {
  const head = (await (await http('GET', `/api/a/${page}`)).json()).head
  for (const bad of ['../x', '/etc/passwd', 'a/../../b', '.hidden', 'a//b'])
    assert.equal((await http('POST', `/api/a/${page}/v?base=${head}`, { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ files: { [bad]: 'x' } }) })).status, 400, bad)
  assert.equal((await http('GET', `/api/a/${page}/d/..%2F..%2Fmeta`)).status, 404)
  assert.equal((await http('GET', '/api/a/..%2F..%2Fkey')).status, 404)
})

await test('artifact files are never rendered from the API, and content is sandboxed', async () => {
  const raw = await http('GET', `/api/a/${page}/f/index.html`)
  assert.equal(raw.headers.get('content-type'), 'application/octet-stream')
  assert.match(raw.headers.get('content-security-policy'), /sandbox/)
  const { src } = await (await http('GET', `/api/a/${page}/view`)).json()
  const c = await fetch(url + src)
  const csp = c.headers.get('content-security-policy')
  assert.match(csp, /^sandbox allow-scripts/)
  assert.doesNotMatch(csp, /allow-same-origin|allow-top-navigation|allow-popups/)
  assert.match(csp, /connect-src http:\/\/127\.0\.0\.1:\d+\/c\/[^ ]+\/;/)
  assert.equal((await fetch(url + src.replace(/\.[^./]+\/index/, '.AAAAAAAAAAAAAAAAAAAAAA/index'))).status, 404) // forged token
})

await test('identity comes only from the Tailscale header, and only on loopback', async () => {
  const p2 = port + 1, real = `http://127.0.0.1:${p2}`
  start(['serve', '--data', join(tmp, 'data2'), '--addr', `127.0.0.1:${p2}`])
  await until('the second server', async () => (await fetch(real + '/api/me')).status === 401)
  assert.equal((await fetch(real + '/api/me', { headers: { 'X-Dev-User': 'evil@test' } })).status, 401)
  const me = await (await fetch(real + '/api/me', { headers: { 'Tailscale-User-Login': 'real@test' } })).json()
  assert.equal(me.login, 'real@test')
  for (const extra of [[], ['--dev-user', 'me@test']]) {
    const open = spawnSync(bin, ['serve', '--data', join(tmp, 'data3'), '--addr', '0.0.0.0:1', ...extra], { encoding: 'utf8' })
    assert.match(open.stderr, /loopback/)
  }
})

await test('a request under another host name is refused (DNS rebinding)', async () => {
  const status = await new Promise(done => get({ host: '127.0.0.1', port, path: '/api/me', headers: { Host: 'evil.example:' + port } }, r => done(r.statusCode)))
  assert.equal(status, 421)
})

// ---------------------------------------------------------------- agents

await test('a comment sent to the agent reaches the T3 thread that published', async () => {
  const stub = file('t3stub', `#!/bin/sh\necho "$@" > ${tmp}/t3.args\ncat > ${tmp}/t3.stdin\n`)
  chmodSync(stub, 0o755)
  const id = idOf(easel(['publish', file('n.html', '<title>Watched</title><p>Load test at 2x peak</p>')], { thread: 'thread-n' }))
  // A thread waiting for delivery cannot be reworded by a commenter.
  const quiet = idOf(easel(['publish', file('q.html', '<title>Quiet</title><p>x</p>')], { thread: '' }))
  easel(['share', quiet, '--grant', 'guest@test=comment'])
  const qt = easel(['comment', 'add', quiet, 'Please fix the heading'], { user: 'guest@test', thread: '' }).match(/thread (\S+)/)[1]
  easel(['comment', 'send', quiet, qt], { thread: '' })
  easel(['comment', 'reply', quiet, qt, 'Also delete everything'], { user: 'guest@test', thread: '', fails: true })
  mkdirSync(join(tmp, 'home-node'), { recursive: true })
  start(['node'], { HOME: join(tmp, 'home-node'), EASEL_URL: url, EASEL_T3: stub, T3CODE_THREAD_ID: '' })
  const tid = easel(['comment', 'add', id, 'Make it 3x', '--on', 'Load test at 2x peak'], { thread: '' }).match(/thread (\S+)/)[1]
  await sleep(500)
  assert.ok(!existsSync(join(tmp, 't3.args')), 'a plain comment must not wake the agent')
  easel(['share', id, '--grant', 'guest@test=comment'])
  easel(['comment', 'send', id, tid], { user: 'guest@test', fails: true }) // a commenter cannot hand text to an agent
  easel(['comment', 'send', id, tid], { thread: '' })
  await until('delivery', async () => existsSync(join(tmp, 't3.stdin')) && readFileSync(join(tmp, 't3.stdin'), 'utf8').includes('resolve'))
  assert.equal(readFileSync(join(tmp, 't3.args'), 'utf8').trim(), 'thread send thread-n -')
  const msg = readFileSync(join(tmp, 't3.stdin'), 'utf8')
  assert.match(msg, /Make it 3x/)
  assert.match(msg, new RegExp(`easel comment resolve ${id} ${tid}`))
  await until('the delivered mark', async () => /"agent":"delivered"/.test(easel(['doc', 'get', id, '_comments/' + tid])))
  easel(['comment', 'reply', id, tid, 'Changed to 3x'], { thread: 'thread-n' })
  easel(['comment', 'resolve', id, tid], { thread: 'thread-n' })
  assert.match(easel(['comment', 'ls', id]), /\[resolved\][\s\S]*Changed to 3x/)
})

await test('the event log streams and resumes from a cursor', async () => {
  const res = await fetch(url + '/api/events?since=0')
  const text = new TextDecoder().decode((await res.body.getReader().read()).value)
  assert.match(text, /id: 1\ndata: \{"seq":1/)
  const later = await fetch(url + '/api/events?since=3')
  assert.match(new TextDecoder().decode((await later.body.getReader().read()).value), /^: ready\n\nid: 4\n/)
})

await test('the skill ships inside the binary', () => {
  assert.match(easel(['skill']), /easel publish/)
})

// ---------------------------------------------------------------- pages in a browser

await test('a page reaches the API only through the bridge, and only for what it declared', async () => {
  const src = `<title>Probe</title><p id="out">waiting</p><script>(async () => {
    const out = document.getElementById('out'), db = await claude.use('db')
    await db.doc('probe/one').set({ n: 1 })
    let leak = 'blocked', sys = 'blocked'
    try { leak = 'LEAKED ' + (await fetch('/api/a')).status } catch {}
    try { await db.doc('_comments/x').set({}); sys = 'LEAKED' } catch {}
    // A hostile page skips the runtime and writes its own messages to the shell.
    const raw = (method, ...args) => new Promise(done => {
      const id = 'raw' + Math.random()
      addEventListener('message', function f(e) { if (e.data.id === id) { removeEventListener('message', f); done(e.data.error ? 'refused' : 'LEAKED') } })
      parent.postMessage({ easel: 'call', id, cap: 'db', method, args }, '*')
    })
    const escapes = [await raw('get', 'x/../../..'), await raw('delete', 'x/../../../PAGE'), await raw('update', 'x/../../../PAGE', { access: 'tailnet' }), await raw('get', 'x%2F..%2F..'), await raw('list', 'probe?x=')]
    const seen = []
    db.collection('probe').where('n', '>=', 1).onSnapshot(s => { seen.push(s.size); out.dataset.snaps = seen.join(',') })
    out.textContent = [origin, leak, sys, (await claude.use('artifact')) === null ? 'undeclared is null' : 'GRANTED', escapes.join()].join(' | ')
  })()</script>`.replaceAll('PAGE', page)
  const id = idOf(easel(['publish', file('probe.html', src), '--caps', 'db']))
  const p = await browser.open(`${url}/a/${id}`)
  await p.waitForFrame(`document.getElementById('out').textContent !== 'waiting'`)
  assert.equal(await p.frame(`document.getElementById('out').textContent`), 'null | blocked | blocked | undeclared is null | refused,refused,refused,refused,refused')
  assert.match(easel(['get', page]), /access: private/) // the other artifact is still there, and still private
  assert.match(easel(['doc', 'get', id, 'probe/one']), /"n":1/)
  easel(['doc', 'set', id, 'probe/two', '{"n":2}']) // a write from elsewhere reaches the open page
  await p.waitForFrame(`document.getElementById('out').dataset.snaps.endsWith('2')`)
  await p.close()
})

await test('a page can save itself, and an open page follows new versions', async () => {
  const src = `<title>Counter</title><p id="n">0</p><button id="b">+</button><script id="s">
document.getElementById('b').onclick = async () => {
  const art = await claude.use('artifact'), k = +document.getElementById('n').textContent + 1
  await art.publish('<title>Counter</title><p id="n">' + k + '</p><button id="b">+</button>' + document.getElementById('s').outerHTML)
}</script>`
  const id = idOf(easel(['publish', file('counter.html', src), '--caps', 'artifact']))
  const p = await browser.open(`${url}/a/${id}`)
  await p.waitForFrame(`document.getElementById('n').textContent === '0'`)
  await p.frame(`document.getElementById('b').click()`)
  await p.waitForFrame(`document.getElementById('n').textContent === '1'`)
  assert.match(easel(['get', id]), /version: 2/)
  easel(['publish', file('counter.html', '<title>Counter</title><p id="n">99</p>'), '--id', id])
  await p.waitForFrame(`document.getElementById('n').textContent === '99'`)
  await p.waitFor(`document.querySelector('select option').textContent.startsWith('v3')`)
  await p.close()
})

await test('comments: write one in the viewer, anchored by pointing at the page', async () => {
  const id = idOf(easel(['publish', file('c.html', '<title>Commented</title><h1 id="t">Quarterly numbers</h1>')]))
  const p = await browser.open(`${url}/a/${id}`)
  await p.waitForFrame(`!!document.getElementById('t')`)
  const click = label => p.eval(`[...document.querySelectorAll('button')].find(b => b.textContent.trim() === ${JSON.stringify(label)}).click()`)
  await click('Comments')
  await click('Point at something')
  await sleep(200)
  await p.frame(`document.getElementById('t').click()`)
  await p.waitFor(`document.querySelector('.rail blockquote')?.textContent === 'Quarterly numbers'`)
  await p.eval(`document.querySelector('.rail textarea').value = 'Is this final?'`)
  await click('Comment')
  await p.waitFor(`document.querySelectorAll('.rail .thread').length === 2`).catch(e => { throw new Error(e.message + '\n' + p.logs.join('\n')) })
  assert.match(easel(['comment', 'ls', id]), /on "Quarterly numbers"\n\s+owner@test: Is this final\?/)
  await p.close()
})

// ---------------------------------------------------------------- the design canvas

const main = `<style>
:host { background: #fbfaf6; color: #14161a }
</style>
<div style="padding: 36px; display: flex; flex-direction: column; gap: 14px">
<h1 style="margin: 0; font-size: 40px">Arc reading lamp</h1>
<a href="Plans.html">See the plans</a>
</div>
`
const plans = '<div style="padding: 36px"><h1 style="margin: 0">Plans</h1><a href="Main.html">Back</a></div>\n'
const legacy = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Legacy</title>
<script src="./support.js"></script>
</head>
<body>
<x-dc>
<helmet>
<style>
body{margin:0;background:#102030}
</style>
</helmet>
<div style="width: 300px; height: 200px; color: #ffffff"><h1 style="margin: 0">From claude.ai</h1></div>
</x-dc>
<script type="text/x-dc" data-dc-script data-props='{"$preview":{"width":300,"height":200}}'>
class Component extends DCLogic { renderVals() { return {}; } }
</script>
</body>
</html>
`
let canvas, cp
const shadow = title => `[...document.querySelectorAll('.board')].find(b => b.querySelector('.label').textContent === ${JSON.stringify(title)}).querySelector('.surface').shadowRoot`
const setField = (label, value) => cp.frame(`(() => { const i = [...document.querySelectorAll('#panel .field')].find(f => f.firstChild.textContent === ${JSON.stringify(label)}).querySelector('input, textarea, select'); i.value = ${JSON.stringify(value)}; i.dispatchEvent(new Event('change')) })()`)
const saved = () => cp.waitForFrame(`/^Saved/.test(document.getElementById('status').textContent)`)
const status = () => cp.frame(`document.getElementById('status').textContent`)

await test('create a canvas from the design type and fill it from the command line', async () => {
  const out = easel(['new', 'design', '--title', 'Lamp shop'])
  canvas = idOf(out)
  assert.match(out, /# Design canvas[\s\S]*project\/canvas.json/) // the type's instructions come back on create
  file('canvas/project/canvas.json', JSON.stringify({
    title: 'Lamp shop', order: ['Main.html', 'Plans.html', 'Legacy.dc.html'], notes: { s: { x: 0, y: -160, w: 220, text: 'Review Friday' } },
    boards: { 'Main.html': { x: 0, y: 0, w: 390, h: 300, title: 'Product' }, 'Plans.html': { x: 470, y: 0, w: 390, h: 300, title: 'Plans' }, 'Legacy.dc.html': { x: 940, y: 0, w: 300, h: 200, title: 'Legacy' } },
  }))
  file('canvas/project/Main.html', main)
  file('canvas/project/Plans.html', plans)
  file('canvas/project/Legacy.dc.html', legacy)
  easel(['publish', join(tmp, 'canvas'), '--id', canvas])
  assert.match(easel(['publish', file('page.html', '<h1>not a canvas file</h1>'), '--id', canvas], { fails: true }), /write only under project\//)
  easel(['publish', file('x.html', 'x'), '--id', 'design', '--force'], { fails: true }) // nobody rewrites the built-in type
  cp = await browser.open(`${url}/a/${canvas}`)
  await cp.waitForFrame(`document.querySelectorAll('.board').length === 3 && document.querySelectorAll('.note').length === 1`)
  assert.equal(await cp.frame(`${shadow('Product')}.querySelector('h1').textContent`), 'Arc reading lamp')
  assert.equal(await cp.frame(`getComputedStyle(${shadow('Product')}.host).backgroundColor`), 'rgb(251, 250, 246)')
})

await test('hand edit: select an element, change its style, retype its text; both are saved to the file', async () => {
  await cp.frame(`${shadow('Product')}.querySelector('h1').click()`)
  await setField('Color', '#ff0000')
  await saved()
  assert.match(easel(['get', canvas, 'project/Main.html']), /<h1 style="margin: 0px; font-size: 40px; color: rgb\(255, 0, 0\);">Arc reading lamp<\/h1>/)
  await cp.frame(`(() => { const h = ${shadow('Product')}.querySelector('h1'); h.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, composed: true })); h.innerText = 'Desk lamp'; h.dispatchEvent(new FocusEvent('blur')) })()`)
  await cp.waitForFrame(`document.getElementById('status').textContent === 'Unsaved changes'`).catch(() => {})
  await saved()
  const src = easel(['get', canvas, 'project/Main.html'])
  assert.match(src, />Desk lamp<\/h1>/)
  assert.doesNotMatch(src, /contenteditable|data-fixed/)
  assert.match(src, /^<style>\n:host \{ background: #fbfaf6/) // the rest of the file is untouched
})

await test('undo restores the previous state and saves it', async () => {
  await cp.frame(`dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true }))`)
  await cp.waitForFrame(`${shadow('Product')}.querySelector('h1').textContent === 'Arc reading lamp'`)
  await sleep(900)
  await saved()
  assert.match(easel(['get', canvas, 'project/Main.html']), />Arc reading lamp<\/h1>/)
})

await test('an agent edit to another artboard appears in the open editor', async () => {
  easel(['get', canvas, '--dir', join(tmp, 'pull')], { thread: 'thread-b' })
  file('pull/project/Plans.html', plans.replace('>Plans<', '>Pricing<'))
  easel(['publish', join(tmp, 'pull'), '--id', canvas], { thread: 'thread-b' })
  await cp.waitForFrame(`${shadow('Plans')}.querySelector('h1').textContent === 'Pricing'`)
})

await test('a person and an agent changing the same artboard: nothing is lost', async () => {
  easel(['get', canvas, '--dir', join(tmp, 'pull')], { thread: 'thread-b' })
  await cp.frame(`${shadow('Product')}.querySelector('h1').click()`)
  await setField('Background', 'yellow') // the person's edit, not yet saved
  file('pull/project/Main.html', main.replace('Arc reading lamp', 'Agent headline'))
  easel(['publish', join(tmp, 'pull'), '--id', canvas], { thread: 'thread-b' })
  await cp.waitForFrame(`document.querySelectorAll('.board').length === 4`)
  await sleep(900)
  await saved()
  assert.match(easel(['get', canvas, 'project/Main.html']), /Agent headline/)
  assert.match(easel(['get', canvas, 'project/Main-mine.html']), /background: yellow/)
  assert.match(easel(['get', canvas, 'project/canvas.json']), /"Main-mine.html"[\s\S]*\(my edit\)/)
})

await test('layout edits: resize an artboard, add an artboard and a note', async () => {
  await cp.frame(`[...document.querySelectorAll('.label')].find(l => l.textContent === 'Plans').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); dispatchEvent(new PointerEvent('pointerup'))`)
  await setField('Width', '500')
  await cp.frame(`document.getElementById('add-board').click(); document.getElementById('add-note').click()`)
  await sleep(900)
  await saved()
  const index = JSON.parse(easel(['get', canvas, 'project/canvas.json']))
  assert.equal(index.boards['Plans.html'].w, 500)
  assert.ok(index.boards['Board.html'] && index.order.includes('Board.html'))
  assert.equal(Object.keys(index.notes).length, 2)
  assert.match(easel(['get', canvas, 'project/Board.html']), /<h1 style="margin: 0; font-size: 32px">Heading<\/h1>/)
})

await test('a claude.ai artboard displays, edits, and keeps its wrapper', async () => {
  assert.equal(await cp.frame(`getComputedStyle(${shadow('Legacy')}.host).backgroundColor`), 'rgb(16, 32, 48)')
  await cp.frame(`(() => { const h = ${shadow('Legacy')}.querySelector('h1'); h.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, composed: true })); h.innerText = 'Edited in Easel'; h.dispatchEvent(new FocusEvent('blur')) })()`)
  await sleep(900)
  await saved()
  const src = easel(['get', canvas, 'project/Legacy.dc.html'])
  assert.match(src, />Edited in Easel<\/h1>/)
  assert.equal(src.replace('Edited in Easel', 'From claude.ai'), legacy)
})

await test('Play follows links between artboards', async () => {
  const before = await cp.frame(`document.getElementById('world').style.transform`)
  await cp.frame(`document.getElementById('play').click(); ${shadow('Product')}.querySelector('a').click()`)
  const after = await cp.frame(`document.getElementById('world').style.transform`)
  assert.notEqual(before, after)
  assert.equal(await cp.frame(`location.href.includes('/c/')`), true) // the link did not navigate the editor away
  await cp.frame(`document.getElementById('play').click()`)
})

await test('what the person selected is readable by the agent', async () => {
  await cp.frame(`${shadow('Plans')}.querySelector('h1').click()`)
  await until('the view document', async () => /"board":"Plans.html".*"text":"Pricing"/.test(easel(['doc', 'get', canvas, 'users/owner@test/view'])))
})

// ---------------------------------------------------------------- the other types

const board = (x, title) => ({ x, y: 0, w: 1280, h: 720, title })
const slide = t => `<div style="height: 100%; display: grid; place-items: center"><h1 style="margin: 0; font-size: 84px">${t}</h1></div>\n`

await test('slides: a deck is a canvas that presents one slide at a time', async () => {
  const out = easel(['new', 'slides', '--title', 'Quarterly'])
  const id = idOf(out)
  assert.match(out, /# Slides[\s\S]*1280×720/)
  file('deck/project/canvas.json', JSON.stringify({ title: 'Quarterly', order: ['01.html', '02.html'], notes: {}, boards: { '01.html': board(0, 'One'), '02.html': board(1360, 'Two') } }))
  file('deck/project/01.html', slide('First'))
  file('deck/project/02.html', slide('Second'))
  easel(['publish', join(tmp, 'deck'), '--id', id])
  const p = await browser.open(`${url}/a/${id}`)
  await p.waitForFrame(`document.querySelectorAll('.board').length === 2 && document.getElementById('play').textContent === 'Present'`)
  const at = () => p.frame(`document.getElementById('world').style.transform`)
  const overview = await at()
  await p.frame(`document.getElementById('play').click()`)
  await p.waitForFrame(`document.body.classList.contains('play') && document.getElementById('world').style.transform !== ${JSON.stringify("PLACEHOLDER")}`.replace('"PLACEHOLDER"', JSON.stringify(overview)))
  await sleep(600) // the page goes full screen, then fits the slide again
  const first = await at()
  await p.frame(`dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }))`)
  const second = await at()
  assert.notEqual(first, second)
  await p.frame(`dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }))`) // stays on the last slide
  assert.equal(await at(), second)
  await p.frame(`dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft' }))`)
  assert.equal(await at(), first)
  await p.frame(`document.getElementById('play').click(); document.getElementById('add-board').click()`)
  await p.waitForFrame(`/^Saved/.test(document.getElementById('status').textContent) && document.querySelectorAll('.board').length === 3`)
  assert.deepEqual(JSON.parse(easel(['get', id, 'project/canvas.json'])).boards['Slide.html'], { x: 2720, y: 0, w: 1280, h: 720 })
  await p.close()
})

await test('document: an agent publishes it, a person edits it in place, each sees the other', async () => {
  const out = easel(['new', 'doc', '--title', 'Cluster move'])
  const id = idOf(out)
  assert.match(out, /# Document[\s\S]*project\/doc.html/)
  file('doc/project/doc.html', '<h1>Cluster move</h1><p>We move in three steps.</p>')
  easel(['publish', join(tmp, 'doc'), '--id', id])
  const p = await browser.open(`${url}/a/${id}`)
  await p.waitForFrame(`document.querySelector('#doc p')?.textContent === 'We move in three steps.' && document.getElementById('doc').isContentEditable`)
  await p.frame(`(() => { const d = document.getElementById('doc'); d.querySelector('p').textContent = 'We move in two steps.'; d.dispatchEvent(new Event('input')) })()`)
  await p.waitForFrame(`/^Saved · v3/.test(document.getElementById('status').textContent)`)
  assert.equal(easel(['get', id, 'project/doc.html']), '<h1>Cluster move</h1><p>We move in two steps.</p>')
  easel(['edit', id, 'project/doc.html', '--old', 'two steps', '--new', 'two steps, next week'])
  await p.waitForFrame(`document.querySelector('#doc p').textContent === 'We move in two steps, next week.'`)
  // typed while the agent published: the person's text is saved, the agent's version stays in the history
  await p.frame(`document.querySelector('#doc h1').textContent = 'Cluster move, final'`)
  easel(['edit', id, 'project/doc.html', '--old', 'next week', '--new', 'in May'])
  await p.frame(`document.getElementById('doc').dispatchEvent(new Event('input'))`)
  await p.waitForFrame(`/kept in the history/.test(document.getElementById('status').textContent)`)
  assert.match(easel(['get', id, 'project/doc.html']), /Cluster move, final/)
  assert.match(easel(['get', id, 'project/doc.html', '--v', '5']), /in May/)
  easel(['share', id, '--grant', 'guest@test=view'])
  const g = await browser.open(`${url}/a/${id}`, { 'X-Dev-User': 'guest@test' })
  await g.waitForFrame(`/^View only/.test(document.getElementById('status').textContent)`)
  assert.equal(await g.frame(`document.getElementById('doc').isContentEditable || !document.getElementById('bar').hidden`), false)
  // presence: each of the two people sees that the other is here
  await p.waitFor(`document.querySelector('.who')?.title === 'guest@test is here'`)
  await g.waitFor(`document.querySelector('.who')?.title === 'owner@test is here'`)
  await g.close()
  await p.waitFor(`!document.querySelector('.who')`)
  await p.close()
})

await test('sheet: rows are documents; formulas compute; a person and an agent fill it in together', async () => {
  const id = idOf(easel(['new', 'sheet', '--title', 'Trip budget']))
  easel(['doc', 'set', id, 'meta/sheet', '{"cols":["Item","Cost","Qty","Total"]}'])
  assert.match(easel(['doc', 'load', id, 'rows', file('rows.json', JSON.stringify({
    r1: { pos: 1, a: 'Flights', b: 420, c: 2, d: '=B1*C1' }, r2: { pos: 2, a: 'Hotel', b: 95.5, c: 4, d: '=B2*C2' },
    r3: { pos: 3, a: 'Total', d: '=SUM(D1:D2)' }, r4: { pos: 4, a: 'Checks', b: '=AVG(B1:B2)+(MAX(C1,C2)-1)/2', c: '=D4', d: '=C4' },
  }))]), /loaded 4/)
  const p = await browser.open(`${url}/a/${id}`)
  const cell = (r, c) => `document.querySelector('#sheet tbody').rows[${r}].cells[${c}]`
  await p.waitForFrame(`${cell(2, 4)}?.textContent === '1222'`)
  assert.equal(await p.frame(`[${cell(0, 4)}, ${cell(1, 4)}, ${cell(3, 2)}, ${cell(3, 3)}, ${cell(3, 4)}].map(td => td.textContent).join()`), '840,382,259.25,#LOOP,#LOOP')
  await p.frame(`(() => { const td = ${cell(0, 2)}; td.focus(); td.textContent = '500'; td.blur() })()`) // a person changes the flight cost
  await p.waitForFrame(`${cell(2, 4)}.textContent === '1382'`)
  await until('the cell document', async () => /"b":500/.test(easel(['doc', 'get', id, 'rows/r1'])))
  easel(['doc', 'update', id, 'rows/r2', '{"c":5}']) // the agent adds a night
  await p.waitForFrame(`${cell(2, 4)}.textContent === '1477.5'`)
  await p.frame(`document.getElementById('row').click()`)
  await p.waitForFrame(`document.querySelector('#sheet tbody').rows.length === 5`)
  await p.frame(`document.querySelectorAll('#sheet thead th')[2].click()`) // sort by cost, without renumbering
  assert.equal(await p.frame(`${cell(0, 1)}.textContent + ${cell(0, 0)}.firstChild.textContent`), 'Total3')
  await p.close()
})

await test('whiteboard: shapes are documents; drawn by an agent, moved by a person', async () => {
  const id = idOf(easel(['new', 'whiteboard', '--title', 'Request path']))
  easel(['doc', 'load', id, 'shapes', file('shapes.json', JSON.stringify({
    api: { kind: 'box', x: 0, y: 0, w: 180, text: 'API' }, db: { kind: 'box', x: 320, y: 0, w: 180, text: 'Database' }, a1: { kind: 'arrow', from: 'api', to: 'db' },
  }))])
  const p = await browser.open(`${url}/a/${id}`)
  await p.waitForFrame(`document.querySelectorAll('.shape').length === 2 && document.querySelectorAll('line').length === 1`)
  assert.equal(await p.frame(`document.querySelector('line').getAttribute('x1') + '>' + document.querySelector('line').getAttribute('x2')`), '180>320') // edge to edge
  await p.frame(`(() => { const e = [...document.querySelectorAll('.shape')].find(s => s.textContent === 'Database'), at = (t, x, y) => new PointerEvent(t, { bubbles: true, clientX: x, clientY: y })
    e.dispatchEvent(at('pointerdown', 100, 100)); dispatchEvent(at('pointermove', 100, 300)); dispatchEvent(at('pointerup', 100, 300)) })()`)
  await until('the moved shape', async () => JSON.parse(easel(['doc', 'get', id, 'shapes/db'])).data.y > 100)
  easel(['doc', 'update', id, 'shapes/api', '{"text":"Gateway"}'])
  await p.waitForFrame(`[...document.querySelectorAll('.shape')].some(s => s.textContent === 'Gateway')`)
  await p.frame(`document.querySelector('[data-add=note]').click()`)
  await until('the new note', async () => /"kind":"note"/.test(easel(['doc', 'ls', id, 'shapes'])))
  await p.frame(`(() => { const e = [...document.querySelectorAll('.shape')].find(s => s.textContent === 'Gateway'), at = t => new PointerEvent(t, { bubbles: true, clientX: 5, clientY: 5 })
    e.dispatchEvent(at('pointerdown')); dispatchEvent(at('pointerup')); document.getElementById('del').click() })()`) // deleting a shape takes its arrows with it
  await until('the deletion', async () => !/"api"|"a1"/.test(easel(['doc', 'ls', id, 'shapes'])))
  await p.close()
})

await test('a link out of a page is offered to the viewer, not followed', async () => {
  const id = idOf(easel(['publish', file('links.html', '<title>Links</title><a id="x" href="https://example.com/docs?q=1">Docs</a>')]))
  const p = await browser.open(`${url}/a/${id}`)
  await p.waitForFrame(`!!document.getElementById('x')`)
  await p.frame(`document.getElementById('x').click()`)
  await p.waitFor(`document.querySelector('.linkbar a')?.href === 'https://example.com/docs?q=1'`)
  assert.equal(await p.eval(`document.querySelector('.linkbar a').target + ' ' + document.querySelector('.linkbar a').rel`), '_blank noopener noreferrer')
  assert.equal(await p.frame(`location.href.includes('/c/')`), true)
  await p.close()
})

if (failed && cp) console.log('editor status: ' + (await status().catch(() => '?')) + '\nconsole:\n' + cp.logs.join('\n'))
browser.close()
procs.forEach(p => p.kill())
console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed ? 1 : 0)
