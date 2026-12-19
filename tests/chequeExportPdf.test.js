import { describe,it,expect } from 'vitest';
import { chequeExportPage, chequeExportGrid } from '../src/ai/chequeExportPdf.js';
import { reviewHistorical } from '../src/ai/historicalReview.js';
const field=(str,x,end,y)=>({str,width:end-x,transform:[9,0,0,9,x,y]});
const heads = ['סכום לתשלום','נ.מ.במקור','סה"כ','פרטים','שם ספק/מקבל','מספר ספק','ת.פרעון','ת.שיק','מספר שיק'].map((h,i)=>field(h,[25,86,149,228,320,399,445,488,526][i],[71,120,167,250,370,436,471,510,562][i],710));
const cheque=(n,y)=>[field(String(n),533,566,y),field('25/12/26',488,520,y),field('30/12/26',446,477,y),field('מקבל לדוגמה',345,394,y-0.3),field('123',420,436,y),field('100.00',45,74,y)];
const total=(v,y)=>[field(v,31,74,y),field('0.00',110,126,y),field(v,145,185,y)];
describe('multi-page cheque export: local geometry and completeness',()=>{
  it('includes last-page rows, preserves blanks and does not treat group numbers or subtotals as cheques',()=>{
    const p1=chequeExportPage([...heads,field('1234',545,566,685),field('שם קבוצה',530,566,671), ...cheque(1000001,659)]);
    const p2=chequeExportPage([...heads,...cheque(1000002,659),...total('200.00',640),...total('200.00',620)]);
    const out=chequeExportGrid([p1,p2]);
    expect(out.coverage).toMatchObject({pages:2,rows:2,unreadable:0,totalCheck:'matches',calculatedCents:20000,amountRows:2,printedCents:20000,subtotalDifferences:[]});
    expect(out.rows[2]).toEqual(['מקבל לדוגמה','100.00','1000002','2026-12-30']);
    const writes=[];const r=reviewHistorical({kind:'checks',grid:out.rows,records:[],source:out.source,writes});
    expect(r.review).toMatchObject([{page:1,sourceLine:1,needsBook:true},{page:2,sourceLine:1,needsBook:true}]);expect(writes).toHaveLength(0);
  });
  it('shows unknown lines or pages and flags mismatched printed totals',()=>{
    const p=chequeExportPage([...heads,...cheque(1000001,659),field('בלתי קריא',470,500,620),...total('90.00',590),...total('90.00',570)]);
    const r=chequeExportGrid([null,p]);
    expect(r.problems).toHaveLength(1);expect(r.subtotalWarning).toBeTruthy();expect(r.coverage).toMatchObject({pages:2,rows:2,unreadable:1,totalCheck:'mismatch'});
    const out=reviewHistorical({kind:'checks',grid:r.rows,records:[],source:r.source});
    expect(out.review).toHaveLength(2);expect(out.review[1]).toMatchObject({page:2,sourceLine:2});
  });
  it('reports row sum and printed sum separately and flags groups without removing their rows',()=>{
    const p=chequeExportPage([...heads,...cheque(1000001,659),...total('50.00',640),...total('50.00',620)]);
    const r=chequeExportGrid([p]);
    expect(r.coverage).toMatchObject({calculatedCents:10000,printedCents:5000,subtotalDifferences:[{group:1,startPage:1,startLine:1,endPage:1,endLine:1,calculatedCents:10000,printedCents:5000}]});
    expect(r.source).toMatchObject([{subtotalGroup:1}]);expect(r.rows).toHaveLength(2);
  });
  it('reviews all 612 eligible cheque rows without a 40-row truncation and never hides a duplicate on page 13',()=>{
    const rows=[['ספק','סכום','מספר שיק','מזהה פנקס','סטטוס','תאריך יעד'], ...Array.from({length:612},(_,i)=>['ספק בדיקה','100',String(i===611?1:i+1),'DEMO','ממתין','2026-01-01'])];
    const writes=[];const out=reviewHistorical({kind:'checks',grid:rows,records:[],suppliers:[{_id:'fixture',name:'ספק בדיקה'}],writes});
    expect(out.problems).toHaveLength(0);expect(out.proposed).toHaveLength(610);expect(out.review.map(x=>x.row)).toEqual([2,613]);expect(writes).toHaveLength(610);
  });
});

it('binds high numbered rows separately even within the same confirmation group',async()=>{const {historicalScope}=await import('../frontend/historicalScope.js');expect(historicalScope('batch',[601],[601,602])).not.toBe(historicalScope('batch',[602],[601,602]));});
