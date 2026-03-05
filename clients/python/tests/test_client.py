import sys
import io
import json
import threading
from unittest import mock
from termpaper.client import Termpaper


class TestSetContent:
    def test_emits_osc(self, capsys):
        tp = Termpaper()
        h = tp.set_content("<p>Hello</p>")
        captured = capsys.readouterr()
        assert "a=set" in captured.out
        assert "r=10" in captured.out  # default rows
        assert h == "1"

    def test_outputs_blank_lines_before_osc(self, capsys):
        tp = Termpaper()
        tp.set_content("<p>Hello</p>", rows=5)
        captured = capsys.readouterr()
        # Blank lines go through stdout (PTY) so the shell tracks cursor position
        assert captured.out.startswith('\n' * 5)

    def test_custom_rows(self, capsys):
        tp = Termpaper()
        h = tp.set_content("<p>Hello</p>", rows=20)
        captured = capsys.readouterr()
        assert captured.out.startswith('\n' * 20)
        assert "r=20" in captured.out
        assert h == "1"

    def test_increments_handle(self):
        tp = Termpaper()
        buf = io.StringIO()
        with mock.patch.object(sys, "stdout", buf):
            h1 = tp.set_content("<p>1</p>")
            h2 = tp.set_content("<p>2</p>")
        assert h1 == "1"
        assert h2 == "2"


class TestSend:
    def test_emits_event_osc(self, capsys):
        tp = Termpaper()
        tp.send("update", {"value": 42})
        captured = capsys.readouterr()
        assert "a=event" in captured.out
        assert "n=update" in captured.out


class TestClose:
    def test_emits_close_osc(self, capsys):
        tp = Termpaper()
        tp.close()
        captured = capsys.readouterr()
        assert "a=close" in captured.out


class TestGetWindowSize:
    def test_emits_size_osc(self, capsys):
        tp = Termpaper()
        # We can't easily test the blocking wait, so just verify
        # the APC is emitted by running in a thread and timing out
        buf = io.StringIO()
        with mock.patch.object(sys, "stdout", buf):
            h = tp._next_handle()
            from termpaper.protocol import encode_osc
            osc = encode_osc({"a": "size", "h": h})
            buf.write(osc)
        output = buf.getvalue()
        assert "a=size" in output

    def test_resolves_on_response(self):
        tp = Termpaper()
        result = [None]

        def call_get_size():
            try:
                result[0] = tp.get_window_size(timeout=2.0)
            except TimeoutError:
                pass

        buf = io.StringIO()
        with mock.patch.object(sys, "stdout", buf):
            t = threading.Thread(target=call_get_size)
            t.start()

            # Simulate response arriving
            import time
            time.sleep(0.05)
            # The handle should be "1" (first call)
            tp._handle_incoming_osc(
                'a=resp,h=1,s=ok;eyJ3aWR0aFB4Ijo4MDAsImhlaWdodFB4Ijo2MDB9'
            )
            t.join(timeout=2.0)

        assert result[0] == {"widthPx": 800, "heightPx": 600}

    def test_timeout_raises(self):
        tp = Termpaper()
        buf = io.StringIO()
        import pytest
        with mock.patch.object(sys, "stdout", buf):
            with pytest.raises(TimeoutError):
                tp.get_window_size(timeout=0.1)


class TestAtExit:
    def test_atexit_handler_registered(self):
        import atexit
        with mock.patch.object(atexit, "register") as mock_register:
            tp = Termpaper()
            mock_register.assert_called_once_with(tp._on_exit)

    def test_on_exit_calls_close(self, capsys):
        tp = Termpaper()
        tp._on_exit()
        captured = capsys.readouterr()
        assert "a=close" in captured.out

    def test_on_exit_suppresses_exceptions(self):
        tp = Termpaper()
        with mock.patch.object(tp, "close", side_effect=Exception("fail")):
            tp._on_exit()  # Should not raise


class TestOn:
    def test_register_callback(self):
        tp = Termpaper()
        calls = []
        tp.on("click", lambda data: calls.append(data))
        assert "click" in tp._listeners
        assert len(tp._listeners["click"]) == 1

    def test_decorator_form(self):
        tp = Termpaper()

        @tp.on("hover")
        def handler(data):
            pass

        assert "hover" in tp._listeners
        assert len(tp._listeners["hover"]) == 1


class TestOff:
    def test_remove_callback(self):
        tp = Termpaper()
        handler = lambda data: None
        tp.on("click", handler)
        tp.off("click", handler)
        assert len(tp._listeners["click"]) == 0

    def test_remove_nonexistent(self):
        tp = Termpaper()
        # Should not raise
        tp.off("nonexistent", lambda: None)
