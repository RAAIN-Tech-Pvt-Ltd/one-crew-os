# Set up GitHub for your company

The app people sign in with, and the one button that connects your organization to the company server, click by click.

A company server uses GitHub for two separate things. Most problems come from mixing them up.

| | The sign-in app | Your company's own app |
| --- | --- | --- |
| What it is for | proving who each person is | reading teams, inviting people, saving the company's records, pull requests, issues and checks |
| Who sets it up | an owner of the GitHub organization, once | an owner of the GitHub organization, once |
| What it may do | read the public profile of the person signing in, nothing else | only what is listed in part 2, only in the repositories you choose |
| Where | GitHub's settings, then the server's first page | one button on the **Connections** page |

Working only on your own computer? You need neither: `gh auth login` is enough, and you can skip this page.

## Part 1: The sign-in app

### 1. Open the right page

Make the app belong to the organization, so it does not depend on one person's account.

1. On GitHub, press your picture at the top right, then **Your organizations**.
2. Press **Settings** beside your organization. If you do not see it, you are not an owner: ask one to do this part.
3. In the menu on the left, near the bottom, open **Developer settings**, then **OAuth Apps**.
4. Press **New OAuth app** (or **Register an application**).

No organization? Use [github.com/settings/applications/new](https://github.com/settings/applications/new) for your own account.

> Note: Choose **OAuth Apps**, not **GitHub Apps**. They look alike, and onecrew needs an OAuth app.

### 2. Fill it in

Use your server's real address in place of `crew.example.com`, with `https://` and nothing after it.

| Field | What to type |
| --- | --- |
| Application name | `Acme OneCrew OS`. People see it when they sign in |
| Homepage URL | `https://crew.example.com` |
| Application description | leave it empty, or say who to ask for help |
| Authorization callback URL | `https://crew.example.com`. GitHub requires it; this sign-in does not use it |
| **Enable Device Flow** | **tick it**. Sign-in fails without it |

Press **Register application**.

### 3. Copy the Client ID

The next page shows a **Client ID**, about 20 letters and numbers such as `Ov23li...`. Copy it. It is not a secret.

Do **not** press **Generate a new client secret**. onecrew never asks for one. If you made one, delete it.

### 4. Give it to the server

Paste the Client ID into **Client id of the GitHub app** on the server's first page, in
[step 5 of Run a company server](company-server.md).

### 5. Check it

1. Open your server's address in a private browser window and press **Sign in with GitHub**.
2. A code such as `WDJB-MJHT` appears. Open the GitHub page it links to and type it.
3. GitHub shows your app's name and asks for no access to code or repositories. Press **Authorize**.
4. You land on the Inbox.

## Part 2: Connect the company's GitHub

An owner of the GitHub organization does this once. It takes about two minutes and there is nothing to copy.

1. On the server, open **Settings**, then **Connections**. In **Company connections**, beside **GitHub**, press **Connect**.
2. Type your organization's name, as in `github.com/<name>`, and press **Go to GitHub**.
3. GitHub shows an app named `OneCrew OS` and your company, filled in. Press **Create GitHub App**.
4. GitHub asks where to install it. Choose **All repositories**, or select them, and press **Install**.

You come back to the server, and the row says **Connected**.

The app belongs to your organization, not to a person, so it keeps working when someone leaves, and it takes no seat. GitHub
gives the server access for one hour at a time and the server renews it. GitHub shows your company's app as the author of what
the server does.

### What the app may do

| Permission on GitHub | Why |
| --- | --- |
| Members: write | reading teams, inviting people |
| Administration: write, for repositories and the organization | choosing who can open a repository, and removing someone who leaves |
| Contents and Workflows: write | the company's records, releases, the test workflow you ask for |
| Pull requests and Issues: write | opening issues, writing results |
| Actions and Commit statuses: write | starting a workflow, showing a test's result |
| Projects: write | moving a card on your board |
| Checks, Deployments, Dependabot alerts and Metadata: read | the pages that show them |

### An app made before this version

It lacks **Administration**, and GitHub lets only an organization owner add it, once:

1. Open `https://github.com/organizations/<name>/settings/apps/<app>/permissions`. OneCrew shows the exact address when it needs it.
2. Set **Administration** to **Read and write** under **Repository permissions** and under **Organization permissions**, and save.
3. Accept the new permissions for the installed app.

### Check it

Open **People** and press **Sync with GitHub**. It says how many teams and members it read. If it does, GitHub is ready:
[bring your team in](onboard-your-team.md).

### Your own GitHub, for your own jobs

A person who runs jobs on the server connects their own account: **Connections**, **Yours**, **GitHub**,
**Connect**. GitHub asks once whether the company's app may act for you. It must be the GitHub account you sign in to the server with.

### The second way: a person's account

Beside **Connect**, **Sign in** makes the server work as one person instead of an app. Use it when nobody can create an app. The
account must be an owner of the organization, and what the server does shows that person's name.

1. Press **Sign in**, copy the code, open the GitHub page and type it.
2. Beside your organization press **Grant** if you see it, then **Authorize**.
3. GitHub blocks outside apps until an owner approves them
   ([GitHub's explanation](https://docs.github.com/en/organizations/managing-oauth-access-to-your-organizations-data/about-oauth-app-access-restrictions),
   read 2026-12-24). In the organization's **Settings**, **Third-party Access**, **OAuth app policy**, grant **GitHub CLI**.
4. With single sign-on (SAML), press **Authorize** or **Configure SSO** beside the organization as well.

GitHub's page names the place and network address of your server, because the server is what asks. That is expected; the app does
not show it. You can press **Connect** at any later time: everything goes on working until the app is installed.

## On your own computer

Your computer uses your own sign-in, never the server's.

```
gh auth login
gh auth status
```

Choose **GitHub.com**, **HTTPS** and **Login with a web browser**. An owner who invites people from the terminal also needs:

```
gh auth refresh -h github.com -s admin:org
```

## If something goes wrong

| You see | Why | Do this |
| --- | --- | --- |
| "GitHub refused to start a sign-in" | device flow is off, or the Client ID is wrong | open the app on GitHub, tick **Enable Device Flow** and press **Update application** |
| "is not an active employee in the registry" | the app works; the person has not been added | a company owner adds them under **People** |
| "the sign-in code expired" | codes last about 15 minutes | start again |
| "Not installed yet" | the app was made and the install page was closed | press **Install** on the **Connections** page |
| "That sign-in is no longer open" | more than 15 minutes passed, or another browser finished it | press **Connect** again |
| GitHub says the name is already taken | an app with that name exists, perhaps from an earlier try | change the name on GitHub's page, or delete the old app |
| "Needs you" beside GitHub | the app was removed or suspended on GitHub | install it again, then **Check again** |
| you signed in as someone else | the browser is signed in to another GitHub account | sign out on GitHub, then connect again |
| teams are missing, or 403 when inviting, with a person's account | the account is not an owner, or GitHub CLI is not approved | connect the app instead |
| 404 for the organization | the name is misspelled, or the account is not in it | use the name in `github.com/<name>` |
| a new repository is not covered | the app is installed on selected repositories only | **Change repositories** on the **Connections** page, then **Bring up to date** on **Server**, **Records and copies** |

## Change it later

| To | Do this |
| --- | --- |
| move the server to a new address | change the addresses in both apps on GitHub, then `ONECREW_DOMAIN` on the server |
| use another sign-in app | in the server's terminal: `onecrew hub client-id <new id> --as me`, while the server is signed in to GitHub as a company owner |
| add or remove repositories | **Connections**, **GitHub**, **Change repositories** |
| end the server's access at once | on GitHub, the organization's **Settings**, **GitHub Apps**, **Configure**, **Uninstall** |
| go back to a person's account | **Connections**, **GitHub**, **Disconnect**, then **Sign in** |

The app is tested against a stand-in for GitHub, not yet with a real organization.
