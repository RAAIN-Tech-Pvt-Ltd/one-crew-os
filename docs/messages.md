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

Answers arrive in your [Inbox](roles-and-inbox.md) when your company runs a [hub](company-os.md). Discord is the
exception: answers there stay in Discord.

## When a coding agent wants to write

An agent can send a message too, but not to anyone it likes. Its first message to a person or a channel waits in your
Inbox with the whole text. Approve it and it goes out, and later messages
to the same place go by themselves. Reject it and it is never
sent. Every message says who wrote it, you or an agent.

## Connect a service

Someone in your company makes the app or bot once, in Slack, Telegram, Teams, WhatsApp or Discord. Then:

```
onecrew message service slack --secret-env SLACK_BOT_TOKEN
onecrew social secret set SLACK_BOT_TOKEN
onecrew company people contact maya --slack U012AB3CD --as me
```

The first command keeps only the name of the secret in `.onecrew/chat.json`. The secret itself stays in your computer's
secret store. The same connection also serves [approving company posts](social-posts.md) from a chat.

To bring answers back, the service has to reach your company hub, at `/hooks/slack`, `/hooks/telegram`, `/hooks/teams` or
`/hooks/whatsapp`. Each address works once its secret is set on the hub:

| Service | On the hub |
| --- | --- |
| Slack | `ONECREW_SLACK_SIGNING_SECRET` |
| Telegram | `ONECREW_TELEGRAM_WEBHOOK_SECRET` |
| Teams | `ONECREW_TEAMS_APP_ID` |
| WhatsApp | `ONECREW_WHATSAPP_APP_SECRET`, `ONECREW_WHATSAPP_VERIFY_TOKEN` |

WhatsApp lets a company write only to someone who wrote to its number in the last day. For anyone else, use
`--open whatsapp`.
