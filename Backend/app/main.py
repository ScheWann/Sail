from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.routers import data, tracks

# Vite dev server (5173, or 5174 when taken) and the production Nginx front end.
ALLOWED_ORIGINS = [
    "http://localhost:5173",
    "http://localhost:5174",
    "http://127.0.0.1:5173",
    "http://127.0.0.1:5174",
    "http://localhost",
    "http://127.0.0.1",
]

app = FastAPI(
    title="Sail API",
    description="API for Sail - Chromatin Visualization Tool",
    version="1.0.0",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(tracks.router, prefix="/api/tracks", tags=["tracks"])
app.include_router(data.router, prefix="/api/data", tags=["data"])


@app.get("/")
async def root():
    return {"message": app.title, "version": app.version, "status": "active"}


@app.get("/api/health")
async def health_check():
    return {"status": "healthy"}
