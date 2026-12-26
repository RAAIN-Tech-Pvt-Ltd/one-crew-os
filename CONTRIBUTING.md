# Contributing

Issues and pull requests are welcome.

## How your change lands

This repository is a snapshot published from a private development repository, one commit per release. A pull request
is therefore not merged here directly; it goes through these steps:

| Step | What happens | What you see |
| --- | --- | --- |
| 1. Checks | CI runs the tests on Windows, macOS and Linux, and checks every commit is signed off | Checks on the pull request |
| 2. Review | A maintainer reads it and may ask for changes | Review comments |
| 3. Import | A maintainer imports your commits into the development repository. A script refuses unsigned commits, changes outside the published files and new runtime dependencies; changes to licensing, security, release or CI files need an owner's explicit approval. The full private test suite then runs on your commits | The label `imported`, or a comment saying why not |
| 4. Release | Your commits ship in the next release with your name and sign-off kept, and its notes credit you under **Contributors** | The release, and a comment linking it |
| 5. Close | The pull request is closed, not merged, because the release snapshot carries it | Closed with the comment above |

Between releases `main` does not move, so a pull request opened against it stays current until the next release.

## When a change goes out

- **Releases have no fixed date.** One goes out when the finished work is ready and every test passes. The
  [releases page](https://github.com/RAAIN-Tech-Pvt-Ltd/one-crew-os/releases) and `CHANGELOG.md` show what each one held.
- **An urgent fix does not wait for other work.** A security hole, lost data or an install that fails gets a patch release of
  its own, `0.1.1` after `0.1.0`. Say in the issue that it is urgent and why.
- **You are told.** Your pull request gets the label `imported` when the change is taken, and a comment with the release that
  carries it.

## Feedback without code

Use the issue forms: bug report, capability feedback ("does this work for you?"), suggestion and improvement. Every form
asks for your consent to publish, and a submission that contains a key, a token or an email address outside the
optional contact field is refused. No GitHub account? The website's Feedback page sends the same thing for you.

A rule-based check looks at new feedback first: it labels a likely duplicate, spam or a leaked key, and closes nothing. When
a change that answers your issue is released, the issue says so.

## Find your way in the code

[How the code is laid out](docs/code-map.md) says what each folder holds, how a command reaches the daemon, where state is
kept, and how to add a check, a command or a coding agent. The guides in `docs/` are written from the website's own pages
at each release, so tell us about a mistake in one with an issue rather than a pull request.

## Before you open a pull request

1. Open an issue first for anything bigger than a small fix. Issues labelled `good first issue` are a place to start.
2. Run it from the source, with Node.js 24 or newer and git:

   ```
   git clone https://github.com/RAAIN-Tech-Pvt-Ltd/one-crew-os.git
   cd one-crew-os
   npm ci
   npm run check
   node bin/onecrew.js --version
   ```

   In a project of your own, `node <path to the clone>/bin/onecrew.js setup` starts it.
3. Add a test that fails without your change.
4. Keep it working on Windows, macOS and Linux.
5. Add no runtime dependency without discussing it first.

## Sign your commits

Contributions are accepted under the Apache License 2.0 with a
[Developer Certificate of Origin](https://developercertificate.org/) sign-off:

```
git commit -s
```

## Security problems

Do not open a public issue. See [SECURITY.md](SECURITY.md).
