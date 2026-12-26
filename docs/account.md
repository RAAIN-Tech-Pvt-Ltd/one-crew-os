# Your onecrew account

A free account for sync and report links. How to sign in, link and remove machines, and what the server keeps.

An account is free and optional. It is used for two things: `onecrew sync push` and `pull`, which move a repository's work state between your machines, and `onecrew reports share`, which makes a report link that expires. Everything else works without one.

> Built: Sign-in, linked machines, encrypted sync and share links are built and tested end to end against a local server. Not open yet: the server runs only as our own test, and this release of onecrew does not connect to it, so `onecrew login` cannot be used today.

## Link a machine

1. Run `onecrew login`. It shows a short code.
2. Open the page it names, sign in with a link we email you, and enter the code. There is no password.
3. The machine is linked. Link as many as you use; there is no limit.

Remove a machine you no longer have on your account page. It loses its access at the next check.

## Take your data, or leave

Your account page has both under **Your data**:

- **Download** gives one JSON file with everything the server keeps about you.
- **Delete** removes the account, its linked machines, synced data and share links at once. You type your email address to confirm. The files on your computers stay.

## On your machine

```
onecrew login              # shows a code; enter it on the website while signed in
onecrew license            # whether this machine is signed in
onecrew license sign-out   # sign this machine out; everything that needs no account keeps working
```

The sign-in renews itself and keeps working for 14 days without a connection.

## What is sent

| Command | What leaves your machine |
| --- | --- |
| `onecrew login` | a machine name and an anonymous machine id |
| `onecrew sync push` | the work map, handoffs and settings of the repository, encrypted here with your passphrase. We cannot read them, and cannot recover them if you lose the passphrase |
| `onecrew reports share` | the one report file you name. Anyone with the link can read it until it expires or you revoke it |

No source code, prompt or secret is ever uploaded. What the server keeps is listed under [Privacy](https://onecrewos.com/privacy.html).
