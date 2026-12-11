# The default terminal's handoff proxy/stub

`ITerminalHandoff.idl` is Windows Terminal's (https://github.com/microsoft/terminal,
`src/host/proxy/ITerminalHandoff.idl`, MIT), as of its v1.25.3131.0 tag. The `.h` and `.c` files are MIDL's
output for it, kept so a build needs no MIDL. `build.rs` (`handoff_proxy`) links them as
`termpaper-handoff.dll` into `build/`, which `tauri.windows.conf.json` ships beside termpaper.exe; see
`reference/designs/default-terminal.md` for why Termpaper has its own.

To generate them again (from a Visual Studio x64 developer prompt, in this folder):

    midl /nologo /env x64 /W1 /char signed /robust /target NT62 /h ITerminalHandoff.h /proxy ITerminalHandoff_p.c /iid ITerminalHandoff_i.c /dlldata dlldata.c ITerminalHandoff.idl
