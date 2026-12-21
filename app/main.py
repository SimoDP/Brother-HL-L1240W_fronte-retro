import asyncio
import hashlib
import hmac
import re
import secrets
import shutil
import time
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel
from starlette.concurrency import run_in_threadpool

from .config import settings
from .pdf_logic import PdfProblem, split_pdf

STATIC_DIR = Path(__file__).parent / "static"
DATA_DIR = Path(settings.data_dir)
COOKIE = "fr_auth"
FILES = {"1": "1_dispari_{}.pdf", "2": "2_pari_inverse_{}.pdf"}
ID_RE = re.compile(r"^[a-f0-9]{32}$")


# --- pulizia: nessun file deve sopravvivere oltre FILE_TTL_MIN ---

def purge_expired(now: float | None = None) -> None:
    limit = (now or time.time()) - settings.file_ttl_min * 60
    if not DATA_DIR.exists():
        return
    for job in DATA_DIR.iterdir():
        try:
            if job.stat().st_mtime < limit:
                shutil.rmtree(job, ignore_errors=True)
        except FileNotFoundError:
            pass


async def cleanup_loop() -> None:
    while True:
        await run_in_threadpool(purge_expired)
        await asyncio.sleep(60)


@asynccontextmanager
async def lifespan(_: FastAPI):
    # Al riavvio si riparte puliti: i file vecchi non servono più a nessuno.
    shutil.rmtree(DATA_DIR, ignore_errors=True)
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    task = asyncio.create_task(cleanup_loop())
    yield
    task.cancel()


app = FastAPI(title="FronteRetro", lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)


# --- password opzionale ---

def auth_token() -> str:
    # Derivato dalla password: cambiandola, i vecchi cookie smettono di valere.
    return hmac.new(settings.app_password.encode(), b"fronteretro-v1", hashlib.sha256).hexdigest()


def is_authenticated(request: Request) -> bool:
    if not settings.app_password:
        return True
    return hmac.compare_digest(request.cookies.get(COOKIE, ""), auth_token())


OPEN_PATHS = {"/health", "/api/login", "/api/config"}


@app.middleware("http")
async def guard(request: Request, call_next):
    path = request.url.path
    if path.startswith("/api/") and path not in OPEN_PATHS and not is_authenticated(request):
        return JSONResponse({"detail": "Serve la password."}, status_code=401)
    if path.startswith("/static/"):
        response = await call_next(request)
        # Gli URL contengono la versione (?v=...): possono restare in cache per sempre.
        response.headers["Cache-Control"] = "public, max-age=31536000, immutable"
        return response
    if path == "/api/split":
        # Rifiuta subito i file enormi, prima di riceverli tutti.
        length = request.headers.get("content-length")
        if length and length.isdigit() and int(length) > settings.max_upload_bytes + 64 * 1024:
            return JSONResponse({"detail": too_big_msg()}, status_code=413)
    return await call_next(request)


class Login(BaseModel):
    password: str


@app.post("/api/login")
async def login(body: Login, request: Request):
    if not settings.app_password:
        return {"ok": True}
    if not hmac.compare_digest(body.password.encode(), settings.app_password.encode()):
        await asyncio.sleep(1)  # rallenta i tentativi a raffica
        raise HTTPException(401, "Password sbagliata, riprova.")
    response = JSONResponse({"ok": True})
    secure = request.headers.get("x-forwarded-proto", request.url.scheme) == "https"
    response.set_cookie(COOKIE, auth_token(), max_age=60 * 60 * 24 * 365,
                        httponly=True, samesite="lax", secure=secure)
    return response


# --- API ---

@app.get("/health")
async def health():
    return {"status": "ok"}


@app.get("/api/config")
async def config(request: Request):
    return {
        "reinsert_face": settings.reinsert_face,
        "reinsert_top": settings.reinsert_top,
        "even_order": settings.even_order,
        "max_upload_mb": settings.max_upload_mb,
        "file_ttl_min": settings.file_ttl_min,
        "auth_required": bool(settings.app_password),
        "authenticated": is_authenticated(request),
    }


def too_big_msg() -> str:
    return f"Il file è troppo grande: il limite è {settings.max_upload_mb} MB."


def safe_stem(filename: str | None) -> str:
    stem = Path(filename or "documento").stem
    stem = re.sub(r"[^\w\-. ]+", "", stem, flags=re.UNICODE).strip(" .") or "documento"
    return stem[:80].replace(" ", "_")


@app.post("/api/split")
async def split(file: UploadFile):
    data = await file.read(settings.max_upload_bytes + 1)
    if len(data) > settings.max_upload_bytes:
        raise HTTPException(413, too_big_msg())
    if not data:
        raise HTTPException(400, "Il file è vuoto.")
    try:
        result = await run_in_threadpool(split_pdf, data, settings.even_order)
    except PdfProblem as exc:
        raise HTTPException(422, str(exc)) from exc

    job_id = secrets.token_hex(16)
    stem = safe_stem(file.filename)
    job = DATA_DIR / job_id
    job.mkdir(parents=True)
    (job / "1.pdf").write_bytes(result.front)
    (job / "name").write_text(stem, encoding="utf-8")
    if result.back:
        (job / "2.pdf").write_bytes(result.back)

    def url(n: str) -> str:
        return f"/api/download/{job_id}/{n}"

    return {
        "id": job_id,
        "name": f"{stem}.pdf",
        "pages": result.page_count,
        "sheets": result.sheets,
        "blank_added": result.blank_added,
        "single_page": result.back is None,
        "files": {
            "front": {"url": url("1"), "filename": FILES["1"].format(stem)},
            "back": {"url": url("2"), "filename": FILES["2"].format(stem)} if result.back else None,
        },
        "expires_in_min": settings.file_ttl_min,
    }


@app.get("/api/download/{job_id}/{n}")
async def download(job_id: str, n: str):
    if not ID_RE.match(job_id) or n not in FILES:
        raise HTTPException(404, "File non trovato.")
    job = DATA_DIR / job_id
    path = job / f"{n}.pdf"
    if not path.exists():
        raise HTTPException(404, "Il file è scaduto: ricarica il PDF.")
    stem = (job / "name").read_text(encoding="utf-8")
    return FileResponse(path, media_type="application/pdf", filename=FILES[n].format(stem))


# --- pagina ---

def asset_version() -> str:
    """Impronta dei file statici: cambia a ogni deploy che li modifica."""
    digest = hashlib.sha256()
    for f in sorted(STATIC_DIR.rglob("*")):
        if f.is_file():
            digest.update(f.name.encode() + f.read_bytes())
    return digest.hexdigest()[:12]


# La pagina chiede style.css e app.js con ?v=<impronta>: dopo un deploy il
# browser scarica per forza quelli nuovi, invece di mischiare vecchi e nuovi.
INDEX_HTML = (STATIC_DIR / "index.html").read_text(encoding="utf-8").replace("{{v}}", asset_version())


@app.get("/", response_class=HTMLResponse)
async def index():
    return HTMLResponse(INDEX_HTML, headers={"Cache-Control": "no-cache"})


app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")
