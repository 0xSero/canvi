# Easel

A canvas for a tailnet. Agents publish pages; people open them in a browser,
comment, and edit design canvases by hand; comments go back to the agent
session that published. One binary, one folder of data, no dependencies.

    easel publish report.html        ->  https://easel.<tailnet>.ts.net/a/k3f9x2…

## How it is put together

Nine things, and everything else is made of them:

| | |
|---|---|
| **Blob** | bytes, stored once under their SHA-256 |
| **Version** | an immutable map of path → blob, plus who made it and from where |
| **Head** | the one thing that moves: an artifact's current version, moved by compare-and-swap |
| **Doc** | a small versioned JSON document inside an artifact (state, comments, selection) |
| **Event** | one line in an append-only log; every change is one |
| **Grant** | owner, `private` or `tailnet`, and per-person roles: view, comment, interact, edit |
| **Layer** | a version may sit on another artifact's version; that is all a *type* is |
| **Token** | a signed, expiring address under which one version's files are served |
| **Sub** | which agent session last published, so comments know where to go |

Five types ship with it. Each is a page of its own, using the same API as any
published page: `design` (artboards, edited in place), `slides` (the design
editor with a `base` file and its own instructions, nothing else), `doc` (one
HTML fragment, typed in place), `sheet` and `whiteboard` (rows and shapes kept
as Docs, so several people edit at once).

There is one HTTP API. The command line, the web page and the code inside a
published page all use it and nothing else. Comments are docs in a
`_comments` collection. The design canvas is an ordinary artifact that other
artifacts layer on. A new type is a folder under `types/`.

    store.go    the nine things, on disk as files
    server.go   the HTTP API, access rules, and the sandbox headers
    cli.go      the command line, and `easel node`
    web/        the gallery and viewer (shell.js) and the page runtime (rt.js)
    types/      built-in types: design, slides, doc, sheet, whiteboard
    SKILL.md    how an agent uses it (also printed by `easel skill`)
    test/       end-to-end tests

## Run it

    go build -o easel .                       # Go 1.22+, standard library only

On the machine that will host it:

    easel serve --url https://HOST.TAILNET.ts.net:8443        # listens on 127.0.0.1:7070
    tailscale serve --bg --https=8443 http://127.0.0.1:7070

`../deploy.sh` does all of this for the machines it names: builds, copies the
binary, installs the skill, and runs `easel` and `easel node` as user services.

Data lives in `~/.local/share/easel`. Back it up by copying the folder.

On every machine where agents run:

    install easel somewhere on PATH
    mkdir -p ~/.config/easel && echo https://HOST.TAILNET.ts.net:8443 > ~/.config/easel/url
    easel doctor                              # checks the server, your identity, and t3
    easel node                                # run as a user service: delivers comments to T3 threads

Teach agents about it with the skill, which is the same text for all of them:

    mkdir -p ~/.claude/skills/easel && easel skill > ~/.claude/skills/easel/SKILL.md

For an agent without skills, one line in its instructions file is enough:
"To show the user a page, run `easel skill` and follow it."

## How it works with T3 Code

- An agent in a T3 thread runs `easel publish`. The command reads
  `T3CODE_THREAD_ID` and records (machine, thread) on the artifact.
- The agent opens the URL beside the thread with T3's `preview_open`.
- A person comments in the viewer and presses **Send to agent**.
- `easel node` on the machine that published sees the event and runs
  `t3 thread send <thread> -`, so the comment is that thread's next turn.
- The agent changes the page, replies, resolves. The open page updates itself.

Any other harness works the same way up to the last step: without a T3 thread
the agent reads comments with `easel comment ls`.

## Security

- **Who you are** is your tailnet identity. The server listens only on
  loopback and takes the login from the `Tailscale-User-Login` header that
  `tailscale serve` sets. There are no passwords, cookies or API keys to leak.
  It refuses to start on any other address, and refuses requests under any
  host name but its own.
- **Private by default.** An artifact nobody shared with you answers 404.
- **A published page is untrusted code.** It is served with
  `Content-Security-Policy: sandbox`, so it has no origin: no cookies, no
  storage, no access to the Easel API or to other artifacts. Its policy allows
  network access only to its own files and a fixed list of script and font
  CDNs. It cannot navigate the tab, open windows or submit forms.
- **The only way out of the sandbox** is a message to the viewer, which
  allows only what the version declared (`--caps`), only on that artifact,
  with paths checked, and with the viewer's role enforced again by the server.
- **Writes from other websites** are refused: every write needs a header a
  cross-site page cannot send, and a matching `Origin` when one is present.
- **Files are never rendered from the API**, only downloaded. Paths are
  checked in one function before they touch the disk.
- **A page cannot open links.** It asks the viewer, who sees the address
  and opens it in a new tab, or does not.
- **Comments reach an agent only when an editor sends them**, and a thread
  waiting for delivery cannot be changed by anyone below editor.

Known limits, stated plainly:

- Any program running on the host machine can reach the loopback port and
  claim any identity. Host it on a machine you trust, as you would any
  service behind `tailscale serve`.
- Tagged devices and Funnel visitors have no user identity, so they get 401.
- A page may load scripts from the allowed CDNs. The request itself is
  visible to that CDN.
- There are no quotas beyond per-file (16 MB), per-version (512 files) and
  per-document (1 MB) limits.

## Tests

    go build -o easel . && node test/e2e.mjs      # needs Node 22+ and chromium

There are no unit tests. Every test starts the real server, drives it with
the real command line as an agent would, and opens real pages in headless
Chromium as a person would. Only the `t3` command is replaced by a stub.
