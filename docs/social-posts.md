# Company posts

Plan posts for your company's social accounts, have them written from your own documents, and publish only what a person approved.

You say once what your company posts about, where and when. OneCrew writes each post from your own documents, release
notes and finished work, asks the people who may speak for the company, and publishes exactly what they approved.

## Connect your accounts

Register an app for your company on each platform, keep it, and sign in once:

```
onecrew social app                          # where to register each app, and the return address to give it
onecrew social app set linkedin 86abc       # asks for the app's secret
onecrew social accounts connect linkedin:acme
```

Your browser opens the platform's own sign-in page. You can do all of it from **Connections** in the web app, on
your computer or on your company's server, where the platform comes back to the server's own address. Tokens are
kept in your computer's secret store (Keychain, Secret Service or Windows Credential Manager), never in a file. OneCrew
renews them, and tells you a week ahead when you have to sign in again yourself.

`onecrew social accounts` lists them, and `onecrew social accounts disconnect linkedin:acme` takes a sign-in back.

## Plan a post

```
onecrew social plan add "The new export" --to linkedin:acme,x:acme --at "once 2027-01-10 09:00" --releases
onecrew social plan add "One tip a week" --to linkedin:acme --at "weekly mon 09:00" --doc docs/tips.md --tone "short and calm"
```

`--to` names accounts as `<platform>:<name>`, where the name is your own word for the account. `--at` takes `once`,
`daily`, `weekdays`, `weekly` and `monthly`, in this computer's time. Name the facts it may use with `--search`, `--doc`,
`--releases` and `--work`; with none of them it searches your documents for the topic.

A post is drafted 24 hours before it goes out, so there is time to read it. `--lead 3d` changes that. If nobody approved
it in time it moves to the plan's next date, or is dropped with `--late skip`. Nothing is ever published without an
approval.

`onecrew social plan list` shows each plan with its next date, and `onecrew social list` the posts.
`onecrew social pause` stops every publish at once, and `onecrew social resume` starts it again.

## What is written, and what is checked

Each account gets its own version, in that platform's length and style. The model may use only the facts it is given, and
the post shows which ones it used. `onecrew social show P-1` prints the whole post, and
`onecrew social write P-1 "shorter, and say who it is for"` has it written again.

Before anyone is asked to approve it, OneCrew checks:

- the length, as each platform counts it, and that every link answers
- the words your company does not allow
- names that are not public yet: what your roadmap lists as planned, and anything you hold back with
  `onecrew company decision propose "Team spaces" --action unreleased`
- anything that looks like a password or a key

A post that fails is written once more. If it fails again it stops, and you are told why in the Inbox.

## On the Posts page

**Posts** in the web app shows a calendar of what goes out, with the dates your plans still have ahead. Open a post to see
exactly what each account gets, with its pictures and videos, and to approve it, change its words, send it back or reject
it. Afterwards the same page has its address on each platform, and a button to send it again where it did not arrive.
Pausing a plan, or everything, is there too.

## Pictures and videos

```
onecrew social plan add "The new export" --to linkedin:acme --at "once 2027-01-10 09:00" --asset docs/img/export.png
onecrew social plan add "Watch it work" --to tiktok:acme,youtube:acme --at "weekly fri 16:00" --clip media/demo.mp4@12+30
```

`--asset` takes a picture or a video from your repository, `--brand` draws a card from your brand kit, and `--clip`
cuts seconds out of a video: here 30 seconds from second 12, framed upright for TikTok and YouTube Shorts. OneCrew fits
each file to the platform. Clips need ffmpeg on the computer, and cards need Chrome or Edge.

`--generate` allows a made picture when nothing else gives one. No service for that is connected by default, and
anything made is marked as made where you approve it.

## Approve it

A post that passed its checks waits in your [Inbox](roles-and-inbox.md), in the terminal, the web app and on your phone,
with every account's words and pictures. Approve it, send it back with what to change, or reject it. In the terminal:

```
onecrew social approve P-1                      prints the whole post
onecrew social approve P-1 --version 1 --yes    approves exactly that version
onecrew social change P-1 "say who it is for"   has it written again
onecrew social edit P-1 --account x:acme --text "Exports now finish in seconds."
onecrew social reject P-1 "not this week"
```

With people in your [company registry](company-os.md), only a company owner, a department lead or a project owner may
approve, and you can change who in `.onecrew/company/authority.json`. A coding agent can never approve. Any change to a
post, even a comma, needs a new approval.

### In Slack, Telegram, Teams or WhatsApp

The people who approve can also get the whole post in their chat, with buttons to approve it, ask for a change or reject
it. [Connect the service](messages.md#connect-a-service) once, and say who they are there:

```
onecrew company people contact maya --slack U012AB3CD --as me
```

The buttons answer through your [company hub](company-os.md), which has to be reachable from the internet. The hub checks
that a press really came from the service.

On WhatsApp, an approver who has not written to your number in the last day first gets your approved template. The post
follows after they answer it. Without a hub, the message says where to answer instead of showing buttons.

## What happens at its time

An approved post goes out within 15 minutes of its time, while a computer or server with your plans is running. If a
platform gives no clear answer, OneCrew looks at the account before it sends anything again, so a post never appears
twice. A post that a platform refuses is in your Inbox with the reason.

```
onecrew social show P-1       where it was published, with its address
onecrew social retry P-1      send it again where it did not arrive
onecrew social remove P-1     take it down
```

Instagram fetches pictures from the internet, so it needs your [company hub](company-os.md). OneCrew opens an address for
the picture there and closes it as soon as Instagram has it.

TikTok keeps what a new app posts private until it has audited the app. OneCrew says so before you approve, and shows who
can see each post afterwards.

## What worked

For 30 days, OneCrew reads once a day how many people saw each post, and its likes, comments and shares, as far as the
platform says. They are on the post's page and in `onecrew social show P-1`. The
[marketing assistant](roles-and-inbox.md) puts the posts that reached the most and the fewest people in its weekly note,
with what each was written from, so your next plan can repeat what worked.

```
onecrew role connect github-issue
onecrew role on marketing
```

## The company's own rules

`.onecrew/social.json` in the repository holds what the company decided once:

```json
{
  "version": 1,
  "approvers": 2,
  "banned": ["best in the world"],
  "unreleased": ["Team spaces"],
  "daily": { "x": 3 },
  "quiet": "22:00-07:00"
}
```

A wrong entry refuses the whole file, so a typing mistake never loosens a rule.
