"""Runs a command in a pseudo-terminal of its own: Python's pty on Linux and macOS, ConPTY on Windows.

On Windows, the ConPTY that ships with Termpaper (conpty.dll beside termpaper.exe) is used when glamify
runs inside Termpaper, found through the process's ancestors; otherwise the one built into Windows, which
repaints the whole screen on a resize.
"""
from __future__ import annotations

import os
import queue
import sys
import threading


class Child:
    """read() returns bytes the command wrote (b"" once it has ended), waiting at most `timeout`."""

    def read(self, timeout: float) -> bytes | None: ...
    def write(self, data: bytes) -> None: ...
    def resize(self, rows: int, cols: int) -> None: ...
    def wait(self) -> int: ...
    def close(self) -> None: ...


def spawn(argv: list[str], rows: int, cols: int, env: dict[str, str]) -> Child:
    if sys.platform == "win32":
        return _ConPtyChild(argv, rows, cols, env)
    return _PosixChild(argv, rows, cols, env)


# ---- POSIX -----------------------------------------------------------------------------------------------

class _PosixChild(Child):
    def __init__(self, argv: list[str], rows: int, cols: int, env: dict[str, str]):
        import pty
        import shutil
        path = shutil.which(argv[0], path=env.get("PATH"))
        if path is None:
            raise FileNotFoundError(argv[0])
        pid, fd = pty.fork()
        if pid == 0:  # the child: its terminal is the new pty
            try:
                self._set_size(0, rows, cols)
                os.execve(path, argv, env)
            finally:
                os._exit(127)
        self.pid, self.fd = pid, fd
        self._set_size(fd, rows, cols)
        self._status: int | None = None

    @staticmethod
    def _set_size(fd: int, rows: int, cols: int) -> None:
        import fcntl
        import struct
        import termios
        fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))

    def read(self, timeout: float) -> bytes | None:
        import select
        ready, _, _ = select.select([self.fd], [], [], timeout)
        if not ready:
            return None
        try:
            return os.read(self.fd, 65536)
        except OSError:  # EIO: every copy of the pty's other side is closed
            return b""

    def write(self, data: bytes) -> None:
        while data:
            try:
                n = os.write(self.fd, data)
            except OSError:
                return
            data = data[n:]

    def resize(self, rows: int, cols: int) -> None:
        try:
            self._set_size(self.fd, rows, cols)
        except OSError:
            pass

    def wait(self) -> int:
        if self._status is None:
            _, status = os.waitpid(self.pid, 0)
            self._status = os.waitstatus_to_exitcode(status)
        return self._status if self._status >= 0 else 128 - self._status

    def close(self) -> None:
        try:
            os.close(self.fd)
        except OSError:
            pass


# ---- Windows ---------------------------------------------------------------------------------------------

def _bundled_conpty() -> str | None:
    """conpty.dll beside the termpaper.exe this process runs under, if there is one."""
    import ctypes
    from ctypes import wintypes

    class PROCESSENTRY32W(ctypes.Structure):
        _fields_ = [("dwSize", wintypes.DWORD), ("cntUsage", wintypes.DWORD), ("th32ProcessID", wintypes.DWORD),
                    ("th32DefaultHeapID", ctypes.c_size_t), ("th32ModuleID", wintypes.DWORD),
                    ("cntThreads", wintypes.DWORD), ("th32ParentProcessID", wintypes.DWORD),
                    ("pcPriClassBase", ctypes.c_long), ("dwFlags", wintypes.DWORD),
                    ("szExeFile", ctypes.c_wchar * 260)]

    k32 = ctypes.WinDLL("kernel32", use_last_error=True)
    k32.CreateToolhelp32Snapshot.restype = wintypes.HANDLE
    snap = k32.CreateToolhelp32Snapshot(2, 0)  # TH32CS_SNAPPROCESS
    if not snap or snap == wintypes.HANDLE(-1).value:
        return None
    parents: dict[int, tuple[int, str]] = {}
    try:
        entry = PROCESSENTRY32W()
        entry.dwSize = ctypes.sizeof(entry)
        ok = k32.Process32FirstW(snap, ctypes.byref(entry))
        while ok:
            parents[entry.th32ProcessID] = (entry.th32ParentProcessID, entry.szExeFile)
            ok = k32.Process32NextW(snap, ctypes.byref(entry))
    finally:
        k32.CloseHandle(snap)
    pid = os.getpid()
    for _ in range(32):
        if pid not in parents:
            return None
        pid, _name = parents[pid]
        if pid in parents and parents[pid][1].lower() == "termpaper.exe":
            k32.OpenProcess.restype = wintypes.HANDLE
            handle = k32.OpenProcess(0x1000, False, pid)  # PROCESS_QUERY_LIMITED_INFORMATION
            if not handle:
                return None
            try:
                size = wintypes.DWORD(1024)
                buf = ctypes.create_unicode_buffer(1024)
                if not k32.QueryFullProcessImageNameW(handle, 0, buf, ctypes.byref(size)):
                    return None
                dll = os.path.join(os.path.dirname(buf.value), "conpty.dll")
                return dll if os.path.isfile(dll) else None
            finally:
                k32.CloseHandle(handle)
    return None


