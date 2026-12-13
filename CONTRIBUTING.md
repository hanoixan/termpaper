# Contributing to Termpaper

Thanks for helping. Bug reports, fixes, examples and protocol clients in other languages are all welcome.

## Before you start

- **Bugs:** open an issue with the platform, the Termpaper version (or commit), what you did, what happened and what you expected. Termpaper's log (`termpaper.log`, see the README) often shows why.
- **Features and larger changes:** open an issue first to talk it over, so the work fits the design. `docs/architecture-proposals.md` lists larger changes already known to be wanted.
- **Protocol changes:** the protocol is specified in its own repository, [termpaper-rfc](https://github.com/hanoixan/termpaper-rfc), checked out here at `spec/` as a git submodule (`git submodule update --init`). A change to the wire format starts there, and Termpaper, the Python client and the C client follow it together: a Termpaper change that needs a new revision of the protocol moves the `spec/` submodule to it in the same change.
- **Security issues:** report them privately, as [SECURITY.md](SECURITY.md) describes, not in an issue.

## Building and testing

[docs/development.md](docs/development.md) covers building on each platform, every test suite and how to run it, the self-tests and the dev harness. Before you send a change, run the checks CI runs:

```
powershell -File scripts/ci.ps1          # Windows (add -Wsl for the Linux checks in WSL)
```

or, on Linux, `bash scripts/ci-linux.sh` (with Node installed), and on macOS `bash scripts/ci-mac.sh`. A change to the protocol code must keep the TypeScript, Python and C implementations agreeing: the shared vectors in `spec/vectors/` and the examples' parity check (`examples/c/parity.py`) test that.

## Style

- TypeScript is checked by `tsc`, ESLint and knip; Rust by `cargo fmt` and `cargo clippy -D warnings`; Python by ruff.
- Comments say why, or what a reader cannot see from the code; they do not narrate it.
- American spelling, in code and in text.
- Tests come with fixes and features: a bug fix has a test that fails without it.
- Keep commits focused, with a message that says what changed and why.

## License

By contributing, you agree that your contributions are dual licensed under the MIT license and the Apache License 2.0, as the README's "License" section says, without any additional terms or conditions.
