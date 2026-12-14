"""Regenerate the committed synthetic RTL PDF with reportlab and Noto Sans Hebrew."""
from pathlib import Path
from reportlab.pdfgen.canvas import Canvas
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont

font = next(Path('/usr/share/fonts').rglob('NotoSansHebrew-Regular.ttf'))
pdfmetrics.registerFont(TTFont('Hebrew', str(font)))
fixture = Path(__file__).resolve().parents[1] / 'fixtures' / 'historical-checks-hebrew-rtl.pdf'
canvas = Canvas(str(fixture), pagesize=(1000, 650), invariant=True)
canvas.setFont('Hebrew', 13)
for y, row in [
    (570, ['ספק', 'סכום', 'מספר שיק', 'מזהה פנקס', 'סטטוס', 'תאריך יעד', 'תאריך מסירה']),
    (530, ['ספק הדגמה', '1250', '1021', 'DEMO-A', 'נמסר', '2025-10-05', '2025-10-03']),
]:
    for i, cell in enumerate(row):
        visual = cell[::-1] if any('א' <= c <= 'ת' for c in cell) else cell
        canvas.drawRightString(955 - i * 135, y, visual)
canvas.showPage()
canvas.save()
