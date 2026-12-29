from typing import Annotated
from datetime import date, datetime
from decimal import Decimal

from pydantic import BaseModel, ConfigDict, Field


class ORM(BaseModel):
    model_config = ConfigDict(from_attributes=True)


class LoginIn(BaseModel):
    username: str
    password: str


class RefreshIn(BaseModel):
    refresh_token: str


class UnitOut(ORM):
    id: int
    code: str
    name: str


class CategoryOut(ORM):
    id: int
    name: str
    parent_id: int | None = None


class CategoryIn(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    parent_id: int | None = None


class BarcodeOut(ORM):
    barcode: str


class PackIn(BaseModel):
    unit_id: int
    factor: Decimal = Field(gt=1, le=Decimal('1000000'), decimal_places=3)
    barcode: str | None = Field(default=None, max_length=64)


class PackOut(ORM):
    id: int
    unit_id: int
    unit: UnitOut
    factor: Decimal
    barcode: str | None = None


class ProductIn(BaseModel):
    sku: str = Field(min_length=1, max_length=50)
    name: str = Field(min_length=1, max_length=200)
    category_id: int | None = None
    base_unit_id: int
    sale_price: Decimal = Decimal(0)
    reorder_point: Decimal = Decimal(0)
    reorder_qty: Decimal = Decimal(0)
    track_lot: bool = False
    track_expiry: bool = False
    supplier_id: int | None = None
    barcodes: list[Annotated[str, Field(min_length=1, max_length=64)]] = []
    packs: list[PackIn] = Field(default=[], max_length=10)


class ProductUpdate(BaseModel):
    sku: str | None = Field(default=None, min_length=1, max_length=50)
    name: str | None = None
    category_id: int | None = None
    sale_price: Decimal | None = None
    reorder_point: Decimal | None = None
    reorder_qty: Decimal | None = None
    track_lot: bool | None = None
    track_expiry: bool | None = None
    is_active: bool | None = None
    supplier_id: int | None = None
    barcodes: list[Annotated[str, Field(min_length=1, max_length=64)]] | None = None
    packs: list[PackIn] | None = Field(default=None, max_length=10)


class ProductOut(ORM):
    id: int
    sku: str
    name: str
    category: CategoryOut | None = None
    unit: UnitOut
    cost_price: Decimal | None = None  # hidden unless cost.view
    sale_price: Decimal
    reorder_point: Decimal
    reorder_qty: Decimal
    track_lot: bool
    track_expiry: bool
    is_active: bool
    supplier_id: int | None = None
    barcodes: list[BarcodeOut] = []
    packs: list[PackOut] = []
    scanned_pack: PackOut | None = None  # set by /products/by-barcode when the code was a pack's barcode
    on_hand: Decimal = Decimal(0)
    image_ver: int | None = None  # None = no photo; otherwise GET /products/{id}/image?v=image_ver


class WarehouseIn(BaseModel):
    code: str = Field(min_length=1, max_length=20, pattern=r"^[A-Za-z0-9_-]+$")
    name: str = Field(min_length=1, max_length=100)
    address: str | None = Field(default=None, max_length=500)


class WarehouseUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=100)
    address: str | None = Field(default=None, max_length=500)
    is_active: bool | None = None


class WarehouseOut(ORM):
    id: int
    code: str
    name: str
    address: str | None = None
    is_active: bool = True


class LocationIn(BaseModel):
    code: str = Field(min_length=1, max_length=30, pattern=r"^[A-Za-z0-9_.-]+$")
    name: str | None = Field(default=None, max_length=100)
    pick_sequence: int = Field(default=0, ge=0, le=1000000)
    zone: str | None = Field(default=None, max_length=30)
    kind: str = Field(default="bin", pattern="^(bin|staging)$")


class LocationUpdate(BaseModel):
    name: str | None = Field(default=None, max_length=100)
    pick_sequence: int | None = Field(default=None, ge=0, le=1000000)
    zone: str | None = Field(default=None, max_length=30)
    is_active: bool | None = None


class CategoryUpdate(BaseModel):
    name: str = Field(min_length=1, max_length=100)


