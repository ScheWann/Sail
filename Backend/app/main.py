from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from app.routers import tracks, data
import os

app = FastAPI(
    title="ChromVIS API",
    description="API for ChromVIS - Chromatin Visualization Tool",
    version="1.0.0"
)

# Configure CORS for Vite frontend (typically runs on port 5173)
origins = [
    "http://localhost:5173",   # Vite dev server (local)
    "http://localhost:5174",   # Vite dev server (alternate port)
    "http://127.0.0.1:5173",
    "http://127.0.0.1:5174",
    "http://localhost",        # production via Nginx (port 80)
    "http://127.0.0.1",
]

app.add_middleware(
    CORSMiddleware,
    allow_origins=origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Include routers
app.include_router(tracks.router, prefix="/api/tracks", tags=["tracks"])
app.include_router(data.router, prefix="/api/data", tags=["data"])

@app.get("/")
async def root():
    return {
        "message": "ChromVIS API",
        "version": "1.0.0",
        "status": "active"
    }

@app.get("/api/health")
async def health_check():
    return {"status": "healthy"}
