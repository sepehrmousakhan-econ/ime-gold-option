import asyncio
import json
import re
import urllib.parse
from datetime import date, datetime, timezone
from typing import Any, Dict, List, Optional, Tuple
import httpx

from app.schemas import OptionContractQuote, OrderBookLevel

SIGNALR_BASE = "https://cdn.ime.co.ir/realTimeServer"
HEADERS = {
    "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36",
    "Accept": "text/event-stream",
    "Referer": "https://cdn.ime.co.ir/",
}

# Map Persian fund keywords in IME option descriptions to their IME Sandoq symbols
ETF_DESC_TO_SYMBOL = {
    "پارسیان": "طلا",
    "عیار": "عیار",
    "مفید": "عیار",
    "کهربا": "کهربا",
    "آگاه": "مثقال",
    "مثقال": "مثقال",
    "کاردان": "گنج",
    "گنج": "گنج",
    "کیان": "گوهر",
    "گوهر": "گوهر",
    "تابان": "تابش",
    "تابش": "تابش",
    "امید ثروت": "زر",
    "آسمان": "آلتون",
    "آلتون": "آلتون",
    "نهایت نگر": "ناب",
    "ناب": "ناب",
    "آشنا": "زرفام",
    "زرفام": "زرفام",
    "دنای زاگرس": "جواهر",
    "جواهر": "جواهر",
    "کهکشان فیروزه": "آتش",
    "آتش": "آتش",
    "ویستا": "زروان",
    "زروان": "زروان",
    "درنا": "درنا",
    "صبا": "نفیس",
    "نفیس": "نفیس",
    "پاداش": "گلدا",
    "گلدا": "گلدا",
    "فارابی": "جام طلا",
    "ترنج": "رز ترنج",
    "زمرد": "زمرد",
}

PERSIAN_DIGITS = str.maketrans("۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩", "01234567890123456789")


def _norm_fa(text: str) -> str:
    return (
        text.translate(PERSIAN_DIGITS)
        .replace("ي", "ی")
        .replace("ك", "ک")
        .replace("\u200c", " ")
        .strip()
    )


