# Contributing to the standalone edition

Base your branch and pull request on `standalone`. Changes for the NEXT plugin
belong on [main](https://github.com/Yuzu482/freedive/tree/main).

## Test a change

Use the Node.js version in `.nvmrc`. Run `npm ci --ignore-scripts` and `npm test`.
The offline tests use synthetic controls and scripted responses. No live model,
OS accessibility permission or NEXT login is required. Run `npm run build:gui`
on macOS or Windows x64 for native compilation and the practice self-test.
See the [GUI guide](docs/desktop-gui.md#en) before any live testing.

Keep a human decision between proposing an action and sending it to the
driver. Test stale targets, denial, cancellation, missing receipts and failed
readback. Use only disposable, authorized windows and synthetic input. Never
attach real user data, screenshots of private documents, keys or raw logs.

## Report results

[Open an issue](https://github.com/Yuzu482/freedive/issues/new) and mention
`standalone`, the commit, OS, architecture, test command and actual result.
Keep offline, native and live provider checks separate. Be specific about any
untested platforms.

AI-assisted contributions are welcome. If you use AI, disclose the tool and
what it helped with in your pull request or issue. You are responsible for
reviewing and verifying your work. Keep private data and prompts out of the
disclosure.