class LocationOut(ORM):
    id: int
    warehouse_id: int
    code: str
    name: str | None = None
    pick_sequence: int
    zone: str | None = None
    kind: str = "bin"
    is_active: bool = True


class ReceiptLineIn(BaseModel):
    product_id: int
    location_id: int
    qty: Decimal = Field(gt=0, le=Decimal('99999999999'), decimal_places=3)
    unit_cost: Decimal | None = Field(ge=0, le=Decimal('9999999999'), default=None)  # empty = current average cost
    lot_no: str | None = Field(default=None, max_length=50)
    mfg_date: date | None = None
    exp_date: date | None = None


class ReceiptIn(BaseModel):
    warehouse_id: int
    kind: str = Field(default="PURCHASE", pattern="^(PURCHASE|RETURN)$")  # RETURN = goods a customer brought back
    supplier_name: str | None = Field(default=None, max_length=200)
    note: str | None = None
    lines: list[ReceiptLineIn] = Field(min_length=1)


class ReceiptLineOut(ORM):
    id: int
    product_id: int
    location_id: int
    qty: Decimal
    unit_cost: Decimal | None = None  # hidden without cost.view
    lot_no: str | None
    exp_date: date | None
    product: "ProductBrief"


class ProductBrief(ORM):
    id: int
    sku: str
    name: str


class ReceiptOut(ORM):
    id: int
    doc_no: str
    warehouse_id: int
    kind: str = "PURCHASE"
    supplier_name: str | None
    note: str | None
    status: str
    created_at: datetime
    confirmed_at: datetime | None
    lines: list[ReceiptLineOut]


class IssueLineIn(BaseModel):
    product_id: int
    qty: Decimal = Field(gt=0, le=Decimal('99999999999'), decimal_places=3)
    unit_price: Decimal = Field(ge=0, default=Decimal(0))
    lot_id: int | None = None       # only for write-offs and returns: take this lot ...
    location_id: int | None = None  # ... from this location instead of the oldest-first choice


class IssueIn(BaseModel):
    type: str = Field(default="SALE", pattern="^(SALE|ISSUE|RETURN|WRITEOFF)$")  # RETURN = back to the supplier
    reason: str | None = Field(default=None, pattern="^(EXPIRED|DAMAGED|LOST|OTHER)$")
    warehouse_id: int
    customer_name: str | None = Field(default=None, max_length=200)
    note: str | None = None
    lines: list[IssueLineIn] = Field(min_length=1)


class IssueLineOut(ORM):
    id: int
    product_id: int
    qty: Decimal
    unit_price: Decimal
    lot_id: int | None = None
    location_id: int | None = None
    product: ProductBrief


class IssueOut(ORM):
    id: int
    doc_no: str
    type: str
    reason: str | None = None
    warehouse_id: int
    customer_name: str | None
    note: str | None
    status: str
    created_at: datetime
    confirmed_at: datetime | None
    lines: list[IssueLineOut]


class PickOut(BaseModel):
    location_code: str
    lot_no: str | None
    exp_date: date | None
    qty: Decimal


class PreviewLineOut(BaseModel):
    product_id: int
    picks: list[PickOut]


class BalanceOut(BaseModel):
    product_id: int
    sku: str
    name: str
    warehouse_id: int | None = None
    warehouse_code: str
    location_id: int | None = None
    location_code: str
    location_kind: str = "bin"
    lot_id: int | None = None
    lot_no: str | None
    exp_date: date | None
    qty: Decimal


class MovementOut(ORM):
    id: int
    moved_at: datetime
    move_type: str
    doc_type: str
    doc_id: int
    qty: Decimal
    balance_after: Decimal
    location_code: str
    lot_no: str | None


class AlertOut(ORM):
    id: int
    type: str
    product_id: int
    message: str
    is_read: bool
    created_at: datetime


ReceiptLineOut.model_rebuild()


# ---------- phase 2 ----------
class TransferLineIn(BaseModel):
    product_id: int
    qty: Decimal = Field(gt=0, le=Decimal('99999999999'), decimal_places=3)
    from_location_id: int | None = None
    to_location_id: int


class TransferIn(BaseModel):
    from_warehouse_id: int
    to_warehouse_id: int
    note: str | None = None
    lines: list[TransferLineIn] = Field(min_length=1)


