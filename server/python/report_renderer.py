import base64
import json
import sys
from datetime import date
from io import BytesIO
from urllib.parse import urlparse
from xml.sax.saxutils import escape

from reportlab.lib import colors
from reportlab.lib.enums import TA_CENTER
from reportlab.lib.pagesizes import letter
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
from reportlab.lib.units import inch
from reportlab.platypus import (
    ListFlowable,
    ListItem,
    Paragraph,
    SimpleDocTemplate,
    Spacer,
    Table,
    TableStyle,
)


NAVY = colors.HexColor("#101b32")
CYAN = colors.HexColor("#00c8e8")
PALE = colors.HexColor("#eaf5fa")
INK = colors.HexColor("#26354b")
MUTED = colors.HexColor("#64748b")


def text(value, limit=3000):
    if not isinstance(value, str):
        raise ValueError("Report fields must be text.")
    return value.strip()[:limit]


def para(value, style):
    safe = escape(text(value)).replace("\n", "<br/>")
    return Paragraph(safe or "Not provided.", style)


def bullet_list(items, style):
    return ListFlowable(
        [ListItem(para(item, style), leftIndent=12) for item in items if isinstance(item, str) and item.strip()],
        bulletType="bullet",
        start="circle",
        leftIndent=16,
        bulletFontName="Helvetica",
        bulletFontSize=6,
        bulletColor=CYAN,
        spaceAfter=8,
    )


def safe_url(value):
    url = text(value, 2048)
    parsed = urlparse(url)
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        raise ValueError("A source URL is invalid.")
    return url


def page_chrome(canvas, document, report_title, report_date):
    canvas.saveState()
    width, height = letter
    canvas.setStrokeColor(CYAN)
    canvas.setLineWidth(1.2)
    canvas.line(document.leftMargin, height - 0.53 * inch, width - document.rightMargin, height - 0.53 * inch)
    canvas.setFont("Helvetica-Bold", 8)
    canvas.setFillColor(NAVY)
    canvas.drawString(document.leftMargin, height - 0.43 * inch, report_title[:90])
    canvas.setStrokeColor(colors.HexColor("#d8e3ee"))
    canvas.setLineWidth(0.5)
    canvas.line(document.leftMargin, 0.53 * inch, width - document.rightMargin, 0.53 * inch)
    canvas.setFont("Helvetica", 8)
    canvas.setFillColor(MUTED)
    canvas.drawString(document.leftMargin, 0.36 * inch, "JARVIS AI  |  Research report  |  " + report_date)
    canvas.drawRightString(width - document.rightMargin, 0.36 * inch, "Page %d" % document.page)
    canvas.restoreState()


def build_document(payload):
    title = text(payload.get("title"), 120)
    report_date = text(payload.get("reportDate"), 32) or date.today().isoformat()
    content = text(payload.get("content"), 12000)
    styles = getSampleStyleSheet()
    styles.add(ParagraphStyle(
        name="DocumentTitle",
        parent=styles["Title"],
        fontName="Helvetica-Bold",
        fontSize=23,
        leading=28,
        textColor=NAVY,
        alignment=TA_CENTER,
        spaceAfter=12,
    ))
    styles.add(ParagraphStyle(
        name="DocumentSection",
        parent=styles["Heading2"],
        fontName="Helvetica-Bold",
        fontSize=13,
        leading=17,
        textColor=NAVY,
        spaceBefore=12,
        spaceAfter=7,
        keepWithNext=True,
    ))
    styles.add(ParagraphStyle(
        name="DocumentSubsection",
        parent=styles["Heading3"],
        fontName="Helvetica-Bold",
        fontSize=10,
        leading=13,
        textColor=INK,
        spaceBefore=7,
        spaceAfter=3,
        keepWithNext=True,
    ))
    styles.add(ParagraphStyle(
        name="DocumentBody",
        parent=styles["BodyText"],
        fontName="Helvetica",
        fontSize=9,
        leading=13,
        textColor=INK,
        spaceAfter=6,
    ))

    story = [
        Spacer(1, 0.2 * inch),
        Paragraph(escape(title), styles["DocumentTitle"]),
        Paragraph("Prepared: " + escape(report_date), styles["DocumentBody"]),
        Spacer(1, 0.08 * inch),
    ]
    paragraph_lines = []
    bullet_items = []

    def flush_paragraph():
        if paragraph_lines:
            story.append(para(" ".join(paragraph_lines), styles["DocumentBody"]))
            paragraph_lines.clear()

    def flush_bullets():
        if bullet_items:
            story.append(bullet_list(bullet_items, styles["DocumentBody"]))
            bullet_items.clear()

    for line in content.splitlines():
        stripped = line.strip()
        if not stripped:
            flush_paragraph()
            flush_bullets()
        elif stripped.startswith("#"):
            flush_paragraph()
            flush_bullets()
            heading_level = len(stripped) - len(stripped.lstrip("#"))
            heading = stripped[heading_level:].strip()
            style = styles["DocumentSection"] if heading_level == 1 else styles["DocumentSubsection"]
            story.append(para(heading, style))
        elif stripped.startswith(("- ", "* ")):
            flush_paragraph()
            bullet_items.append(stripped[2:].strip())
        else:
            flush_bullets()
            paragraph_lines.append(stripped)
    flush_paragraph()
    flush_bullets()

    buffer = BytesIO()
    document = SimpleDocTemplate(
        buffer,
        pagesize=letter,
        rightMargin=0.7 * inch,
        leftMargin=0.7 * inch,
        topMargin=0.78 * inch,
        bottomMargin=0.72 * inch,
        title=title,
        author="JARVIS AI",
    )
    chrome = lambda canvas, doc: page_chrome(canvas, doc, title, report_date)
    document.build(story, onFirstPage=chrome, onLaterPages=chrome)
    return buffer.getvalue()


