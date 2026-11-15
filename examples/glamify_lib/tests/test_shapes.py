from glamify_lib.shapes import find, parse_stats
from glamify_lib.vt import Screen


def screen(text: str, cols: int = 80) -> Screen:
    lines = text.split("\n")
    s = Screen(len(lines) + 1, cols)
    s.feed("\r\n".join(lines))
    return s


def kinds(s: Screen) -> list[str]:
    return [g.kind for g in find(s, range(s.rows))]


LS = """$ ls -la
total 24
drwxr-xr-x  4 sean sean 4096 Nov 14 10:01 .
drwxr-xr-x 12 sean sean 4096 Nov 13 09:12 ..
-rw-r--r--  1 sean sean  220 Nov 14 10:01 .bashrc
-rw-r--r--  1 sean sean 8812 Nov 12 18:40 notes.txt
-rwxr-xr-x  1 sean sean 1337 Nov 11 07:05 run.sh"""


def test_ls_is_a_table_without_the_prompt():
    regions = find(screen(LS), range(8))
    assert [g.kind for g in regions] == ["table"]
    table = regions[0]
    assert table.top == 2 and table.rows == 5
    types = [f["type"] for f in table.model["fields"]]
    assert "number" in types and "clock" in types
    size = types.index("number", 2)
    assert table.model["fields"][size]["max"] == 8812


def test_a_prompt_under_the_table_is_left_out():
    s = screen(LS + "\n$ ")
    [table] = find(s, range(s.rows))
    assert table.top == 2 and table.rows == 5


def test_ps_header_is_found():
    s = screen("""  PID TTY          TIME CMD
  412 pts/0    00:00:00 bash
  977 pts/0    00:00:01 python3
 1022 pts/0    00:00:00 ps""")
    [table] = find(s, range(s.rows))
    assert table.kind == "table" and table.model["header"] and table.top == 0


def test_free_text_is_not_a_table():
    s = screen("""The quick brown fox jumps over the lazy dog and
keeps running far away from the farmer who is
not amused at all by any of this nonsense now""")
    assert kinds(s) == []


def test_tree():
    s = screen(""".
├── src
│   ├── main.py
│   └── util.py
└── README.md""")
    [tree] = find(s, range(s.rows))
    assert tree.kind == "tree" and tree.model["root"] == "."
    assert [i["depth"] for i in tree.model["items"]] == [0, 1, 1, 0]


def test_graph():
    s = screen("""* 1a2b3c4 (HEAD -> main, origin/main) Fix the thing
*   5d6e7f8 Merge branch 'x'
|\\
| * 9a8b7c6 Add x
|/
* 0f1e2d3 First""")
    [graph] = find(s, range(s.rows))
    assert graph.kind == "graph" and graph.rows == 6
    first = graph.model["rows"][0]
    assert first["hash"] == "1a2b3c4" and first["refs"] == ["HEAD -> main", "origin/main"]
    assert first["text"] == "Fix the thing"


def test_a_wrapped_line_stays_in_its_graph():
    s = screen("""* 1a2b3c4 First line of a message that is far too long for this narrow screen
* 5d6e7f8 Second
* 0f1e2d3 Third""", cols=40)
    [graph] = find(s, range(s.rows))
    assert graph.kind == "graph" and graph.rows == 4
    assert [bool(e.get("cont")) for e in graph.model["rows"]] == [False, True, False, False]


def test_a_wrapped_row_rides_along_in_its_table():
    s = screen("""Filesystem  Size  Used Avail Use% Mounted on
none         32G     0   32G   0% /usr/lib/modules/6.18.33.2-microsoft-standard-WSL2
drivers     931G  855G   77G  92% /usr/lib/wsl/drivers
/dev/sdd    251G  144G   95G  61% /""", cols=60)
    [table] = find(s, range(s.rows))
    assert table.top == 0 and table.rows == 5 and table.cols == 60
    assert "cont" in table.model["rows"][2]


def test_box_diagram():
    s = screen("""┌───────┐     ┌──────┐
│ shell │ ──▶ │ pane │
└───────┘     └──────┘""")
    [d] = find(s, range(s.rows))
    assert d.kind == "diagram" and (d.top, d.left, d.rows) == (0, 0, 3)


def test_ascii_box():
    s = screen("""+------+
| box  |
+------+""")
    assert kinds(s) == ["diagram"]


def test_meter_and_stats():
    s = screen("""  CPU[|||||||||        45.2%]
MiB Mem :  15904.4 total,  14000.1 free,   1200.0 used""")
    regions = find(s, range(s.rows))
    assert [g.kind for g in regions] == ["meter", "stats"]
    assert abs(regions[0].model["frac"] - 0.452) < 1e-9


def test_parse_stats():
    segs = parse_stats("%Cpu(s):  0.3 us,  0.2 sy,  99.5 id")
    assert segs[0]["label"] == "%Cpu(s)" and [i["unit"] for i in segs[0]["items"]] == ["us", "sy", "id"]
    assert parse_stats("just: words here") is None


def test_bars_and_spark():
    s = screen("""a ████████▌
b ███
c █████▏
trend ▁▂▃▅▇█▇▅""")
    regions = find(s, range(s.rows))
    assert [g.kind for g in regions] == ["bars", "spark"]
    assert regions[0].model["values"] == [8.5, 3.0, 5.125]


def test_skip_rows():
    s = screen(LS)
    assert find(s, range(8), skip_rows={2, 3, 4, 5, 6}) == []
