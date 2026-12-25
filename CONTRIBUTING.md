# Contributing to crashlens

Thanks for helping! crashlens is an early prototype, so the most valuable
contributions right now are **real crashes** and **honest feedback** about
whether a report actually helped.

## Ways to contribute

### 1. Share a crash (no code needed)

Open an issue with:

- the crashlens report (`crashlens ./core ./binary > crash.md`)
- what the real cause turned out to be, if you know
- whether the report helped, missed something, or was wrong

If you can share the core dump and binary, that's even better: they become
regression tests. **Core dumps contain your program's memory**, which can
include secrets, tokens or user data. Only share cores from test programs or
environments where that's safe.

### 2. Report a bug in crashlens

Include the crashlens version (`git rev-parse --short HEAD`), your distro,
`gdb --version`, `rea --version`, and the full error output. If triage failed,
`--json` output helps.

### 3. Send a pull request

Good first areas:

- new crash classes in `src/classify.ts` or rules in `src/rules.ts`
- clearer explanations or next steps in reports
- new inputs from the [roadmap](README.md#roadmap), e.g. .NET, Ruby or PHP errors
- docs: getting core dumps on different distros and containers

For larger changes, open an issue first so we can agree on the approach.

Setup is in the README's [Install](README.md#install) section; `npm test` runs
everything, and CI (`.github/workflows/ci.yml`) shows the end-to-end setup.

To add a new input type (say, .NET exceptions), add a parser under
`src/parsers/` that returns a `ParsedFailure`, add rules to `src/rules.ts`, and
capture real output as fixtures. Rendering, JSON and batch grouping then work unchanged.

## Principles

`test/invariants.test.ts` checks the rules that can be checked. These need judgment:

- **Never execute the target.** Features that run the program (like the
  planned `--reproduce`) must be explicit opt-ins, discussed in an issue first.
- **Evidence over guesses.** Keep recorded facts (registers, signal), computed
  facts (function+offset) and heuristics (crash type) distinguishable.
- **Unknown is not absent.** If something can't be determined (no mapping, no
  gdb, an inlined frame with no address), say so in the report instead of
  guessing or silently dropping it.

In a PR, test new behavior including its failure path, and show a before/after
example when report output changes.

## License

By contributing, you agree that your contributions are licensed under the
[MIT License](LICENSE).
