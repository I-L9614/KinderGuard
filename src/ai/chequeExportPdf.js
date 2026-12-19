// Recognize only the repeated column signature of a digital cheque export.
// Never infer a bank account, status, handover or actual clearance from report headings.
const boxHeaders = ['סכום לתשלום', 'נ.מ.במקור', 'סה"כ', 'פרטים', 'שם ספק/מקבל', 'מספר ספק', 'ת.פרעון', 'ת.שיק', 'מספר שיק'];
const clean = (s) => s.normalize('NFKC').replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '').trim();
const decimal = (s) => /^[\d,]+\.\d\d$/.test(s) ? Math.round(Number(s.replaceAll(',', '')) * 100) : null;
const day = (s) => { const m = /^(\d\d)\/(\d\d)\/(\d\d|\d{4})$/.exec(s); return m ? `${m[3].length === 2 ? '20' : ''}${m[3]}-${m[2]}-${m[1]}` : ''; };
const near = (a,b,n=2) => Math.abs(a-b) < n;
export const chequeExportPage = (items) => {
  const cells = items.filter(i => i.str?.trim() && i.transform).map(i => ({ s: clean(i.str), x: i.transform[4], end: i.transform[4] + i.width, y: i.transform[5] }));
  const hdr = cells.find(c=>c.s===boxHeaders.at(-1));
  if (!hdr) return null;
  const h = cells.filter(c=>near(c.y,hdr.y)).sort((a,b)=>a.x-b.x);
  if (h.map(c=>c.s).join('|') !== boxHeaders.join('|')) return null;
  const offset = (index, delta) => h[index].end + delta;
  const right = {number:offset(8,4.2), due:offset(6,6), issue:offset(7,9.4), code:offset(5,0.5), amount:offset(0,3.2), tax:offset(1,9.4), total:offset(2,18.2)};
  const body = cells.filter(c=>c.y < hdr.y-3).sort((a,b)=>b.y-a.y);
  const groups=[];for (const c of body) { const row=groups.at(-1); if (row && near(row.y,c.y)) row.cells.push(c); else groups.push({y:c.y,cells:[c]}); }
  const rows=[]; const totals=[]; let unresolved=0;let prev=null;
  for (const {y,cells: c} of groups) {
    const at = (key) => c.filter(v=>near(v.end,right[key],key==='tax'?5:2.8));
    const numbers = at('number').filter(v=>/^\d+$/.test(v.s));
    const amount = at('amount').map(v=>decimal(v.s)).filter(v=>v!==null);
    const due = at('due').map(v=>day(v.s)).filter(Boolean);
    const issue = at('issue').map(v=>day(v.s)).filter(Boolean);
    const supplierCode = at('code').filter(v=>/^\d+$/.test(v.s));
    const subtotal = amount.length===1 && c.length===3 && at('total').some(v=>decimal(v.s)!==null) && at('tax').some(v=>decimal(v.s)!==null);
    if (subtotal) { totals.push({ at: rows.length, amount:amount[0] }); prev=null; continue; }
    if (numbers.some(v=>v.s.length>=5) || (amount.length && (due.length||issue.length||supplierCode.length))) {
      const party=c.filter(v=>v.end>h[4].x && v.end<right.code-7 && /\p{L}/u.test(v.s));
      const supplier=party.sort((a,b)=>b.x-a.x).map(v=>v.s).join(' ');
      const row={ values:[supplier,amount.length===1?(amount[0]/100).toFixed(2):'',numbers.length===1?numbers[0].s:'',due.length===1?due[0]:''], cents:amount.length===1?amount[0]:null, suspect:numbers.length!==1||amount.length!==1||due.length!==1||issue.length!==1, issue:issue.length===1?issue[0]:'', y };
      rows.push(row);prev=row;continue;
    }
    // Known group code or heading, never treated as a cheque or issuing book.
    if (c.length===1 && at('number').length && (/^\d{1,4}$/.test(c[0].s) || /\p{L}/u.test(c[0].s))) {prev=null;continue;}
    // Wrapped payee/details lines are not independent records. Associate only a nearby clear payee fragment.
    if (prev && prev.y-y<11 && c.every(v=>v.end<right.code+2)) {
      const extra=c.filter(v=>v.end>h[4].x && v.end<right.code-7 && /\p{L}/u.test(v.s)).sort((a,b)=>b.x-a.x).map(v=>v.s).join(' ');
      if(extra) prev.values[0]=[prev.values[0],extra].filter(Boolean).join(' ');
      continue;
    }
    // Do not silently discard anything outside the recognized layout.
    if (c.length) { rows.push({values:['','','',''],cents:null,suspect:true,y}); unresolved++;prev=null; }
  }
  return {rows,totals,unresolved};
};

export const chequeExportGrid = (pages) => {
  const rows=[['ספק','סכום','מספר שיק','תאריך יעד']];const source=[];const pageCounts=[]; const problems=[];
  let calculatedCents=0, footer=null, subtotalNumber=0, subtotalCents=0, subtotalReadable=true;
  let subtotalStart=0, amountRows=0;
  const subtotalDifferences=[];
  for (const [i,page] of pages.entries()) {
    if(!page?.rows.length) { problems.push(`עמוד ${i+1}: מבנה הדוח לא זוהה. לא ניתן לשמור מהקובץ הזה.`); subtotalReadable=false; continue; }
    pageCounts.push({page:i+1,rows:page.rows.length});
    let cursor=0;
    const append = (end) => {
      for (;cursor<end;cursor++) {
        const r=page.rows[cursor];rows.push(r.values);source.push({page:i+1,line:cursor+1,unreadable:r.suspect, issueDate:r.issue||undefined});
        if(r.cents!==null) {calculatedCents+=r.cents;subtotalCents+=r.cents;amountRows++;} else subtotalReadable=false;
      }
    };
    for (const [k,t] of page.totals.entries()) {
      append(t.at);
      if(i===pages.length-1 && page.totals.length>=2 && k===page.totals.length-1 && t.at===page.rows.length) { footer=t.amount;continue; }
      subtotalNumber++;
      if(subtotalReadable && subtotalCents!==t.amount && source.length>subtotalStart) {
        const first=source[subtotalStart],last=source.at(-1);
        subtotalDifferences.push({group:subtotalNumber,startPage:first.page,startLine:first.line,endPage:last.page,endLine:last.line,calculatedCents:subtotalCents,printedCents:t.amount});
        for(let row=subtotalStart;row<source.length;row++)source[row].subtotalGroup=subtotalNumber;
      }
      subtotalStart=source.length;subtotalCents=0;subtotalReadable=true;
    }
    append(page.rows.length);
  }
  const subtotalWarning = (footer!==null && footer!==calculatedCents) || subtotalDifferences.length ? 'סכומי הביניים והסכום המודפס הם לבקרה בלבד. יש פער מול הסכומים בשורות. לא הושמט שיק. אשרו רק שורות שפרטיהן אומתו.' : '';
  if (subtotalWarning && !subtotalDifferences.length) for(const r of source)r.subtotalGroup = -1;
  return {rows,source,problems,subtotalWarning,coverage:{pages:pages.length,rows:source.length,unreadable:source.filter(x=>x.unreadable).length,pageCounts,calculatedCents,amountRows,printedCents:footer,subtotalDifferences,totalCheck:footer===null?'not_available':footer===calculatedCents?'matches':'mismatch'},chequeExport:true};
};
