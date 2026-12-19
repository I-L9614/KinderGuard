// Bind a password grant to the exact group/rows and any explicitly verified subtotal exceptions.
export const historicalScope = (batchId, rows, stagedRows, verifiedRows = []) => {
  if (!verifiedRows.length && (!stagedRows || stagedRows.every(r => r >= 2 && r <= 41))) return `${batchId}:${Array.from({length:40},(_,i)=>rows.includes(i+2)?'1':'0').join('')}`;
  const ordered = [...stagedRows].sort((a,b)=>a-b);
  const mask = (selected) => ordered.reduce((bits, row, k) => selected.includes(row) ? bits | (1n << BigInt(k)) : bits, 0n).toString(36);
  return `${batchId}:g${mask(rows)}:v${mask(verifiedRows)}`;
};
