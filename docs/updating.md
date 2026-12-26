# Updating

See that a new version is there, update from the terminal, the web page or the company server, and go back.

When a newer version is released, **Update** with its number appears at the top of the terminal and of every web page. Once a
day a command in the terminal says it too.

## Update

| Where you are | Do this |
| --- | --- |
| Web app on your computer | **Settings**, **General**, the **Version** card: read what is new, press **Update to …** and confirm |
| Terminal | `onecrew upgrade` |
| Company server | the same card, for an owner or system administrator; or `onecrew upgrade` in the server's terminal |

You do not run setup again. The page reconnects by itself when it is done.

## What happens

1. The new version is downloaded and installed.
2. It is started once to see that it works. If it does not, the version you had is put back and the reason is shown.
3. OneCrew OS restarts. Projects you started keep running, and a web page on your computer stays signed in.
4. In every project you set up, the files it wrote **that you have not changed** are refreshed. Your edits are never overwritten.

Then commit the changed files in each project, so other machines and cloud agents get them.

On a company server, step 1 compares the download with the checksum of the release, and step 3 restarts the server for everyone:
jobs running there at that moment are stopped. If the new version does not answer within two minutes, the server goes back to the
one before by itself.

## Go back, or choose a version

```
onecrew upgrade --back
onecrew upgrade --to 0.1.0
```

The Version card has **Go back to …** after an update.

## Only look

```
onecrew upgrade --check
```

It says which versions are newer and what each changed. **Check now** on the card does the same.

## The daily check

Once a day OneCrew OS reads the public list of releases on GitHub. The request holds nothing about you, your computer or your work;
as with any request, GitHub sees the internet address it comes from. Turn it off with `onecrew upgrade --checks off`, or for
everyone on a machine by setting `ONECREW_NO_UPDATE_CHECK=1`. It is off in CI.

## When OneCrew OS cannot update itself

The card and `onecrew upgrade --check` say why, and which command does it.

| How it is installed | Updated by |
| --- | --- |
| the one-line install, or a clone of the public repository | itself |
| `npm install -g` | itself, through npm |
| a package of your project | your project: raise the version there |
| the download with its own Node.js | the install script, run again; `onecrew upgrade --check` prints the line |
| the Debian package | the newest `.deb` from the release page |
| Homebrew or Scoop | that program |
| a clone of another repository | `onecrew upgrade` pulls it |
| a copy whose own files you changed | put your changes aside first |

## If something goes wrong

| You see | Do this |
| --- | --- |
| "GitHub could not be reached" | check the connection, then **Check now** |
| "… was not installed, and you are still on …" | nothing is broken; the line names the reason. Try again after the next release, or report it |
| "the update was interrupted" | run `onecrew upgrade` again |
| "needs a newer image of the server" | rebuild it once: [Run a company server](company-server.md#update-it) |

> Unverified: Updating was tried with a real copy on Windows and with the server's image in Docker, against versions made for
> the test. Updating from one published npm version to the next has not been tried: there is one so far.