def jalali_to_gregorian(jy: int, jm: int, jd: int) -> date:
    """Zero-dependency exact Jalali -> Gregorian converter for DTE calculation."""
    jy += 1595
    days = -355668 + (365 * jy) + ((jy // 33) * 8) + (((jy % 33) + 3) // 4) + jd
    if jm < 7:
        days += (jm - 1) * 31
    else:
        days += ((jm - 7) * 30) + 186
    gy = 400 * (days // 146097)
    days %= 146097
    if days > 36524:
        days -= 1
        gy += 100 * (days // 36524)
        days %= 36524
        if days >= 365:
            days += 1
    gy += 4 * (days // 1461)
    days %= 1461
    if days > 365:
        gy += (days - 1) // 365
        days = (days - 1) % 365
    gd = days + 1
    sal_a = [0, 31, 29 if ((gy % 4 == 0 and gy % 100 != 0) or (gy % 400 == 0)) else 28,
             31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
    gm = 1
    while gm <= 12 and gd > sal_a[gm]:
        gd -= sal_a[gm]
        gm += 1
    return date(gy, gm, gd)


def _dte_from_jalali(jdate: str) -> int:
    try:
        parts = _norm_fa(jdate).split("/")
        if len(parts) != 3:
            return 0
        exp = jalali_to_gregorian(int(parts[0]), int(parts[1]), int(parts[2]))
        return max(0, (exp - datetime.now(timezone.utc).date()).days)
    except Exception:
        return 0


def _extract_strike(raw: dict, desc: str) -> float:
    for k in ("StrikePrice", "CallStrikePrice", "PutStrikePrice", "ExercisePrice"):
        val = raw.get(k)
        if val is not None and float(val) > 0:
            return float(val)
    # Fallback: parse "... با قیمت اعمال 170,000 ریال"
    m = re.search(r"قیمت اعمال\s*([\d,]+)", _norm_fa(desc))
    if m:
        return float(m.group(1).replace(",", ""))
    return 0.0


def _classify_gold_option(raw: dict, desc: str) -> Optional[Tuple[str, str]]:
    """Returns (assetClass, underlyingSymbol) for Gold Coin/Bar/ETF options, else None."""
    d = _norm_fa(desc)
    code = str(raw.get("ContractCode") or raw.get("CallContractCode") or "").upper()

    # Exclude silver/saffron/industrial contracts explicitly
    if any(bad in d for bad in ("نقره", "زعفران", "پسته", "مس", "فولاد", "میلگرد", "سرب", "قیر")):
        return None

    if "سکه" in d or code.startswith(("GC", "CO")):
        return ("COIN", "سکه طلا")
    if "شمش طلا" in d or code.startswith("GB"):
        return ("COIN", "شمش طلا")

    if "طلا" in d or "صندوق" in d:
        for kw, sym in ETF_DESC_TO_SYMBOL.items():
            if kw in d:
                return ("ETF", sym)
        if "طلا" in d:
            return ("ETF", "صندوق طلا")

    return None


def _extract_book(raw: dict, side_prefix: str, book_side: str) -> List[OrderBookLevel]:
    levels: List[OrderBookLevel] = []
    for i in range(1, 6):
        p = float(raw.get(f"{side_prefix}{book_side}Price{i}") or 0)
        v = int(raw.get(f"{side_prefix}{book_side}Volume{i}") or 0)
        if p > 0 and v > 0:
            levels.append(OrderBookLevel(price=p, volume=v, orders=1))
    return levels


def _first_num(raw: dict, keys: List[str], default: float = 0.0) -> float:
    for k in keys:
        if raw.get(k) is not None:
            try:
                return float(raw[k])
            except (TypeError, ValueError):
                pass
    return default


class IMEStreamManager:
    def __init__(self) -> None:
        self.underlying_spots: Dict[str, float] = {}
        self.option_records: Dict[str, dict] = {}   # ContractCode -> latest raw IME dict
        self.last_update_iso: Optional[str] = None
        self.connected: bool = False
        self.last_error: Optional[str] = None
        self.raw_option_sample: Optional[dict] = None
        self._task: Optional[asyncio.Task] = None

    def start(self) -> None:
        if self._task is None or self._task.done():
            self._task = asyncio.create_task(self._run_forever())

    async def stop(self) -> None:
        if self._task and not self._task.done():
            self._task.cancel()
            try:
                await self._task
            except asyncio.CancelledError:
                pass

    def _handle_sandoq(self, rows: List[dict]) -> None:
        for r in rows:
            sym = _norm_fa(str(r.get("Symbol") or ""))
            price = _first_num(r, ["LastPrice", "FinalPrice", "DemandPrice1"])
            if sym and price > 0:
                self.underlying_spots[sym] = price

    def _handle_cdc(self, rows: List[dict]) -> None:
        for r in rows:
            code = str(r.get("ContractCode") or "")
            price = _first_num(r, ["LastTradedPrice", "LastSettlementPrice", "BidPrice1"])
            if price <= 0:
                continue
            if code == "GoldCoin":
                # IME quotes 1/1000 of a coin (ContractSize=1000); store full-coin IRR for clarity
                csize = _first_num(r, ["ContractSize"], 1000.0)
                self.underlying_spots["سکه طلا"] = price * csize if price < 50_000_000 else price
            elif code == "GoldBar":
                self.underlying_spots["شمش طلا"] = price

    def _handle_options(self, items: Any) -> None:
        rows = items if isinstance(items, list) else [items]
        now_iso = datetime.now(timezone.utc).isoformat()
        for r in rows:
            if not isinstance(r, dict):
                continue
            key = str(r.get("ContractCode") or r.get("CallContractCode") or r.get("PutContractCode") or "")
            if not key:
                continue
            if self.raw_option_sample is None:
                self.raw_option_sample = r
            r["_ingestedAt"] = now_iso
            self.option_records[key] = r
            self.last_update_iso = now_iso

    def _dispatch_message(self, msg: dict) -> None:
        for item in msg.get("M", []):
            method = item.get("M")
            args = item.get("A", [])
            if not method or not args:
                continue
            payload = args[0]
            if method == "updateSandoqMarketsInfo" and isinstance(payload, list):
                self._handle_sandoq(payload)
            elif method in ("updateCDCMarketsInfo", "updateCDCSingle"):
                self._handle_cdc(payload if isinstance(payload, list) else [payload])
            elif method in ("updateOptionMarketsInfo", "updateOptionSingle"):
                self._handle_options(payload)

    async def _run_forever(self) -> None:
        cd = json.dumps([{"name": "marketshub"}])
        while True:
            try:
                async with httpx.AsyncClient(headers=HEADERS, timeout=None) as client:
                    neg_resp = await client.get(
                        f"{SIGNALR_BASE}/negotiate",
                        params={"clientProtocol": "2.1", "connectionData": cd},
                        timeout=15.0,
                    )
                    neg_resp.raise_for_status()
                    token = neg_resp.json()["ConnectionToken"]

                    connect_url = f"{SIGNALR_BASE}/connect?" + urllib.parse.urlencode({
                        "transport": "serverSentEvents",
                        "clientProtocol": "2.1",
                        "connectionToken": token,
                        "connectionData": cd,
                    })

                    self.connected = True
                    self.last_error = None

                    async with client.stream("GET", connect_url) as resp:
                        resp.raise_for_status()
                        async for line in resp.aiter_lines():
                            if not line.startswith("data: "):
                                continue
                            data_str = line[6:].strip()
                            if not data_str.startswith("{"):
                                continue
                            try:
                                self._dispatch_message(json.loads(data_str))
                            except json.JSONDecodeError:
                                continue
            except asyncio.CancelledError:
                self.connected = False
                raise
            except Exception as e:
                self.connected = False
                self.last_error = str(e)
                await asyncio.sleep(5)

    def get_contracts(self) -> Tuple[List[OptionContractQuote], Dict[str, float]]:
        contracts: List[OptionContractQuote] = []

        for raw in list(self.option_records.values()):
            base_desc = str(
                raw.get("CallContractDescription")
                or raw.get("PutContractDescription")
                or ""
            )
            classified = _classify_gold_option(raw, base_desc)
            if not classified:
                continue
            asset_class, ua_symbol = classified
            strike = _extract_strike(raw, base_desc)
            ingested_at = str(raw.get("_ingestedAt") or datetime.now(timezone.utc).isoformat())

            for side, prefix in (("CALL", "Call"), ("PUT", "Put")):
                code = raw.get(f"{prefix}ContractCode")
                if not code:
                    continue
                desc = str(raw.get(f"{prefix}ContractDescription") or base_desc)
                exp_jalali = str(raw.get(f"{prefix}LastTradingPersianDate") or "")
                dte = _dte_from_jalali(exp_jalali)
                csize = int(_first_num(raw, [f"{prefix}ContractSize"], 10))

                last_p = _first_num(raw, [f"{prefix}LastTradedPrice", f"{prefix}LastPrice", f"{prefix}LastSettlementPrice"], 0.0)
                oi = int(_first_num(raw, [f"{prefix}OpenInterests", f"{prefix}OpenInterest", f"{prefix}TotalAsset"], 0))
                vol = int(_first_num(raw, [f"{prefix}TradesVolume", f"{prefix}Volume"], 0))

                bids = _extract_book(raw, prefix, "Bid")
                asks = _extract_book(raw, prefix, "Ask")

                contracts.append(
                    OptionContractQuote(
                        symbol=str(code),
                        name=desc,
                        insCode=str(raw.get(f"{prefix}ContractID") or code),
                        assetClass=asset_class,
                        optionType=side,
                        underlyingSymbol=ua_symbol,
                        underlyingInsCode="",
                        strike=strike,
                        contractSize=csize,
                        expirationDate=exp_jalali,
                        dteCalendar=dte,
                        openInterest=oi,
                        dayVolume=vol,
                        lastPrice=last_p if last_p > 0 else None,
                        bids=bids,
                        asks=asks,
                        exchangeTimestamp=str(raw.get(f"{prefix}LastUpdate") or raw.get("LastUpdate") or ingested_at),
                        ingestedAt=ingested_at,
                    )
                )

        return contracts, dict(self.underlying_spots)


ime_stream = IMEStreamManager()
