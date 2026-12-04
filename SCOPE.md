# Easel: a self-hosted canvas for the tailnet

> **Status, 2026-12-04:** this was the plan. What was built is in `easel/README.md`, which wins where they differ.
> Changed while building: files on disk instead of SQLite; identity from `tailscale serve` headers instead of an
> embedded tailnet node; command line plus skill instead of an MCP adapter; design artboards as static HTML in
> shadow roots instead of one iframe each. Deployed with `deploy.sh`; types built: design, slides, doc, sheet, whiteboard.


Working name: **Easel**. A self-hosted equivalent of the claude.ai canvas (Artifacts) that lives on the tailnet, is driven from T3 Code threads, and is built from a small set of primitives that agents can use directly.

Mockups: [mockups/easel-mockups.html](mockups/easel-mockups.html) (eight screens, opens in any browser).

**Revision 2.** Changes from the first draft:

- The system is now defined as nine primitives. Every feature is a combination of them.
- T3 Code is the chat. The separate Studio chat pane is dropped.
- The agent surface is a local command on each machine, with MCP as an adapter over it.
- The kernel moves from TypeScript to Go (reasons in section 7).

## 1. Design rules

1. **Nine primitives, nothing else in the kernel.** A feature that cannot be expressed with them means a primitive is wrong, not that the kernel needs a special case.
2. **One API.** The web shell, the CLI, the MCP adapter and the page runtime all call the same HTTP API. There are no private endpoints, so anything the product does, an agent can do.
3. **Immutable below, one mutable pointer above.** Content never changes in place. Only refs and docs move, and both move by compare-and-swap.
4. **Everything has an address.** If it can be named, it can be linked, embedded, copied or granted.
5. **Agents are ordinary clients.** No feature exists only for people or only for agents.

## 2. The primitives

| Primitive | What it is | Operations |
|---|---|---|
| **Blob** | Immutable bytes named by their SHA-256 | put, get, stat |
| **Version** | Immutable snapshot: a map of paths to blobs, a manifest (title, declared capabilities, base layer), a parent and an author | create, get, diff |
| **Ref** | The one mutable pointer per artifact, naming its current version | read, compare-and-swap |
| **Doc** | Versioned JSON document in a collection, scoped to an artifact or a user | get, list, query, set, update, delete, each pinned to a version |
| **Event** | Append-only log per artifact, read from a durable cursor | append, read since cursor, stream |
| **Grant** | Who (user, machine, session, or another artifact) may do what (role or capability) on which scope (artifact, doc path, port) | add, remove, check |
| **Port** | A named call the server performs on a page's behalf after a grant check | register, call |
| **Subscription** | An event filter joined to a sink: a live viewer, a T3 thread, a webhook | add, remove, list |
| **Address** | One URL scheme for everything: `/a/<id>`, `/a/<id>@<version>/<path>`, `/a/<id>/db/<collection>/<doc>`, `#<anchor>` | resolve |

### Features as combinations

| Feature | Built from |
|---|---|
| Publish, update, inline edits | Blob, Version, Ref |
| Version history, labels, restore, fork | Version, Ref, Doc |
| Refusing a publish over a newer version | Ref (compare-and-swap fails) |
| Live reload | Event (`ref.moved`), Subscription with a viewer sink |
| Comments, anchors, resolve | Doc in a reserved collection, Event, Address |
| Send to agent, watch | Doc change, Subscription with a thread sink |
| Sharing and roles | Grant |
| Gallery, pins | Query over Refs, Doc in the user's scope |
| Page database, live queries | Doc, Event, Grant on doc paths |
| Presence and cursors | Event (ephemeral channel), Doc with expiry |
| Assets | Blob, Doc |
| Page saves itself | Version, Ref, Grant |
| Ask a model, call tools, read project files | Port, Grant |
| Types | Version with a base layer, Ref |
| Embedding and reuse across artifacts | Address, Blob, Grant |

## 3. T3 Code wiring

### What is confirmed on this machine (T3 Code v0.1.13)

- Every agent shell has `T3CODE_THREAD_ID` and `T3CODE_CLI_PATH`.
- `t3 thread send <thread> <message>` queues a message as the thread's next turn without interrupting it. With `--wait --json --output-schema` it returns structured data.
- `t3 thread start <project> <message>` creates a thread, with provider and model options.
- `t3 thread show` returns the thread's `link`, provider and model.
- The `preview_open` tool opens a URL in a preview tab inside the thread.
- T3 runs five kinds of provider here (Claude, Codex, Cursor, Antigravity, pi), so the agent surface must not depend on any one of them.
- The desktop server listens on loopback only, and no T3 environments are linked. Nothing remote can reach a thread directly.
- Every tailnet machine is signed in as the same user and none are tagged, so Tailscale identity alone cannot tell machines or agents apart.

### The loop

