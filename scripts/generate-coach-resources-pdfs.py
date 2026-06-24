"""
Generate the four coach-practice resource PDFs into public/resources/.

Re-run any time the source content here is edited. Output is deterministic;
file names match what /resources references in page.tsx.

    python scripts/generate-coach-resources-pdfs.py
"""

from pathlib import Path

from reportlab.lib.colors import HexColor, white
from reportlab.lib.pagesizes import LETTER
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
from reportlab.lib.units import inch
from reportlab.platypus import (
    SimpleDocTemplate,
    Paragraph,
    Spacer,
    Table,
    TableStyle,
    PageBreak,
)
from reportlab.lib.enums import TA_LEFT

OUT_DIR = Path(__file__).resolve().parent.parent / "public" / "resources"
OUT_DIR.mkdir(parents=True, exist_ok=True)

# ── Brand palette ──────────────────────────────────────────────────────────
GREEN = HexColor("#085041")
GOLD  = HexColor("#EF9F27")
CREAM = HexColor("#FAF8F4")
BLACK = HexColor("#1A1A18")
SLATE = HexColor("#475569")
RULE  = HexColor("#E7E5E4")


# ── Shared styles ──────────────────────────────────────────────────────────
def base_styles() -> dict[str, ParagraphStyle]:
    ss = getSampleStyleSheet()
    return {
        "eyebrow": ParagraphStyle(
            "eyebrow", parent=ss["Normal"],
            fontName="Helvetica-Bold", fontSize=8, textColor=GOLD,
            spaceAfter=4, leading=10, alignment=TA_LEFT,
        ),
        "h1": ParagraphStyle(
            "h1", parent=ss["Heading1"],
            fontName="Helvetica-Bold", fontSize=22, textColor=BLACK,
            spaceAfter=12, leading=26,
        ),
        "h2": ParagraphStyle(
            "h2", parent=ss["Heading2"],
            fontName="Helvetica-Bold", fontSize=13, textColor=GREEN,
            spaceBefore=14, spaceAfter=6, leading=15,
        ),
        "body": ParagraphStyle(
            "body", parent=ss["BodyText"],
            fontName="Helvetica", fontSize=10, textColor=BLACK,
            spaceAfter=6, leading=14,
        ),
        "muted": ParagraphStyle(
            "muted", parent=ss["BodyText"],
            fontName="Helvetica-Oblique", fontSize=9, textColor=SLATE,
            spaceAfter=4, leading=12,
        ),
        "footer": ParagraphStyle(
            "footer", parent=ss["BodyText"],
            fontName="Helvetica", fontSize=8, textColor=SLATE,
            leading=10, alignment=TA_LEFT,
        ),
        "field": ParagraphStyle(
            "field", parent=ss["BodyText"],
            fontName="Helvetica-Bold", fontSize=9, textColor=BLACK,
            leading=12,
        ),
        "lined": ParagraphStyle(
            "lined", parent=ss["BodyText"],
            fontName="Helvetica", fontSize=10, textColor=BLACK,
            leading=22,
        ),
    }


def footer_canvas(canvas, doc):
    """Brand footer + page number on every page."""
    canvas.saveState()
    canvas.setFont("Helvetica", 8)
    canvas.setFillColor(SLATE)
    canvas.drawString(0.6 * inch, 0.4 * inch,
                      "Make It Compound — Compound for Coaches  ·  makeitcompound.com")
    canvas.drawRightString(LETTER[0] - 0.6 * inch, 0.4 * inch,
                           f"Page {canvas.getPageNumber()}")
    canvas.restoreState()


def build_doc(filename: str, title: str):
    return SimpleDocTemplate(
        str(OUT_DIR / filename),
        pagesize=LETTER,
        topMargin=0.6 * inch, bottomMargin=0.7 * inch,
        leftMargin=0.6 * inch, rightMargin=0.6 * inch,
        title=title, author="Make It Compound",
    )


