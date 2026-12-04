# Whiteboard

A whiteboard is notes, boxes, text and arrows that people rearrange together:
a brainstorm, a retro, a flowchart, an architecture sketch. People drag shapes,
double-click to write, and connect them with arrows. Nothing is published as
files: every shape is a document in the `shapes` collection, so changes appear
live for everyone and you draw with `easel doc`.

```json
{"api":    {"kind": "box",  "x": 0,   "y": 0,   "w": 180, "text": "API"},
 "db":     {"kind": "box",  "x": 320, "y": 0,   "w": 180, "text": "Database"},
 "a1":     {"kind": "arrow", "from": "api", "to": "db"},
 "risk":   {"kind": "note", "x": 320, "y": 140, "w": 180, "text": "Single writer today", "fill": "pink"},
 "title":  {"kind": "text", "x": 0,   "y": -70, "w": 400, "text": "Request path"}}
```

- `kind`: `note` (a sticky), `box` (a bordered box for diagrams), `text` (a
  heading with no background) or `arrow` (from one shape id to another).
- `x`, `y`, `w` are canvas pixels; `h` is optional (shapes grow to fit text).
- `fill`: yellow, blue, green, pink, gray or white.
- Leave at least 80 px between shapes. Lay flows out left to right or top to
  bottom so arrows do not cross; group notes in columns under a `text` title.

```
easel new whiteboard --title "Request path"     # prints the id
easel doc load ID shapes shapes.json            # the object above: {"id": {...}, ...}
```

To move or reword one shape: `easel doc update ID shapes/api '{"text":"Gateway"}'`.
To see what people added or moved: `easel doc ls ID shapes`. To remove one:
`easel doc rm ID shapes/risk` (remove its arrows too). Give shapes short ids
you can refer to in arrows. Anyone with the `interact` role can edit; share it
that way when asked: `easel share ID --grant login=interact`.
