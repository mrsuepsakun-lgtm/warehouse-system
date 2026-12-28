"""Product photos: upload from camera or gallery, read thumbnail/full, replace, delete, permissions, bad files."""
import io

from PIL import Image

from conftest import login

API = "/api/v1"


def picture(fmt="JPEG", size=(1600, 1200), color=(200, 30, 40), exif=False):
    img = Image.new("RGB" if fmt != "PNG" else "RGBA", size, color)
    out = io.BytesIO()
    kw = {}
    if exif:
        ex = Image.Exif()
        ex[0x0112] = 6          # orientation: rotate 90 degrees
        ex[0x010F] = "PhoneMaker"
        kw["exif"] = ex.tobytes()
    img.save(out, fmt, **kw)
    return out.getvalue()


def first_product(client, h):
    return client.get(f"{API}/products", headers=h).json()[0]


def up(client, h, pid, data, name="p.jpg", mime="image/jpeg"):
    return client.post(f"{API}/products/{pid}/image", headers=h, files={"file": (name, data, mime)})


def test_upload_shows_in_product_and_is_shrunk(client):
    h = login(client, "admin")
    p = first_product(client, h)
    assert p["image_ver"] is None
    r = up(client, h, p["id"], picture())
    assert r.status_code == 200, r.text
    ver = r.json()["image_ver"]
    got = client.get(f"{API}/products/{p['id']}", headers=h).json()
    assert got["image_ver"] == ver
    for size, most in (("thumb", 240), ("full", 1024)):
        img = client.get(f"{API}/products/{p['id']}/image?size={size}&v={ver}", headers=h)
        assert img.status_code == 200 and img.headers["content-type"] == "image/jpeg"
        assert "immutable" in img.headers["cache-control"]
        w, hgt = Image.open(io.BytesIO(img.content)).size
        assert max(w, hgt) == most


def test_exif_removed_and_photo_turned_upright(client):
    h = login(client, "admin")
    p = first_product(client, h)
    assert up(client, h, p["id"], picture(size=(800, 400), exif=True)).status_code == 200
    img = Image.open(io.BytesIO(client.get(f"{API}/products/{p['id']}/image?size=full", headers=h).content))
    assert img.size == (400, 800)            # rotated by the orientation tag
    assert not img.getexif()                 # no camera data kept


def test_png_with_transparency_and_webp(client):
    h = login(client, "admin")
    pid = first_product(client, h)["id"]
    assert up(client, h, pid, picture("PNG", (300, 300)), "a.png", "image/png").status_code == 200
    assert up(client, h, pid, picture("WEBP", (300, 300)), "a.webp", "image/webp").status_code == 200


def test_replace_changes_version_and_delete_removes(client):
    h = login(client, "admin")
    pid = first_product(client, h)["id"]
    v1 = up(client, h, pid, picture()).json()["image_ver"]
    v2 = up(client, h, pid, picture(color=(0, 0, 255))).json()["image_ver"]
    assert v2 != v1
    assert client.delete(f"{API}/products/{pid}/image", headers=h).json()["image_ver"] is None
    assert client.get(f"{API}/products/{pid}/image", headers=h).status_code == 404
    assert client.get(f"{API}/products/{pid}", headers=h).json()["image_ver"] is None


def test_not_an_image_and_empty_refused(client):
    h = login(client, "admin")
    pid = first_product(client, h)["id"]
    assert up(client, h, pid, b"<script>alert(1)</script>", "x.jpg").status_code == 415
    assert up(client, h, pid, b"%PDF-1.4 fake", "x.pdf", "application/pdf").status_code == 415
    assert up(client, h, pid, b"", "x.jpg").status_code == 422
    assert client.get(f"{API}/products/{pid}", headers=h).json()["image_ver"] is None


def test_too_big_refused(client):
    h = login(client, "admin")
    pid = first_product(client, h)["id"]
    assert up(client, h, pid, b"\xff\xd8" + b"0" * (8 * 1024 * 1024 + 10)).status_code == 413


def test_permissions(client):
    admin = login(client, "admin")
    pid = first_product(client, admin)["id"]
    assert up(client, admin, pid, picture()).status_code == 200
    staff = login(client, "staff")       # staff has no product.edit
    assert up(client, staff, pid, picture()).status_code == 403
    assert client.delete(f"{API}/products/{pid}/image", headers=staff).status_code == 403
    assert client.get(f"{API}/products/{pid}/image", headers=staff).status_code == 200   # but can see it
    assert client.get(f"{API}/products/{pid}/image").status_code == 401
    assert client.post(f"{API}/products/999999/image", headers=admin,
                       files={"file": ("p.jpg", picture(), "image/jpeg")}).status_code == 404
