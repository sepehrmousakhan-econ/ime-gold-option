import asyncio
import re
import urllib.parse
from datetime import datetime, timezone
from typing import Dict, List, Optional, Tuple
import httpx

from app.connectors.ime import _norm_fa, jalali_to_gregorian

TSETMC_SEARCH_URL = "https://cdn.tsetmc.com/api/Instrument/GetInstrumentSearch/{query}"
TSETMC_PRICE_URL = "https://cdn.tsetmc.com/api/ClosingPrice/GetClosingPriceInfo/{ins_code}"
HEADERS = {
    "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36",
    "Referer": "https://www.tsetmc.com/",
    "Accept": "application/json",
}

FACE_VALUE_IRR = 1_000_000.0
AKHZA_SYMBOL_RE = re.compile(r"^اخزا\d+$")


def _extract_maturity_jalali(name_fa: str) -> Optional[Tuple[str, int]]:
    """Extracts Jalali maturity date (e.g. 1406/02/14 or 06/02/14) from lVal30."""
    text = _norm_fa(name_fa)
    today = datetime.now(timezone.utc).date()

    # Format 1: 1405/11/28 or 1406-02-14
    m = re.search(r"(14\d{2})[/\-](\d{1,2})[/\-](\d{1,2})", text)
    if m:
        jy, jm, jd = int(m.group(1)), int(m.group(2)), int(m.group(3))
    else:
        # Format 2: 05/11/28 or 06/02/14
        m2 = re.search(r"(?<!\d)(0[4-9]|1[0-9])[/\-](0?[1-9]|1[0-2])[/\-](0?[1-9]|[12]\d|3[01])(?!\d)", text)
        if not m2:
            return None
        jy, jm, jd = 1400 + int(m2.group(1)), int(m2.group(2)), int(m2.group(3))

    if not (1 <= jm <= 12 and 1 <= jd <= 31):
        return None

    try:
        gdate = jalali_to_gregorian(jy, jm, jd)
    except Exception:
        return None

    dte = (gdate - today).days
    if dte <= 0:
        return None
    return gdate.isoformat(), dte


def _compute_ytm_ear(price: float, dte: int) -> Optional[float]:
    if price <= 100_000 or price >= FACE_VALUE_IRR or dte <= 0:
        return None
    ytm = ((FACE_VALUE_IRR / price) ** (365.0 / dte) - 1.0) * 100.0
    if not (0.0 < ytm < 100.0):
        return None
    return round(ytm, 2)


async def _fetch_bill_price(
    client: httpx.AsyncClient,
    sem: asyncio.Semaphore,
    meta: Dict,
) -> Optional[Dict]:
    async with sem:
        try:
            r = await client.get(
                TSETMC_PRICE_URL.format(ins_code=meta["insCode"]),
                timeout=12.0,
            )
            if r.status_code != 200:
                return None
            info = (r.json() or {}).get("closingPriceInfo") or {}
        except Exception:
            return None

    last_p = float(info.get("pDrCotVal") or 0.0)
    close_p = float(info.get("pClosing") or 0.0)

    if 100_000 < last_p < FACE_VALUE_IRR:
        price, price_source = last_p, "LAST"
    elif 100_000 < close_p < FACE_VALUE_IRR:
        price, price_source = close_p, "CLOSE"
    else:
        return None

    ytm_pct = _compute_ytm_ear(price, meta["dte"])
    if ytm_pct is None:
        return None

    return {
        "symbol": meta["symbol"],
        "insCode": meta["insCode"],
        "maturityDate": meta["maturityDate"],
        "dte": meta["dte"],
        "price": round(price, 0),
        "priceSource": price_source,
        "ytmEarPct": ytm_pct,
    }


async def fetch_live_akhza_curve() -> Dict:
    now_iso = datetime.now(timezone.utc).isoformat()
    query_encoded = urllib.parse.quote("اخزا")
    search_url = TSETMC_SEARCH_URL.format(query=query_encoded)

    try:
        async with httpx.AsyncClient(headers=HEADERS, follow_redirects=True) as client:
            resp = await client.get(search_url, timeout=15.0)
            resp.raise_for_status()
            body = resp.text
            if "مسدود" in body or "دسترسی شما" in body:
                return {
                    "status": "OFFLINE",
                    "updatedAt": now_iso,
                    "benchmarkYtmPct": None,
                    "points": [],
                    "rawCandidates": 0,
                    "error": "TSETMC blocked access on current network (check VPN)",
                }
            hits = (resp.json() or {}).get("instrumentSearch") or []

            seen = set()
            candidates: List[Dict] = []
            for h in hits:
                if not isinstance(h, dict):
                    continue
                ins = str(h.get("insCode") or "").strip()
                sym = _norm_fa(str(h.get("lVal18AFC") or "")).replace(" ", "")
                name_fa = _norm_fa(str(h.get("lVal30") or ""))
                if not ins or ins in seen or not AKHZA_SYMBOL_RE.match(sym):
                    continue
                parsed = _extract_maturity_jalali(name_fa)
                if not parsed:
                    continue
                mat_iso, dte = parsed
                seen.add(ins)
                candidates.append(
                    {
                        "symbol": sym,
                        "insCode": ins,
                        "maturityDate": mat_iso,
                        "dte": dte,
                    }
                )

            sem = asyncio.Semaphore(5)
            results = await asyncio.gather(
                *(_fetch_bill_price(client, sem, c) for c in candidates),
                return_exceptions=True,
            )
    except Exception as e:
        return {
            "status": "OFFLINE",
            "updatedAt": now_iso,
            "benchmarkYtmPct": None,
            "points": [],
            "rawCandidates": 0,
            "error": f"{type(e).__name__}: {e}".strip(": "),
        }

    points = [p for p in results if isinstance(p, dict)]
    points.sort(key=lambda x: x["dte"])

    # Choose median YTM across bills with 30 <= DTE <= 180 as summary benchmark (or overall median)
    mid_slice = [p["ytmEarPct"] for p in points if 30 <= p["dte"] <= 180]
    ref_list = sorted(mid_slice if mid_slice else [p["ytmEarPct"] for p in points])
    benchmark = ref_list[len(ref_list) // 2] if ref_list else None

    return {
        "status": "LIVE" if points else "EMPTY",
        "updatedAt": now_iso,
        "benchmarkYtmPct": benchmark,
        "points": points,
        "rawCandidates": len(candidates),
        "error": None if points else "No active Akhza bills matched with valid prices",
    }
