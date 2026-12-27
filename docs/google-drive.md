# Connect Google Drive

Give onecrew a folder in your company's Google Drive, click by click, and keep HR and finance folders closed.

onecrew can make and use a set of company folders in your Google Drive: knowledge, policies, legal, finance, HR and one for
each department. This is optional. The chat can then answer from
the files in your Drive. Connecting has been done with a real Google Drive; the rest is tested against a stand-in for Google.

## Read this first: who can open the folders

Google passes a folder's sharing down to everything in it, so everyone the top folder is shared with can open every folder
inside, **HR, finance and legal too**. Connecting changes nobody's access.

So share the top folder with the company owners only until you have done
[step 7](#step-7-put-the-folders-in-order-and-share-them). There onecrew shows whom each folder would be shared with, and changes it when
you approve.

## Before you start

You must be a company owner or system administrator in onecrew. Your company registers onecrew with Google once, which takes about
five minutes. After that, connecting is one press.

| Way | Use it when |
| --- | --- |
| **Sign in with Google**, steps 1 to 6 | you run a company server. This is the usual way |
| [A key file](#the-second-way-a-key-file) | you work without a server, or do not want the connection to belong to a person's account |

## Choose the Google account first

The folders belong to the Google account you choose in step 6. It can be a different email from the one you use for onecrew.
Which kind it is decides one setting in step 3:

| The account that will own the folders | Audience in step 3 | What to expect |
| --- | --- | --- |
| A company address in Google Workspace, such as `you@acme.com` | **Internal** | nothing to renew each week, no warning page |
| A `gmail.com` address, even one you use only for the company | **External**, with that address under **Test users** | Google warns that the app is not verified, and ends the access after 7 days until you publish the app |

An **Internal** app refuses every address outside its own organization with "Error 403: org_internal", also the address that
made the app.

## Step 1: Make a Google Cloud project

1. On the server, open **Connections**, then **Company**. Beside **Google Drive** press **Connect**. The window shows these steps with their links.
2. Open [the new project page](https://console.cloud.google.com/projectcreate), name it `onecrew` and press **Create**.
3. Check that the project menu at the top of Google's page shows `onecrew`.

## Step 2: Turn on the Google Drive API

Open [Google Drive API](https://console.cloud.google.com/apis/library/drive.googleapis.com), check that the title says **Google
Drive API**, and press **Enable**. Google may label it "Google Enterprise API". It is the right one.

## Step 3: Say who may use it

1. Open [Google Auth Platform](https://console.cloud.google.com/auth/overview) and press **Get started**.
2. Type a name, such as `Acme OneCrew OS`, and your email.
3. Under **Audience** choose **Internal** for a Google Workspace address, or **External** for a `gmail.com` address. If
   **Internal** cannot be chosen, the project is not in an organization: use **External**.

With **External**, do this too:

1. Open [Audience](https://console.cloud.google.com/auth/audience) and add the address from step 6 under **Test users**.
2. While the app is in testing, Google [ends the access after 7 days](https://developers.google.com/identity/protocols/oauth2#expiration)
   and you connect again. To stop that, press **Publish app** on the same page once it works, then connect again. Google names
   the 7 days for apps in testing only.
3. A published app that Google has not verified still shows the warning, and [100 people at most](https://support.google.com/cloud/answer/15549945)
   can ever allow it. onecrew needs one.

Google's pages were read on 2026-12-26.

## Step 4: Make the client

1. Open [Clients](https://console.cloud.google.com/auth/clients), press **Create client** and choose **Web application**.
2. Under **Authorized redirect URIs** press **Add URI** and paste the address the onecrew window shows. It looks like
   `https://crew.example.com/connect/google`.
3. Press **Create**.

## Step 5: Paste the two values

Copy the **Client ID** and the **Client secret** into the window. Leave the folder field empty and onecrew makes a folder
named `OneCrew OS` for you. This is the usual way.

To use a folder you already have:

1. Open it in [Google Drive](https://drive.google.com), signed in with the account you will connect. It must be able to edit the folder.
2. Copy the address from the browser's address bar. It looks like `https://drive.google.com/drive/folders/1AbC...`.
3. Paste it into the folder field.

The secret works like a password. The server keeps it in its own closed data folder.

## Step 6: Allow it

Press **Sign in with Google**, choose the account that should own the folders, the one step 3 was set for, and leave Google Drive ticked. If Google warns that the app is not verified, continue: it is your own app. You come back to
the server, and the row says **Connected**, with the account and how many folders are set up.

Everything the server does in Drive is done as that account. A separate account made for this keeps working when a person leaves.

## Step 7: Put the folders in order and share them

On the server, the company owner opens **Settings**, **Access**, **Google Drive**. It compares your Drive with this structure:

| In `OneCrew OS` | Holds | Who opens it |
| --- | --- | --- |
| **Start here** | where to begin | everyone |
| **Company** | knowledge base, policies, onboarding | everyone |
| **Teams** | a folder for each department, with **Shared** and **Private** in it | the department; everyone opens **Shared** |
| **Projects** | **Active** and **Archive** | everyone |
| **Restricted** | **People (HR)**, **Finance**, **Payroll**, **Legal** | the few whose role needs each one |

1. Read the plan: new folders, new names, folders that move, sharing that ends and sharing that begins.
2. If the company folder itself is shared with many people, leave **End that sharing** ticked. It opens **Restricted** too.
3. Folders of your own beside the structure stay as they are. To bring one in, choose its place in the list.
4. Press **Approve**. It takes a few minutes, and anything that did not work is named.

Nothing is deleted, and a folder that moves keeps its files and links. **Put names and places back** undoes the moves and names;
who may open the folders stays closed. If the Drive or your people change after you looked, the plan is refused and you look again.

Once the folders are in order, onecrew keeps them so. When you add a person or a department, move someone or sync with GitHub, it makes
the folder that is missing and shares or ends exactly what that change calls for. If Google refuses something, the page names it and the
plan holds it. Once a day onecrew compares
the sharing with your rules and tells the owners in their Inbox when somebody changed it in Google Drive.

> Tested against a stand-in for Google Drive, not yet with a real one. A share with a Google group is named and left alone, because
> onecrew does not know who is in it.

People who use a personal Google account are shared with at that address, once an owner approved it:
[Google Drive, also for people with a personal email](access.md#google-drive-also-for-people-with-a-personal-email).

## The second way: a key file

A service account is a Google account for a program instead of a person. Do steps 1 and 2 above, then:

1. Open [Service accounts](https://console.cloud.google.com/iam-admin/serviceaccounts) and press **Create service account**. Name it
   `onecrew-drive`, choose no role, and press **Done**. Copy its email, which ends in `.iam.gserviceaccount.com`.
2. Press the email, then **Keys**, **Add key**, **Create new key**, **JSON**. A file is downloaded. It works like a password.
3. In [Google Drive](https://drive.google.com), make a folder in a **Shared drive** and share it with that email as **Content
   manager**. The account [has no storage of its own](https://developers.google.com/workspace/drive/api/guides/about-shareddrives)
   (read 2026-12-25), so a folder in a personal My Drive can fail.
4. On the server, press **Use a key file** beside **Google Drive**. Paste everything in the file and the folder's address.
5. Delete the downloaded file.

> Note: "Service account key creation is disabled"? Google turns it off for organizations
> [made since May 3, 2024](https://docs.cloud.google.com/organization-policy/restrict-service-accounts) (read 2026-12-25). Use
> **Sign in with Google** instead.

On your own computer, keep the file outside every repository and point `ONECREW_DRIVE_KEY` at it. The folder id is the last part
of its address.

```
export ONECREW_DRIVE_KEY=/path/to/key.json
onecrew company drive setup --root <folder-id>
onecrew company drive status
```

In PowerShell the first line is `$env:ONECREW_DRIVE_KEY = "C:\path\to\key.json"`.

## What you can do with it now

| | Where |
| --- | --- |
| keep and open files | Google Drive, as always |
| ask what your files say, or which ones there are | the chat, at the top right of the web app: [what it may read](#what-the-chat-reads-in-your-drive) |
| see which files a person may open | `onecrew company drive files --as me`, in the terminal |
| write a week's hours as a Sheet in the HR folder | `onecrew company drive export timeclock --as me`, in the terminal |
| keep files of your own choice for a folder onecrew uses | `onecrew company drive map <key> <folder-id>` |

On the server, an owner opens the terminal with the button at the top right of the web app.

**Not built yet:** a page that lists Drive files, and assistants reading Drive or writing documents to it.

## What the chat reads in your Drive

For every question the chat searches the whole connected Drive, by file name and content, and checks each file for the person
who asks. Who may open a file is asked again every time, so a change in sharing counts at once.

| Where the file is | Who gets it in an answer |
| --- | --- |
| In a company folder onecrew uses, or a folder inside it | a person whose role opens that folder, **and** whom Google Drive shares the file with |
| Anywhere else in the Drive | a person Google Drive shares the file with, by their email, their company's domain or a group onecrew knows |
| Shared only by "Anyone with the link" | nobody, outside the company folders |

- The email that counts is the one on the person's profile in onecrew. Whoever pressed **Connect** also counts as the Google
  account they signed in with, so they find everything that account owns, within the company folders' rules.
- Google Docs, Sheets and Slides, Word, Excel, PowerPoint, PDF and text files are read. Pictures, video and other files are
  found by name: [the whole list](connections.md#which-files-in-google-drive).
- The parts that answer the question go to the coding agent that answers your chat, such as Claude Code, as with your
  repositories.

## If something goes wrong

| You see | Do this |
| --- | --- |
| Google says `redirect_uri_mismatch` | the address under **Authorized redirect URIs** must be exactly the one the window shows |
| "restricted to users within its organization", `org_internal` | the app is **Internal** and you chose an address outside its organization. A `gmail.com` address is always outside. Choose your Google Workspace address, or open [Audience](https://console.cloud.google.com/auth/audience), change the app to **External** and add the address under **Test users**. The Client ID and secret stay the same |
| "administrator does not allow this app" | your Google Workspace administrator allows the client ID under **Security**, **Access and data control**, **API controls** |
| "Google Drive was not ticked" | connect again and leave the Google Drive box ticked |
| the chat says there is no file you may open | share the files with the email on your onecrew profile. If you connected the Drive yourself, press **Connect again** once, so onecrew knows that account is yours |
| "Google ended the Drive sign-in" | press **Connect again**. It ends when the account's password changes, the access is removed, or after 7 days with **External** in testing: [publish the app](#step-3-say-who-may-use-it) |
| "that is not a service account key" | paste the whole file, from the first `{` to the last `}` |
| "that folder is not shared with ..." | share the folder with exactly that email, wait a minute, and connect again |
| Google says the API has not been used or is disabled | step 2, in the same project as the service account |
| Google says the storage quota has been exceeded | the folder is in a personal My Drive: use a Shared drive |
| you cannot share outside your organization | your Google Workspace administrator must allow the service account's email |
| "Google could not be reached from here" | the server tried four times. See that it may open `www.googleapis.com` and `oauth2.googleapis.com`, then try again |

## Disconnect it

On **Connections**, press **Disconnect** beside **Google Drive**. The server ends its access at Google and forgets it; the folders and
files stay. A key file is only forgotten: delete the key itself under **Keys** in Google Cloud.
