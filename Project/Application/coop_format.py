"""Formatting for co-op (Genossenschaft) Telegram alerts. Kept separate from
Application.main so lightweight runners (run_coop.py) don't import the heavy
scrape orchestration just to format a message."""
import html
from Domain.listing import ContributionEstimate, Listing


def contribution_note(listing) -> str:
    estimate = getattr(listing, 'contribution_estimate_eur', None)
    if isinstance(estimate, ContributionEstimate):
        bounds = (estimate.min,) if estimate.min == estimate.max else (estimate.min, estimate.max)
        label = 'Finanzierungsbeitrag: ca.'
    elif (original := getattr(listing, 'original_contribution_eur', None)) is not None:
        bounds = (original,)
        label = 'Ursprünglicher Finanzierungsbeitrag:'
    elif (comparable := getattr(listing, 'comparable_contribution', None)) is not None:
        bounds = (comparable.amount_eur,)
        label = f'Finanzierungsbeitrag aus {comparable.sample_size} Vergleichsangeboten (unsicher): ca.'
    else:
        return ''
    amount = '–'.join(f'{v:,.2f}'.rstrip('0').rstrip('.').translate(str.maketrans(',.', '.,')) for v in bounds)
    return f'{label} {amount} €'


def format_coop_message(l: Listing) -> str:
    """Format a co-op (Genossenschaft) listing as an HTML Telegram message.

    parse_mode defaults to "HTML" in TelegramBot.send_message, so tags are
    <b>...</b> here (not Markdown *...*) to actually render as intended.
    Scraped free-text fields (bautraeger, bezirk) are HTML-escaped since
    Telegram's HTML parser rejects unescaped &/</> in the message body."""
    bautraeger = html.escape(l.bautraeger) if l.bautraeger else None
    bezirk = html.escape(l.bezirk) if l.bezirk else None
    link = l.builder_url or l.url  # prefer the builder's own reservation page
    url = html.escape(link, quote=False) if link else ''
    ppm2 = f"{l.price_total / l.area_m2:.1f}€/m²" if (l.price_total and l.area_m2) else "–"
    tags = " ".join(t for t in [f"#{bezirk}" if bezirk else None,
                                f"#{bautraeger}" if bautraeger else None] if t)
    note = contribution_note(l)
    return (f"🏢 <b>{bautraeger or 'Genossenschaft'}</b> — {bezirk or ''}\n"
            f"{l.rooms or '?'} Zi · {l.area_m2 or '?'} m² · {ppm2}\n"
            f"Vergabe: {l.allocation_model or 'first_come'}\n"
            + (note + "\n" if note else "") + f"{url}\n{tags}")
