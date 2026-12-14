// Stable representation of the exact selected rows, short enough for the step-up API.
export const historicalScope = (batchId, rows) => `${batchId}:${Array.from({ length: 40 }, (_, i) => rows.includes(i + 2) ? '1' : '0').join('')}`;
