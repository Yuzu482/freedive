# Contributing to Freedive

Freedive is source-only. Start with the [project status](docs/STATUS.md#en)
and [open issues](https://github.com/Yuzu482/freedive/issues). We especially
welcome [Windows testing](https://github.com/Yuzu482/freedive/issues/1)
and [macOS feedback](https://github.com/Yuzu482/freedive/issues/2).
A reproducible failure is useful even without a patch.

With just Git and Node.js, try [the offline replay](experiments/README.md)
and [compare results with other testers](https://github.com/Yuzu482/freedive/issues/8). No desktop access is needed.
For a first code change, [add a synthetic UIA test](https://github.com/Yuzu482/freedive/issues/4).

## AI-assisted contributions

We welcome AI-assisted contributions. If you used AI to prepare a contribution,
you must disclose that use in the PR description or, for a standalone issue,
in the issue body. Name the tool and briefly describe what it helped with,
including any code, tests, documentation or analysis. Keep prompts and private
data out of the disclosure.

You are responsible for reviewing the contribution and reporting what you
verified. A short disclosure is enough.

> I used Codex to draft the Windows test cases. I reviewed the diff and ran
> the offline tests on macOS. I haven't tested on Windows.

## Reproduce Desktop CI

Fork the repository, clone your fork and create a topic branch. Use the Node.js
version in `.nvmrc` with native ARM64 on macOS or x64 on Windows. Run these
commands at the repository root in a fresh checkout. In PowerShell, use
`npm.cmd` if script execution is restricted.

```sh
npm ci --include=dev --no-audit --no-fund
npm run typecheck
node --test --test-concurrency=1 "tests/*.test.mjs"
```

| Platform | Prerequisites | Native build and smoke check |
| --- | --- | --- |
| macOS | Xcode with Swift and the macOS SDK | Run `npm run build:freedive`, then `native/.build/debug/Freedive --panel-version`. Expect `freedive-panel-v1`. |
| Windows | .NET Framework 4.8 with the C# compiler | Run `npm run build:windows`. The build checks the panel version. |

[Desktop CI](.github/workflows/desktop.yml) runs on pull requests and pushes
to main. It needs no model credentials or desktop permissions. A passing
build leaves foreground switching, live AX/UIA, approvals and audit records
to be verified separately in a disposable environment.

### Optional NEXT installation check

Use the official NEXT 2.0.29-next build for your platform and a trusted
checkout. This check starts the installed Host with a fresh temporary profile.
It installs the local source package, enables startup checks, disables the
bundle and removes it. By default it does not register a shortcut. It never
sends keystrokes, submits tasks or sends model requests.

```sh
npm pack --ignore-scripts
node tests/next/check.mjs "<NEXT resources directory>" "<generated .tgz file>"
```

Point the first argument at the folder containing `app.asar`. The final
startup status should be `checked`, `locked` or `permission`. The latter two
confirm that the Host reached the access check and still needs an unlocked
desktop or an accessibility grant. Keep the generated archive out of Git.

Maintainers can select `check_next` when running Desktop CI manually, or
prefix a same-repository PR title with `[test-next]` before pushing a commit.
This opts the Windows job into downloading the SHA-256-pinned NEXT portable
archive and running the installation check with `--register-shortcut`. This
flag briefly enables the assistant after a successful check and waits for
native shortcut registration. Use it only in an isolated desktop session.
Registration is skipped if access is unavailable. No packages are published.

## Report a problem or submit a change

- Include the commit, OS, CPU, Node.js version, steps, expected and observed
  behavior. Distinguish offline tests from live runs. Report skips and failures.
- Use synthetic examples. Remove account data, tokens, personal paths, window
  contents and identifying details. Keep raw logs, screenshots, local settings
  and build outputs out of public issues and commits.
- Open a focused PR against main. Include a regression test for a fix and
  explain any impact on window identity, approval, cancellation and readback.
  Preserve NEXT access checks and audit records. Never submit credentials to CI.
