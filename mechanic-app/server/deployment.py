"""Single-process Timeweb deployment: agent, mocks and Vite static frontend."""
from pathlib import Path

from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from server.agent.app import app as agent_app
from server.mock.mock_ml.app import app as ml_app
from server.mock.mock_toir.app import app as toir_app

ROOT = Path(__file__).resolve().parents[1]
DIST = ROOT / "dist"

app = FastAPI(title="Цифровой механик", version="1.0")
app.mount("/agent", agent_app)
app.mount("/mock-ml", ml_app)
app.mount("/mock-toir", toir_app)

if (DIST / "assets").is_dir():
    app.mount("/assets", StaticFiles(directory=DIST / "assets"), name="assets")


@app.get("/health")
def health():
    return {"status": "ok", "service": "digital-mechanic", "frontend": (DIST / "index.html").is_file()}


@app.get("/{full_path:path}", include_in_schema=False)
def frontend(full_path: str):
    if not (DIST / "index.html").is_file():
        raise HTTPException(503, "Frontend is not built")
    candidate = (DIST / full_path).resolve()
    if full_path and candidate.is_file() and DIST.resolve() in candidate.parents:
        return FileResponse(candidate)
    # React client routes must resolve to the SPA shell, not a server 404.
    return FileResponse(DIST / "index.html")