def header_block(styles, eyebrow: str, h1: str):
    return [
        Paragraph(eyebrow.upper(), styles["eyebrow"]),
        Paragraph(h1, styles["h1"]),
        Spacer(1, 8),
    ]


# ── PDF 1 — Client Intake Template ─────────────────────────────────────────
def pdf_client_intake(styles):
    doc = build_doc("coach-client-intake.pdf", "Client Intake Template")
    story = []
    story += header_block(styles, "Coach practice tool",
                          "Client Intake Template")
    story.append(Paragraph(
        "Use this form during your first coaching call (or send as a Google Doc for "
        "the client to fill out beforehand). The goal is a clear baseline picture in 15 minutes.",
        styles["muted"]))
    story.append(Spacer(1, 14))

    def section(label, fields):
        story.append(Paragraph(label, styles["h2"]))
        for f in fields:
            story.append(Paragraph(f, styles["field"]))
            story.append(Paragraph(
                "_________________________________________________________________________",
                styles["body"]))
        story.append(Spacer(1, 6))

    section("Who you are", [
        "Full name",
        "Partner / spouse name (if applicable)",
        "Kids — ages",
        "City / state",
        "Best email · best phone",
    ])
    section("Financial snapshot", [
        "Monthly take-home income (you)",
        "Monthly take-home income (partner, if applicable)",
        "Rough monthly expenses (housing + everything else)",
        "Total debt today — and the highest interest rate",
        "Total savings — and the lowest-interest account",
        "Retirement / investments today",
    ])
    section("Goals", [
        "Top three things you want to be different in 12 months",
        "1.",  "2.",  "3.",
        "One thing you'd like to be true in five years",
    ])
    section("Money story", [
        "What is the biggest money worry on your mind right now?",
        "What is one money decision you're proud of?",
        "What changes for you if this coaching works?",
    ])
    section("Logistics", [
        "Preferred session cadence (weekly · biweekly · monthly)",
        "Time of day that works best",
        "Anything I should know before we start?",
    ])

    doc.build(story, onFirstPage=footer_canvas, onLaterPages=footer_canvas)


# ── PDF 2 — First Coaching Session Agenda ──────────────────────────────────
def pdf_session_agenda(styles):
    doc = build_doc("coach-first-session-agenda.pdf",
                    "First Coaching Session Agenda")
    story = []
    story += header_block(styles, "Coach practice tool",
                          "First Coaching Session Agenda")
    story.append(Paragraph(
        "Battle-tested 60-minute script for your first session with a new client. "
        "Adjust the timing for your style, but keep the order — establishing trust "
        "before diving into the numbers makes the rest of the engagement work.",
        styles["muted"]))
    story.append(Spacer(1, 12))

    def block(time_range, title, bullets):
        story.append(Paragraph(f"<font color='#EF9F27'>{time_range}</font>  &nbsp; "
                               f"<b>{title}</b>", styles["body"]))
        for b in bullets:
            story.append(Paragraph(f"• {b}", styles["body"]))
        story.append(Spacer(1, 8))

    block("0:00 – 0:05", "Welcome + housekeeping", [
        "Confirm recording (if any) and verbal consent.",
        "Restate confidentiality — what's said in session stays in session.",
        "Set expectations: this is your show, not mine; I'll ask a lot of questions.",
    ])
    block("0:05 – 0:15", "What brought you here", [
        "Let them talk first. Don't fix anything yet.",
        "Listen for: triggering event, prior attempts that failed, who's involved.",
        "Reflect back what you heard before moving on.",
    ])
    block("0:15 – 0:35", "Financial snapshot walkthrough", [
        "Open their intake form (or fill one out together if they didn't pre-fill).",
        "Numbers first: income, debts, savings, retirement.",
        "Pause to verify each number — clients often guess.",
        "Ask: what surprised you about saying these out loud?",
    ])
    block("0:35 – 0:50", "Top three priorities", [
        "From their goals + the snapshot, propose three coaching priorities.",
        "Get specific: \"pay off the $8,400 credit card balance by August\" beats \"get out of debt.\"",
        "Confirm the ordering with the client. Their first priority drives session 2's homework.",
    ])
    block("0:50 – 0:55", "Homework + cadence", [
        "Connect their bank via Plaid in Compound (5 minutes, do it together if needed).",
        "One small action this week — usually a budget setup or a transaction review.",
        "Confirm the next session date and what they'll bring.",
    ])
    block("0:55 – 1:00", "Close", [
        "Recap the three priorities and the one homework item.",
        "Ask: \"What's the question you didn't get to ask today?\"",
        "End on a forward-looking note: \"Here's what next session looks like.\"",
    ])

    story.append(Spacer(1, 12))
    story.append(Paragraph("Post-session checklist (5 minutes)", styles["h2"]))
    for item in [
        "Open Compound, add the three priorities as session notes (coach-private).",
        "Send the client a 1-paragraph recap email within 24 hours.",
        "Schedule next session before you close the laptop.",
    ]:
        story.append(Paragraph(f"☐ {item}", styles["body"]))

    doc.build(story, onFirstPage=footer_canvas, onLaterPages=footer_canvas)


