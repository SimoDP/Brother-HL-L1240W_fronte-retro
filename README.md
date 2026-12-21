# FronteRetro

Una piccola web app per stampare **fronte/retro a mano** con una stampante che non lo fa da sola (pensata per la Brother HL-L1240W).

Carichi un PDF e ricevi due file:

| File | Contenuto |
|---|---|
| `1_dispari_<nome>.pdf` | pagine 1, 3, 5… in ordine normale |
| `2_pari_inverse_<nome>.pdf` | pagine pari in ordine inverso (dall'ultima alla 2) |

Stampi il ①, rimetti la pila nel vassoio come mostra l'animazione, stampi il ②.

**Pagine dispari.** Se il PDF ha un numero dispari di pagine, in fondo viene aggiunta una pagina bianca, delle stesse dimensioni dell'ultima. Nel file ② la bianca esce per prima: il foglio con l'ultima pagina ripassa in stampante e riesce pulito. Non devi togliere nessun foglio, e su una laser la pagina bianca non consuma toner.

Nessun file viene salvato in modo permanente: tutto sta in `/tmp` e viene cancellato dopo 15 minuti.

## Configurazione

| Variabile | Default | Significato |
|---|---|---|
| `APP_PASSWORD` | *(vuota)* | Se impostata, la pagina chiede la password una volta e la ricorda in un cookie firmato |
| `MAX_UPLOAD_MB` | `100` | Dimensione massima del PDF |
| `FILE_TTL_MIN` | `15` | Dopo quanti minuti cancellare i file |
| `REINSERT_FACE` | `down` | Come rimettere la pila: lato già stampato `down` (in giù) o `up` (in su) |
| `REINSERT_TOP` | `printer` | Cima della pagina verso `printer` (la stampante) o `me` (verso di te) |
| `EVEN_ORDER` | `reverse` | Ordine delle pari: `reverse` o `normal` (con `normal` la pagina bianca va in fondo) |

> ⚠️ `REINSERT_FACE` e `REINSERT_TOP` vanno confermati con la prova di un foglio sulla tua stampante. L'animazione e le istruzioni leggono questi valori: se cambi stampante, cambi solo le variabili.

## Deploy su Coolify

1. **New Resource** → *Public/Private Repository* → questo repository. Build pack: **Dockerfile**.
2. Porta esposta: **8000**.
3. Dominio, per esempio `https://stampa.<tuodominio>`: Coolify attiva HTTPS da solo.
4. **Environment Variables**: almeno `APP_PASSWORD`, poi le altre della tabella se servono.
5. Deploy. L'healthcheck usa `GET /health` (già nel Dockerfile).

L'immagine è basata su `python:3.12-slim` e usa solo dipendenze Python pure o con wheel arm64, quindi gira su un server **Oracle ARM (arm64)**. A riposo usa circa 60 MB di RAM.

## Sviluppo

```bash
python -m venv .venv && . .venv/bin/activate
pip install -r requirements.txt -r requirements-dev.txt
uvicorn app.main:app --reload      # http://localhost:8000
pytest                             # test della logica e dell'API
```

## Struttura

```
app/
├── main.py        # FastAPI: endpoint, password, pulizia dei file
├── pdf_logic.py   # la logica di split, pura e testata
├── config.py      # variabili d'ambiente
└── static/        # index.html, style.css, app.js (stati e animazione)
tests/
├── test_pdf_logic.py
└── test_api.py
```

API: `POST /api/split` (multipart, campo `file`), `GET /api/download/{id}/{1|2}`, `GET /api/config`, `POST /api/login`, `GET /health`.
