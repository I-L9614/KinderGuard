// Suggests which existing branch a document belongs to, from the name or address text the model read off it.
// Deterministic and conservative: a suggestion needs exactly one matching branch, otherwise nothing is suggested
// and the user picks. It is only a preselected, labelled choice in the form; the user still reviews and saves.
const GENERIC = new Set(['מעון', 'מעונות', 'גן', 'גני', 'יום', 'בית', 'הילדים', 'ילדים']);
const norm = (s) => String(s || '').normalize('NFKC').replace(/[\u0591-\u05C7]/g, '').toLowerCase().replace(/["'״׳`.,;:()\[\]\-_/\\]/g, ' ').replace(/\s+/g, ' ').trim();
const coreName = (name) => { const t = norm(name).split(' ').filter(Boolean); const core = t.filter((w) => !GENERIC.has(w)); return core.join(' '); };
const streetOf = (address) => norm(String(address || '').split(/[,،]/)[0]).replace(/\d+/g, ' ').replace(/\s+/g, ' ').trim();
const hasPhrase = (text, phrase) => phrase.length >= 3 && ` ${text} `.includes(` ${phrase} `);

const pick = (list, by) => list.slice(0, 3).map((b) => ({ id: String(b._id), name: b.name, by }));

// Deterministic fallback. Street/address evidence first (a chain name like "אנאל" repeats across daycares and is never trusted alone);
// the branch name is used only when no street matches. Returns every candidate (max 3), never picks between several.
export const suggestBranches = (documentText, branches) => {
  const text = norm(documentText);
  if (!text || !Array.isArray(branches)) return [];
  const byAddress = branches.filter((b) => hasPhrase(text, streetOf(b.address)));
  if (byAddress.length) return pick(byAddress, 'address');
  return pick(branches.filter((b) => hasPhrase(text, coreName(b.name))), 'name');
};

export const suggestBranch = (documentText, branches) => {
  const r = suggestBranches(documentText, branches);
  return r.length === 1 ? r[0] : null;
};
