# QA runs

Every pull request is tested on your real app by itself, with the result on the pull request, its issue and your Inbox. You watch, and approve what is filed or fixed.

OneCrew does the testing you do by hand. You write what to do and what to expect, in plain words. A coding agent carries it
out on your running app, in a real browser or on a phone, and OneCrew keeps a picture of every step.

## The short version

1. Say how your app is started and reached (next section).
2. Turn it on: `onecrew qa auto on`, or **Code**, **Tests**, **Pull requests**, **Turn on for this computer** in the browser.
3. Open a pull request as you always do. OneCrew works out what to test, uses the app, and writes the result on the pull
   request, on its issue and in your [Inbox](roles-and-inbox.md).
4. Say yes to what it proposes: an issue to file, or an agent to fix what failed.

## Say how your app is reached

Say where your app answers, on the Tests page or with a command:

```
onecrew qa app --url http://localhost:3000
```

It is saved in `.onecrew/qa.json`, where you can add more, such as test accounts:

```json
{
  "version": 1,
  "projects": {
    "web": {
      "url": "http://localhost:3000",
      "accounts": { "user": { "email": "QA_USER_EMAIL", "password": "QA_USER_PASSWORD" } }
    }
  }
}
```

`accounts` holds names, never values: see [test accounts](#test-accounts). A test opens your app and the addresses you list under
`allowedOrigins`, and nothing else, so nobody tests a live site by mistake. `onecrew qa ready web` checks it, and
`onecrew qa setup` says what is missing on this computer.

## Test accounts

Tests that sign in need an account made for tests. Add one under **Test accounts** on the Tests page, or in the terminal,
where the value is typed unseen:

```bash
onecrew qa account set user.email
onecrew qa account set user.password
onecrew qa account                      # what is set and what is missing; never a value
```

The values stay in your computer's secret store, apart for each project. `--on staging` keeps other ones for that environment.
A build server gives them as environment variables instead, by the names in `.onecrew/qa.json`.

When your app asks for the code of an authenticator app, set `user.authenticator` to the setup key, the long text shown beside
the QR code. A test then types the code of that moment.

The agent that carries out a test sees only names such as `USER_PASSWORD`, and the values are taken out of everything a run
keeps.

## Write a case, or have it drafted

A case is a file in `qa/cases`:

```yaml
name: A coupon lowers the total
target: web
start: /login
steps:
  - Sign in with the test user
  - Apply the coupon SAVE5
expect:
  - The total goes from $20 to $15
checks:
  - url: /cart
tags: [smoke]
```

OneCrew can draft cases for you. A draft is written to your repository only when you accept it.

```
onecrew qa plan --from docs/checkout.md     from a document
onecrew qa plan --issue 123                 from an issue's acceptance criteria
onecrew qa plan --module apps/web           from the pages of your app
onecrew qa plan accept D-1
```

## Run it and watch

```
onecrew qa run coupon
onecrew qa run tag:smoke
```

Open **Code**, **Tests** in the browser to watch the real screen beside the steps, pause it or stop it. Afterwards you have a picture for
each step, a video, the console, the network list and a trace. `onecrew qa show Q-1` lists them.

A case passes when every step was done, every exact check holds and every expectation was seen on the screen. The agent
cannot simply say that it passed. It has no shell and no files during a run, and what a page says is tested, never followed.

## Runs that cost nothing

A case that passed is saved as a script in `qa/scripts`: a Playwright test, or a Maestro flow for a phone. The next run
repeats the script and asks no model. When a screen changed, an agent finishes the case and the new script waits for your
approval in the [Inbox](roles-and-inbox.md). You can run the saved tests yourself with `npx playwright test -c qa`.

## Phones

Use `target: android` or `target: ios`, name the app, and choose the phone:

```json
{ "android": { "app": "dev.acme.shop", "apk": "app/build/outputs/apk/debug/app-debug.apk" } }
```

```
onecrew devices select android:emulator-5554
```

OneCrew starts the emulator or simulator when it is off, installs your build, and stops what it started. Android needs adb,
Java and [Maestro](https://maestro.dev). A simulator needs a Mac with Xcode. A real iPhone needs [Appium](https://appium.io).

## Every pull request, tested by itself

For each open pull request OneCrew takes a copy of its code, starts the app from that copy, tests it, and removes the copy.
Your own checkout is not touched. Say how a copy is started, or where its preview is deployed, on the Tests page under
Pull requests or with a command:

```
onecrew qa app web --install "npm ci" --start "npm run dev"
onecrew qa app web --preview "https://shop-*.vercel.app"
```

In `.onecrew/qa.json` that is:

```json
{
  "version": 1,
  "projects": {
    "web": {
      "url": "http://localhost:3000",
      "pulls": { "install": "npm ci", "start": "npm run dev" }
    }
  }
}
```

With previews, use `"pulls": { "preview": "https://pr-{pr}.example.dev" }`. `{pr}`, `{branch}` and `{sha}` are filled in,
and `*` stands for the part only your host knows, such as `https://shop-*.vercel.app`: the address is then read from the
deployment on GitHub.

What it tests, in this order:

| It looks at | And tests |
| --- | --- |
| The issues the pull request closes | Their saved cases, and new ones from their acceptance criteria |
| A **Test plan** list in the pull request | Each line as an expectation |
| The parts of the app that changed | The cases of those parts, and every case tagged `smoke` |
| Only the description | Cases the model set for `test` writes from it |

A pull request that changes documents only has nothing to test, and that is what it says.

```
onecrew qa pr 12 --post        test one now, and write the result on GitHub
onecrew qa pr --open --post    every open one that has a newer commit
onecrew qa pr list             how each stands
onecrew qa auto on             every open one, every 15 minutes, on this computer
```

`onecrew schedule install` once lets this computer do it while OneCrew is closed. The result is one comment that is brought
up to date with each push, and a check named `onecrew/qa` that your branch rules can require.

**Without a computer of your own:** `onecrew qa ci` writes a GitHub Actions workflow that does the same. On a
[company server](company-server-pages.md), open **Tests** and press **Turn it on**: a pull request with that workflow is
opened for you. Add the secrets it names to the repository first. The workflow downloads OneCrew from its public
repository, so it needs a released version.

**From a fork:** its code would run on your computer and see your test accounts, so OneCrew does not test it by itself. Read
the change, then use `onecrew qa pr 12 --fork`.

## Test the app where it runs

The same cases run against dev, test, staging or production. Say once where each answers and what is tested there:

```
onecrew release env set staging --url https://staging.acme.com --tests tag:smoke
onecrew release env set production --url https://acme.com --only safe
onecrew qa env staging
onecrew qa env staging --cases sign-in --post
```

`--post` writes the result on GitHub, on the commit that is deployed there. Production runs only the cases with the tag you name
in `--only`. `onecrew qa ci` writes a GitHub Actions workflow that does this after each deployment GitHub is told of, and when you
start it. On a company server it is **Releases**, **Environments**: [page by page](company-server-pages.md#environments).

> Unverified: tested against a local app and a stand-in for GitHub, not yet on a hosted deployment.

## Test something in your own words

```
onecrew qa plan --prompt "A guest can check out with a coupon, and an expired one is refused" --run
```

On the QA page it is **Draft cases**, **My own words**, and then **Try without saving**.

## What happens after a test

Every team works differently, so you decide. Without a setting nothing is moved. Only the board columns and labels you
already have are used, and none is ever created.

```
onecrew qa flow failed --status rework --add-label needs-work --review
onecrew qa flow passed --status readyForStaging --remove-label needs-work
onecrew qa flow rework --by agent --rounds 2
onecrew qa flow
```

On the QA page it is **Pull requests**, **What follows a test**.

| Setting | What it does |
| --- | --- |
| `--status` | Moves the issue to a column of your board, by the state in your board mapping (`onecrew board map`) or by the column's name |
| `--add-label`, `--remove-label` | On the pull request and its issues |
| `--review` | Asks for changes after a failure, approves after a pass, as the GitHub account that is signed in |
| `rework --by agent` | An agent fixes what failed on the branch of the pull request, and it is tested again |

An agent starts after you say yes in the Inbox. With `--no-ask` it starts by itself. After the number of rounds you set, a
person is asked to take over. An agent never pushes to your main branch, runs your repository's checks before it pushes, and
does not change the test cases to make them pass. `onecrew qa rework 12` starts it by hand.

## While you sleep

```
onecrew qa run all --background
onecrew schedule add nightly --cases tag:smoke --at "daily 02:00"
```

At most two cases run at once unless `concurrency` in `.onecrew/qa.json` says otherwise. The result comes to your Inbox and
to the places your [delivery rules](scheduled-checks.md) name.

## When something is broken

A failure is in your Inbox once, however often it is seen. Approve it, and it is filed on GitHub with its steps, what was
expected and what was seen.

The tester also reports what it notices on the way, as a person would: something that could be better, or something that is
missing. Each is proposed as its own issue with its kind: **bug**, **improvement** or **something missing**. You can change the kind
and the title before it is filed. It gets the issue type or the label your repository already uses for that kind.

| Where | How |
| --- | --- |
| Web app | **Inbox**, or **Code**, **Tests**, **Findings**, **File issue** |
| Terminal | `onecrew inbox approve I-9 --type improvement --title "…"` |
| Company server | **QA**, a pull request, **What it noticed**, **Create issue** |
 When a commit says `Refs: #7`, the case runs again:

```
onecrew qa verify --post
```

It says on the issue whether the fix works. You close it.
