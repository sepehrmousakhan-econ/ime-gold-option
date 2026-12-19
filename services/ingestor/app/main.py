import asyncio
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.connectors.akhza import fetch_live_akhza_curve
from app.connectors.ime import ime_stream
from app.connectors.macro import fetch_macro_telemetry
from app.schemas import ChainResponse, MacroTelemetry

_macro_cache = MacroTelemetry(
    xauUsd=None,
    usdIrr=None,
    updatedAt=datetime.now(timezone.utc).isoformat(),
    sourceStatus="OFFLINE",
)

_yield_curve_cache = {
    "status": "OFFLINE",
    "updatedAt": datetime.now(timezone.utc).isoformat(),
    "benchmarkYtmPct": None,
    "points": [],
    "rawCandidates": 0,
    "error": "Initializing TSETMC Akhza fetch...",
}


async def _macro_background_loop() -> None:
    global _macro_cache
    while True:
        try:
            _macro_cache = await fetch_macro_telemetry()
        except Exception:
            pass
        await asyncio.sleep(30)


async def _akhza_background_loop() -> None:
    global _yield_curve_cache
    while True:
        try:
            _yield_curve_cache = await fetch_live_akhza_curve()
        except Exception as e:
            _yield_curve_cache = {
                "status": "OFFLINE",
                "updatedAt": datetime.now(timezone.utc).isoformat(),
                "benchmarkYtmPct": None,
                "points": [],
                "rawCandidates": 0,
                "error": f"{type(e).__name__}: {e}".strip(": "),
            }
        # Retry faster if offline, otherwise refresh every 3 minutes
        sleep_sec = 180 if _yield_curve_cache.get("status") == "LIVE" else 45
        await asyncio.sleep(sleep_sec)


@asynccontextmanager
async def lifespan(app: FastAPI):
    ime_stream.start()
    macro_task = asyncio.create_task(_macro_background_loop())
    akhza_task = asyncio.create_task(_akhza_background_loop())
    yield
    for t in (macro_task, akhza_task):
        t.cancel()
        try:
            await t
        except asyncio.CancelledError:
            pass
    await ime_stream.stop()


app = FastAPI(
    title="IME Gold Options Real-Data Ingestor",
    version="0.6.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["GET"],
    allow_headers=["*"],
)


@app.get("/api/v1/health")
async def health():
    return {
        "status": "ok",
        "imeConnected": ime_stream.connected,
        "cachedOptionPairs": len(ime_stream.option_records),
        "cachedSpots": len(ime_stream.underlying_spots),
        "preloadStatus": ime_stream.preload_status,
        "akhzaStatus": _yield_curve_cache.get("status"),
        "akhzaBills": len(_yield_curve_cache.get("points", [])),
        "lastUpdate": ime_stream.last_update_iso,
        "lastError": ime_stream.last_error,
        "timestamp": datetime.now(timezone.utc).isoformat(),
    }


@app.get("/api/v1/yield-curve")
async def get_yield_curve():
    return _yield_curve_cache


@app.get("/api/v1/debug/coverage")
async def debug_coverage():
    return ime_stream.get_coverage_report()


@app.get("/api/v1/debug/sample")
async def debug_sample():
    return {
        "sample": ime_stream.raw_option_sample,
        "keys": sorted(ime_stream.raw_option_sample.keys()) if ime_stream.raw_option_sample else [],
    }


@app.get("/api/v1/chain", response_model=ChainResponse)
async def get_chain():
    contracts, underlying_spots = ime_stream.get_contracts()
    return ChainResponse(
        ingestedAt=datetime.now(timezone.utc).isoformat(),
        underlyingSpots=underlying_spots,
        macro=_macro_cache,
        contracts=contracts,
    )
