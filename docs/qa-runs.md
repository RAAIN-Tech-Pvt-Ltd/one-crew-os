# QA runs

Write test cases in plain words, have them carried out on your real web or mobile app while you watch, and file what is broken with its evidence.

OneCrew does the testing you do by hand. You write what to do and what to expect, in plain words. A coding agent carries it
out on your running app, in a real browser or on a phone, and OneCrew keeps a picture of every step.

## Say how your app is reached

In `.onecrew/qa.json`:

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

`accounts` names environment variables, never the values. A test opens your app and the addresses you list under
`allowedOrigins`, and nothing else, so nobody tests a live site by mistake. `onecrew qa ready web` checks it, and
`onecrew qa setup` says what is missing on this computer.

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

Open **QA** in the web app to watch the real screen beside the steps, pause it or stop it. Afterwards you have a picture for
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

## While you sleep

```
onecrew qa run all --background
onecrew schedule add nightly --cases tag:smoke --at "daily 02:00"
```

At most two cases run at once unless `concurrency` in `.onecrew/qa.json` says otherwise. The result comes to your Inbox and
to the places your [delivery rules](scheduled-checks.md) name.

## When something is broken

A failure is in your Inbox once, however often it is seen. Approve it, and it is filed on GitHub with its steps, what was
expected and what was seen. When a commit says `Refs: #7`, the case runs again:

```
onecrew qa verify --post
```

It says on the issue whether the fix works. You close it.
