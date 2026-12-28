"""Product photos: upload (camera or gallery), read as thumbnail or full size, delete."""
import io
import time

from fastapi import APIRouter, Depends, File, HTTPException, Query, UploadFile
from fastapi.responses import Response
from sqlalchemy.orm import Session

from .. import security
from ..db import get_db
from ..models import Product, ProductImage, User
from ..services import audit

router = APIRouter()
MAX_UPLOAD = 8 * 1024 * 1024      # phones make big photos; they are shrunk below
FULL_PX, THUMB_PX = 1024, 240


def err(status: int, code: str, message: str):
    raise HTTPException(status, {"code": code, "message": message, "details": {}})


def shrink(data: bytes) -> tuple[bytes, bytes]:
    """Check the file really is a picture, turn it upright, drop EXIF, and make full and thumbnail JPEGs."""
    from PIL import Image, ImageOps, UnidentifiedImageError
    Image.MAX_IMAGE_PIXELS = 40_000_000   # refuse "decompression bomb" files
    try:
        img = Image.open(io.BytesIO(data))
        if img.format not in ("JPEG", "PNG", "WEBP", "GIF", "BMP", "MPO"):
            err(415, "BAD_IMAGE", "รองรับรูป JPG, PNG, WEBP เท่านั้น")
        img.load()
        img = ImageOps.exif_transpose(img)
    except (UnidentifiedImageError, OSError, Image.DecompressionBombError, ValueError):
        err(415, "BAD_IMAGE", "ไฟล์นี้ไม่ใช่รูปภาพ หรือรูปเสียหาย")
    if img.mode in ("RGBA", "LA", "P"):
        bg = Image.new("RGB", img.size, (255, 255, 255))
        rgba = img.convert("RGBA")
        bg.paste(rgba, mask=rgba.split()[-1])
        img = bg
    else:
        img = img.convert("RGB")

    def jpeg(px: int, quality: int) -> bytes:
        copy = img.copy()
        copy.thumbnail((px, px), Image.LANCZOS)
        out = io.BytesIO()
        copy.save(out, "JPEG", quality=quality, optimize=True, progressive=True)
        return out.getvalue()
    return jpeg(FULL_PX, 82), jpeg(THUMB_PX, 78)


@router.post("/products/{pid}/image")
async def upload_image(pid: int, file: UploadFile = File(...), db: Session = Depends(get_db),
                       user: User = Depends(security.need("product.edit"))):
    p = db.get(Product, pid) or err(404, "NOT_FOUND", "ไม่พบสินค้า")
    data = await file.read(MAX_UPLOAD + 1)
    if not data:
        err(422, "BAD_IMAGE", "ไม่ได้เลือกรูป")
    if len(data) > MAX_UPLOAD:
        err(413, "TOO_BIG", "รูปใหญ่เกิน 8 MB")
    full, thumb = shrink(data)
    row = db.get(ProductImage, pid) or ProductImage(product_id=pid)
    row.full, row.thumb, row.updated_by = full, thumb, user.id
    db.add(row)
    p.image_ver = int(time.time() * 1000)
    audit(db, user.id, "image", "product", pid, after={"bytes": len(full)})
    db.commit()
    return {"product_id": pid, "image_ver": p.image_ver, "bytes": len(full)}


@router.get("/products/{pid}/image")
def get_image(pid: int, size: str = Query("thumb", pattern="^(thumb|full)$"), v: int | None = None,
              db: Session = Depends(get_db), _: User = Depends(security.need("stock.view"))):
    row = db.get(ProductImage, pid) or err(404, "NOT_FOUND", "สินค้านี้ยังไม่มีรูป")
    # the URL carries the photo version, so the browser may keep it for a long time
    return Response(row.full if size == "full" else row.thumb, media_type="image/jpeg",
                    headers={"Cache-Control": "private, max-age=31536000, immutable" if v else "private, no-cache",
                             "X-Content-Type-Options": "nosniff"})


@router.delete("/products/{pid}/image")
def delete_image(pid: int, db: Session = Depends(get_db), user: User = Depends(security.need("product.edit"))):
    p = db.get(Product, pid) or err(404, "NOT_FOUND", "ไม่พบสินค้า")
    row = db.get(ProductImage, pid)
    if row:
        db.delete(row)
    p.image_ver = None
    audit(db, user.id, "image_delete", "product", pid)
    db.commit()
    return {"product_id": pid, "image_ver": None}
