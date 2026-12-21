"""Divide un PDF in due file per il fronte/retro manuale.

File 1: pagine dispari (1, 3, 5, ...) in ordine normale.
File 2: pagine pari, di solito in ordine inverso.
"""

from dataclasses import dataclass
from io import BytesIO

from pypdf import PageObject, PdfReader, PdfWriter

BLANK = None  # segnaposto per la pagina bianca nel piano


class PdfProblem(Exception):
    """Errore con un messaggio già pronto per l'utente."""


@dataclass
class SplitResult:
    front: bytes
    back: bytes | None  # None se il PDF ha una sola pagina
    page_count: int
    sheets: int
    blank_added: bool


def plan_pages(page_count: int, even_order: str = "reverse") -> tuple[list[int], list[int | None]]:
    """Indici (0-based) delle pagine per i due giri; BLANK = pagina bianca."""
    front = list(range(0, page_count, 2))
    if page_count < 2:
        return front, []
    back: list[int | None] = list(range(1, page_count, 2))
    if page_count % 2:
        # L'ultimo foglio del primo giro non ha retro: una pagina bianca in fondo
        # fa sì che ripassi in stampante pulito, senza dover togliere fogli.
        back.append(BLANK)
    if even_order == "reverse":
        # I fogli escono a faccia in giù: l'ultimo stampato finisce in cima
        # alla pila e viene ripreso per primo, quindi il retro va al contrario.
        back.reverse()
    assert len(back) == len(front)
    return front, back


def _open(data: bytes) -> PdfReader:
    if not data.lstrip()[:5].startswith(b"%PDF-"):
        raise PdfProblem("Questo file non sembra un PDF.")
    try:
        reader = PdfReader(BytesIO(data))
        if reader.is_encrypted and not reader.decrypt(""):
            raise PdfProblem("Questo PDF è protetto da password: toglila e riprova.")
        if len(reader.pages) == 0:
            raise PdfProblem("Questo PDF non ha pagine.")
    except PdfProblem:
        raise
    except Exception as exc:  # su file malformati pypdf può sollevare quasi di tutto
        raise PdfProblem("Il PDF sembra rovinato e non riesco a leggerlo.") from exc
    return reader


def _blank_like(page: PageObject) -> PageObject:
    # Stesse dimensioni e stessa rotazione dell'ultima pagina, così la
    # stampante non cambia formato né orientamento a metà pila.
    box = page.mediabox
    blank = PageObject.create_blank_page(width=box.width, height=box.height)
    blank.mediabox.lower_left = box.lower_left
    blank.mediabox.upper_right = box.upper_right
    if page.rotation:
        blank.rotate(page.rotation)
    return blank


def _write(reader: PdfReader, indices: list[int | None]) -> bytes:
    writer = PdfWriter()
    last = reader.pages[-1]
    for i in indices:
        writer.add_page(_blank_like(last) if i is BLANK else reader.pages[i])
    out = BytesIO()
    writer.write(out)
    return out.getvalue()


def split_pdf(data: bytes, even_order: str = "reverse") -> SplitResult:
    reader = _open(data)
    n = len(reader.pages)
    front_idx, back_idx = plan_pages(n, even_order)
    try:
        front = _write(reader, front_idx)
        back = _write(reader, back_idx) if back_idx else None
    except Exception as exc:
        raise PdfProblem("Il PDF sembra rovinato e non riesco a leggerlo.") from exc
    return SplitResult(
        front=front,
        back=back,
        page_count=n,
        sheets=len(front_idx),
        blank_added=BLANK in back_idx,
    )
