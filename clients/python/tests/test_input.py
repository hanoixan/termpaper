"""Input to pages (RFC 7.4): the page keys, the filter, routes, the page's answer and typed keys in order."""
import asyncio
import base64
import io
import json
import threading
from pathlib import Path

import pytest
from fake_terminal import FakeTerminal
from termpaper import Input, InputEvent, Route, Termpaper


def connect():
    term = FakeTerminal("y")
    tp = Termpaper.__new__(Termpaper)
    term.client = tp
    tp.__init__(out=term, stdin=io.StringIO(""), heartbeat=None)
    typed: list[str] = []
    tp._input_cb = typed.append  # on_input's callback, without a reader thread
    tp.raised = []  # signal keys raised (no real signal in a test)
    tp._raise_key = lambda ch: tp.raised.append(ch) or True
    return term, tp, typed


def ie(tp, n, kind="k", item="i=1", **event):
    payload = base64.b64encode(json.dumps(event).encode()).decode()
    tp._frame(f"ie;k={tp._k};{item};n={n};t={kind}:{payload}")


def ia(tp, n, c):
    tp._frame(f"ia;k={tp._k};n={n};c={c}")


def routes(term):
    return [b for b in term.bodies if b.startswith("ir;")]


VECTORS = json.loads((Path(__file__).resolve().parents[3] / "fixtures" / "1338" / "page-input.json").read_text(encoding="utf-8"))
_FLAGS = {"k": Input.KEY, "m": Input.MOVE, "b": Input.BUTTON, "w": Input.WHEEL}


@pytest.mark.parametrize("v", VECTORS["pageKeys"], ids=lambda v: v["body"])
def test_page_keys_vectors(v):
    term, tp, _ = connect()
    o = v["options"]
    kwargs = {"focus": o.get("focus", "first"), "lifetime": o.get("lifetime", "f")}
    if "accepts" in o:
        accepts = Input.NONE
        for letter in o["accepts"]:
            accepts |= _FLAGS[letter]
        kwargs["accepts"] = accepts
    if o.get("filter"):
        kwargs["input_filter"] = lambda ev: Route.PAGE
    kwargs["signal_keys"] = o["signalKeys"]
    if v["cmd"] == "c":
        tp.content(v["id"], "<p>", cb=0, **kwargs)
    else:
        tp.canvas(v["id"], "<p>", 8, 8, **kwargs)
    assert term.bodies[-1] == v["body"]


@pytest.mark.parametrize("v", VECTORS["events"], ids=lambda v: v["name"])
def test_event_vectors(v):
    term, tp, _ = connect()
    got = []
    want = v["event"]
    if want["canvas"]:
        tp.canvas(want["item"], "<p>", 8, 8, input_filter=got.append)
    else:
        tp.content(want["item"], "<p>", cb=0, input_filter=got.append)
    tp._frame(v["body"])
    ev = got[0]
    for key, value in want.items():
        assert getattr(ev, key) == value, key


def test_pages_declare_their_input_only_where_it_differs_from_the_defaults():
    term, tp, _ = connect()
    tp.content(1, "<p>", cb=0)
    tp.content(2, "<p>", cb=0, focus="modal")
    tp.content(3, "<p>", cb=0, accepts=Input.KEY | Input.BUTTON, input_filter=lambda ev: Route.PAGE)
    tp.canvas(4, "<p>", 8, 8, accepts=Input.NONE)
    assert [b for b in term.bodies if b.startswith(("c;", "cv;"))] == [
        "c;k=1;i=1;cb=0:PHA+", "c;k=1;i=2;cb=0;fo=m:PHA+", "c;k=1;i=3;cb=0;ac=kb;rf:PHA+", "cv;k=1;v=4;w=8;h=8;ac=0:PHA+",
    ]
    with pytest.raises(ValueError):
        tp.content(5, "<p>", focus="sideways")
    with pytest.raises(TypeError):
        tp.content(5, "<p>", accepts="kb")


def test_an_output_only_scope_never_asks_to_route():
    out = io.StringIO()
    tp = Termpaper(interactive=False, out=out)
    tp.content(0, "<b>hi</b>", cb=0, input_filter=lambda ev: Route.PAGE)
    assert ";rf" not in out.getvalue()


def test_the_scope_filter_applies_to_pages_made_after_it():
    term, tp, _ = connect()
    tp.content(1, "<p>", cb=0)

    @tp.input_filter
    def route(ev):
        return Route.PAGE

    tp.content(2, "<p>", cb=0)
    assert [";rf" in b for b in term.bodies if b.startswith("c;")] == [False, True]


