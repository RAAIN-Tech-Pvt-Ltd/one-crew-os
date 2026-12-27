# Bring your team in

Add everyone from your GitHub organization at once, invite the people who are not in it yet, and add another owner.

This is for a company owner. It works the same on the company server, in the web app on your computer, and in the terminal.
It is tested against a stand-in for GitHub.

## Before you start

An **owner of the GitHub organization** connects it once. [Set up GitHub for your company](github-app.md) shows each click.

| Where you work | Do this once |
| --- | --- |
| the company server | **Connections** page, **Company connections**, **GitHub**, **Connect** |
| your computer | `gh auth refresh -h github.com -s admin:org` |

## Which way to add someone

| They are | Use |
| --- | --- |
| already in your GitHub organization | **Sync with GitHub** |
| not in the organization, and you know their GitHub username | **Add a person**, and tick their teams |
| not in the organization, and you only have their email | **Invite by email** |

## Add everyone in your organization

1. Open **People** and press **Sync with GitHub**.
2. Type the organization, such as `acme`, and the department, position and authority to give everyone who is new.
3. Tick the confirmation and press **Sync**.

It adds each member who is not here yet and finishes onboarding for those in a team. People already added are left as they
are, so you can sync again whenever someone joins. In the terminal:

```
onecrew company people sync --org acme --department engineering --position Engineer --as me
```

Everyone new gets the same position and authority, so start with **Employee**. GitHub gives an email address only when a
person made theirs public; for the others onecrew keeps GitHub's no-reply address.

## Add one person by GitHub username

1. Open **People** and press **Add a person**.
2. Fill in a short id, their GitHub username, email, position and department.
3. Tick their **GitHub teams**, and add single repositories if they need any, one to a line, such as `acme/shop=write`.
4. Press **Add**.

They are invited to the organization with those teams. Until they accept, their row says onboarding is waiting. Once they have,
open the row and press **Finish onboarding**.

## Invite someone by email

1. Open **People** and press **Invite by email**.
2. Type their email, position and department, and tick their teams.
3. Press **Send the invitation**. GitHub sends the email.
4. When they have accepted, press **Sync with GitHub**.

The sync uses the answers from the invitation when the email on their public GitHub profile is the one you invited. Otherwise it
uses the answers you give the sync.

```
onecrew company people invite lee@example.com --org acme --department design --position Designer --team design --as me
```

## Departments

A department groups people and the products they work on, and has a lead. Open **People** and press **Departments**.

Until you have them, **Choose departments** on the same page offers Leadership, Engineering, Product, Design, Marketing, Sales, Customer Success, Operations, Finance and Human
Resources, and more for larger companies. Each gets its folder in Google Drive, shared with its people.

When you add or sync people, onecrew proposes the department from their position or GitHub team. The People page
also lists people whose position or team points to another department than the one they are in. You decide; nobody is moved by itself.

| To | Do this |
| --- | --- |
| add one | **Add a department**: its name, its lead and who moves into it |
| move people into one | **Move people in** on its card, and tick them |
| add someone new to one | **Add a new person** on its card |
| rename it or change its lead | **Edit** |
| close one | **Close**, and choose the department that takes its people and products |
| change one person's department, position or manager | open the person and press **Change** |

A company owner or a system administrator does this. It changes no one's authority or access: those come from the person's
authority and GitHub teams. In the terminal:

```
onecrew company department list
onecrew company department add "Customer support" --lead kim --person lee --as me
onecrew company people move lee --department customer-support --as me
```

## Add another owner

Use **Add a person** and choose **Company owner** as the authority. We suggest every company has two owners, so that one person
being away stops nothing.

## Why it sometimes asks for a decision

Any one company owner may add people, and each hire is recorded under **Decisions**. A company that wants a second pair of
eyes can ask for two people instead.

| Adding a person needs | What happens |
| --- | --- |
| any one company owner (the default) | an owner adds people or syncs directly, and the decision is recorded for them |
| two people | one proposes the hire, another approves it under **Decisions**, and then the person is added. A sync lists those it could not add |

A company owner changes it on the **People** page with **Change**, or in the terminal:

```
onecrew company hiring status
onecrew company hiring two --as me
onecrew company hiring one --as me
```

Any owner can change it back, and every change is kept with who made it. While only one person can approve hiring, they are
not held up by it. This is about adding people only: every other decision, such as budget or pay, still needs someone other
than the person who proposed it.

## What each authority may do on the company server

| Authority | On the server |
| --- | --- |
| Company owner, System administrator | everything: people, setup, the server, assistants' records |
| Auditor | reads everything, changes nothing |
| Everyone else | their Inbox, the directory, decisions they may answer or proposed, the chat, pull requests and releases of their teams' repositories, their own computers and jobs |

## Send this to each new person

What they can do once they are in is in [Use the company server, page by page](company-server-pages.md).

> Open https://crew.example.com and sign in with GitHub. If you work with code, follow "Connect your computer" in the onecrew docs. If sign-in
> says you are not an active employee, tell me your GitHub username.

## If something goes wrong

| You see | Do this |
| --- | --- |
| GitHub refused, with 403 or 404 | the account is not an owner of the organization, or did not allow managing it: see **Before you start** |
| "needs an approved decision" | your company asks for two people, or you are not a company owner: propose it, and have someone who can approve do so |
| onboarding stays on waiting | the person has not accepted GitHub's email; they can also open github.com/acme and accept there |
| a grant is refused as above the policy | the company's access policy allows less: lower the permission or change the policy |
| a person has left | `onecrew company people offboard <id> --as me`: see [Run the company](company-os.md) |
