# Sheet

A sheet is a grid people fill in together: a budget, a tracker, a list of
records. People type in cells, sort by a column, and download CSV. Nothing is
published as files: the data is documents, so edits appear live for everyone
and you change it with `canvi doc`.

- `meta/sheet` holds the column names: `{"cols": ["Item", "Cost", "Qty", "Total"]}`.
  Columns are lettered A, B, C… in that order (26 at most).
- `rows/<id>` is one row: `{"pos": 1, "a": "Lamp", "b": 20, "c": 2, "d": "=B1*C1"}`.
  `pos` orders the rows (row 1 has the smallest `pos`); `a`, `b`, `c`… are the
  cells of columns A, B, C… Leave a cell out to keep it empty.
- Numbers are JSON numbers, not strings. A string starting with `=` is a
  formula: `+ - * /`, brackets, cell references (`B2`), and `SUM`, `AVG`,
  `MIN`, `MAX`, `COUNT` over cells and ranges (`=SUM(B1:B9)`). References use
  the row's position, so keep `pos` values 1, 2, 3… when formulas refer to rows.

```
canvi new sheet --title "Trip budget"                      # prints the id
canvi doc set ID meta/sheet '{"cols":["Item","Cost","Qty","Total"]}'
canvi doc load ID rows rows.json                           # {"r1": {"pos":1,"a":"Flights","b":420,"c":2,"d":"=B1*C1"}, ...}
```

To change one cell without touching the rest of its row:
`canvi doc update ID rows/r1 '{"b": 450}'`. To read what people entered:
`canvi doc ls ID rows`. To remove a row: `canvi doc rm ID rows/r1`.

Give rows short stable ids (`r1`, `r2`…). Put totals in a last row with
formulas rather than computing them yourself, so they stay right when people
edit. Anyone with the `interact` role can fill it in; share it that way when
asked: `canvi share ID --grant login=interact`.
