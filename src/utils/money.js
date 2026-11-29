// Whole-shekel display rounding (product rule: amounts are shown in whole
// shekels, half a shekel and above rounds up, below half rounds down).
// Stored values are untouched - this is for what a person SEES only.
export const roundShekel = (x) => { const n = Number(x); if (!Number.isFinite(n)) return 0; return n < 0 ? -Math.round(-n) : Math.round(n); };
export const shekel = (x) => `${roundShekel(x).toLocaleString('he-IL')} ₪`;
