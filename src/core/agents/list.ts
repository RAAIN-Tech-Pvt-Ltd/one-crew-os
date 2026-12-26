/**
 * The one list of coding agents. A new agent is added here and nowhere else: its command, install step and, when onecrew
 * keeps accounts for it, how it signs in and which instruction file it reads.
 */
/** The registry ids that accounts, capacity and routing know. Each is an entry of AGENTS (checked by a test). */
export const ACCOUNT_IDS = ['claude', 'codex', 'gemini', 'opencode'] as const;
export type AccountId = (typeof ACCOUNT_IDS)[number];

export interface AgentTool {
  id: string;
  name: string;
  command: string;
  aliases?: string[];
  /** How to install it, from the tool's own documentation. */
  install?: string;
  docs?: string;
  /** Arguments that start the tool's own sign-in; absent when it signs in from inside its screen. */
  signIn?: string[];
  signInNote?: string;
  /** The project file it loads by itself, when its documentation says so. */
  reads?: string;
  /** What it loads when that file is not there. */
  readsInstead?: readonly string[];
  /** Arguments added when this file exists, so the tool loads the project pointers. */
  readFlag?: { file: string; args: string[] };
  /** Arguments that start it as an Agent Client Protocol server; absent when it cannot run that way. */
  acp?: string[];
  /** Only its ACP mode is recorded, so it has no screen of its own to open. */
  acpOnly?: boolean;
  /** Added by you. */
  own?: boolean;
}

export interface Agent extends AgentTool {
  /** Present when onecrew tracks accounts and routes work for it. Its sign-in and names can differ from the screen's. */
  account?: {
    /** Position in the setup menu and account listings. */
    order: number;
    name: string;
    /** Whose account it signs in to. */
    whose: string;
    signIn: string[];
    keyEnv: string[];
    instructions: string;
    aliases: string[];
  };
}

/**
 * Details come from each tool's documentation (read 2026-11-28); the order follows weekly package downloads measured
 * that day, which count installs and updates rather than people.
 */
export const AGENTS: readonly Agent[] = [
  { id: 'codex', name: 'OpenAI Codex', command: 'codex', aliases: ['openai', 'chatgpt'], install: 'npm install -g @openai/codex', docs: 'https://developers.openai.com/codex/cli', signIn: ['login'], reads: 'AGENTS.md',
    account: { order: 2, name: 'OpenAI Codex (ChatGPT)', whose: 'your ChatGPT plan or OpenAI API key', signIn: ['login'], keyEnv: ['OPENAI_API_KEY'], instructions: 'AGENTS.md', aliases: ['openai', 'chatgpt', 'gpt'] } },
  { id: 'claude', name: 'Claude Code', command: 'claude', aliases: ['anthropic', 'claude-code'], install: 'npm install -g @anthropic-ai/claude-code', docs: 'https://code.claude.com/docs/en/overview', signIn: ['auth', 'login'], reads: 'CLAUDE.md', readsInstead: ['.claude/CLAUDE.md', 'CLAUDE.local.md', 'AGENTS.md'],
    account: { order: 0, name: 'Claude Code', whose: 'your Anthropic account (Claude subscription or API key)', signIn: [], keyEnv: ['ANTHROPIC_API_KEY'], instructions: 'CLAUDE.md', aliases: ['anthropic', 'claude-code'] } },
  { id: 'opencode', name: 'OpenCode', command: 'opencode', install: 'npm install -g opencode-ai', docs: 'https://opencode.ai/docs/', signInNote: 'type /connect inside it', reads: 'AGENTS.md', acp: ['acp'] },
  { id: 'copilot', name: 'GitHub Copilot CLI', command: 'copilot', aliases: ['github-copilot'], install: 'npm install -g @github/copilot', docs: 'https://github.com/github/copilot-cli', signInNote: 'type /login inside it', reads: 'AGENTS.md' },
  { id: 'gemini', name: 'Gemini CLI', command: 'gemini', aliases: ['google', 'gemini-cli'], install: 'npm install -g @google/gemini-cli', docs: 'https://github.com/google-gemini/gemini-cli', signInNote: 'needs a paid Gemini API key or a Gemini Code Assist licence; free, Pro and Ultra accounts use Antigravity CLI (agy)', reads: 'GEMINI.md', acp: ['--acp'],
    account: { order: 1, name: 'Gemini CLI', whose: 'a paid Gemini API key, or a Gemini Code Assist licence', signIn: [], keyEnv: ['GEMINI_API_KEY', 'GOOGLE_API_KEY'], instructions: 'GEMINI.md', aliases: ['google', 'gemini-cli'] } },
  { id: 'qwen', name: 'Qwen Code', command: 'qwen', install: 'npm install -g @qwen-code/qwen-code', docs: 'https://github.com/QwenLM/qwen-code', signInNote: 'type /auth inside it', reads: 'AGENTS.md' },
  { id: 'cline', name: 'Cline', command: 'cline', install: 'npm i -g cline', docs: 'https://docs.cline.bot/cline-cli/overview', signIn: ['auth'] },
  { id: 'aider', name: 'Aider', command: 'aider', install: 'python -m pip install aider-install, then: aider-install', docs: 'https://aider.chat/docs/install.html', signInNote: 'set your provider key variable', readFlag: { file: 'AGENTS.md', args: ['--read', 'AGENTS.md'] } },
  { id: 'goose', name: 'Goose', command: 'goose', install: 'see https://github.com/aaif-goose/goose', docs: 'https://goose-docs.ai/docs/quickstart', signIn: ['configure'], reads: 'AGENTS.md', acp: ['acp'] },
  { id: 'agy', name: 'Antigravity CLI', command: 'agy', aliases: ['antigravity'], install: 'see the notice at https://github.com/google-gemini/gemini-cli', docs: 'https://github.com/google-gemini/gemini-cli', signInNote: 'sign in inside it' },
  // Read 2026-12-05. Its installer is not an npm package, so the person follows the page.
  { id: 'grok', name: 'Grok Build', command: 'grok', aliases: ['grok-build'], install: 'see https://docs.grok.com/build/overview', docs: 'https://docs.grok.com/build/overview', signIn: ['login'] },
];

