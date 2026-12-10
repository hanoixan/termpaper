"""Layout guards for example pages that jsdom cannot lay out."""
import re
from pathlib import Path

EXAMPLES = Path(__file__).resolve().parents[3] / "examples"


def test_sysmon_charts_can_shrink_as_well_as_grow():
    # A flex item's min-width is auto: the canvas's drawn width, so without
    # min-width: 0 the charts widen with the pane but never narrow again.
    source = (EXAMPLES / "pages" / "sysmon.html").read_text(encoding="utf-8")
    rule = re.search(r"canvas\s*\{([^}]*)\}", source)
    assert rule is not None
    declarations = {d.split(":")[0].strip(): d.split(":")[1].strip() for d in rule.group(1).split(";") if ":" in d}
    assert declarations.get("flex") == "1"
    assert declarations.get("min-width") == "0"