# ── PDF 3 — Compound vs the alternatives ───────────────────────────────────
def pdf_comparison(styles):
    doc = build_doc("compound-vs-alternatives.pdf",
                    "Compound vs Mint vs YNAB vs Monarch")
    story = []
    story += header_block(styles, "Sales tool — hand to clients",
                          "Compound vs Mint, YNAB & Monarch")
    story.append(Paragraph(
        "Why Compound is worth a subscription when other apps are free or cheaper. "
        "Print and bring to discovery calls when a client asks \"can't I just use a free app?\"",
        styles["muted"]))
    story.append(Spacer(1, 14))

    header = ["", "Compound", "Mint", "YNAB", "Monarch"]
    rows = [
        ["Live bank sync (Plaid)",             "Yes",        "Discontinued", "Yes",       "Yes"],
        ["Read-only coach view",               "Yes",        "No",           "No",        "No"],
        ["Encrypted session notes",            "Yes",        "No",           "No",        "No"],
        ["AI auto-categorization",             "Yes",        "Yes",          "No",        "Yes"],
        ["12-week cash-flow forecast",         "Yes",        "No",           "Limited",   "Limited"],
        ["Goal + debt-payoff tracking",        "Yes",        "Basic",        "Yes",       "Yes"],
        ["Recurring sub audit + anomaly alerts","Yes",       "No",           "No",        "No"],
        ["Shared household + teen view",       "Yes",        "Limited",      "Limited",   "Limited"],
        ["Price (consumer)",                   "$12/mo",     "—",            "$109/yr",   "$99/yr"],
        ["Built for coaching",                 "Yes",        "No",           "No",        "No"],
    ]
    table = Table([header] + rows, colWidths=[2.4 * inch, 1.05 * inch, 1.05 * inch, 1.05 * inch, 1.05 * inch])
    table.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, 0), GREEN),
        ("TEXTCOLOR",  (0, 0), (-1, 0), white),
        ("FONTNAME",   (0, 0), (-1, 0), "Helvetica-Bold"),
        ("FONTSIZE",   (0, 0), (-1, 0), 9),
        ("ALIGN",      (1, 0), (-1, -1), "CENTER"),
        ("ALIGN",      (0, 0), (0, -1), "LEFT"),
        ("FONTNAME",   (0, 1), (-1, -1), "Helvetica"),
        ("FONTSIZE",   (0, 1), (-1, -1), 9),
        ("TEXTCOLOR",  (1, 1), (1, -1), GREEN),  # Compound column emphasized
        ("FONTNAME",   (1, 1), (1, -1), "Helvetica-Bold"),
        ("ROWBACKGROUNDS", (0, 1), (-1, -1), [CREAM, white]),
        ("INNERGRID", (0, 0), (-1, -1), 0.25, RULE),
        ("BOX",       (0, 0), (-1, -1), 0.5, BLACK),
        ("VALIGN",    (0, 0), (-1, -1), "MIDDLE"),
        ("LEFTPADDING",  (0, 0), (-1, -1), 8),
        ("RIGHTPADDING", (0, 0), (-1, -1), 8),
        ("TOPPADDING",   (0, 0), (-1, -1), 6),
        ("BOTTOMPADDING",(0, 0), (-1, -1), 6),
    ]))
    story.append(table)
    story.append(Spacer(1, 16))

    story.append(Paragraph("Why it's worth the subscription", styles["h2"]))
    for p in [
        "Compound is the only one of these your coach can see — without scheduling a screen-share, "
        "without you forwarding screenshots, without anything getting lost between sessions.",
        "Every session starts with the actual numbers, not what you remember. That alone gives you "
        "back ten minutes of conversation time per session.",
        "Coach plans include the consumer app — if your coach pays for the platform, your subscription "
        "may be covered. Ask them.",
    ]:
        story.append(Paragraph(f"• {p}", styles["body"]))

    story.append(Spacer(1, 14))
    story.append(Paragraph(
        "Try Compound free for 14 days at <font color='#085041'><b>makeitcompound.com/signup</b></font>. "
        "A card is required to start, but you won't be charged until your trial ends — cancel anytime before then.",
        styles["body"]))

    doc.build(story, onFirstPage=footer_canvas, onLaterPages=footer_canvas)


