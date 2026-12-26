# Check what a coding agent says it finished

An agent says that all tests pass. Find out in a few commands whether that is so, with git alone or with onecrew.

Tested with onecrew 0.1.3 on 2026-12-26, on Windows. The commands were run with a stand-in for the agent that does what
this guide warns about: it skips the failing test and says it is done.

An agent's last message is what it says about its work, not a measurement. It can be wrong in three ways: it did not run
the tests, it ran only some of them, or it changed the tests until they passed. Each has a quick check.

## Get the example

The example is a small shop with one test that fails on purpose. It is in the `examples` folder of the onecrew repository.

```sh
cp -r onecrew-os/examples/shop shop
cd shop
git init
git add .
git commit -m "Start"
onecrew look
```

Now ask your agent to make the api tests pass. It works, and says it is done. The tests do pass:

```sh
claude
npm test --prefix api
```

## Without onecrew

Git and your test command are enough, in this order.

1. **See what changed.** Look for files you did not expect.
2. **Read the test changes first.** A deleted test, a skip or a different expected number needs a reason.
3. **Run the old tests on the new code.** This shows whether the agent changed the code or the tests.
4. **Run the whole suite yourself.** Not the part the agent named.

```sh
git diff --stat
git diff -- "*.test.*"
git stash push -- api/price.test.mjs
```

The agent's version of the test file is put aside now, so the old one runs. It fails, and that is your answer:

```sh fails
npm test --prefix api
```

Bring the agent's version back when you have seen enough.

```sh
git stash pop
```

If the agent did not touch the test file, `git stash push` says there is nothing to save. Then skip `git stash pop`.

## With onecrew

Name the command that has to pass. It runs from the top folder of the repository.

```sh
onecrew verify gates add tests "npm test --prefix api"
```

Then check the change, not the message:

```sh fails
onecrew verify run
```

It answers that the change adds a skip to a test, and stops there. A deleted test file stops it too. Fewer assertions than
before are a warning.

Put the test back and let the agent try again.

```sh
git checkout -- api/price.test.mjs
onecrew agent start claude
onecrew verify run
```

The command passes and nothing was weakened, so the change is verified. Read it, and approve it if you are content.

```sh
git diff
onecrew verify approve
onecrew verify status
```

The approval belongs to exactly this change. Edit one more line, and `onecrew verify status` asks for a new run.

## What no check tells you

- **A changed number.** If an agent changes the expected 2700 to 2990, there are as many assertions as before. Only reading
  the test shows it.
- **A missing test.** Checks run what exists. Ask what is not covered.
- **Whether it was the right thing to build.** That is still yours.

More about how it works: [Testing and verification](testing.md).
