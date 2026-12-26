# Messages to colleagues

Send a line about your work to a colleague or a channel on Slack, Teams, Telegram, WhatsApp or Discord, and read the answer in your Inbox.

"Can you look at this pull request?" "The checkout test fails since this morning." Send lines like these from where you
work, with the link already in them.

## Use your own app

This needs no setup. The words open in the app you already use, and you press Send there:

```
onecrew message "Can you review this?" --about 12 --open teams --to maya
onecrew message "The checkout test fails" --open whatsapp --to +9779800000000
```

`--open` takes `slack`, `teams`, `whatsapp`, `telegram`, `discord` and `email`. Slack and Discord do not take words from
outside, so OneCrew puts them on your clipboard and opens the app.

## Send it from OneCrew

Once your company connected its own app or bot, a message goes out directly:

```
onecrew message "Can you review this?" --about 12 --to maya --by sam
onecrew message "Version 2 is out" --to team-channel --by sam
```

- `--to` is a person in your [company registry](company-os.md), or a channel you named with `onecrew deliver targets`.
- `--about` adds one line about a work item (`W-3`), something in your Inbox (`I-0004`), an issue or pull request (`12`), or
  any https address.
- The first message to anyone new is shown to you before it goes. Add `--yes` to send it.

```
onecrew message list          what was sent
onecrew message replies       fetch the answers now
```

Answers arrive in your [Inbox](roles-and-inbox.md) when your company runs a [hub](company-os.md). On Discord, press
**Reply** under the message.

## When a coding agent wants to write

An agent can send a message too, but not to anyone it likes. Its first message to a person or a channel waits in your
Inbox with the whole text. Approve it and it goes out, and later messages
to the same place go by themselves. Reject it and it is never
sent. Every message says who wrote it, you or an agent.

## Connect a service

Open **Settings**, then **Connections**. On a company server, Slack is [connected with a button](connect-slack.md). For the
others, press **Connect** beside the app. The window lists what to copy from the service's own page, and onecrew tries it there
before it keeps anything. You must be a company owner or system administrator.

| App | What you copy | What is left after that |
| --- | --- | --- |
| Discord | one bot token, from the Discord Developer Portal | press **Add to your server** |
| Telegram | one bot token, from @BotFather | nothing |
| WhatsApp | App ID, App secret and a system user's access token, from Meta | paste the address and the word the page shows into your app's webhook settings at Meta |
| Microsoft Teams | App ID, tenant ID and a client secret, from the Azure Bot a Microsoft 365 administrator makes | press **Teams app** and upload the file in Teams |

### Link yourself

On the company server, everyone links their own account under **Settings**, **Connections**, **You in chat apps**. Press **Link me**:

| App | What happens |
| --- | --- |
| Telegram | the bot opens. Press **Start** |
| WhatsApp, Microsoft Teams | a chat with the company's number or bot opens with a code written. Press **Send** |
| Discord | copy the line the page shows and send it in your company's Discord server. Only you see the answer |

The code is yours, works once and for 15 minutes. An owner can still fill in anyone's id under **People in chat apps**, and does so for
Slack; whoever connects Slack is linked by that. Then press **Test** to send yourself a message.

A person must be in the Discord server the bot was added to. Teams needs the Teams app installed first, and WhatsApp the webhook set at
Meta: WhatsApp takes that [only in its own dashboard](https://developers.facebook.com/docs/graph-api/reference/app/subscriptions/) (read 2026-12-26).

Connect them on the company server when you want answers back. On your own computer messages only go out. These connections are
tested against stand-ins for each service, not yet with real accounts.

In a terminal, `onecrew message connect discord --token-env DISCORD_BOT_TOKEN` does the same, and so do `telegram`, `whatsapp` and
`teams`. The token is read from the environment variable you name.

### By hand

To keep each secret where you choose, make the app or bot yourself and name the secret:

```
onecrew message service slack --secret-env SLACK_BOT_TOKEN
onecrew social secret set SLACK_BOT_TOKEN
onecrew company people contact maya --slack U012AB3CD --as me
```

The first command keeps only the name of the secret in `.onecrew/chat.json`. The secret itself stays in your computer's
secret store. The same connection also serves [approving company posts](social-posts.md) from a chat.

To bring answers back to a hub of your own, the service has to reach your company hub, at `/hooks/slack`, `/hooks/telegram`, `/hooks/teams` or
`/hooks/whatsapp`. Each address works once its secret is set on the hub:

| Service | On the hub |
| --- | --- |
| Slack | `ONECREW_SLACK_SIGNING_SECRET` |
| Telegram | `ONECREW_TELEGRAM_WEBHOOK_SECRET` |
| Teams | `ONECREW_TEAMS_APP_ID` |
| WhatsApp | `ONECREW_WHATSAPP_APP_SECRET`, `ONECREW_WHATSAPP_VERIFY_TOKEN` |

WhatsApp lets a company write only to someone who wrote to its number in the last day. For anyone else, use
`--open whatsapp`.
