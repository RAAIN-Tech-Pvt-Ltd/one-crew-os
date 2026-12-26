# Run a company server

Put one onecrew for the whole company on a Linux server of yours, from an empty server to the owner signed in.

A company server gives everyone one address, such as `https://crew.example.com`, for people, decisions, the Inbox and the
chat. Code and coding agents stay on each person's computer. Plan about 30 minutes, most of it waiting for the first build.

## Before you start

| You need | Detail |
| --- | --- |
| a Linux server | 2 GB of free memory and 10 GB of free disk is a safe start (**assumption**: not measured with a large team). A server already busy with other programs can run out of memory |
| Docker with Compose | `docker compose version` prints a version |
| a domain name | an address you can point at the server |
| ports 80 and 443 | open to the internet, for the certificate and the site |
| a GitHub account | the owner's, and permission to register an OAuth app |

## Step 1: Point the address at the server

At your DNS provider, add one record:

| Type | Name | Value |
| --- | --- | --- |
| A | `crew` (for `crew.example.com`) | your server's IPv4 address |

On Cloudflare, set the record to **DNS only** until the site works. Then check it from your computer:

```
nslookup crew.example.com
```

It must print your server's address. A new record can take a few minutes.

## Step 2: Register the GitHub app people sign in with

Follow part 1 of [Set up GitHub for your company](github-app.md). It takes about five minutes, and you come back with a
**Client ID**. The two things people miss:

- choose **OAuth Apps**, not **GitHub Apps**
- tick **Enable Device Flow**

You do not need a client secret, so do not make one.

## Step 3: Start the server

On the server:

```
git clone https://github.com/RAAIN-Tech-Pvt-Ltd/one-crew-os.git
cd one-crew-os/deploy/company
echo "ONECREW_DOMAIN=crew.example.com" > .env
docker compose up -d --build
docker compose ps
```

The first build takes several minutes. `docker compose ps` should then show `onecrew` as `healthy`.

**Already have nginx on ports 80 and 443?** Start only the server with `docker compose up -d --build onecrew`, and use
`nginx.conf.example` in the same folder for the site. The notes at the top of `compose.yml` explain `ONECREW_BIND`, and
`ONECREW_MEMORY`, which stops onecrew from taking memory the other programs need.

## Step 4: Get the setup code

```
docker compose logs onecrew | grep "setup code"
```

The code works once and disappears when setup is done. Treat it like a password: whoever has it can name the owner.

## Step 5: Set the company up in the browser

Open `https://crew.example.com`.

1. Type the setup code and press **Continue**.
2. **Do you have a company repository already?** If you made one in
   [Set up your company](set-up-your-company.md), choose **Start from our repository**, sign the server in to GitHub and type
   its name, such as `acme/acme-os`. Otherwise skip this.
3. Fill in the company name, the owner's GitHub username and email, and the **Client ID** from step 2.
4. Press **Set up the server**, then **Sign in with GitHub**. GitHub shows a page where you type the short code.

You land on the Inbox, signed in as the owner.

## Step 6: Connect GitHub and the chat

Open **Settings**. Accounts are connected on **Connections**, **Company**; the repositories are on **Server**, **Records and
copies**.

| Do this | Why |
| --- | --- |
| Connections, **GitHub and Google Drive**: beside **GitHub** press **Connect**, then **Create** and **Install** on GitHub | reads teams, invites people, and saves the company's records. An owner of the organization does it: part 2 of [Set up GitHub for your company](github-app.md) |
| Server: **Connect it to GitHub** | keeps the records in a private repository, so they are not only on this server. Use an empty private repository, or the one they came from |
| Connections, **AI accounts**: sign in **Claude Code** or **Codex** | answers everyone's chat questions. Without it, each question is answered by the asker's own computer |
| Server: **Bring up to date** | reads your teams and repositories from GitHub and copies the repositories, so the chat can answer from them. It repeats by itself: the copies every 15 minutes, the teams every six hours. Each person gets answers only from repositories their teams have; an owner of the GitHub organization, from all of them. A repository over 500 MB, or from elsewhere, is added with **Add a repository to answer from** |
| Connections: **Google Drive** | lets the chat answer from your files, each person only from those they may open: [Google Drive](google-drive.md#what-the-chat-reads-in-your-drive) |

## Step 7: Finish the setup and switch assistants on

All of this is in the browser, on the server.

1. Open **Setup** and go through its seven parts. What is done already is only shown.
2. Open **People** and press **Sync with GitHub**, so the server knows your repositories.
3. Open **Settings**, **Connections**, then the **For assistants** tab. Under **Repositories your assistants read** press **Choose**, tick the repositories and press **Save**.
4. On the same tab turn on **CI runs**, **Pull requests**, **Issues**, **Releases** and **GitHub issues they write**.
5. Open **Company**, then **Assistants**, turn on the ones you want, such as the CTO and CEO assistants, and press **Run now** on one.
6. Open the **Inbox** to read what it found.

Optional, on the **Company** tab of Connections: [Google Drive](google-drive.md), [Slack](connect-slack.md), and
[Teams, Discord, WhatsApp and Telegram](messages.md#connect-a-service).

What every other page does, step by step: [Use the company server, page by page](company-server-pages.md).

## Step 8: Check it

- `https://crew.example.com/healthz` answers `ok`.
- **People** lists you as company owner.
- **Code**, then **Pull requests**, shows the open pull requests of your repositories.
- The chat, the speech bubble at the top right, answers "Who is responsible for each product?".

Next: [bring your team in](onboard-your-team.md), then [use the server, page by page](company-server-pages.md).

## Update it

An owner or system administrator updates it from the web: **Settings**, **General**, **Version**. See [Updating](updating.md).

Once in a while a version needs a newer image, for example for a newer system program, and the card says so. Then, on the server:

```
cd one-crew-os
git pull
cd deploy/company
docker compose up -d --build
```

Your data is kept. People may have to sign in again.

## Back it up

Everything the server keeps is in one Docker volume. This writes it to a file in the current folder:

```
docker compose stop onecrew
docker run --rm -v onecrew-company_data:/data:ro -v "$PWD":/backup debian:stable-slim tar czf /backup/onecrew-data.tgz -C /data .
docker compose start onecrew
```

The file holds sign-ins, so store it encrypted and away from the server.

## If something goes wrong

| You see | It means | Do this |
| --- | --- | --- |
| the address does not open | DNS or a firewall | check `nslookup`, and that ports 80 and 443 are open at your hosting provider too |
| a certificate warning | the certificate is not there yet | `docker compose logs proxy`; the address must point at this server, with Cloudflare on DNS only |
| `502 Bad Gateway` | the proxy runs and onecrew does not | `docker compose ps`, then `docker compose logs --tail 50 onecrew`. If the server is out of memory (`free -m`), give it more |
| no setup code in the log | the server is already set up | open the address and sign in |
| GitHub says device flow is off | the box was not ticked | open the OAuth app on GitHub and tick **Enable Device Flow** |
| "is not an active employee in the registry" | they have not been added | the owner adds them: [Bring your team in](onboard-your-team.md) |
| the terminal says it needs a new sign-in | it opens only within ten minutes of signing in | sign out, sign in, and open it again |
