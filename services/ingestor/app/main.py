from contextlib import asynccontextmanager
from datetime import datetime, timezone
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.connectors.ime import ime_stream
from app.connectors.macro import fetch_macro_telemetry
from app.schemas import ChainResponse


@asynccontextmanager
async def lifespan(app: FastAPI):
    ime_stream.start()
    yield
    await ime_stream.stop()


app = FastAPI(
    title="IME Gold Options Real-Data Ingestor",
    version="0.3.0",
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
        "lastUpdate": ime_stream.last_update_iso,
        "lastError": ime_stream.last_error,
        "timestamp": datetime.now(timezone.utc).isoformat(),
    }


@app.get("/api/v1/debug/sample")
async def debug_sample():
    return {
        "sample": ime_stream.raw_option_sample,
        "keys": sorted(ime_stream.raw_option_sample.keys()) if ime_stream.raw_option_sample else [],
    }


@app.get("/api/v1/chain", response_model=ChainResponse)
async def get_chain():
    contracts, underlying_spots = ime_stream.get_contracts()
    macro = await fetch_macro_telemetry()
    return ChainResponse(
        ingestedAt=datetime.now(timezone.utc).isoformat(),
        underlyingSpots=underlying_spots,
        macro=macro,
        contracts=contracts,
    )
