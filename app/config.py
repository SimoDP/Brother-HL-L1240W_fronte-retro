import os
from dataclasses import dataclass


def _choice(name: str, default: str, allowed: tuple[str, ...]) -> str:
    value = os.getenv(name, default).strip().lower()
    if value not in allowed:
        raise ValueError(f"{name} deve essere uno tra {allowed}, non {value!r}")
    return value


def _positive_int(name: str, default: int) -> int:
    value = int(os.getenv(name, str(default)))
    if value <= 0:
        raise ValueError(f"{name} deve essere maggiore di zero")
    return value


@dataclass(frozen=True)
class Settings:
    app_password: str = os.getenv("APP_PASSWORD", "")
    max_upload_mb: int = _positive_int("MAX_UPLOAD_MB", 100)
    file_ttl_min: int = _positive_int("FILE_TTL_MIN", 15)
    reinsert_face: str = _choice("REINSERT_FACE", "down", ("down", "up"))
    reinsert_top: str = _choice("REINSERT_TOP", "printer", ("printer", "me"))
    even_order: str = _choice("EVEN_ORDER", "reverse", ("reverse", "normal"))
    data_dir: str = os.getenv("DATA_DIR", "/tmp/fronteretro")

    @property
    def max_upload_bytes(self) -> int:
        return self.max_upload_mb * 1024 * 1024


settings = Settings()
