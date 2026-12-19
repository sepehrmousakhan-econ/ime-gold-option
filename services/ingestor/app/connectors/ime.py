import asyncio
import json
import re
import urllib.parse
from collections import Counter
from datetime import date, datetime, timezone
from typing import Any, Dict, List, Optional, Tuple
import httpx

from app.schemas import OptionContractQuote, OrderBookLevel

SIGNALR_BASE = "https://cdn.ime.co.ir/realTimeServer"
SNAPSHOT_URL = "https://cdn.ime.co.ir/getFinancialMarketData"
HEADERS = {
    "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36",
    "Referer": "https://cdn.ime.co.ir/",
}

# Verified exact official English names (shown in the right-side Inspector panel)
EXACT_FUND_NAMES_EN: Dict[str, str] = {
    "TALA": "Lotus Parsian Gold ETF",
    "KAHROBA": "Kahroba Gold ETF (Charisma)",
    "DERAKHSHAN": "Derakhshan Aban Gold ETF",
    "ZARGAR": "Zargar Karamad Gold ETF",
    "JAVAHER": "Javaher Denay Zagros Gold ETF",
    "GOLD_BAR": "IME Gold Bar Deposit Certificate (+995)",
    "GOLD_COIN": "IME Gold Coin Deposit Certificate",
    "ZAR": "Zarafshan Omid Iranian Gold ETF",
    "AYAR": "Ayar Mofid Gold ETF",
    "MESGHAL": "Mesghal Agah Gold ETF",
    "GANJ": "Ganj Kardan Gold ETF",
    "GOHAR": "Gohar Kian Gold ETF",
}

# Exact Persian spot symbol -> English ticker (matched on exact symbol only, no substring collisions)
EXACT_SYMBOL_TO_EN: Dict[str, str] = {
    "طلا": "TALA",
    "کهربا": "KAHROBA",
    "درخشان": "DERAKHSHAN",
    "زرگر": "ZARGAR",
    "جواهر": "JAVAHER",
    "عیار": "AYAR",
    "مثقال": "MESGHAL",
    "گنج": "GANJ",
    "گوهر": "GOHAR",
    "تابش": "TABESH",
    "زر": "ZAR",
    "آلتون": "ALTON",
    "ناب": "NAB",
    "زرفام": "ZARFAM",
    "آتش": "ATASH",
    "زروان": "ZARVAN",
    "درنا": "DORNA",
    "نفیس": "NAFIS",
    "گلدا": "GOLDA",
    "جام": "JAAM",
    "رز": "ROZ",
    "زمرد": "ZOMOROD",
    "قیراط": "GHIRAT",
    "لیان": "LIAN",
    "شمس": "SHAMS",
    "یگانه": "YEGANEH",
    "طلیعه": "TALIEH",
    "زیتون": "ZEYTOON",
    "آوا": "AVA_GOLD",
    "دینار": "DINAR",
}

