"""Pictures: checked, re-drawn and stored in the community database.

The name and type a browser sends are ignored. Pillow has to recognise the bytes as PNG, JPEG or
WebP; the size in pixels is checked before anything is decoded; then only the pixels are written
into a new WebP file. Camera data, location, comments and anything hidden behind the picture are
gone after that. A picture is private until it stands on something others may see, and every
request for it checks that again.
"""

from __future__ import annotations

import io
import warnings
from typing import TYPE_CHECKING, Any

from PIL import Image, ImageOps, UnidentifiedImageError

from soba.community.access import VISIBLE
from soba.community.db import new_id
from soba.community.errors import invalid, not_found

if TYPE_CHECKING:
    from soba.community.access import Viewer
    from soba.community.service import Community

MAX_BYTES = 6 * 1024 * 1024
MAX_SIDE = 8_000
MAX_PIXELS = 24_000_000
QUOTA = 200  # pictures per person
SIZES = {"post": (1600, 1600), "avatar": (256, 256), "cover": (1500, 500), "group": (1500, 500)}
CROP = ("avatar", "cover", "group")


def convert(raw: bytes, purpose: str) -> tuple[bytes, bytes, int, int]:
    """(picture, thumbnail, width, height), both WebP without any metadata."""
    if len(raw) > MAX_BYTES:
        raise invalid("too_large", "Pictures can have at most 6 MB")
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("error", Image.DecompressionBombWarning)
            im: Image.Image = Image.open(io.BytesIO(raw), formats=("PNG", "JPEG", "WEBP"))
            w, h = im.size
            if w > MAX_SIDE or h > MAX_SIDE or w * h > MAX_PIXELS:
                raise invalid("too_many_pixels", "The picture is too large (24 megapixels at most)")
            if w < 8 or h < 8:
                raise invalid("too_small", "The picture is too small")
            im.seek(0)
            im.load()
            im = ImageOps.exif_transpose(im)
    except (UnidentifiedImageError, OSError, SyntaxError, ValueError, Image.DecompressionBombError,
            Image.DecompressionBombWarning):  # fmt: skip
        raise invalid("not_a_picture", "Use a PNG, JPEG or WebP picture") from None
    im = im.convert("RGBA" if "A" in im.getbands() or "transparency" in im.info else "RGB")
    size = SIZES[purpose]
    if purpose in CROP:
        im = ImageOps.fit(im, size, Image.Resampling.LANCZOS)
    else:
        im.thumbnail(size, Image.Resampling.LANCZOS)
    small = im.copy()
    small.thumbnail((480, 480), Image.Resampling.LANCZOS)
    return _webp(im, 84), _webp(small, 78), im.width, im.height


def _webp(im: Image.Image, quality: int) -> bytes:
    clean = Image.new(im.mode, im.size)  # a fresh picture has no info dictionary to carry over
    clean.paste(im)
    out = io.BytesIO()
    clean.save(out, "WEBP", quality=quality, method=4)
    return out.getvalue()


class Media:
    def __init__(self, svc: Community) -> None:
        self.svc = svc
        self.db = svc.db

    def add(self, user: str, purpose: str, raw: bytes) -> dict[str, Any]:
        self.svc.access.writer(user)
        if purpose not in SIZES:
            raise invalid("unknown_purpose", "Unknown use of a picture")
        self.svc.guard.rate(user, "media")
        if self.db.one("SELECT COUNT(*) FROM media WHERE owner_id = ?", user) >= QUOTA:
            raise invalid("quota", f"You have {QUOTA} pictures. Delete posts with pictures first.")
        data, thumb, w, h = convert(raw, purpose)
        mid = new_id("med")
        self.db.run(
            "INSERT INTO media VALUES (?,?,?,?,?,?,?,?,?,?)",
            mid, user, purpose, "image/webp", w, h, len(data), data, thumb, self.svc.wall(),
        )  # fmt: skip
        return {"id": mid, "width": w, "height": h, "size": len(data), "original": len(raw)}

    def own(self, user: str, mid: str, purpose: str) -> str:
        if not self.db.row(
            "SELECT 1 FROM media WHERE id = ? AND owner_id = ? AND purpose = ?", mid, user, purpose
        ):
            raise not_found("picture")
        return mid

    def get(self, w: Viewer, mid: str, thumb: bool) -> tuple[bytes, str]:
        r = self.db.row(
            f"SELECT mime, owner_id, purpose, {'thumb' if thumb else 'data'} AS d FROM media "
            "WHERE id = ?",
            mid,
        )
        if r is None or not self._may(w, mid, r["owner_id"], r["purpose"]):
            raise not_found("picture")
        return bytes(r["d"]), r["mime"]

    def _may(self, w: Viewer, mid: str, owner: str, purpose: str) -> bool:
        if owner == w.user:
            return True
        if purpose == "group":
            gid = self.db.one("SELECT id FROM groups WHERE cover_media = ?", mid)
            return gid is not None and self._found(w.user, gid)
        if self.svc.access.blocked(owner, w.user):
            return False
        if purpose in ("avatar", "cover"):
            p = self.db.row(
                "SELECT restricted FROM profiles WHERE user_id = ? AND ? IN (avatar_media, "
                "cover_media)",
                owner, mid,
            )  # fmt: skip
            if p is None:
                return False
            return purpose == "avatar" or not p["restricted"] or self.svc.access.follows(
                w.user, owner)  # fmt: skip
        seen = self.db.row(
            "SELECT 1 FROM attachments a JOIN posts p ON p.id = a.post_id WHERE a.media_id = :m "
            f"AND {VISIBLE}",
            m=mid, **w.args,
        )  # fmt: skip
        return seen is not None or self.svc.mod.may_inspect_media(w.user, mid)

    def _found(self, user: str, group_id: str) -> bool:
        try:
            self.svc.access.group(user, group_id)
        except Exception:
            return False
        return True

    def clean(self) -> int:
        """Pictures nobody used within two days, and those of deleted posts."""
        return self.db.run(
            "DELETE FROM media WHERE created_at < ? AND id NOT IN (SELECT media_id FROM "
            "attachments WHERE media_id IS NOT NULL) AND id NOT IN (SELECT avatar_media FROM "
            "profiles WHERE avatar_media IS NOT NULL) AND id NOT IN (SELECT cover_media FROM "
            "profiles WHERE cover_media IS NOT NULL) AND id NOT IN (SELECT cover_media FROM "
            "groups WHERE cover_media IS NOT NULL)",
            self.svc.wall() - 2 * 86_400_000,
        ).rowcount
