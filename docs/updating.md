# Updating

One command updates the product and every project you set up.

One command does everything: `onecrew upgrade`, in any terminal. Running the [one-line install](installation.md)
again does the same.

You do not run setup again.

## What it does

1. Pulls the latest code into your copy (`git pull --ff-only`). If it cannot, it says why and continues with what is there.
2. Puts the `onecrew` command on your PATH.
3. Restarts the background services on the new code. Projects you started keep running.
4. In every project you set up: refreshes the files it wrote **that you have not changed**, and adds the pointers coding
   agents read. Your edits are never overwritten.

Then commit the changed files in each project, so other machines and cloud agents get them.

## Published packages

None is published yet. Once they are, your package manager's own update applies, followed by `onecrew upgrade`.
