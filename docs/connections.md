# What each connection reads

For Google Drive, GitHub, Slack, chat apps and AI accounts, what onecrew reads, what it writes, what it never does and which kinds of files it can read.

The same facts are on the **Connections** page, under **What ... is used for** at each service.

## At a glance

| Service | Reads | Writes | Never |
| --- | --- | --- | --- |
| **Google Drive** | Every file in the connected Drive, at the moment someone asks | The company folders and who may open them, and a document or result someone sends there | Deletes a file, or moves, renames or shares a folder an owner did not approve in the plan |
| **GitHub** | Teams, repositories, every issue and pull request with its comments and reviews, project boards, releases and checks. Text and code files are searched; other files are not | Issues, comments and pull requests a person approves, and who can open a repository when the owner changes it | Pushes to a main branch |
| **Slack** | Messages and threads in channels, in the terminal with onecrew company connector. Not files or pictures in them | Messages, results and approvals | Reads direct messages |
| **Teams, Discord, WhatsApp and Telegram** | What people send to its bot, such as an answer to a question it asked | Messages, results and approvals | Reads your other chats |
| **Claude Code and Codex** | For the chat: the question and the passages found for it. For a job: the repository it runs in | For the chat: nothing. For a job: a branch or a pull request, never your main branch | Gets a file the person who asks may not open |

## Who sees what

| Service | Who sees it | Guide |
| --- | --- | --- |
| **Google Drive** | A person is answered only from files Drive shares with them and their role allows | [Connect it](google-drive.md) |
| **GitHub** | A person is answered only from repositories their teams give them | [Connect it](github-app.md) |
| **Slack** | A person sees the channels they are in, and the public ones if they are not a guest | [Connect it](connect-slack.md) |
| **Teams, Discord, WhatsApp and Telegram** | Each person links their own account | [Connect them](messages.md#connect-a-service) |
| **Claude Code and Codex** | What is sent to an agent goes to its provider, Anthropic or OpenAI, under the terms of that account | [Connect them](agent-sign-in.md) |

## Where the chat looks

| Place | Does the chat read it? |
| --- | --- |
| Company records, such as people and decisions | Yes, those your role shows you |
| Repositories | Yes: text and code files |
| Google Drive | Yes: the kinds of files below |
| Slack and the other chat apps | No |
| GitHub issues, pull requests, project boards, releases and checks | Yes, in the repositories you may read |

## Which files in Google Drive

A Drive holds every kind of file. Each one can be found by its name. This is what is read inside it:

| Kind of file | Read? | What you get |
| --- | --- | --- |
| Google Docs, Word (.docx) | Yes | All text, headings, tables and footnotes. Not comments or pictures |
| Google Sheets, Excel (.xlsx) | Yes | Every sheet, with the values shown in the cells. Not charts or formulas |
| Google Slides, PowerPoint (.pptx) | Yes | Every slide and its speaker notes. Not pictures |
| PDF | Yes | All text, page by page. A scanned PDF has no text, only pictures, so only its name is known |
| Text, Markdown, CSV, JSON, YAML, XML, HTML | Yes | All of it |
| Pictures, video, sound, drawings | Name only | Found by name. What is in them is not read |
| Old Office files (.doc, .xls, .ppt), zip files and others | Name only | Found by name. Save it as .docx, .xlsx, .pptx or PDF to have it read |
| Files over 25 MB | Name only | Found by name |

For each question the chat opens up to 10 files that match best, and takes the parts that answer it. Name the file in your
question to have more of it read. If a file could not be read, the answer says which one and why.

## What is kept

- Google Drive files are never copied to a disk to keep. Their text stays in memory for a while, so the next question is faster. Who may
  open a file is asked again for every question.
- A PDF is written to a private temporary file while it is read, and deleted at once.
- Repositories are copied to the server, and an index of their text is kept there. On your own computer the index is made from your folder.
- Issues and pull requests are kept on the server or computer as a list and brought up to date for each question. Comments and reviews are read when a question is about them.
- Your conversations are kept on the server or computer you asked on, for you alone, until you delete them.