1. **Publish.** The agent runs `easel publish`. The command reads `T3CODE_THREAD_ID` and the hostname, uploads blobs, creates a version and moves the ref. The version's author records user, machine, thread and provider.
2. **Show.** The command prints the URL. In T3 the agent then calls `preview_open` with it, so the artifact sits beside the thread. That is the canvas beside chat.
3. **React.** The kernel appends an event. Open viewers reload.
4. **Comment.** A person comments in the viewer and presses Send to agent. That is a doc change.
5. **Route.** A subscription created at publish time matches. Its sink is `t3-thread` with the machine and thread id from step 1.
6. **Deliver.** `easel node`, a small service on that machine, receives the event and runs `t3 thread send` locally. The message carries the artifact address, thread id and the comment text marked as data.
7. **Answer.** The agent edits, republishes, replies and resolves. Back to step 3.

### What T3 replaces

- **Chat.** T3 threads, on desktop and on the phone through T3's own remote access. Easel builds no chat UI.
- **Starting work from the gallery.** A "New" action calls `t3 thread start` through the node service.
- **Pages that drive agents.** A `t3` port lets a granted page send a message to its publishing thread and, with an output schema, get structured data back.

### To verify during phase 1

- The preview tab loads a tailnet HTTPS address.
- How each provider under T3 registers an extra MCP server. The CLI works regardless.
- `t3 thread send` called from a background service outside any thread.

## 4. Agent surface

One binary, `easel`, on every machine.

| Layer | What it is | Why |
|---|---|---|
| HTTP API | The primitives over HTTPS | The only source of truth |
| `easel` CLI | `publish`, `read`, `list`, `comments`, `db`, plus the raw primitives (`blob`, `version`, `ref`, `doc`, `events`, `sub`, `grant`) | Every provider has a shell, so every provider can use it |
| `easel mcp` | Local stdio MCP adapter exposing `Artifact`, `ArtifactComments` and `ArtifactData` with the same shapes as this session's tools | It must run locally: publishing takes file paths, and only a local process can read them and see the thread id |
| Skill and instructions | The page contract and the publish-then-preview habit, as a Claude skill and an `AGENTS.md` block for the others | Agents produce pages that fit the viewer without being told each time |
| `easel node` | Per-machine service: delivers events to T3 threads, starts threads, hosts machine-local ports (project files, local models) | The only way back into a loopback-only T3 server |

Principals: a request is identified by tailnet user and machine (from Tailscale), plus a session the CLI declares (T3 thread id, provider). On a single-user tailnet the declared session is trusted. Anyone signed in as a different tailnet user gets only the roles they were granted.

## 5. Combining

| What an agent wants | How |
|---|---|
| Reuse a file from another artifact | `files: {"lib/chart.js": {artifact, path, ver}}`. Same blob, nothing copied |
| Fork or remix | New ref pointing at an existing version |
| Embed one artifact in another | Nested sandboxed frame by address, pinned to a version or following the head. The inner page never gets more than the viewer's own grants |
| One page reads another's data | Grant the reading artifact `view` on the other's doc collection |
| Chain agents | A subscription on artifact A with a sink of thread B: A's publish wakes B |
| Build a new kind of artifact | Publish a type: an editor bundle plus an instructions file. Instances are versions layered on it and store only their own data |
| Build on the gallery itself | The gallery is a page over the same API, so an agent can make its own index, board or dashboard of artifacts |

## 6. Proving the wiring

- **Conformance tests per primitive**, run against the HTTP API: blob integrity, ref compare-and-swap under contention, doc version pins, event ordering and cursor resume, grant checks at every role.
- **Loop test:** publish from a thread, comment through the API, assert the thread wakes and a new version lands. Run per provider and per machine.
- **`easel doctor`** on each machine: tailnet reachability, identity as the server sees it, CLI and server versions, MCP adapter registered per provider, node service running, a wake round trip to a scratch thread.
- **Parity suite:** each row of the feature tables below gets one test named after it.

## 7. Architecture

- **One Go binary** for server, CLI, MCP adapter and node service. It cross-compiles to the x86 machines, the arm64 Sparks and the Macs, with no runtime to install. This replaces the first draft's TypeScript server.
- **Own tailnet identity.** The server joins the tailnet as a node named `easel` through Tailscale's embedded library. That gives the address `https://easel.tailadb2c1.ts.net`, automatic certificates, and the caller's user and machine on every request. It needs one approval when the node first joins.
- **Storage:** SQLite for versions, refs, docs, events, grants and subscriptions. Blobs on disk by hash. Backup is one directory.
- **Host:** `sero-omarchy`, data on `/mnt/nvx/easel`.
- **Shell and page runtime:** TypeScript in the browser, calling the public API only.
- **Content frame:** each artifact renders in a sandboxed frame with a strict CSP (script CDN allow-list, no other network). The runtime bridges `claude.use()` to the shell, which checks grants and calls the API.
- **Origin isolation:** a `ts.net` name has no wildcard subdomains, so v1 uses an opaque-origin sandbox with server-backed storage per artifact and viewer. A domain you own with a wildcard record gives true per-artifact origins.

## 8. Feature inventory

