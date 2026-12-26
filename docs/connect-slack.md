# Connect Slack

Connect your company's Slack to a company server with one button, and what onecrew reads and sends there.

With Slack connected, onecrew can send messages to people and channels, and people and assistants can read the channels the app is
in. It is tested against a stand-in for Slack, not yet with a real workspace.

## On the company server

You must be a company owner or system administrator in onecrew, and allowed to install apps in Slack.

1. Open **Settings**, then **Connections**. In **Company connections**, beside **Slack**, press **Connect**.
2. Press **Make the Slack app** in the window. Slack opens with everything filled in. Choose your workspace, then **Next** and **Create**.
3. On Slack's **Basic Information** page, copy the **Client ID** and the **Client Secret** into the window.
4. Press **Go to Slack**, then **Allow**.

You come back to the server, and the row says **Connected** with your workspace's name. Next time, connecting is one press.

Then, in Slack, invite the app to each private channel it should reach: type `/invite @OneCrew OS` there.

## What it may do

| Permission in Slack | Why |
| --- | --- |
| see channels, and private channels it was invited to | choosing where to look |
| read messages in channels it is in | answering what was said there |
| see people's names | knowing who wrote a message |
| send messages | messages from onecrew |

It cannot read direct messages between people, and the chat does not search Slack yet. In onecrew a person sees only the channels they are in on Slack.

## Say who each person is

Slack does not tell onecrew which employee a Slack account belongs to. Copy a person's member ID from their Slack profile, then:

```
onecrew company people contact maya --slack U012AB3CD --as me
```

## On your own computer

Without a server, keep the app's token in your computer's secret store: [send messages](messages.md) shows the commands.

## If something goes wrong

| You see | Do this |
| --- | --- |
| Slack says `bad_redirect_uri` | the app was made for another address. In the Slack app, **OAuth & Permissions**, add your server's address followed by `/connect/slack` |
| Slack asks for approval | your workspace's administrator approves the app, then press **Connect** again |
| "That sign-in is no longer open" | more than 15 minutes passed: press **Connect** again |
| a private channel is missing | invite the app to it |

## Disconnect it

On **Connections**, **Company**, **Chat apps**, press **Disconnect** beside **Slack**. The server ends the token at Slack and forgets it.
