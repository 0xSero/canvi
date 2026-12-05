# Canvi

A canvas for your tailnet. Agents publish pages, reports, design canvases,
decks, documents, sheets and whiteboards with one command. People open the
link in a browser, comment, and edit by hand. Comments go back to the agent
session that published.

It is one Go binary with no dependencies, one folder of data, and no accounts:
your Tailscale identity is your login.

![The gallery: a sidebar of kinds, a cover picture, and a live preview of every item](docs/gallery.png)

![A design canvas: artboards an agent published, edited by hand in the browser](docs/canvas.png)

## What it does

- **Publish anything an agent can write as HTML.** `canvi publish report.html`
  prints a link. Every publish is a new version; nothing is overwritten
  silently, and any version can be opened or restored.
- **Five built-in kinds** besides plain pages: `design` (artboards you select,
  restyle and retype in place), `slides`, `doc`, `sheet` (with formulas) and
  `whiteboard`. Several people, and agents, can work in one at once.
- **Comments that reach the agent.** Point at something on the page, write a
  comment, press **Send to agent**. It arrives in the agent session that
  published the page, as that session's next turn.
- **Save what you see.** Any item saves as a PNG or a PDF, prints, or downloads
  as the HTML it was written in. On a design canvas that is the selected
  artboard at full size, or every artboard as a page of one PDF.
- **Works on a phone.** Two fingers move and scale a canvas or a whiteboard;
  any other page zooms the way the browser does.
- **A cover of your own.** The picture across the top of the gallery is one of
  two built in or one you add, which stays in your browser. **Move the
  picture** in the Cover menu lets you drag and zoom it to choose what shows.
- **Sharing by tailnet identity.** Everything is private until you share it,
  with the whole tailnet or with one person as viewer, commenter, interactor
  or editor.
- **Pages are sandboxed.** A published page is untrusted code: it has no
  origin, no cookies, no access to the API, and no network beyond its own
  files and a short list of script and font CDNs.
- **Any agent can use it.** The interface is a command line and a skill file.
  Nothing is specific to one model or harness.

## Quick start

Build it (Go 1.25 or newer, standard library only):

    cd canvi && go build -o canvi .

On the machine that will host it:

    canvi serve --url https://HOST.TAILNET.ts.net:8443        # listens on 127.0.0.1:7070
    tailscale serve --bg --https=8443 http://127.0.0.1:7070

On every machine where agents run:

    mkdir -p ~/.config/canvi && echo https://HOST.TAILNET.ts.net:8443 > ~/.config/canvi/url
    canvi doctor                # checks the server, your identity and the t3 command
    canvi node                  # as a user service: delivers "Send to agent" comments to T3 threads
    mkdir -p ~/.agents/skills/canvi && canvi skill > ~/.agents/skills/canvi/SKILL.md   # most harnesses
    mkdir -p ~/.claude/skills/canvi && canvi skill > ~/.claude/skills/canvi/SKILL.md   # Claude Code

Then:

    canvi publish report.html --msg "First draft"
    # id: k3f9x2…   version: 1   url: https://HOST.TAILNET.ts.net:8443/a/k3f9x2…

[`deploy.sh`](deploy.sh) does all of the above for the machines it names:
it builds for Linux and macOS, copies the binary, installs the skill in every
agent harness it finds, and runs `canvi` and `canvi node` as user services. It
also writes one rule into each harness's instructions file, so that agents use
Canvi as the canvas and not a hosted one; the rule and the folders are listed
in [`canvi/README.md`](canvi/README.md#run-it).

To try it on one machine with no tailnet, give it a stand-in identity:

    canvi serve --dev-user you@example.com --addr 127.0.0.1:7070
    CANVI_URL=http://127.0.0.1:7070 canvi publish report.html

## The command line

| | |
|---|---|
| `canvi publish FILE\|DIR [--id ID] [--msg M]` | publish a page, or a new version of one |
| `canvi edit ID PATH --old A --new B` | change one piece of text in a published file |
| `canvi new design\|slides\|doc\|sheet\|whiteboard --title T` | make one of the built-in kinds; prints how to fill it |
| `canvi get ID [PATH] [--dir D] [--v N]` | read an artifact, one file, or all of it into a folder |
| `canvi ls`, `canvi log ID`, `canvi restore ID N`, `canvi rm ID --yes` | list, history, bring back a version, delete |
| `canvi share ID [--access tailnet\|private] [--grant who=role] [--revoke who]` | who may see and do what |
| `canvi doc set\|get\|update\|ls\|load\|rm ID PATH` | the small JSON documents a page keeps its state in |
| `canvi comment ls\|add\|reply\|resolve\|send ID` | read and answer comment threads |
| `canvi events`, `canvi node`, `canvi doctor`, `canvi skill` | follow changes, deliver comments, check the setup, print the skill |

`canvi` alone prints the full list. [`canvi/SKILL.md`](canvi/SKILL.md) is what
an agent reads; it is the same text `canvi skill` prints.

## Security

The short version, with the detail in
[`canvi/README.md`](canvi/README.md#security):

- The server listens only on loopback and takes identity only from the header
  `tailscale serve` sets. No passwords, cookies or keys exist to leak.
- Private by default. What you were not given answers 404.
- A published page runs in a sandbox with no origin. Its only way out is a
  message to the viewer, which allows what that version declared and nothing
  else, and the server checks the viewer's role again.
- A comment reaches an agent only when an editor sends it, quoted, with each
  line signed by the login that wrote it.

In December 2026 it was tested by four attacking agent sessions, each with the
source and a server of its own: the network edge, access control, the browser
side, and the agent side. They reported 31 findings. Twenty-six are fixed, and
every fix in the code but one has an end-to-end test (the exception is a five-minute
deadline on uploads, which a test would have to wait out). The five that
remain are limits of the design, written down under
[Known limits](canvi/README.md#known-limits-stated-plainly).

## Tests

    cd canvi && go build -o canvi . && node test/e2e.mjs      # needs Node 22+ and chromium

There are no unit tests. All 49 tests start the real server, drive it with the
real command line as an agent would, and open real pages in headless Chromium
as a person would. Only the `t3` command is replaced by a stub.

## What is in this repository

- [`canvi/`](canvi/) is the program: about 2,100 lines of Go and 1,300 of
  JavaScript. [`canvi/README.md`](canvi/README.md) explains how it is put
  together.
- [`deploy.sh`](deploy.sh) builds it and installs it on the machines that use it.
- [`SCOPE.md`](SCOPE.md) is the original plan, and [`mockups/`](mockups/) the first mockups.
- [`research/claude-canvas-report.md`](research/claude-canvas-report.md)
  describes how the claude.ai canvas works, which this follows.
