"""A headless Windows pseudo console (ConPTY) for tests: runs a command with its console attached to pipes,
as Termpaper runs a shell, so the real console input path is exercised. No window opens and nothing takes
the focus."""
from __future__ import annotations

import ctypes
import subprocess
import sys
import threading
from ctypes import wintypes

if sys.platform == "win32":
    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)

    class COORD(ctypes.Structure):
        _fields_ = [("X", ctypes.c_short), ("Y", ctypes.c_short)]

    class STARTUPINFOW(ctypes.Structure):
        _fields_ = [("cb", wintypes.DWORD), ("lpReserved", wintypes.LPWSTR), ("lpDesktop", wintypes.LPWSTR),
                    ("lpTitle", wintypes.LPWSTR), ("dwX", wintypes.DWORD), ("dwY", wintypes.DWORD),
                    ("dwXSize", wintypes.DWORD), ("dwYSize", wintypes.DWORD), ("dwXCountChars", wintypes.DWORD),
                    ("dwYCountChars", wintypes.DWORD), ("dwFillAttribute", wintypes.DWORD), ("dwFlags", wintypes.DWORD),
                    ("wShowWindow", wintypes.WORD), ("cbReserved2", wintypes.WORD), ("lpReserved2", ctypes.c_void_p),
                    ("hStdInput", wintypes.HANDLE), ("hStdOutput", wintypes.HANDLE), ("hStdError", wintypes.HANDLE)]

    class STARTUPINFOEXW(ctypes.Structure):
        _fields_ = [("StartupInfo", STARTUPINFOW), ("lpAttributeList", ctypes.c_void_p)]

    class PROCESS_INFORMATION(ctypes.Structure):
        _fields_ = [("hProcess", wintypes.HANDLE), ("hThread", wintypes.HANDLE),
                    ("dwProcessId", wintypes.DWORD), ("dwThreadId", wintypes.DWORD)]

    PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE = 0x00020016
    EXTENDED_STARTUPINFO_PRESENT = 0x00080000

    kernel32.CreatePseudoConsole.argtypes = [COORD, wintypes.HANDLE, wintypes.HANDLE, wintypes.DWORD, ctypes.POINTER(ctypes.c_void_p)]
    kernel32.CreatePseudoConsole.restype = ctypes.c_long
    kernel32.ClosePseudoConsole.argtypes = [ctypes.c_void_p]
    kernel32.InitializeProcThreadAttributeList.argtypes = [ctypes.c_void_p, wintypes.DWORD, wintypes.DWORD, ctypes.POINTER(ctypes.c_size_t)]
    kernel32.UpdateProcThreadAttribute.argtypes = [ctypes.c_void_p, wintypes.DWORD, ctypes.c_size_t, ctypes.c_void_p,
                                                   ctypes.c_size_t, ctypes.c_void_p, ctypes.c_void_p]
    kernel32.CreateProcessW.argtypes = [wintypes.LPCWSTR, wintypes.LPWSTR, ctypes.c_void_p, ctypes.c_void_p, wintypes.BOOL,
                                        wintypes.DWORD, ctypes.c_void_p, wintypes.LPCWSTR, ctypes.c_void_p,
                                        ctypes.POINTER(PROCESS_INFORMATION)]
    kernel32.CreatePipe.argtypes = [ctypes.POINTER(wintypes.HANDLE), ctypes.POINTER(wintypes.HANDLE), ctypes.c_void_p, wintypes.DWORD]
    kernel32.WriteFile.argtypes = [wintypes.HANDLE, ctypes.c_void_p, wintypes.DWORD, ctypes.POINTER(wintypes.DWORD), ctypes.c_void_p]
    kernel32.ReadFile.argtypes = [wintypes.HANDLE, ctypes.c_void_p, wintypes.DWORD, ctypes.POINTER(wintypes.DWORD), ctypes.c_void_p]
    kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
    kernel32.TerminateProcess.argtypes = [wintypes.HANDLE, wintypes.UINT]
    kernel32.WaitForSingleObject.argtypes = [wintypes.HANDLE, wintypes.DWORD]


class ConPty:
    """`command` run on a pseudo console of 80x24. write() is the terminal typing; the output is read and
    kept (answering ConPTY's cursor-position query as a terminal does) in `output`."""

    def __init__(self, command: str):
        self.output = bytearray()
        in_read, self._in = wintypes.HANDLE(), wintypes.HANDLE()
        self._out, out_write = wintypes.HANDLE(), wintypes.HANDLE()
        if not kernel32.CreatePipe(ctypes.byref(in_read), ctypes.byref(self._in), None, 0):
            raise ctypes.WinError(ctypes.get_last_error())
        if not kernel32.CreatePipe(ctypes.byref(self._out), ctypes.byref(out_write), None, 0):
            raise ctypes.WinError(ctypes.get_last_error())
        self._hpc = ctypes.c_void_p()
        hr = kernel32.CreatePseudoConsole(COORD(80, 24), in_read, out_write, 0, ctypes.byref(self._hpc))
        if hr != 0:
            raise OSError(f"CreatePseudoConsole: {hr:#x}")
        kernel32.CloseHandle(in_read)
        kernel32.CloseHandle(out_write)
        size = ctypes.c_size_t(0)
        kernel32.InitializeProcThreadAttributeList(None, 1, 0, ctypes.byref(size))
        self._attrs = ctypes.create_string_buffer(size.value)
        if not kernel32.InitializeProcThreadAttributeList(self._attrs, 1, 0, ctypes.byref(size)):
            raise ctypes.WinError(ctypes.get_last_error())
        if not kernel32.UpdateProcThreadAttribute(self._attrs, 0, PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE, self._hpc,
                                                  ctypes.sizeof(ctypes.c_void_p), None, None):
            raise ctypes.WinError(ctypes.get_last_error())
        si = STARTUPINFOEXW()
        si.StartupInfo.cb = ctypes.sizeof(STARTUPINFOEXW)
        si.lpAttributeList = ctypes.cast(self._attrs, ctypes.c_void_p)
        # Standard handles of none: the child takes the pseudo console's, not this process's (pipes, in a test run).
        si.StartupInfo.dwFlags = 0x100  # STARTF_USESTDHANDLES
        self._pi = PROCESS_INFORMATION()
        cmdline = ctypes.create_unicode_buffer(command)
        if not kernel32.CreateProcessW(None, cmdline, None, None, False, EXTENDED_STARTUPINFO_PRESENT, None, None,
                                       ctypes.byref(si), ctypes.byref(self._pi)):
            raise ctypes.WinError(ctypes.get_last_error())
        self._reader = threading.Thread(target=self._drain, daemon=True)
        self._reader.start()

    def _drain(self) -> None:
        buf = ctypes.create_string_buffer(4096)
        got = wintypes.DWORD()
        while kernel32.ReadFile(self._out, buf, 4096, ctypes.byref(got), None) and got.value:
            data = buf.raw[:got.value]
            if b"\x1b[6n" in data:
                self.write(b"\x1b[1;1R")
            self.output += data

    def write(self, data: bytes) -> None:
        wrote = wintypes.DWORD()
        kernel32.WriteFile(self._in, data, len(data), ctypes.byref(wrote), None)

    def close(self) -> None:
        kernel32.TerminateProcess(self._pi.hProcess, 1)
        kernel32.WaitForSingleObject(self._pi.hProcess, 5000)
        kernel32.ClosePseudoConsole(self._hpc)
        for h in (self._pi.hProcess, self._pi.hThread, self._in, self._out):
            kernel32.CloseHandle(h)

