from datetime import datetime, timezone
from typing import Dict, List, Tuple
import httpx
from app.schemas import OptionContractQuote, OrderBookLevel

HEADERS = {
    "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36",
    "Accept": "application/json, text/plain, */*",
    "Referer": "https://tsetmc.com/",
}

# Exact Iranian Gold ETF ticker symbols (normalized Persian characters)
GOLD_ETF_SYMBOLS = {
    "عیار", "طلا", "کهربا", "مثقال", "گنج", "زر",
    "جواهر", "نفیس", "گوهر", "لوتوس", "آلتون",
    "آتش", "زرفام", "ناب", "تابش", "قیراط", "سحرخیز", "زروان"
}

def _norm_fa(text: str) -> str:
    return (
        text.strip()
        .replace("ي", "ی")
        .replace("ك", "ک")
        .replace("\u200c", "")
    )

def _classify_underlying(ua_symbol: str) -> str | None:
    s = _norm_fa(ua_symbol)
    if "سکه" in s or "شمش" in s:
        return "COIN"
    if s in GOLD_ETF_SYMBOLS:
        return "ETF"
    return None

def _parse_dte(remained_days) -> int:
    try:
        return max(0, int(remained_days))
    except (TypeError, ValueError):
        return 0

def _build_contract(
    row: dict,
    side: str,
    asset_class: str,
    ua_symbol: str,
    ua_inscode: str,
    strike: float,
    contract_size: int,
    exp_date: str,
    dte: int,
    now_iso: str,
) -> OptionContractQuote | None:
    prefix = "lVal18AFC_C" if side == "CALL" else "lVal18AFC_P"
    symbol = row.get(prefix)
    if not symbol:
        return None

    suf = "_C" if side == "CALL" else "_P"
    bid_p = float(row.get(f"pMeDem{suf}") or 0)
    bid_v = int(row.get(f"qTitMeDem{suf}") or 0)
    ask_p = float(row.get(f"pMeOf{suf}") or 0)
    ask_v = int(row.get(f"qTitMeOf{suf}") or 0)
    last_p = float(row.get(f"pDrCotVal{suf}") or 0)

    bids = [OrderBookLevel(price=bid_p, volume=bid_v, orders=1)] if bid_p > 0 and bid_v > 0 else []
    asks = [OrderBookLevel(price=ask_p, volume=ask_v, orders=1)] if ask_p > 0 and ask_v > 0 else []

    return OptionContractQuote(
        symbol=symbol,
        name=row.get(f"lVal30{suf}") or symbol,
        insCode=str(row.get(f"insCode{suf}") or ""),
        assetClass=asset_class,
        optionType=side,
        underlyingSymbol=ua_symbol,
        underlyingInsCode=ua_inscode,
        strike=strike,
        contractSize=contract_size,
        expirationDate=str(exp_date),
        dteCalendar=dte,
        openInterest=int(row.get(f"oP{suf}") or 0),
        dayVolume=int(row.get(f"qTotTran5J{suf}") or 0),
        lastPrice=last_p if last_p > 0 else None,
        bids=bids,
        asks=asks,
        exchangeTimestamp=str(row.get("hEven") or now_iso),
        ingestedAt=now_iso,
    )

async def fetch_gold_option_chain() -> Tuple[List[OptionContractQuote], Dict[str, float]]:
    now_iso = datetime.now(timezone.utc).isoformat()
    contracts: List[OptionContractQuote] = []
    underlying_spots: Dict[str, float] = {}

    urls = [
        "https://cdn.tsetmc.com/api/Instrument/GetInstrumentOptionMarketWatch/1",
        "https://cdn.tsetmc.com/api/Instrument/GetInstrumentOptionMarketWatch/2",
        "https://cdn.tsetmc.com/api/Instrument/GetInstrumentOptionMarketWatch/3",
        "https://cdn.tsetmc.com/api/Instrument/GetInstrumentOptionMarketWatch/4",
    ]

    async with httpx.AsyncClient(headers=HEADERS, timeout=15.0) as client:
        for url in urls:
            try:
                resp = await client.get(url)
                resp.raise_for_status()
                rows = resp.json().get("instrumentOptMarketWatch", [])
            except Exception:
                continue

            for row in rows:
                ua_symbol = _norm_fa(str(row.get("lval30_UA") or row.get("uaSymbol") or ""))
                asset_class = _classify_underlying(ua_symbol)
                if not asset_class:
                    continue

                ua_inscode = str(row.get("uaInsCode") or "")
                ua_price = float(row.get("pDrCotVal_UA") or row.get("pClosing_UA") or 0)
                if ua_price > 0:
                    underlying_spots[ua_symbol] = ua_price

                strike = float(row.get("strikePrice") or 0)
                contract_size = int(row.get("contractSize") or 1000)
                exp_date = str(row.get("endDate") or "")
                dte = _parse_dte(row.get("remainedDay"))

                for side in ("CALL", "PUT"):
                    c = _build_contract(
                        row, side, asset_class, ua_symbol, ua_inscode,
                        strike, contract_size, exp_date, dte, now_iso
                    )
                    if c:
                        contracts.append(c)

    return contracts, underlying_spots
