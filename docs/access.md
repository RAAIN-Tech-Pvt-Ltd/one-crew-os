# Decide who can open what

On a company server, give people the documents they need and nothing else, keep staff records out of the repository, back them up, and close everything when someone leaves.

On a [company server](company-server.md), nobody but the company owner opens a company document until a rule allows it. You decide on one
page: **Settings**, **Access**. The same rules count in the web app, the terminal, search and the chat.

## Open documents to people

1. Open **Access**, **Documents** and choose a folder or file in the tree. On the right you see who opens it now.
2. Press **Give access**, choose who and what they may do. Add a last day if it should end by itself.

| Level | They may |
| --- | --- |
| View | read, search, ask the chat about it, and download it |
| Edit | also change it, and add documents to the folder |
| Manage | also move it, and decide who else may open it |

**Who** is everyone, a role, a department, a GitHub team or one person. A rule on a department follows its people: someone who
moves to another department loses the old one's documents and gets the new one's.

**Make private** is for a folder inside an open one, such as payroll inside finance. People who open the folder above then no longer
open this one. Before you press it, the page names who loses it.

**Move or rename** gives a folder another place or name. You see every file that moves first. Links between documents, settings and
rules follow it.

People read and change their documents under **Work**, **Documents**. Each save is a commit in the company repository, in their name.

> Note: a rule here does not stop someone who can open the company repository on GitHub itself. **Access**, **GitHub** lists who can, and
> **Close it** ends it. They keep using onecrew as before.

An assistant that reads the company repository reads all of it, and its report goes to those who run or audit the company.

## What onecrew suggests

**Overview** lists what each person seems to need and what nobody should have, with the reason beside it. Tick what is right and
approve it once; the crossed-out eye puts away one you do not want. Nothing is given or ended before you say yes. The suggestions come from:

- the department, role and teams a person has, and what most others beside them were given
- the repositories of their department, and the ones they work on for another
- people on a repository who are not in your company, or who can delete it without needing to
- the limits your company set for a repository, which a suggestion never goes over

## Repositories on GitHub

**GitHub** shows every repository of the organization: which teams and people reach it, at what level, and whether changes can reach
the main branch without a review. Choose one to change a team's or a person's level, or to let one person in until a day. OneCrew asks
GitHub again after each change, and says so if GitHub did not do it.

> The company's GitHub app needs **Administration: read and write** for this. Without it the page shows what it knows from your last
> sync and names what an organization owner has to allow.

## Google Drive, also for people with a personal email

Sharing uses each person's Google account. That is their work email unless it is another one:

1. The person opens **Access**, **Overview** and types the Google account they use. An owner can do it for them under **Google Drive**, **Google accounts**.
2. An owner approves it, because every folder of that person is then shared with that address.

Under **Google Drive**, choose a folder and press **Give access**, or paste the address of one file. Private folders such as
**Payroll** cannot be opened to everyone. If your Google Workspace does not allow sharing outside the company, the page says so and who
can change it.

## Ask for access

Anyone presses **Ask for access**, names the repository, folder or file, and says why. The owners get it in their Inbox. A yes gives
the access at once, until the day that was agreed; the person reads the answer in their own Inbox.

## See what someone can open, and why

**Access**, **People**: choose a person. You see their documents with the rule that gives each, their repositories, Drive folders and jobs. Everyone
sees their own under **Overview**.

Once a day the server compares GitHub and Google Drive with your rules. When somebody changed access there, the owners get it in their
Inbox. It changes nothing by itself. **Check now** does it at once.

## Keep staff records out of the repository

Who works here, their roles and approvals start in the company repository, where everyone who can open it reads them. Under **Access**,
**Staff records**, an owner presses **Move them to this server**.

- They are then in the server's closed folder, with every change, who made it and when.
- The repository's older history still holds them. Remove that yourself if it matters to you.
- A computer with a copy of the repository no longer has the list of people. Commands that need it work on the server.

## Backups

Switch them on under **Staff records**. You get a **recovery key**, shown once: put it in a password manager. The server cannot open its own
backups, so a stolen backup is useless without your key, and so is a backup whose key you lost.

- Every day it saves staff records with their history, hours and leave, and the company repository if it is not on GitHub. The last 14 are kept.
- **Test a restore** opens the newest one with your key and checks every part. Do it once now.
- **Download** one now and then, so a lost server does not take its backups with it.
- Sign-ins are not in them. A restored server asks for GitHub, Google and the AI accounts again.

To restore, stop the server, put the file on it and run this. It asks for the key, says what is inside, and keeps what was there before.

```
onecrew host restore onecrew-2026-12-27T01-00-00Z.ocbackup
```

## When someone leaves

1. **Access**, **People**, **Start**: choose who leaves and who takes their open work.
2. Someone with the authority approves it on **Decisions**.
3. **Finish** passes on their issues and pull requests, then ends their GitHub teams, repositories, Drive folders, rules and jobs. Each is asked
   again, and what remains is named, such as their Google account.

They are signed out of the server at once. No file is deleted.

## In a terminal

On a computer [connected to the server](connect-your-computer.md) these ask the server as you:

```
onecrew company documents                      # what you may open
onecrew company documents pull policies        # download those, and no others
onecrew company access give finance department:Finance edit --until 2027-03-31
onecrew company access                         # the rules
onecrew company access for lee                 # everything one person can open
onecrew company access suggestions             # then: accept <id>
onecrew company access ask repo shop read --why "to check the prices"
onecrew company access drive give departments/finance person:lee view --until 2027-01-31
onecrew company access github                  # who reaches each repository
```

## Not there yet

- Drive sharing and leaving are tested against stand-ins for Google and GitHub, not yet with a real company.
- `documents pull` makes copies. A change is made on the Documents page, not by sending a file back.