class _ConPtyChild(Child):
    def __init__(self, argv: list[str], rows: int, cols: int, env: dict[str, str]):
        import ctypes
        import subprocess
        from ctypes import wintypes

        k32 = ctypes.WinDLL("kernel32", use_last_error=True)
        self._k32 = k32
        dll_path = _bundled_conpty()
        api = ctypes.WinDLL(dll_path) if dll_path else k32
        self.conpty = dll_path or "kernel32"
        for name in ("CreatePseudoConsole", "ResizePseudoConsole", "ClosePseudoConsole"):
            if not hasattr(api, name):
                api = k32
        self._api = api

        class COORD(ctypes.Structure):
            _fields_ = [("X", ctypes.c_short), ("Y", ctypes.c_short)]

        class STARTUPINFOW(ctypes.Structure):
            _fields_ = [("cb", wintypes.DWORD), ("lpReserved", wintypes.LPWSTR), ("lpDesktop", wintypes.LPWSTR),
                        ("lpTitle", wintypes.LPWSTR), ("dwX", wintypes.DWORD), ("dwY", wintypes.DWORD),
                        ("dwXSize", wintypes.DWORD), ("dwYSize", wintypes.DWORD),
                        ("dwXCountChars", wintypes.DWORD), ("dwYCountChars", wintypes.DWORD),
                        ("dwFillAttribute", wintypes.DWORD), ("dwFlags", wintypes.DWORD),
                        ("wShowWindow", wintypes.WORD), ("cbReserved2", wintypes.WORD),
                        ("lpReserved2", ctypes.c_void_p), ("hStdInput", wintypes.HANDLE),
                        ("hStdOutput", wintypes.HANDLE), ("hStdError", wintypes.HANDLE)]

        class STARTUPINFOEXW(ctypes.Structure):
            _fields_ = [("StartupInfo", STARTUPINFOW), ("lpAttributeList", ctypes.c_void_p)]

        class PROCESS_INFORMATION(ctypes.Structure):
            _fields_ = [("hProcess", wintypes.HANDLE), ("hThread", wintypes.HANDLE),
                        ("dwProcessId", wintypes.DWORD), ("dwThreadId", wintypes.DWORD)]

        self._COORD = COORD
        k32.CreatePipe.argtypes = [ctypes.POINTER(wintypes.HANDLE), ctypes.POINTER(wintypes.HANDLE),
                                   ctypes.c_void_p, wintypes.DWORD]
        in_read, in_write = wintypes.HANDLE(), wintypes.HANDLE()
        out_read, out_write = wintypes.HANDLE(), wintypes.HANDLE()
        if not k32.CreatePipe(ctypes.byref(in_read), ctypes.byref(in_write), None, 0) or \
                not k32.CreatePipe(ctypes.byref(out_read), ctypes.byref(out_write), None, 0):
            raise OSError(ctypes.get_last_error(), "CreatePipe")
        api.CreatePseudoConsole.argtypes = [COORD, wintypes.HANDLE, wintypes.HANDLE, wintypes.DWORD,
                                            ctypes.POINTER(ctypes.c_void_p)]
        api.CreatePseudoConsole.restype = ctypes.c_long
        api.ResizePseudoConsole.argtypes = [ctypes.c_void_p, COORD]
        api.ClosePseudoConsole.argtypes = [ctypes.c_void_p]
        hpc = ctypes.c_void_p()
        hr = api.CreatePseudoConsole(COORD(cols, rows), in_read, out_write, 0, ctypes.byref(hpc))
        if hr != 0:
            raise OSError(hr, "CreatePseudoConsole")
        self._hpc = hpc
        k32.CloseHandle(in_read)
        k32.CloseHandle(out_write)
        self._in, self._out = in_write, out_read

        size = ctypes.c_size_t()
        k32.InitializeProcThreadAttributeList(None, 1, 0, ctypes.byref(size))
        attrs = ctypes.create_string_buffer(size.value)
        self._attrs = attrs
        if not k32.InitializeProcThreadAttributeList(attrs, 1, 0, ctypes.byref(size)):
            raise OSError(ctypes.get_last_error(), "InitializeProcThreadAttributeList")
        k32.UpdateProcThreadAttribute.argtypes = [ctypes.c_void_p, wintypes.DWORD, ctypes.c_size_t, ctypes.c_void_p,
                                                  ctypes.c_size_t, ctypes.c_void_p, ctypes.c_void_p]
        if not k32.UpdateProcThreadAttribute(attrs, 0, 0x00020016, hpc, ctypes.sizeof(hpc), None, None):
            raise OSError(ctypes.get_last_error(), "UpdateProcThreadAttribute")
        info = STARTUPINFOEXW()
        info.StartupInfo.cb = ctypes.sizeof(info)
        info.StartupInfo.dwFlags = 0x100  # STARTF_USESTDHANDLES, with none: the pseudo console's are used
        info.lpAttributeList = ctypes.cast(attrs, ctypes.c_void_p)
        proc = PROCESS_INFORMATION()
        block = ctypes.create_unicode_buffer("".join(f"{k}={v}\0" for k, v in env.items()) + "\0")
        cmdline = ctypes.create_unicode_buffer(subprocess.list2cmdline(argv))
        k32.CreateProcessW.argtypes = [wintypes.LPCWSTR, wintypes.LPWSTR, ctypes.c_void_p, ctypes.c_void_p,
                                       wintypes.BOOL, wintypes.DWORD, ctypes.c_void_p, wintypes.LPCWSTR,
                                       ctypes.c_void_p, ctypes.c_void_p]
        flags = 0x00080000 | 0x00000400  # EXTENDED_STARTUPINFO_PRESENT | CREATE_UNICODE_ENVIRONMENT
        if not k32.CreateProcessW(None, cmdline, None, None, False, flags, block, None,
                                  ctypes.byref(info), ctypes.byref(proc)):
            raise OSError(ctypes.get_last_error(), f"CreateProcess {argv[0]}")
        k32.CloseHandle(proc.hThread)
        self._proc = proc.hProcess
        self._queue: queue.Queue[bytes] = queue.Queue()
        threading.Thread(target=self._pump, daemon=True).start()
        threading.Thread(target=self._watch, daemon=True).start()

    def _pump(self) -> None:
        import ctypes
        from ctypes import wintypes
        buf = ctypes.create_string_buffer(65536)
        n = wintypes.DWORD()
        while self._k32.ReadFile(self._out, buf, len(buf), ctypes.byref(n), None) and n.value:
            self._queue.put(buf.raw[:n.value])
        self._queue.put(b"")

    def _watch(self) -> None:
        # ConPTY keeps its output pipe open after the child exits: close the console once it has, so the
        # pump reads to the end.
        self._k32.WaitForSingleObject(self._proc, 0xFFFFFFFF)
        self._close_console()

    def _close_console(self) -> None:
        hpc, self._hpc = self._hpc, None
        if hpc:
            self._api.ClosePseudoConsole(hpc)

    def read(self, timeout: float) -> bytes | None:
        try:
            return self._queue.get(timeout=timeout)
        except queue.Empty:
            return None

    def write(self, data: bytes) -> None:
        import ctypes
        from ctypes import wintypes
        n = wintypes.DWORD()
        self._k32.WriteFile(self._in, data, len(data), ctypes.byref(n), None)

    def resize(self, rows: int, cols: int) -> None:
        if self._hpc:
            self._api.ResizePseudoConsole(self._hpc, self._COORD(cols, rows))

    def wait(self) -> int:
        import ctypes
        from ctypes import wintypes
        self._k32.WaitForSingleObject(self._proc, 0xFFFFFFFF)
        code = wintypes.DWORD()
        self._k32.GetExitCodeProcess(self._proc, ctypes.byref(code))
        return code.value

    def close(self) -> None:
        """After wait(): the console, then the handles kept for writing and waiting."""
        self._close_console()
        for name in ("_in", "_proc"):
            handle = getattr(self, name)
            setattr(self, name, None)
            if handle:
                self._k32.CloseHandle(handle)
