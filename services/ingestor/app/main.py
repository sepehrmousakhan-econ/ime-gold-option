from datetime import datetime, timezone
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from app.connectors.tsetmc_gold import fetch_gold_option_chain
from app.connectors.macro import fetch_macro_telemetry
from app.schemas import ChainResponse

app = FastAPI(title="IME Gold Options Real-Data Ingestor", version="0.1.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],  # Lock down to your Vercel URL in production
    allow_credentials=False,
    allow_methods=["GET"],
    allow_headers=["*"],
)

@app.get("/api/v1/health")
async def health():
    return {"status": "ok", "timestamp": datetime.now(timezone.utc).isoformat()}

@app.get("/api/v1/chain", response_model=ChainResponse)
async def get_chain():
    contracts, underlying_spots = await fetch_gold_option_chain()
    macro = await fetch_macro_telemetry()
    return ChainResponse(
        ingestedAt=datetime.now(timezone.utc).isoformat(),
        underlyingSpots=underlying_spots,
        macro=macro,
        contracts=contracts,
    )