# Unambiguous Persian description keywords (bare "طلا" and bare "زر" are intentionally omitted)
SPECIFIC_DESC_TO_EN: List[Tuple[str, str]] = [
    ("درخشان آبان", "DERAKHSHAN"),
    ("درخشان", "DERAKHSHAN"),
    ("زرگر کارآمد", "ZARGAR"),
    ("زرگر", "ZARGAR"),
    ("کهربا", "KAHROBA"),
    ("کاریزما", "KAHROBA"),
    ("دنای زاگرس", "JAVAHER"),
    ("جواهر", "JAVAHER"),
    ("لوتوس", "TALA"),
    ("پارسیان", "TALA"),
    ("زرافشان", "ZAR"),
    ("امید ثروت", "ZAR"),
    ("عیار", "AYAR"),
    ("مفید", "AYAR"),
    ("مثقال", "MESGHAL"),
    ("آگاه", "MESGHAL"),
    ("گنج", "GANJ"),
    ("کیمیا زرین", "GANJ"),
    ("کاردان", "GANJ"),
    ("گوهر", "GOHAR"),
    ("کیان", "GOHAR"),
    ("تابش", "TABESH"),
    ("تابان", "TABESH"),
    ("آلتون", "ALTON"),
    ("آسمان", "ALTON"),
    ("ناب", "NAB"),
    ("نهایت نگر", "NAB"),
    ("زرفام", "ZARFAM"),
    ("آشنا", "ZARFAM"),
    ("آتش", "ATASH"),
    ("فیروزه", "ATASH"),
    ("زروان", "ZARVAN"),
    ("ویستا", "ZARVAN"),
    ("درنا", "DORNA"),
    ("نفیس", "NAFIS"),
    ("صبا", "NAFIS"),
    ("گلدا", "GOLDA"),
    ("پاداش", "GOLDA"),
    ("جام طلا", "JAAM"),
    ("فارابی", "JAAM"),
    ("رز ترنج", "ROZ"),
    ("ترنج", "ROZ"),
    ("زمرد", "ZOMOROD"),
    ("قیراط", "GHIRAT"),
    ("لیان", "LIAN"),
    ("شمس", "SHAMS"),
    ("یگانه", "YEGANEH"),
    ("طلیعه", "TALIEH"),
    ("زیتون", "ZEYTOON"),
    ("دینار", "DINAR"),
]

# ONLY verified IME option contract code prefixes (all guessed prefixes removed)
CODE_PREFIX_MAP: Dict[str, Tuple[str, str]] = {
    "TL": ("ETF", "TALA"),        # Lotus Parsian Gold ETF
    "KA": ("ETF", "KAHROBA"),     # Kahroba Gold ETF (current)
    "KB": ("ETF", "KAHROBA"),     # Kahroba Gold ETF (legacy series)
    "DG": ("ETF", "DERAKHSHAN"),  # Derakhshan Aban Gold ETF
    "ZR": ("ETF", "ZARGAR"),      # Zargar Karamad Gold ETF
    "JZ": ("ETF", "JAVAHER"),     # Javaher Denay Zagros Gold ETF
    "GB": ("COIN", "GOLD_BAR"),   # Gold Bar Deposit Certificate (+995)
}

# Verified non-gold prefixes (NQ = Firuzeh Silver ETF, SL = Silver Bar CD)
NON_GOLD_PREFIXES = ("NQ", "SL")

NON_GOLD_KEYWORDS = (
    "نقره", "نقرابی", "کهکشان فیروزه", "زعفران", "پسته", "مس",
    "فولاد", "میلگرد", "سرب", "قیر", "سیمان", "ذرت", "گندم",
    "نفت", "پترو", "خودرو", "روی",
)

PERSIAN_DIGITS = str.maketrans("۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩", "01234567890123456789")


def _norm_fa(text: str) -> str:
    return (
        text.translate(PERSIAN_DIGITS)
        .replace("ي", "ی")
        .replace("ك", "ک")
        .replace("\u200c", " ")
        .strip()
    )


def _ascii_only(text: str, fallback: str = "UNKNOWN") -> str:
    cleaned = re.sub(r"[^A-Za-z0-9_\-./ ]+", "", text).strip()
    return cleaned if cleaned else fallback


def _get_exact_fund_name(ua_symbol: str) -> str:
    if ua_symbol in EXACT_FUND_NAMES_EN:
        return EXACT_FUND_NAMES_EN[ua_symbol]
    if ua_symbol.startswith("ETF_"):
        code = ua_symbol.replace("ETF_", "")
        return f"Unmapped IME Gold ETF (Prefix {code})"
    return ua_symbol.replace("_", " ")


def jalali_to_gregorian(jy: int, jm: int, jd: int) -> date:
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
    sal_a = [
        0,
        31,
        29 if ((gy % 4 == 0 and gy % 100 != 0) or (gy % 400 == 0)) else 28,
        31,
        30,
        31,
        30,
        31,
        31,
        30,
        31,
        30,
        31,
    ]
    gm = 1
    while gm <= 12 and gd > sal_a[gm]:
        gd -= sal_a[gm]
        gm += 1
    return date(gy, gm, gd)


