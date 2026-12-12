from typing import List, Literal, Optional
from pydantic import BaseModel

class OrderBookLevel(BaseModel):
    price: float
    volume: int
    orders: int

class OptionContractQuote(BaseModel):
    symbol: str
    name: str
    insCode: str
    assetClass: Literal["COIN", "ETF"]
    optionType: Literal["CALL", "PUT"]
    underlyingSymbol: str
    underlyingInsCode: str
    strike: float
    contractSize: int
    expirationDate: str          # Raw exchange date string
    dteCalendar: int
    openInterest: int
    dayVolume: int
    lastPrice: Optional[float] = None
    bids: List[OrderBookLevel]
    asks: List[OrderBookLevel]
    exchangeTimestamp: str
    ingestedAt: str

class MacroTelemetry(BaseModel):
    xauUsd: Optional[float] = None
    usdIrr: Optional[float] = None
    updatedAt: str
    sourceStatus: Literal["LIVE", "PARTIAL", "OFFLINE"]

class ChainResponse(BaseModel):
    ingestedAt: str
    underlyingSpots: dict[str, float]   # underlyingSymbol -> spot price (IRR)
    macro: MacroTelemetry
    contracts: List[OptionContractQuote]