Taken from the Artifact tool contract in this session (runtime contract 0.2.101), the seven published types and the capability type definitions.

### Publishing

| Feature | Behaviour to match | Phase |
|---|---|---|
| Publish, update in place, inline edits | Private by default; same link on update; edits apply all or nothing | 0, 1 |
| Multi-file artifacts | `files` map, `null` removes, files left out are kept, copy from another artifact | 0 |
| Limits | 16 MB page and text files, 15 MB binaries, 255 files / 64 MB per publish, 511 files / 256 MB per version | 0 |
| Versions | Every publish is a version; label; restore; diff | 0, 2 |
| Conflict handling | Refused over a newer version, with the live version handed back; `force` discards | 0 |
| Read, list, delete | Page or single files; mine, shared, files, assets, types | 0, 1 |
| Page contract | Title, theme tokens, light and dark, script allow-list, phone width | 1 |
| Gallery, pins, open | Recent first; title, description, icon, thumbnail | 2 |

### Collaboration

| Feature | Behaviour to match | Phase |
|---|---|---|
| Sharing | Private, invited tailnet users, anyone on the tailnet, public link through Funnel (off by default) | 2 |
| Roles | Viewer, Commenter, Contributor, Editor, Owner | 0, 2 |
| Comments | Threads anchored to elements or text; reply, resolve, reopen | 2 |
| Send to agent, watch | Activated threads wake the publishing session, which replies and resolves | 1 |

### Runtime capabilities

Pages call `claude.use(name)` and get a namespace or `null`, so pages written for claude.ai run unchanged.

| Capability | Built from | Phase |
|---|---|---|
| `artifact` (`self`): page republishes itself | Version, Ref, Grant | 3 |
| `db`: documents, queries, live snapshots, path rules, private per-user subtree | Doc, Event, Grant | 3 |
| `user`: who is viewing, role checks, profiles | Grant, tailnet identity | 3 |
| `room`: presence, cursors, ephemeral events | Event | 3 |
| `assets`: upload and serve files | Blob, Doc | 3 |
| `comments`: open the composer, custom anchors | Doc, Address | 3 |
| `downloads`, `permissions` | Browser, Grant | 3 |
| `sample`: ask a model | Port to the Claude API or a local model server | 3 |
| `mcp`: call MCP tools | Port to MCP servers registered on the host or a machine | 4 |
| `files`: read project files | Port on `easel node` | 4 |
| `t3` (Easel addition): message the publishing thread | Port on `easel node` | 4 |
| `tts`, `dictation` | Port to local speech models | 6 |
| `desktop` | Installable web app only | 6 |

### Types

| Type | Build approach | Size |
|---|---|---|
| Type system | Layered versions, registry, instructions returned on create | M |
| Whiteboard | Open-source canvas library | L |
| Design | Custom editor: artboards, pages, notes, properties, export | XL |
| Slides | Custom renderer, .pptx and PDF export | L |
| Docs | Open-source editor core with a sync layer | L |
| Sheets | Open-source spreadsheet engine | L |
| Data | Page template plus query sources | M |
| Design System | Reference browser plus token install | M |

## 9. What will differ from claude.ai

- Tailscale users and machines replace accounts and organisations.
- Chat is T3 Code, not a built-in pane.
- Type editors are reimplementations with their own file formats.
- `desktop` is reduced to an installable web app.
- `sample` answers come from whichever model the owner routes to.

## 10. Phases

Sizes are relative: S, M, L, XL.

| Phase | Delivers | Size |
|---|---|---|
| 0. Kernel | The nine primitives, the HTTP API, a bare viewer route, conformance tests | L |
| 1. Agent wiring | `easel` CLI, MCP adapter, skill, `easel node`, subscriptions to T3 threads, `easel doctor`, the loop test on every machine | L |
| 2. Shell | Gallery, viewer, versions, comments, sharing, built on the public API only | L |
| 3. Runtime | `claude.use()` and the capabilities that map to primitives, plus `sample` | XL |
| 4. Composition | Cross-artifact files and embeds, artifact-to-artifact grants, type system, `mcp`, `files` and `t3` ports | L |
| 5. Type editors | Whiteboard first, then one at a time | XL |
| 6. Extras | Speech, installable app, public links, export formats | M |

After phase 1 an agent in any T3 thread on any machine can publish, see the page beside the thread, and be woken by a comment. That is the point at which the wiring is proven end to end.

## 11. Open decisions

| Decision | Recommended | Alternative |
|---|---|---|
| Host | `sero-omarchy` | `spark-2384` |
| Kernel language | Go, for one binary on every architecture and its own tailnet identity | TypeScript on Node behind `tailscale serve`, at the cost of a runtime per machine and a port in the URL |
| Per-artifact origins | Opaque sandbox with server-backed storage | Wildcard domain you own |
| Model behind `sample` | Claude API by default, local model server selectable per artifact | Local only |
| First type editor | Whiteboard | Design |
| Name | Easel | Anything else; it appears in the URL and the command |