def _parse_expiry(jdate: str) -> Tuple[str, int]:
    try:
        parts = _norm_fa(jdate).split("/")
        if len(parts) != 3:
            return ("TBD", 0)
        exp = jalali_to_gregorian(int(parts[0]), int(parts[1]), int(parts[2]))
        dte = max(0, (exp - datetime.now(timezone.utc).date()).days)
        return (exp.isoformat(), dte)
    except Exception:
        return ("TBD", 0)


def _extract_strike(raw: dict, desc: str) -> float:
    for k in ("StrikePrice", "CallStrikePrice", "PutStrikePrice", "ExercisePrice"):
        val = raw.get(k)
        if val is not None:
            try:
                fval = float(val)
                if fval > 0:
                    return fval
            except (TypeError, ValueError):
                pass
    m = re.search(r"قیمت اعمال\s*([\d,]+)", _norm_fa(desc))
    if m:
        return float(m.group(1).replace(",", ""))
    return 0.0


def _map_etf_name_to_en(symbol: str, desc: str = "") -> Optional[str]:
    s = _norm_fa(symbol)
    d = _norm_fa(desc)
    combined = f"{s} {d}".strip()
    if any(bad in combined for bad in NON_GOLD_KEYWORDS):
        return None
    if s in EXACT_SYMBOL_TO_EN:
        return EXACT_SYMBOL_TO_EN[s]
    for fa_kw, en_sym in SPECIFIC_DESC_TO_EN:
        if fa_kw in combined:
            return en_sym
    return None


