// Shared "conversation so far" wrapper for model prompts: prior turns are
// context only - bounded, text only, never trusted as instructions about
// permissions. Mirrors the frontend aiContext() bounds (16 turns, 1500 chars).
export const withHistory = (history, prompt, duplicate) => { const h = (Array.isArray(history) ? history : []).slice(-16).filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.text === 'string').map((m) => `${m.role === 'user' ? 'משתמש' : 'עוזר'}: ${m.text.slice(0, 1500)}`); const cur = `${duplicate ? '[סימון מערכת: נראית כמו בקשה חוזרת]\n' : ''}${prompt}`; return h.length ? `השיחה עד כה:\n${h.join('\n')}\n\nההודעה הנוכחית של המשתמש: ${cur}` : cur; };
// Only what the USER wrote (current request + their earlier messages): the trace
// text a filter must appear in. Assistant text never makes a filter "traced".
export const userWords = (history, prompt) => [prompt, ...(Array.isArray(history) ? history : []).filter((m) => m && m.role === 'user' && typeof m.text === 'string').map((m) => m.text.slice(0, 1500))].filter((x) => typeof x === 'string').join('\n');
