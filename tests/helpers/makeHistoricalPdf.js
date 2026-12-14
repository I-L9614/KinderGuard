// Minimal digital PDF with one synthetic text table. No external service.
export const makeHistoricalPdf = (rows) => {
  const stream = ['BT /F1 10 Tf', ...rows.flatMap((r, y) => r.flatMap((s, x) => s ? [`1 0 0 1 ${25 + 108*x} ${730 - 24*y} Tm (${s}) Tj`] : [])), 'ET'].join('\n');
  const objs = ['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R] /Count 1 >>','<< /Type /Page /Parent 2 0 R /MediaBox [0 0 900 800] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>','<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>', `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`];
  let pdf='%PDF-1.4\n'; const xref=[];
  objs.forEach((o,i)=>{xref.push(Buffer.byteLength(pdf));pdf+=`${i+1} 0 obj\n${o}\nendobj\n`;});
  const start=Buffer.byteLength(pdf);
  pdf+=`xref\n0 6\n0000000000 65535 f \n${xref.map(i=>`${String(i).padStart(10,'0')} 00000 n \n`).join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`;
  return Buffer.from(pdf);
};