def test_the_filter_routes_each_event_and_an_unclaimed_key_is_typed():
    term, tp, typed = connect()
    seen = []

    def route(ev):
        seen.append((ev.kind, ev.key, ev.item, ev.canvas))
        return Route.CONSOLE if ev.ctrl else Route.PAGE

    tp.content(1, "<p>", cb=0, input_filter=route)
    ie(tp, 1, key="a", typed="a")
    ie(tp, 2, key="c", ctrl=True, typed="\x03")
    assert routes(term) == ["ir;k=1;n=1;r=p", "ir;k=1;n=2;r=c"]
    assert typed == []  # Ctrl+C waits behind "a", still offered to the page
    ia(tp, 1, "n")
    # Ctrl+C routed to the console does what the system would: raised, not typed (RFC 7.4).
    assert typed == ["a"]
    assert tp.raised == ["\x03"]
    assert seen == [("key", "a", 1, False), ("key", "c", 1, False)]


def test_a_claimed_key_is_not_typed_and_drop_types_nothing():
    term, tp, typed = connect()
    tp.content(1, "<p>", cb=0, input_filter=lambda ev: Route.DROP if ev.key == "x" else None)
    ie(tp, 1, key="a", typed="a")
    ie(tp, 2, key="x", typed="x")
    ia(tp, 1, "y")
    assert routes(term) == ["ir;k=1;n=1;r=p", "ir;k=1;n=2;r=d"]
    assert typed == []


def test_on_claimed_takes_the_event_and_runs_when_the_page_answers():
    term, tp, typed = connect()
    answers = []

    def route(ev):
        ev.on_claimed(lambda claimed: answers.append((ev.key, claimed)))
        return Route.PAGE

    tp.content(1, "<p>", cb=0, input_filter=route)
    ie(tp, 1, key="a", typed="a")
    ie(tp, 2, key="b", typed="b")
    ia(tp, 1, "y")
    ia(tp, 2, "t")
    assert answers == [("a", True), ("b", False)]
    assert typed == []  # taken: typing is the program's


def test_as_typed_types_a_taken_key():
    term, tp, typed = connect()

    def route(ev):
        ev.on_claimed(lambda claimed: None if claimed else ev.as_typed())
        return Route.PAGE

    tp.content(1, "<p>", cb=0, input_filter=route)
    ie(tp, 1, key="ArrowUp", typed="\x1b[A")
    ia(tp, 1, "n")
    assert typed == ["\x1b", "[", "A"]


def test_claimed_waits_on_another_thread_and_refuses_the_reader_thread():
    term, tp, typed = connect()
    taken: list[InputEvent] = []
    errors = []

    def route(ev):
        taken.append(ev.take())
        try:
            ev.claimed(0)
        except RuntimeError as err:
            errors.append(err)
        return Route.PAGE

    tp.content(1, "<p>", cb=0, input_filter=route)
    ie(tp, 1, kind="b", type="down", x=3, y=4, button=0, t=7)
    ev = taken[0]
    assert errors  # this test's thread plays the reader: a wait here would never end
    early = []
    early_waiter = threading.Thread(target=lambda: early.append(ev.claimed(0.01)))
    early_waiter.start()
    early_waiter.join()
    assert early == [None]
    result = []
    waiter = threading.Thread(target=lambda: result.append(ev.claimed(2)))
    waiter.start()
    ia(tp, 1, "y")
    waiter.join()
    assert result == [True]
    assert (ev.kind, ev.type, ev.x, ev.y, ev.texture) == ("button", "down", 3.0, 4.0, 7)
    assert ev.future.result(0) is True


def test_take_outside_the_filter_is_refused():
    term, tp, _ = connect()
    got = []
    tp.content(1, "<p>", cb=0, input_filter=lambda ev: got.append(ev))
    ie(tp, 1, key="a", typed="a")
    with pytest.raises(RuntimeError):
        got[0].take()


def test_the_future_serves_asyncio():
    term, tp, _ = connect()
    got = []
    tp.content(1, "<p>", cb=0, input_filter=lambda ev: got.append(ev.take()))
    ie(tp, 1, kind="w", x=1, y=1, dx=0, dy=120, mode=0)
    ia(tp, 1, "n")

    async def main():
        return await asyncio.wrap_future(got[0].future)

    assert asyncio.run(main()) is False