# ── PDF 4 — How to Price Your Financial Coaching ───────────────────────────
def pdf_pricing_guide(styles):
    doc = build_doc("coach-pricing-guide.pdf",
                    "How to Price Your Financial Coaching")
    story = []
    story += header_block(styles, "Practice guide",
                          "How to Price Your Financial Coaching")
    story.append(Paragraph(
        "A practical guide for setting (and raising) your coaching rates without "
        "underselling your time or pricing yourself out of the market.",
        styles["muted"]))

    def p(text):
        story.append(Paragraph(text, styles["body"]))

    story.append(Paragraph("Why pricing matters more than you think", styles["h2"]))
    p("Your time is finite. Every hour you sell at the wrong price is an hour you "
      "can't sell again. Pricing isn't just a number on your website — it's the "
      "single biggest lever you have on what kind of clients you attract, how "
      "hard you have to work, and whether the practice is sustainable.")

    story.append(Paragraph("The four common pricing models", styles["h2"]))
    p("<b>Hourly.</b> Simplest. You charge per hour of work, including session prep + admin. "
      "Easy to start; hard to scale because every hour competes with every other hour.")
    p("<b>Package.</b> Fixed price for a fixed engagement (e.g. \"$1,500 for the 90-day program\"). "
      "Aligns you with outcomes, smooths revenue, lets you bundle in async work without nickel-and-diming.")
    p("<b>Retainer.</b> Monthly or quarterly fee for ongoing access. Best for established practices "
      "where clients want check-ins forever. Predictable revenue; risk is scope creep.")
    p("<b>Hybrid.</b> Most mature practices end up here: discovery + onboarding as a fixed package, "
      "then retainer or per-session for ongoing. Start with a package while you find your pace.")

    story.append(Paragraph("Market rates by experience tier", styles["h2"]))
    rows = [
        ["Tier", "Years", "Hourly", "90-day package"],
        ["New coach",   "0 – 2", "$75 – $150",  "$900 – $1,800"],
        ["Mid-career",  "2 – 5", "$150 – $300", "$1,800 – $4,500"],
        ["Senior",      "5+",    "$300 – $600", "$4,500 – $9,000+"],
    ]
    tbl = Table(rows, colWidths=[1.4 * inch, 0.9 * inch, 1.6 * inch, 2.1 * inch])
    tbl.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, 0), GREEN),
        ("TEXTCOLOR",  (0, 0), (-1, 0), white),
        ("FONTNAME",   (0, 0), (-1, 0), "Helvetica-Bold"),
        ("FONTSIZE",   (0, 0), (-1, -1), 9),
        ("FONTNAME",   (0, 1), (-1, -1), "Helvetica"),
        ("ROWBACKGROUNDS", (0, 1), (-1, -1), [CREAM, white]),
        ("INNERGRID", (0, 0), (-1, -1), 0.25, RULE),
        ("BOX",       (0, 0), (-1, -1), 0.5, BLACK),
        ("VALIGN",    (0, 0), (-1, -1), "MIDDLE"),
        ("LEFTPADDING",  (0, 0), (-1, -1), 8),
        ("TOPPADDING",   (0, 0), (-1, -1), 6),
        ("BOTTOMPADDING",(0, 0), (-1, -1), 6),
    ]))
    story.append(tbl)
    story.append(Paragraph(
        "Rates here are US-centric, 2026 estimates for personal-finance coaching "
        "(not financial advisors or planners — those tier higher). Adjust for your "
        "geography, credentials, and niche.",
        styles["muted"]))

    story.append(PageBreak())

    story.append(Paragraph("The package-pricing math", styles["h2"]))
    p("Pick a target income. Divide by months. That's your monthly revenue goal.")
    p("Decide capacity. How many hours per client per month can you realistically deliver? "
      "Typical: 3–5 hours/month including session, async support, prep.")
    p("Decide how many clients. Healthy practices keep 8–20 active clients. More than that and "
      "quality drops; fewer and capacity sits idle.")
    p("<b>Price = target revenue / clients.</b> Round up to the nearest $50 and you have your monthly package price. "
      "If that number scares you, your capacity assumption is too generous.")
    p("Example: $9,000/month target ÷ 12 clients = $750/month per client. Or sell a 3-month package for "
      "$2,250 paid up front (which most clients prefer once they trust you).")

    story.append(Paragraph("The price conversation script", styles["h2"]))
    p("<b>Don't lead with price.</b> Get the client describing their problem and what's at stake "
      "before any number lands. Pricing dropped in cold sounds expensive; pricing dropped after "
      "$8,400 of credit card debt sounds reasonable.")
    p("<b>State it without flinching.</b> \"My 90-day program is $1,500. That covers 12 weekly "
      "sessions, unlimited email between sessions, and a full review of your spending plan.\" "
      "Then stop talking. Let them respond.")
    p("<b>Don't discount.</b> If they push back, offer scope adjustments (shorter engagement, "
      "fewer sessions), not price cuts. A discount today is a permanent precedent.")

    story.append(Paragraph("When to raise prices", styles["h2"]))
    p("• Your calendar is full and you're turning people away.")
    p("• You've been at the same rate for 12+ months.")
    p("• You feel resentful when a client emails you outside of session hours.")
    p("• Existing clients can stay at their old rate or get one notice that the rate goes up at renewal — "
      "your call. The right answer is whichever lets you not resent the work.")

    story.append(Paragraph("Scope-creep handling", styles["h2"]))
    p("Build everything into the package up front: session count, response time on emails, what's "
      "in-scope vs. out (\"tax prep\" is always out). When a client asks for something extra, "
      "name it: \"That's outside our package. I can add it as a one-off at $X, or we can address "
      "it inside our regular session.\"")

    story.append(Spacer(1, 14))
    story.append(Paragraph(
        "More tools at <font color='#085041'><b>makeitcompound.com/resources</b></font>.",
        styles["body"]))

    doc.build(story, onFirstPage=footer_canvas, onLaterPages=footer_canvas)


def main():
    styles = base_styles()
    pdf_client_intake(styles)
    pdf_session_agenda(styles)
    pdf_comparison(styles)
    pdf_pricing_guide(styles)
    print(f"Wrote 4 PDFs to {OUT_DIR}")


if __name__ == "__main__":
    main()
