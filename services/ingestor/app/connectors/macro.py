from datetime import datetime, timezone
import httpx
from app.schemas import MacroTelemetry

HEADERS = {
    "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/128.0.0.0 Safari/537.36"
}

async def fetch_macro_telemetry() -> MacroTelemetry:
    now_iso = datetime.now(timezone.utc).isoformat()
    xau_usd = None
    usd_irr = None

    async with httpx.AsyncClient(headers=HEADERS, timeout=10.0) as client:
        # Real TGJU live feed for USD/IRR and global XAU/USD (ons)
        try:
            r = await client.get("https://call1.tgju.org/ajax.json")
            if r.status_code == 200:
                current = r.json().get("current", {})
                raw_usd = current.get("price_dollar_rl", {}).get("p")
                raw_ons = current.get("ons", {}).get("p")
                if raw_usd:
                    usd_irr = float(str(raw_usd).replace(",", ""))
                if raw_ons:
                    xau_usd = float(str(raw_ons).replace(",", ""))
        except Exception:
            pass

    if xau_usd and usd_irr:
        status = "LIVE"
    elif xau_usd or usd_irr:
        status = "PARTIAL"
    else:
        status = "OFFLINE"

    return MacroTelemetry(
        xauUsd=xau_usd,
        usdIrr=usd_irr,
        updatedAt=now_iso,
        sourceStatus=status,
    )