def build_report(payload):
    if not isinstance(payload, dict) or not isinstance(payload.get("research"), dict):
        raise ValueError("A structured research result is required.")
    title = text(payload.get("title"), 120)
    report_date = text(payload.get("reportDate"), 32) or date.today().isoformat()
    research = payload["research"]
    sources = research.get("sources")
    if not isinstance(sources, list) or not sources or len(sources) > 8:
        raise ValueError("The report requires one to eight retrieved sources.")

    styles = getSampleStyleSheet()
    styles.add(ParagraphStyle(
        name="ReportTitle",
        parent=styles["Title"],
        fontName="Helvetica-Bold",
        fontSize=23,
        leading=28,
        textColor=NAVY,
        alignment=TA_CENTER,
        spaceAfter=12,
    ))
    styles.add(ParagraphStyle(
        name="Section",
        parent=styles["Heading2"],
        fontName="Helvetica-Bold",
        fontSize=13,
        leading=17,
        textColor=NAVY,
        spaceBefore=12,
        spaceAfter=7,
        keepWithNext=True,
    ))
    styles.add(ParagraphStyle(
        name="Subsection",
        parent=styles["Heading3"],
        fontName="Helvetica-Bold",
        fontSize=10,
        leading=13,
        textColor=INK,
        spaceBefore=6,
        spaceAfter=3,
        keepWithNext=True,
    ))
    styles.add(ParagraphStyle(
        name="Body",
        parent=styles["BodyText"],
        fontName="Helvetica",
        fontSize=9,
        leading=13,
        textColor=INK,
        spaceAfter=6,
    ))
    styles.add(ParagraphStyle(
        name="Small",
        parent=styles["BodyText"],
        fontName="Helvetica",
        fontSize=7.5,
        leading=10,
        textColor=INK,
        wordWrap="CJK",
    ))
    styles.add(ParagraphStyle(
        name="Label",
        parent=styles["BodyText"],
        fontName="Helvetica-Bold",
        fontSize=8,
        leading=11,
        textColor=MUTED,
        spaceAfter=4,
    ))

    buffer = BytesIO()
    document = SimpleDocTemplate(
        buffer,
        pagesize=letter,
        rightMargin=0.7 * inch,
        leftMargin=0.7 * inch,
        topMargin=0.78 * inch,
        bottomMargin=0.72 * inch,
        title=title,
        author="JARVIS AI",
        subject="Source-grounded web research",
    )
    story = [
        Spacer(1, 0.2 * inch),
        Paragraph(escape(title), styles["ReportTitle"]),
        Paragraph("Research date: " + escape(report_date), styles["Label"]),
        Paragraph("Topic: " + escape(text(research.get("query"), 500)), styles["Label"]),
        Spacer(1, 0.08 * inch),
        Paragraph("AI-generated synthesis", styles["Section"]),
        para(research.get("executiveSummary", ""), styles["Body"]),
        Paragraph("Retrieved sources and sourced findings", styles["Section"]),
    ]

    for index, source in enumerate(sources, start=1):
        if not isinstance(source, dict):
            raise ValueError("A source record is invalid.")
        source_title = text(source.get("title"), 240)
        url = safe_url(source.get("url"))
        facts = source.get("sourcedFacts", [])
        if not isinstance(facts, list) or len(facts) > 12:
            raise ValueError("A source facts list is invalid.")
        story.append(Paragraph("%d. %s" % (index, escape(source_title)), styles["Subsection"]))
        story.append(Paragraph("Source: <link href=\"%s\" color=\"#087f9d\">%s</link>" % (
            escape(url, {'"': "&quot;"}),
            escape(url),
        ), styles["Small"]))
        if source.get("summary"):
            story.append(para("AI-extracted summary: " + text(source["summary"], 1200), styles["Body"]))
        if facts:
            story.append(Paragraph("Sourced facts (attributed to this retrieved page)", styles["Label"]))
            story.append(bullet_list(facts, styles["Body"]))

    comparisons = research.get("comparison", [])
    if comparisons:
        story.append(Paragraph("Cross-source comparison", styles["Section"]))
        rows = [[para("Dimension", styles["Label"]), para("Source", styles["Label"]), para("Observation", styles["Label"])]]
        source_titles = {source.get("id"): text(source.get("title", "Source"), 120) for source in sources}
        for comparison in comparisons[:12]:
            dimension = text(comparison.get("dimension", "Comparison"), 120)
            for observation in comparison.get("observations", [])[:8]:
                source_title = source_titles.get(observation.get("sourceId"))
                if not source_title:
                    continue
                rows.append([
                    para(dimension, styles["Small"]),
                    para(source_title, styles["Small"]),
                    para(text(observation.get("statement"), 1200), styles["Small"]),
                ])
        if len(rows) > 1:
            table = Table(rows, colWidths=[1.05 * inch, 1.65 * inch, 3.9 * inch], repeatRows=1, hAlign="LEFT")
            table.setStyle(TableStyle([
                ("BACKGROUND", (0, 0), (-1, 0), PALE),
                ("TEXTCOLOR", (0, 0), (-1, 0), NAVY),
                ("GRID", (0, 0), (-1, -1), 0.35, colors.HexColor("#d8e3ee")),
                ("VALIGN", (0, 0), (-1, -1), "TOP"),
                ("LEFTPADDING", (0, 0), (-1, -1), 6),
                ("RIGHTPADDING", (0, 0), (-1, -1), 6),
                ("TOPPADDING", (0, 0), (-1, -1), 5),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
            ]))
            story.extend([table, Spacer(1, 8)])

    analysis = research.get("analysis", [])
    if analysis:
        story.append(Paragraph("AI-generated analysis", styles["Section"]))
        story.append(bullet_list(analysis[:12], styles["Body"]))

    estimates = research.get("estimates", [])
    if estimates:
        story.append(Paragraph("Estimates and assumptions", styles["Section"]))
        for estimate in estimates[:12]:
            story.append(Paragraph(escape(text(estimate.get("label", "Estimate"), 200)), styles["Subsection"]))
            story.append(para("Estimate: " + text(estimate.get("value", ""), 1200), styles["Body"]))
            assumptions = estimate.get("assumptions", [])
            if assumptions:
                story.append(Paragraph("Assumptions:", styles["Label"]))
                story.append(bullet_list(assumptions[:8], styles["Body"]))

    warnings = research.get("retrievalWarnings", [])
    if warnings:
        story.append(Paragraph("Sources not fully retrieved", styles["Section"]))
        for warning in warnings[:8]:
            story.append(para("%s — %s (%s)" % (
                text(warning.get("title", "Untitled"), 200),
                safe_url(warning.get("url")),
                text(warning.get("status", "unavailable"), 100),
            ), styles["Small"]))

    story.append(Paragraph("Source references", styles["Section"]))
    for index, source in enumerate(sources, start=1):
        url = safe_url(source.get("url"))
        story.append(Paragraph("%d. <link href=\"%s\" color=\"#087f9d\">%s</link>" % (
            index,
            escape(url, {'"': "&quot;"}),
            escape(text(source.get("title"), 240)),
        ), styles["Small"]))

    chrome = lambda canvas, doc: page_chrome(canvas, doc, title, report_date)
    document.build(story, onFirstPage=chrome, onLaterPages=chrome)
    return buffer.getvalue()


def main():
    raw = sys.stdin.buffer.read(1_000_001)
    if len(raw) > 1_000_000:
        raise ValueError("The report input is too large.")
    payload = json.loads(raw.decode("utf-8"))
    pdf_bytes = build_report(payload) if payload.get("mode") == "research" else build_document(payload)
    sys.stdout.write(json.dumps({"pdfBase64": base64.b64encode(pdf_bytes).decode("ascii")}))


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        sys.stderr.write("ReportLab renderer failed (%s): %s\n" % (type(error).__name__, str(error)[:300]))
        sys.exit(1)
