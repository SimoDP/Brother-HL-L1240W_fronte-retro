from io import BytesIO

import pytest
from pypdf import PdfReader, PdfWriter
from pypdf.generic import DecodedStreamObject, DictionaryObject, NameObject

from app.pdf_logic import PdfProblem, plan_pages, split_pdf

A4 = (595, 842)


def make_pdf(n, sizes=None, rotations=None) -> bytes:
    """PDF finto: ogni pagina contiene il proprio numero come testo."""
    writer = PdfWriter()
    font = DictionaryObject({
        NameObject("/Type"): NameObject("/Font"),
        NameObject("/Subtype"): NameObject("/Type1"),
        NameObject("/BaseFont"): NameObject("/Helvetica"),
    })
    font_ref = writer._add_object(font)
    for i in range(1, n + 1):
        w, h = (sizes or {}).get(i, A4)
        page = writer.add_blank_page(width=w, height=h)
        stream = DecodedStreamObject()
        stream.set_data(f"BT /F1 36 Tf 72 72 Td (P{i}) Tj ET".encode())
        page[NameObject("/Contents")] = writer._add_object(stream)
        page[NameObject("/Resources")] = DictionaryObject({
            NameObject("/Font"): DictionaryObject({NameObject("/F1"): font_ref})
        })
        if rotations and i in rotations:
            page.rotate(rotations[i])
    out = BytesIO()
    writer.write(out)
    return out.getvalue()


def labels(data):
    """Numero di ogni pagina, o 'bianca' se la pagina non ha contenuto."""
    result = []
    for page in PdfReader(BytesIO(data)).pages:
        text = page.extract_text().strip()
        result.append(int(text[1:]) if text else "bianca")
    return result


@pytest.mark.parametrize("n, front, back, blank", [
    (1, [1], None, False),
    (2, [1], [2], False),
    (5, [1, 3, 5], ["bianca", 4, 2], True),
    (6, [1, 3, 5], [6, 4, 2], False),
    (11, [1, 3, 5, 7, 9, 11], ["bianca", 10, 8, 6, 4, 2], True),
])
def test_split_table(n, front, back, blank):
    r = split_pdf(make_pdf(n))
    assert labels(r.front) == front
    assert (labels(r.back) if r.back else None) == back
    assert r.blank_added is blank
    assert r.page_count == n
    assert r.sheets == len(front)
    if r.back:
        assert len(PdfReader(BytesIO(r.back)).pages) == len(PdfReader(BytesIO(r.front)).pages)


@pytest.mark.parametrize("n", range(2, 30))
def test_formula(n):
    """La pagina k del file 2 è la P - 2(k-1), con P l'ultima pagina pari."""
    _, back = plan_pages(n)
    padded = n + (n % 2)
    for k, idx in enumerate(back, start=1):
        expected = padded - 2 * (k - 1)
        assert (idx + 1 if idx is not None else padded) == expected
        assert (idx is None) == (expected > n)


def test_even_order_normal_puts_blank_last():
    r = split_pdf(make_pdf(5), even_order="normal")
    assert labels(r.back) == [2, 4, "bianca"]


def test_blank_page_matches_last_page():
    sizes = {5: (842, 595)}
    r = split_pdf(make_pdf(5, sizes=sizes, rotations={5: 90}))
    blank = PdfReader(BytesIO(r.back)).pages[0]
    assert (float(blank.mediabox.width), float(blank.mediabox.height)) == (842, 595)
    assert blank.rotation == 90
    assert blank.extract_text().strip() == ""
    assert not blank.get_contents()


def test_mixed_sizes_and_rotations_untouched():
    sizes = {2: (300, 400), 3: (842, 595)}
    rotations = {4: 90, 3: 180}
    src = PdfReader(BytesIO(make_pdf(4, sizes=sizes, rotations=rotations)))
    r = split_pdf(make_pdf(4, sizes=sizes, rotations=rotations))
    out = {}
    for data in (r.front, r.back):
        for page in PdfReader(BytesIO(data)).pages:
            out[int(page.extract_text().strip()[1:])] = page
    for i, page in enumerate(src.pages, start=1):
        assert out[i].mediabox == page.mediabox
        assert out[i].rotation == page.rotation


def test_password_protected():
    writer = PdfWriter(clone_from=BytesIO(make_pdf(3)))
    writer.encrypt("segreta")
    buf = BytesIO()
    writer.write(buf)
    with pytest.raises(PdfProblem, match="password"):
        split_pdf(buf.getvalue())


def test_not_a_pdf():
    with pytest.raises(PdfProblem, match="non sembra un PDF"):
        split_pdf(b"ciao, sono un file di testo")


def test_corrupted_pdf():
    with pytest.raises(PdfProblem, match="rovinato"):
        split_pdf(b"%PDF-1.7\n" + b"\x00garbage" * 50)
