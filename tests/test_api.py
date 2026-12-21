import importlib

import pytest
from fastapi.testclient import TestClient

from tests.test_pdf_logic import make_pdf


def client_with(monkeypatch, tmp_path, **env):
    monkeypatch.setenv("DATA_DIR", str(tmp_path / "data"))
    for key, value in env.items():
        monkeypatch.setenv(key, value)
    import app.config
    import app.main
    importlib.reload(app.config)
    main = importlib.reload(app.main)
    return TestClient(main.app), main


@pytest.fixture
def client(monkeypatch, tmp_path):
    with client_with(monkeypatch, tmp_path)[0] as c:
        yield c


def test_health_and_page(client):
    assert client.get("/health").json() == {"status": "ok"}
    page = client.get("/")
    assert "FronteRetro" in page.text
    assert page.headers["cache-control"] == "no-cache"
    assert "{{v}}" not in page.text


def test_assets_are_versioned(client):
    import re
    page = client.get("/").text
    for url in re.findall(r'(?:href|src)="(/static/[^"]+)"', page):
        assert "?v=" in url
        res = client.get(url)
        assert res.status_code == 200
        assert "immutable" in res.headers["cache-control"]


def test_split_and_download(client):
    r = client.post("/api/split", files={"file": ("Verbale assemblea.pdf", make_pdf(5), "application/pdf")})
    body = r.json()
    assert r.status_code == 200
    assert body["blank_added"] is True and body["pages"] == 5 and body["sheets"] == 3
    assert body["files"]["back"]["filename"] == "2_pari_inverse_Verbale_assemblea.pdf"
    d = client.get(body["files"]["back"]["url"])
    assert d.status_code == 200 and d.content.startswith(b"%PDF")
    assert "2_pari_inverse_Verbale_assemblea.pdf" in d.headers["content-disposition"]


def test_single_page(client):
    body = client.post("/api/split", files={"file": ("a.pdf", make_pdf(1))}).json()
    assert body["single_page"] is True and body["files"]["back"] is None


def test_friendly_errors(client):
    r = client.post("/api/split", files={"file": ("a.txt", b"ciao")})
    assert r.status_code == 422 and "PDF" in r.json()["detail"]
    assert client.get("/api/download/../../etc/1").status_code == 404
    assert client.get("/api/download/" + "a" * 32 + "/1").status_code == 404


def test_too_big(monkeypatch, tmp_path):
    c, _ = client_with(monkeypatch, tmp_path, MAX_UPLOAD_MB="1")
    with c:
        r = c.post("/api/split", files={"file": ("a.pdf", b"%PDF-" + b"0" * (2 * 1024 * 1024))})
    assert r.status_code == 413 and "1 MB" in r.json()["detail"]


def test_password(monkeypatch, tmp_path):
    c, _ = client_with(monkeypatch, tmp_path, APP_PASSWORD="s3greta")
    with c:
        assert c.get("/api/config").json()["authenticated"] is False
        assert c.post("/api/split", files={"file": ("a.pdf", make_pdf(2))}).status_code == 401
        assert c.post("/api/login", json={"password": "no"}).status_code == 401
        assert c.post("/api/login", json={"password": "s3greta"}).status_code == 200
        assert c.get("/api/config").json()["authenticated"] is True
        assert c.post("/api/split", files={"file": ("a.pdf", make_pdf(2))}).status_code == 200


def test_cleanup_removes_old_jobs(client):
    import app.main as main
    body = client.post("/api/split", files={"file": ("a.pdf", make_pdf(2))}).json()
    main.purge_expired(now=10**12)
    assert client.get(body["files"]["front"]["url"]).status_code == 404