def test_a_filter_that_fails_or_returns_nonsense_sends_the_event_to_the_page(capsys):
    term, tp, _ = connect()
    tp.content(1, "<p>", cb=0, input_filter=lambda ev: 1 / 0)
    tp.content(2, "<p>", cb=0, input_filter=lambda ev: "console")
    ie(tp, 1, key="a", typed="a")
    ie(tp, 2, item="i=2", key="b", typed="b")
    assert routes(term) == ["ir;k=1;n=1;r=p", "ir;k=1;n=2;r=p"]
    assert "input filter failed" in capsys.readouterr().err


def test_a_rebuild_types_the_keys_still_waiting():
    term, tp, typed = connect()
    tp.content(1, "<p>", cb=0, input_filter=lambda ev: Route.PAGE)
    ie(tp, 1, key="a", typed="a")
    term.lapsed = True
    tp._beat()
    tp._service()
    assert typed == ["a"]


def test_ignores_events_for_another_scope_and_malformed_ones():
    term, tp, typed = connect()
    tp.content(1, "<p>", cb=0, input_filter=lambda ev: Route.PAGE)
    tp._frame("ie;k=zz;i=1;n=1;t=k:" + base64.b64encode(b'{"key":"a"}').decode())
    tp._frame(f"ie;k={tp._k};i=1;n=x;t=k:" + base64.b64encode(b'{"key":"a"}').decode())
    tp._frame(f"ie;k={tp._k};i=1;n=1;t=q:" + base64.b64encode(b'{"key":"a"}').decode())
    tp._frame(f"ie;k={tp._k};i=1;n=1;t=k:bm90IGpzb24=")
    assert routes(term) == []


def test_a_rebuild_on_another_thread_leaves_the_typing_to_the_reader_thread():
    """on_input is only ever called by the thread reading the terminal (here, this test's)."""
    term, tp, _ = connect()
    callers = []
    tp._input_cb = lambda ch: callers.append((ch, threading.get_ident()))
    tp.content(1, "<p>", cb=0, input_filter=lambda ev: Route.PAGE)
    ie(tp, 1, key="a", typed="a")
    other = threading.Thread(target=tp._settle_inputs)
    other.start()
    other.join()
    assert callers == []  # moved aside, not typed from the other thread
    tp._frame(f"hr;k={tp._k};y;f=0;cs=y")  # the reader's next message
    assert callers == [("a", threading.get_ident())]


def test_close_types_the_keys_still_waiting_once_the_reader_is_gone():
    term, tp, typed = connect()
    tp.content(1, "<p>", cb=0, input_filter=lambda ev: Route.PAGE)
    ie(tp, 1, key="a", typed="a")
    tp.close()
    assert typed == ["a"]


def test_a_failing_on_input_loses_no_other_key(capsys):
    """A callback that raises on one character, and the keys after it are still typed."""
    term, tp, _ = connect()
    got = []

    def on_input(ch):
        if ch == "[":
            raise ValueError("boom")
        got.append(ch)

    tp._input_cb = on_input
    tp.content(1, "<p>", cb=0, input_filter=lambda ev: Route.PAGE)
    ie(tp, 1, key="ArrowUp", typed="\u001b[A")
    ie(tp, 2, key="b", typed="b")
    ia(tp, 2, "n")
    ia(tp, 1, "n")
    assert got == ["\u001b", "A", "b"]
    assert "callback failed" in capsys.readouterr().err


def test_fields_of_the_wrong_type_take_their_defaults():
    """An event with a field of the wrong type is still routed, never lost."""
    term, tp, _ = connect()
    got = []
    tp.content(1, "<p>", cb=0, input_filter=got.append)
    ie(tp, 1, kind="b", type=5, x="abc", y=[1], button="1.5", buttons=None, t=True, alt="yes", dy={"a": 1})
    assert routes(term) == ["ir;k=1;n=1;r=p"]
    ev = got[0]
    assert (ev.type, ev.x, ev.y, ev.button, ev.buttons, ev.texture, ev.alt, ev.dy) == ("", 0.0, 0.0, 0, 0, None, False, 0.0)


# ---- Ctrl+C: offered like any key; unclaimed, it interrupts as usual -------------------------------------


def test_a_page_that_claims_ctrl_c_keeps_the_program_running():
    term, tp, typed = connect()
    tp.content(1, "<p>", cb=0, input_filter=lambda ev: Route.PAGE)
    ie(tp, 1, key="c", ctrl=True, typed="\x03")
    ia(tp, 1, "y")
    assert tp.raised == [] and typed == []


