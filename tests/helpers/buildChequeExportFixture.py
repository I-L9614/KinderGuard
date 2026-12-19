"""Create the synthetic two-page cheque export, with no customer data."""
from pathlib import Path
from reportlab.pdfgen.canvas import Canvas
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
font = next(Path('/usr/share/fonts').rglob('NotoSansHebrew-Regular.ttf'))
pdfmetrics.registerFont(TTFont('Hebrew', str(font)))
fixture = Path(__file__).resolve().parents[1] / 'fixtures' / 'cheque-export-synthetic.pdf'
c = Canvas(str(fixture), pagesize=(595,842), invariant=True)
def draw(t,x,end,y):
    v=t[::-1] if any('א'<=l<='ת' for l in t) else t
    tx=c.beginText(x,y); tx.setFont('Hebrew',9); tx.setHorizScale(100*(end-x)/pdfmetrics.stringWidth(v,'Hebrew',9));tx.textOut(v);c.drawText(tx)
def heads():
    for t,x,e in zip(['סכום לתשלום','נ.מ.במקור','סה"כ','פרטים','שם ספק/מקבל','מספר ספק','ת.פרעון','ת.שיק','מספר שיק'],[25,86,149,228,320,399,445,488,526],[71,120,167,250,370,436,471,510,562]):draw(t,x,e,710)
def row(n,y,name='ספק בדיקה'):
    for t,x,e in [(n,533,566),('03/10/25',488,520),('05/10/25',446,477),('123',420,436),('100.00',45,74)]:draw(t,x,e,y)
    if name:draw(name,345,394,y-.3)
def tot(v,y):
    for t,x,e in [(v,31,74),('0.00',110,126),(v,145,185)]:draw(t,x,e,y)
heads();row('1000001',659);tot('100.00',640);c.showPage()
heads();row('1000002',659);row('1000003',644,'');tot('160.00',626);tot('260.00',608);c.showPage();c.save()
