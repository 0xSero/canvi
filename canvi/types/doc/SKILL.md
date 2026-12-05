# Document

A document is writing people read, comment on and edit in place: a memo, a
plan, a spec, notes. It is one file, `project/doc.html`, an HTML fragment. A
person types in the browser; you publish the same file.

```html
<h1>Moving the API to the new cluster</h1>
<p>We move in three steps over two weeks. Nothing changes for callers.</p>
<h2>Why now</h2>
<p>The old cluster's lease ends on <b>31 March</b>.</p>
<ul><li>Step one: mirror traffic</li><li>Step two: switch reads</li></ul>
<table><tr><th>Step</th><th>Owner</th></tr><tr><td>Mirror</td><td>Dana</td></tr></table>
```

- Use only content elements: `h1` (once, the title), `h2`, `h3`, `p`, `ul`,
  `ol`, `li`, `blockquote`, `pre`, `code`, `table`, `b`, `i`, `a`, `img`.
- No `<style>`, no classes, no inline styles, no scripts. The page styles it.
- Images go under `project/img/` and are referenced as `img/name.png`.

```
canvi new doc --title "Cluster move"           # prints the id
mkdir -p work/project                           # write work/project/doc.html
canvi publish work --id ID --msg "First draft"
```

To revise: `canvi get ID project/doc.html > work/project/doc.html` first
(people edit by hand), change it, publish again. For a small change:
`canvi edit ID project/doc.html --old "31 March" --new "30 April"`. If the
publish is refused because the document changed, read it again and redo your
change on the new text.

People comment on a passage from the viewer. When a thread is sent to you,
change the document, reply and resolve (see `canvi skill`).