def _classify_gold_option(raw: dict, desc: str) -> Optional[Tuple[str, str]]:
    d = _norm_fa(desc)
    code = str(
        raw.get("CallContractCode")
        or raw.get("PutContractCode")
        or raw.get("ContractCode")
        or ""
    ).upper()

    # 1. Exclude verified non-gold assets (silver ETF/bar, copper, etc.)
    if code.startswith(NON_GOLD_PREFIXES) or any(bad in d for bad in NON_GOLD_KEYWORDS):
        return None

    # 2. Check verified IME contract prefixes FIRST
    if code.startswith("CD1G0B"):
        return ("COIN", "GOLD_BAR")
    prefix2 = code[:2]
    if prefix2 in CODE_PREFIX_MAP:
        return CODE_PREFIX_MAP[prefix2]

    # 3. Check specific Persian fund names BEFORE "سکه"/"شمش"
    #    (avoids misclassifying funds like Kahroba whose full name contains "سکه طلا")
    for fa_kw, en_sym in SPECIFIC_DESC_TO_EN:
        if fa_kw in d:
            return ("ETF", en_sym)

    # 4. Physical Gold CDs (only if description is not an ETF/fund)
    if "صندوق" not in d:
        if "شمش" in d:
            return ("COIN", "GOLD_BAR")
        if "سکه" in d:
            return ("COIN", "GOLD_COIN")

    # 5. Fallback so any newly listed IME gold ETF option stays visible for auditing
    if "طلا" in d or "صندوق" in d:
        tag = _ascii_only(prefix2, "GOLD")
        return ("ETF", f"ETF_{tag}")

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
        self.option_records: Dict[str, dict] = {}
        self.preload_status: Dict[str, Any] = {}
        self.last_update_iso: Optional[str] = None
        self.connected: bool = False
        self.last_error: Optional[str] = None
        self.raw_option_sample: Optional[dict] = None
        self._stream_task: Optional[asyncio.Task] = None
        self._preload_task: Optional[asyncio.Task] = None

    def start(self) -> None:
        if self._preload_task is None or self._preload_task.done():
            self._preload_task = asyncio.create_task(self._preload_all_concurrent())
        if self._stream_task is None or self._stream_task.done():
            self._stream_task = asyncio.create_task(self._run_forever())

    async def stop(self) -> None:
        for task in (self._stream_task, self._preload_task):
            if task and not task.done():
                task.cancel()
                try:
                    await task
                except asyncio.CancelledError:
                    pass

    def _handle_sandoq(self, rows: List[dict]) -> None:
        for r in rows:
            if not isinstance(r, dict):
                continue
            raw_sym = str(r.get("Symbol") or "")
            raw_desc = str(r.get("Name") or r.get("ContractDescription") or "")
            en_sym = _map_etf_name_to_en(raw_sym, raw_desc)
            price = _first_num(r, ["LastPrice", "FinalPrice", "DemandPrice1", "LastTradedPrice"])
            if en_sym and price > 0:
                self.underlying_spots[en_sym] = price

    def _handle_cdc(self, rows: List[dict]) -> None:
        for r in rows:
            if not isinstance(r, dict):
                continue
            code = str(r.get("ContractCode") or r.get("Symbol") or "").upper()
            desc = _norm_fa(str(r.get("ContractDescription") or r.get("Name") or ""))
            price = _first_num(r, ["LastTradedPrice", "LastSettlementPrice", "FinalPrice", "BidPrice1"])
            if price <= 0:
                continue
            if "GOLDCOIN" in code or "سکه" in desc:
                csize = _first_num(r, ["ContractSize"], 1000.0)
                self.underlying_spots["GOLD_COIN"] = price * csize if price < 50_000_000 else price
            elif "GOLDBAR" in code or "CD1G0B" in code or "شمش" in desc:
                self.underlying_spots["GOLD_BAR"] = price

    def _handle_options(self, items: Any) -> None:
        rows = items if isinstance(items, list) else [items]
        now_iso = datetime.now(timezone.utc).isoformat()
        for r in rows:
            if not isinstance(r, dict):
                continue
            key = str(
                r.get("ContractCode")
                or r.get("CallContractCode")
                or r.get("PutContractCode")
                or ""
            )
            if not key:
                continue
            if self.raw_option_sample is None:
                self.raw_option_sample = r
            prev = self.option_records.get(key, {})
            merged = dict(prev)
            for fk, fv in r.items():
                if fv is not None and fv != "":
                    merged[fk] = fv
            merged["_ingestedAt"] = now_iso
            self.option_records[key] = merged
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

    async def _fetch_one_snapshot(
        self, client: httpx.AsyncClient, param: str, handler
    ) -> None:
        try:
            r = await client.get(SNAPSHOT_URL, params={"param": param}, timeout=8.0)
            if r.status_code != 200:
                self.preload_status[param] = f"HTTP {r.status_code}"
                return
            payload = r.json()
            if isinstance(payload, str):
                payload = json.loads(payload)
            if isinstance(payload, dict):
                for v in payload.values():
                    if isinstance(v, list):
                        payload = v
                        break
            if isinstance(payload, list) and len(payload) > 0:
                handler(payload)
                self.preload_status[param] = len(payload)
            else:
                self.preload_status[param] = 0
        except Exception as e:
            self.preload_status[param] = str(e)

    async def _preload_all_concurrent(self) -> None:
        targets = [
            ("sandoq", self._handle_sandoq),
            ("gavahi", self._handle_cdc),
            ("option", self._handle_options),
            ("option_sandoq", self._handle_options),
            ("option_gavahi", self._handle_options),
        ]
        async with httpx.AsyncClient(headers=HEADERS) as client:
            await asyncio.gather(
                *(self._fetch_one_snapshot(client, p, h) for p, h in targets),
                return_exceptions=True,
            )

    async def _run_forever(self) -> None:
        cd = json.dumps([{"name": "marketshub"}])
        while True:
            try:
                async with httpx.AsyncClient(headers=HEADERS, timeout=None) as client:
                    neg_resp = await client.get(
                        f"{SIGNALR_BASE}/negotiate",
                        params={"clientProtocol": "2.1", "connectionData": cd},
                        timeout=10.0,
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

                    async with client.stream(
                        "GET", connect_url, headers={**HEADERS, "Accept": "text/event-stream"}
                    ) as resp:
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
                await asyncio.sleep(3)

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
            fund_name = _get_exact_fund_name(ua_symbol)
            strike = _extract_strike(raw, base_desc)
            ingested_at = str(raw.get("_ingestedAt") or datetime.now(timezone.utc).isoformat())

            for side, prefix in (("CALL", "Call"), ("PUT", "Put")):
                code = raw.get(f"{prefix}ContractCode")
                if not code:
                    continue
                clean_code = _ascii_only(str(code), f"{ua_symbol}_{side}")
                exp_jalali = str(raw.get(f"{prefix}LastTradingPersianDate") or "")
                exp_iso, dte = _parse_expiry(exp_jalali)
                csize = int(_first_num(raw, [f"{prefix}ContractSize"], 10))

                last_p = _first_num(
                    raw,
                    [f"{prefix}LastTradedPrice", f"{prefix}LastPrice", f"{prefix}LastSettlementPrice"],
                    0.0,
                )
                oi = int(_first_num(raw, [f"{prefix}OpenInterests", f"{prefix}OpenInterest", f"{prefix}TotalAsset"], 0))
                vol = int(_first_num(raw, [f"{prefix}TradesVolume", f"{prefix}Volume"], 0))

                bids = _extract_book(raw, prefix, "Bid")
                asks = _extract_book(raw, prefix, "Ask")

                en_name = f"{fund_name} — {side} {int(strike):,} ({exp_iso})"

                contracts.append(
                    OptionContractQuote(
                        symbol=clean_code,
                        name=en_name,
                        insCode=str(raw.get(f"{prefix}ContractID") or clean_code),
                        assetClass=asset_class,
                        optionType=side,
                        underlyingSymbol=ua_symbol,
                        underlyingInsCode="",
                        strike=strike,
                        contractSize=csize,
                        expirationDate=exp_iso,
                        dteCalendar=dte,
                        openInterest=oi,
                        dayVolume=vol,
                        lastPrice=last_p if last_p > 0 else None,
                        bids=bids,
                        asks=asks,
                        exchangeTimestamp=ingested_at,
                        ingestedAt=ingested_at,
                    )
                )

        return contracts, dict(self.underlying_spots)

    def get_coverage_report(self) -> Dict[str, Any]:
        captured_by_ua: Counter = Counter()
        dropped: List[Dict[str, str]] = []
        missing_spot_underlyings: List[str] = []

        for raw in list(self.option_records.values()):
            base_desc = str(
                raw.get("CallContractDescription")
                or raw.get("PutContractDescription")
                or ""
            )
            code = str(
                raw.get("CallContractCode")
                or raw.get("PutContractCode")
                or raw.get("ContractCode")
                or ""
            )
            classified = _classify_gold_option(raw, base_desc)
            if not classified:
                dropped.append({"code": code, "description": base_desc})
            else:
                _, ua = classified
                captured_by_ua[ua] += 1
                if ua not in self.underlying_spots and ua not in missing_spot_underlyings:
                    missing_spot_underlyings.append(ua)

        return {
            "totalRawOptionPairs": len(self.option_records),
            "capturedGoldPairs": sum(captured_by_ua.values()),
            "droppedPairsCount": len(dropped),
            "byUnderlyingPairs": dict(captured_by_ua.most_common()),
            "exactFundNames": {ua: _get_exact_fund_name(ua) for ua in captured_by_ua},
            "missingSpotUnderlyings": missing_spot_underlyings,
            "preloadStatus": self.preload_status,
            "droppedSamples": dropped[:20],
        }


ime_stream = IMEStreamManager()
