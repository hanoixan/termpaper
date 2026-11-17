# Conformance vectors

`fixtures/1338/` holds the shared test vectors for the Termpaper protocol (`reference/designs/termpaper-rfc.md`). The TypeScript tests (`tests/protocol/*.test.ts`), the Python tests (`clients/python/tests/`) and the C tests (`clients/c/tests/`) all load them, so a change in one implementation that breaks agreement fails everywhere.

| File | Contents |
|---|---|
| `wire.json` | `parse`: message bodies and their parts; `malformed`: bodies that must be rejected; `numbers`: decimal values and whether they are valid; `encodeInput` / `encodeOutput`: messages and their exact bytes |
| `fnv.json` | FNV-1a 64 of single strings, and chains of message bodies with the hash after each |
| `keys.json` | Scope keys from (PID, PID bits, random bits), and Base62 encodings |
| `multipart.json` | Timed sequences of message parts (RFC 3.6: `p` on every part but the last, `q` on every part but the first) and the messages they assemble into, including what is discarded or ignored. The terminal's assembler and both clients' input assemblers run them |
| `input.json` | The input-direction scanner (RFC 2.7): stdin as the clients read it, and the keys and message bodies it gives (a lone SOH, cancels, the length limit). Both clients run them |
| `scopes.json` | Terminal-side scripts: messages sent to a pane and the exact replies expected. Short ids are random (RFC 6.3), so a script lists in `draws` what the terminal's random source draws, in order; a runner feeds the terminal those draws. A draw already issued is skipped, never reused. The Python tests play these scripts against their FakeTerminal, and the C tests feed the client the scripts' `sr` and lapsed `hr` replies |
| `page-input.json` | Input to pages (RFC 7.4): the bodies both clients send for a page's input options (`fo`, `ac`, `rf`, only where they differ from the defaults) with the config Termpaper reads from each, and `ie` bodies with the event each client makes of them |
| `canvas.json` | Canvas address mode: `td` messages and the definitions they make (defaults, every key, grids, clipping), malformed `td`, glyph-run selection, and the exact bodies the Python and C helpers send (`c_keys` is the C helper's `keys` argument) |

All hashes and keys were produced by a reference implementation. When adding a vector, compute its expected value independently, then run all three suites:

    npm test
    cd clients/python && python -m pytest
    clients/c/tests/build.bat      (or build.sh)
