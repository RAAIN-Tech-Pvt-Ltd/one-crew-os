# Decide who can open what

On a company server, give people the documents they need and nothing else, keep staff records out of the repository, back them up, and close everything when someone leaves.

On a [company server](company-server.md), nobody but the company owner opens a company document until a rule allows it. You decide on one
page: **Settings**, **Access**. The same rules count in the web app, the terminal, search and the chat.

## Open documents to people

1. Open **Access**, **Documents** and press **Give access**.
2. Choose the folder or file, who, and what they may do. Add a last day if it should end by itself.

| Level | They may |
| --- | --- |
| View | read, search, ask the chat about it, and download it |
| Edit | also change it, and add documents to the folder |
| Manage | also move it, and decide who else may open it |

**Who** is everyone, a role, a department, a GitHub team or one person. A rule on a department follows its people: someone who
moves to another department loses the old one's documents and gets the new one's.

**Keep a folder apart** is for a private folder inside an open one, such as payroll inside finance. Rules on the folders above do
not reach it.

**Move or rename a folder** shows every file that moves first. Links between documents, settings and rules follow it.

People read and change their documents under **Work**, **Documents**. Each save is a commit in the company repository, in their name.

> Note: a rule here does not stop someone who can open the company repository on GitHub itself. **Access**, **GitHub** lists who can, and
> **Close it** ends it. They keep using onecrew as before.

An assistant that reads the company repository reads all of it, and its report goes to those who run or audit the company.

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
```

## Not there yet

- Drive sharing and leaving are tested against stand-ins for Google and GitHub, not yet with a real company.
- `documents pull` makes copies. A change is made on the Documents page, not by sending a file back.