class CountIn(BaseModel):
    warehouse_id: int
    zone: str | None = None
    note: str | None = None


class CountEntry(BaseModel):
    line_id: int | None = None  # existing line, or a new one found on the shelf:
    product_id: int | None = None
    location_id: int | None = None
    lot_no: str | None = None
    exp_date: date | None = None
    counted_qty: Decimal = Field(ge=0, le=Decimal('99999999999'), decimal_places=3)


class CountEntries(BaseModel):
    entries: list[CountEntry] = Field(min_length=1)


# ---------- phase 3 ----------
class SupplierIn(BaseModel):
    code: str = Field(min_length=1, max_length=30)
    name: str = Field(min_length=1, max_length=200)
    phone: str | None = None
    email: str | None = None
    tax_id: str | None = None
    lead_days: int = Field(default=7, ge=0, le=365)
    is_active: bool = True


class CustomerIn(BaseModel):
    code: str = Field(min_length=1, max_length=30)
    name: str = Field(min_length=1, max_length=200)
    phone: str | None = None
    address: str | None = None
    is_active: bool = True


class POLineIn(BaseModel):
    product_id: int
    qty: Decimal = Field(gt=0, le=Decimal('99999999999'), decimal_places=3)
    unit_cost: Decimal = Field(ge=0, default=Decimal(0))


class POIn(BaseModel):
    supplier_id: int
    warehouse_id: int
    expected_date: date | None = None
    note: str | None = None
    lines: list[POLineIn] = Field(min_length=1)


class POReceiveLine(BaseModel):
    po_line_id: int
    qty: Decimal = Field(gt=0, le=Decimal('99999999999'), decimal_places=3)
    location_id: int
    lot_no: str | None = None
    exp_date: date | None = None


class POReceiveIn(BaseModel):
    note: str | None = None
    lines: list[POReceiveLine] = Field(min_length=1)


class SOLineIn(BaseModel):
    product_id: int
    qty: Decimal = Field(gt=0, le=Decimal('99999999999'), decimal_places=3)
    unit_price: Decimal = Field(ge=0, default=Decimal(0))


class SOIn(BaseModel):
    customer_id: int
    warehouse_id: int
    due_date: date | None = None
    note: str | None = None
    lines: list[SOLineIn] = Field(min_length=1)


class WaveIn(BaseModel):
    order_ids: list[int] = Field(min_length=1)


class PackIn(BaseModel):
    boxes: int = Field(ge=1, le=999)


class ShipIn(BaseModel):
    carrier: str | None = None
    tracking_no: str | None = None


# ---------- phase 4 ----------
class UserIn(BaseModel):
    username: str = Field(min_length=3, max_length=50, pattern=r"^[a-zA-Z0-9_.-]+$")
    full_name: str = Field(min_length=1, max_length=100)
    role_id: int
    password: str = Field(min_length=8, max_length=128)
    warehouse_ids: list[int] = []


class UserUpdate(BaseModel):
    full_name: str | None = None
    role_id: int | None = None
    is_active: bool | None = None
    warehouse_ids: list[int] | None = None
    password: str | None = Field(default=None, min_length=8, max_length=128)


class RoleIn(BaseModel):
    code: str = Field(min_length=2, max_length=30, pattern=r"^[a-z0-9_]+$")
    name: str = Field(min_length=1, max_length=100)
    permissions: list[str] = []


class RoleUpdate(BaseModel):
    name: str | None = None
    permissions: list[str] | None = None


class LineSettingsIn(BaseModel):
    line_token: str | None = None
    line_to: str | None = None


class RegisterIn(BaseModel):
    username: str = Field(min_length=3, max_length=50, pattern=r"^[a-zA-Z0-9_.-]+$")
    full_name: str = Field(min_length=1, max_length=100)
    password: str = Field(min_length=8, max_length=128)
    note: str | None = Field(default=None, max_length=300)


class ApproveIn(BaseModel):
    role_id: int
    warehouse_ids: list[int] = []


class PasswordChangeIn(BaseModel):
    old_password: str
    new_password: str = Field(min_length=8, max_length=128)