def test_ctrl_c_the_page_leaves_is_raised_and_one_dropped_is_not():
    term, tp, typed = connect()
    tp.content(1, "<p>", cb=0, input_filter=lambda ev: Route.DROP if ev.shift else Route.PAGE)
    ie(tp, 1, key="c", ctrl=True, typed="\x03")
    ia(tp, 1, "n")
    ie(tp, 2, key="C", ctrl=True, shift=True, typed="\x03")
    assert tp.raised == ["\x03"] and typed == []


def test_signals_are_off_only_while_a_first_focus_page_takes_keys():
    term, tp, typed = connect()
    assert not tp._signals_off
    tp.content(1, "<p>", cb=0, accepts=Input.MOVE | Input.BUTTON)
    tp.content(2, "<p>", cb=0, focus="modal")
    assert not tp._signals_off
    tp.content(3, "<p>", cb=0)
    assert tp._signals_off
    tp._frame(f"e;k={tp._k};i=3")  # the terminal ended it
    assert not tp._signals_off
    tp.canvas(4, "<p>", 8, 8)
    assert tp._signals_off
    tp.release_canvas(4)
    assert not tp._signals_off
    tp.content(5, "<p>", cb=0)
    tp.close()
    assert not tp._signals_off


def test_a_signal_key_read_as_a_byte_is_raised_only_while_signals_are_off():
    term, tp, typed = connect()
    tp._text("\x03")
    assert typed == ["\x03"] and tp.raised == []  # signals on: a byte that came anyway is typed
    tp.content(1, "<p>", cb=0)
    tp._text("\x03")
    tp._text("x")
    assert typed == ["\x03", "x"] and tp.raised == ["\x03"]


def test_an_output_only_scope_leaves_the_signals_alone():
    out = io.StringIO()
    tp = Termpaper(interactive=False, out=out)
    tp.content(0, "<p>", cb=0)
    assert not tp._signals_off


def test_infinite_and_nan_numbers_take_their_defaults():
    """JSON's Infinity and NaN, which json.loads accepts, never raise."""
    term, tp, _ = connect()
    got = []
    tp.content(1, "<p>", cb=0, input_filter=got.append)
    ie(tp, 1, kind="w", x=float("inf"), y=float("nan"), dx=float("-inf"), dy=1.0, mode=float("inf"))
    ev = got[0]
    assert (ev.x, ev.y, ev.dx, ev.dy, ev.mode) == (0.0, 0.0, 0.0, 1.0, 0)


@pytest.mark.skipif(__import__("sys").platform != "win32", reason="Windows' console")
def test_ctrl_c_is_raised_to_the_whole_console_on_windows(monkeypatch):
    """A Ctrl+C no page keeps goes to every process on the console (a child the program waits on
    too), as a Ctrl+C there would, not only to this process."""
    import signal
    import termpaper.client as client
    sent, raised = [], []
    monkeypatch.setattr(client, "_console_ctrl_c", lambda: sent.append(1) or True)
    monkeypatch.setattr(signal, "raise_signal", raised.append)
    tp = Termpaper.__new__(Termpaper)
    assert Termpaper._raise_key(tp, "\x03") is True
    assert sent == [1] and raised == []
    monkeypatch.setattr(client, "_console_ctrl_c", lambda: False)  # a console that will not: this process, then
    assert Termpaper._raise_key(tp, "\x03") is True
    assert raised == [signal.SIGINT]


def test_a_ctrl_c_waiting_at_close_is_raised_after_close_has_given_everything_back():
    """A Ctrl+C still waiting for its page when close() settles it is held, and raised once close()
    has typed the keys after it and given the exit handlers back; never inside the settlement."""
    term, tp, typed = connect()
    order = []
    tp._raise_key = lambda ch: order.append(("raised", ch)) or True
    given_back = tp._give_back_exit_signals
    tp._give_back_exit_signals = lambda: (order.append(("given back",)), given_back())[1]
    tp._input_cb = lambda ch: order.append(("typed", ch))
    tp.content(1, "<p>", cb=0, input_filter=lambda ev: Route.PAGE)
    ie(tp, 1, key="c", ctrl=True, typed="\x03")
    ie(tp, 2, key="a", typed="a")
    tp.close()
    assert order == [("typed", "a"), ("given back",), ("raised", "\x03")]


def test_an_answer_whose_number_is_not_a_plain_decimal_settles_nothing():
    # RFC 3.2: no leading zeros, as ie's n is read.
    term, tp, typed = connect()
    tp.content(1, "<p>", cb=0, input_filter=lambda ev: Route.PAGE)
    ie(tp, 1, key="a", typed="a")
    ia(tp, "01", "n")
    assert typed == []
    ia(tp, 1, "n")
    assert typed == ["a"]
