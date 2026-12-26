/** What OneCrew OS reads from each connected service, in one place: the Connections page and the guides both show it. */
export interface Covered { what: string; how: 'read' | 'name' | 'no'; detail: string }

export const DRIVE_FILES: readonly Covered[] = [
  { what: 'Google Docs, Word (.docx)', how: 'read', detail: 'All text, headings, tables and footnotes. Not comments or pictures' },
  { what: 'Google Sheets, Excel (.xlsx)', how: 'read', detail: 'Every sheet, with the values shown in the cells. Not charts or formulas' },
  { what: 'Google Slides, PowerPoint (.pptx)', how: 'read', detail: 'Every slide and its speaker notes. Not pictures' },
  { what: 'PDF', how: 'read', detail: 'All text, page by page. A scanned PDF has no text, only pictures, so only its name is known' },
  { what: 'Text, Markdown, CSV, JSON, YAML, XML, HTML', how: 'read', detail: 'All of it' },
  { what: 'Pictures, video, sound, drawings', how: 'name', detail: 'Found by name. What is in them is not read' },
  { what: 'Old Office files (.doc, .xls, .ppt), zip files and others', how: 'name', detail: 'Found by name. Save it as .docx, .xlsx, .pptx or PDF to have it read' },
  { what: 'Files over 25 MB', how: 'name', detail: 'Found by name' },
];

export interface Service { id: string; name: string; reads: string; writes: string; never: string; who: string }
export const SERVICES: readonly Service[] = [
  { id: 'drive', name: 'Google Drive', reads: 'Every file in the connected Drive, at the moment someone asks', writes: 'The company folders and who may open them, and a document or result someone sends there', never: 'Deletes a file, or moves, renames or shares a folder an owner did not approve in the plan', who: 'A person is answered only from files Drive shares with them and their role allows' },
  { id: 'github', name: 'GitHub', reads: 'Teams, repositories, every issue and pull request with its comments and reviews, project boards, releases and checks. Text and code files are searched; other files are not', writes: 'Issues, comments and pull requests a person approves, and who can open a repository when the owner changes it', never: 'Pushes to a main branch', who: 'A person is answered only from repositories their teams give them' },
  { id: 'slack', name: 'Slack', reads: 'Messages and threads in channels, in the terminal with onecrew company connector. Not files or pictures in them', writes: 'Messages, results and approvals', never: 'Reads direct messages', who: 'A person sees the channels they are in, and the public ones if they are not a guest' },
  { id: 'chat-apps', name: 'Teams, Discord, WhatsApp and Telegram', reads: 'What people send to its bot, such as an answer to a question it asked', writes: 'Messages, results and approvals', never: 'Reads your other chats', who: 'Each person links their own account' },
  { id: 'ai', name: 'Claude Code and Codex', reads: 'For the chat: the question and the passages found for it. For a job: the repository it runs in', writes: 'For the chat: nothing. For a job: a branch or a pull request, never your main branch', never: 'Gets a file the person who asks may not open', who: 'What is sent to an agent goes to its provider, Anthropic or OpenAI, under the terms of that account' },
];
