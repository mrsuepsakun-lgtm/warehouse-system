"""Database tables (see the design doc, section "โครงสร้างฐานข้อมูล"). Phases 1 to 4."""
from datetime import date, datetime
from decimal import Decimal

from sqlalchemy import (true, JSON, BigInteger, Boolean, Column, Date, DateTime, ForeignKey, Integer, LargeBinary, Numeric,
                        String, Table, Text, UniqueConstraint, func)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from .db import Base

QTY = Numeric(14, 3)
MONEY = Numeric(14, 4)

role_permissions = Table(
    "role_permissions", Base.metadata,
    Column("role_id", ForeignKey("roles.id"), primary_key=True),
    Column("permission_id", ForeignKey("permissions.id"), primary_key=True),
)

user_warehouses = Table(
    "user_warehouses", Base.metadata,
    Column("user_id", ForeignKey("users.id"), primary_key=True),
    Column("warehouse_id", ForeignKey("warehouses.id"), primary_key=True),
)


class Stamp:
    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, server_default=func.now())


class Permission(Base):
    __tablename__ = "permissions"
    id: Mapped[int] = mapped_column(primary_key=True)
    code: Mapped[str] = mapped_column(String(50), unique=True)
    name: Mapped[str] = mapped_column(String(100))


class Role(Base):
    __tablename__ = "roles"
    id: Mapped[int] = mapped_column(primary_key=True)
    code: Mapped[str] = mapped_column(String(30), unique=True)
    name: Mapped[str] = mapped_column(String(100))
    permissions: Mapped[list[Permission]] = relationship(secondary=role_permissions, lazy="selectin")


class User(Stamp, Base):
    __tablename__ = "users"
    username: Mapped[str] = mapped_column(String(50), unique=True)
    password_hash: Mapped[str] = mapped_column(String(255))
    full_name: Mapped[str] = mapped_column(String(100))
    role_id: Mapped[int] = mapped_column(ForeignKey("roles.id"))
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)
    token_version: Mapped[int] = mapped_column(Integer, default=0)  # bump to revoke refresh tokens
    role: Mapped[Role] = relationship(lazy="selectin")
    warehouses: Mapped[list["Warehouse"]] = relationship(secondary=user_warehouses, lazy="selectin")

    @property
    def permission_codes(self) -> set[str]:
        return {p.code for p in self.role.permissions}


class Category(Stamp, Base):
    __tablename__ = "categories"
    name: Mapped[str] = mapped_column(String(100))
    parent_id: Mapped[int | None] = mapped_column(ForeignKey("categories.id"))


class Unit(Base):
    __tablename__ = "units"
    id: Mapped[int] = mapped_column(primary_key=True)
    code: Mapped[str] = mapped_column(String(20), unique=True)
    name: Mapped[str] = mapped_column(String(50))


class Product(Stamp, Base):
    __tablename__ = "products"
    sku: Mapped[str] = mapped_column(String(50), unique=True)
    name: Mapped[str] = mapped_column(String(200), index=True)
    category_id: Mapped[int | None] = mapped_column(ForeignKey("categories.id"))
    base_unit_id: Mapped[int] = mapped_column(ForeignKey("units.id"))
    cost_price: Mapped[Decimal] = mapped_column(MONEY, default=0)  # moving average cost
    sale_price: Mapped[Decimal] = mapped_column(MONEY, default=0)
    reorder_point: Mapped[Decimal] = mapped_column(QTY, default=0)
    reorder_qty: Mapped[Decimal] = mapped_column(QTY, default=0)
    track_lot: Mapped[bool] = mapped_column(Boolean, default=False)
    track_expiry: Mapped[bool] = mapped_column(Boolean, default=False)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)
    supplier_id: Mapped[int | None] = mapped_column(ForeignKey("suppliers.id"))  # usual supplier, for reorder POs
    image_ver: Mapped[int | None] = mapped_column(BigInteger)  # changes when the photo changes (cache key); None = no photo
    updated_at: Mapped[datetime] = mapped_column(DateTime, server_default=func.now(), onupdate=func.now())
    unit: Mapped[Unit] = relationship(lazy="selectin")
    category: Mapped[Category | None] = relationship(lazy="selectin")
    barcodes: Mapped[list["ProductBarcode"]] = relationship(back_populates="product", lazy="selectin",
                                                           cascade="all, delete-orphan")
    packs: Mapped[list["ProductPack"]] = relationship(lazy="selectin", cascade="all, delete-orphan",
                                                     order_by="ProductPack.factor")


class ProductPack(Base):
    """A bigger unit the product is bought or sold in, e.g. 1 case = 24 pieces. Stock is always kept in the base unit."""
    __tablename__ = "product_packs"
    id: Mapped[int] = mapped_column(primary_key=True)
    product_id: Mapped[int] = mapped_column(ForeignKey("products.id", ondelete="CASCADE"), index=True)
    unit_id: Mapped[int] = mapped_column(ForeignKey("units.id"))
    factor: Mapped[Decimal] = mapped_column(QTY)  # how many base units in one pack
    barcode: Mapped[str | None] = mapped_column(String(64), unique=True)
    unit: Mapped["Unit"] = relationship(lazy="selectin")


class ProductImage(Base):
    """The product photo, kept in the database so it survives redeploys on free hosts (no file disk needed).
    Stored already resized and re-encoded as JPEG, without the camera's EXIF data (location etc.)."""
    __tablename__ = "product_images"
    product_id: Mapped[int] = mapped_column(ForeignKey("products.id", ondelete="CASCADE"), primary_key=True)
    full: Mapped[bytes] = mapped_column(LargeBinary)   # up to 1024 px
    thumb: Mapped[bytes] = mapped_column(LargeBinary)  # 240 px, for lists
    updated_by: Mapped[int | None] = mapped_column(ForeignKey("users.id"))
    updated_at: Mapped[datetime] = mapped_column(DateTime, server_default=func.now(), onupdate=func.now())


class ProductBarcode(Base):
    __tablename__ = "product_barcodes"
    id: Mapped[int] = mapped_column(primary_key=True)
    product_id: Mapped[int] = mapped_column(ForeignKey("products.id"))
    barcode: Mapped[str] = mapped_column(String(64), unique=True, index=True)
    product: Mapped[Product] = relationship(back_populates="barcodes")


class Warehouse(Stamp, Base):
    __tablename__ = "warehouses"
    code: Mapped[str] = mapped_column(String(20), unique=True)
    name: Mapped[str] = mapped_column(String(100))
    address: Mapped[str | None] = mapped_column(Text)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, server_default=true())


class Location(Stamp, Base):
    __tablename__ = "locations"
    __table_args__ = (UniqueConstraint("warehouse_id", "code"),)
    warehouse_id: Mapped[int] = mapped_column(ForeignKey("warehouses.id"))
    code: Mapped[str] = mapped_column(String(30))  # e.g. A-01-02
    name: Mapped[str | None] = mapped_column(String(100))
    pick_sequence: Mapped[int] = mapped_column(Integer, default=0)
    kind: Mapped[str] = mapped_column(String(20), default="bin")  # bin, staging (packing area for picked orders)
    zone: Mapped[str | None] = mapped_column(String(30))
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, server_default=true())
    warehouse: Mapped[Warehouse] = relationship(lazy="selectin")


class Lot(Stamp, Base):
    __tablename__ = "lots"
    __table_args__ = (UniqueConstraint("product_id", "lot_no"),)
    product_id: Mapped[int] = mapped_column(ForeignKey("products.id"))
    lot_no: Mapped[str] = mapped_column(String(50))
    mfg_date: Mapped[date | None] = mapped_column(Date)
    exp_date: Mapped[date | None] = mapped_column(Date, index=True)


class StockBalance(Base):
    """Cached balance; only the Stock Engine writes here."""
    __tablename__ = "stock_balances"
    __table_args__ = (UniqueConstraint("product_id", "location_id", "lot_id"),)
    id: Mapped[int] = mapped_column(primary_key=True)
    product_id: Mapped[int] = mapped_column(ForeignKey("products.id"), index=True)
    location_id: Mapped[int] = mapped_column(ForeignKey("locations.id"))
    lot_id: Mapped[int | None] = mapped_column(ForeignKey("lots.id"))
    qty: Mapped[Decimal] = mapped_column(QTY, default=0)
    received_at: Mapped[datetime] = mapped_column(DateTime, server_default=func.now())  # first receipt, for FIFO
    product: Mapped[Product] = relationship(lazy="selectin")
    location: Mapped[Location] = relationship(lazy="selectin")
    lot: Mapped[Lot | None] = relationship(lazy="selectin")


class StockMovement(Base):
    """Append-only ledger. Never updated or deleted; mistakes are reversed with a new movement."""
    __tablename__ = "stock_movements"
    id: Mapped[int] = mapped_column(primary_key=True)
    product_id: Mapped[int] = mapped_column(ForeignKey("products.id"), index=True)
    location_id: Mapped[int] = mapped_column(ForeignKey("locations.id"))
    lot_id: Mapped[int | None] = mapped_column(ForeignKey("lots.id"))
    qty: Mapped[Decimal] = mapped_column(QTY)  # + in, - out
    unit_cost: Mapped[Decimal] = mapped_column(MONEY, default=0)
    move_type: Mapped[str] = mapped_column(String(20))
    doc_type: Mapped[str] = mapped_column(String(20))
    doc_id: Mapped[int] = mapped_column(Integer)
    balance_after: Mapped[Decimal] = mapped_column(QTY)  # product total after this move, for the stock card
    moved_at: Mapped[datetime] = mapped_column(DateTime, server_default=func.now(), index=True)
    created_by: Mapped[int | None] = mapped_column(ForeignKey("users.id"))
    location: Mapped[Location] = relationship(lazy="selectin")
    lot: Mapped[Lot | None] = relationship(lazy="selectin")


class GoodsReceipt(Stamp, Base):
    __tablename__ = "goods_receipts"
    doc_no: Mapped[str] = mapped_column(String(30), unique=True)
    warehouse_id: Mapped[int] = mapped_column(ForeignKey("warehouses.id"))
    supplier_name: Mapped[str | None] = mapped_column(String(200))
    po_id: Mapped[int | None] = mapped_column(ForeignKey("purchase_orders.id"))
    kind: Mapped[str] = mapped_column(String(20), default="PURCHASE", server_default="PURCHASE")  # PURCHASE, RETURN (customer return)
    note: Mapped[str | None] = mapped_column(Text)
    status: Mapped[str] = mapped_column(String(20), default="draft")  # draft, confirmed, cancelled
    created_by: Mapped[int | None] = mapped_column(ForeignKey("users.id"))
    confirmed_at: Mapped[datetime | None] = mapped_column(DateTime)
    lines: Mapped[list["GoodsReceiptLine"]] = relationship(lazy="selectin", cascade="all, delete-orphan")


class GoodsReceiptLine(Base):
    __tablename__ = "goods_receipt_lines"
    id: Mapped[int] = mapped_column(primary_key=True)
    receipt_id: Mapped[int] = mapped_column(ForeignKey("goods_receipts.id"))
    product_id: Mapped[int] = mapped_column(ForeignKey("products.id"))
    location_id: Mapped[int] = mapped_column(ForeignKey("locations.id"))
    qty: Mapped[Decimal] = mapped_column(QTY)
    unit_cost: Mapped[Decimal] = mapped_column(MONEY, default=0)
    lot_no: Mapped[str | None] = mapped_column(String(50))
    mfg_date: Mapped[date | None] = mapped_column(Date)
    exp_date: Mapped[date | None] = mapped_column(Date)
    po_line_id: Mapped[int | None] = mapped_column(ForeignKey("po_lines.id"))
    product: Mapped[Product] = relationship(lazy="selectin")


class Issue(Stamp, Base):
    __tablename__ = "issues"
    doc_no: Mapped[str] = mapped_column(String(30), unique=True)
    type: Mapped[str] = mapped_column(String(20), default="SALE")  # SALE, ISSUE, RETURN (to supplier), WRITEOFF
    reason: Mapped[str | None] = mapped_column(String(30))  # write-off: EXPIRED, DAMAGED, LOST, OTHER
    warehouse_id: Mapped[int] = mapped_column(ForeignKey("warehouses.id"))
    customer_name: Mapped[str | None] = mapped_column(String(200))
    note: Mapped[str | None] = mapped_column(Text)
    status: Mapped[str] = mapped_column(String(20), default="draft")
    created_by: Mapped[int | None] = mapped_column(ForeignKey("users.id"))
    confirmed_at: Mapped[datetime | None] = mapped_column(DateTime)
    lines: Mapped[list["IssueLine"]] = relationship(lazy="selectin", cascade="all, delete-orphan")


class IssueLine(Base):
    __tablename__ = "issue_lines"
    id: Mapped[int] = mapped_column(primary_key=True)
    issue_id: Mapped[int] = mapped_column(ForeignKey("issues.id"))
    product_id: Mapped[int] = mapped_column(ForeignKey("products.id"))
    qty: Mapped[Decimal] = mapped_column(QTY)
    unit_price: Mapped[Decimal] = mapped_column(MONEY, default=0)
    lot_id: Mapped[int | None] = mapped_column(ForeignKey("lots.id"))           # only when a person chose the lot
    location_id: Mapped[int | None] = mapped_column(ForeignKey("locations.id"))  # (write-off of one expired lot)
    product: Mapped[Product] = relationship(lazy="selectin")


class Alert(Stamp, Base):
    __tablename__ = "alerts"
    type: Mapped[str] = mapped_column(String(20))  # low_stock, near_expiry
    product_id: Mapped[int] = mapped_column(ForeignKey("products.id"))
    lot_id: Mapped[int | None] = mapped_column(ForeignKey("lots.id"))
    message: Mapped[str] = mapped_column(String(300))
    is_read: Mapped[bool] = mapped_column(Boolean, default=False)


class AuditLog(Base):
    __tablename__ = "audit_logs"
    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int | None] = mapped_column(ForeignKey("users.id"))
    action: Mapped[str] = mapped_column(String(50))
    entity: Mapped[str] = mapped_column(String(50))
    entity_id: Mapped[int | None] = mapped_column(Integer)
    before_json: Mapped[dict | None] = mapped_column(JSON)
    after_json: Mapped[dict | None] = mapped_column(JSON)
    ip: Mapped[str | None] = mapped_column(String(64))
    at: Mapped[datetime] = mapped_column(DateTime, server_default=func.now(), index=True)


class DocSequence(Base):
    __tablename__ = "doc_sequences"
    __table_args__ = (UniqueConstraint("prefix", "year"),)
    id: Mapped[int] = mapped_column(primary_key=True)
    prefix: Mapped[str] = mapped_column(String(10))
    year: Mapped[int] = mapped_column(Integer)
    last_no: Mapped[int] = mapped_column(Integer, default=0)


# ---------- phase 2: transfers and stock counts ----------
class Transfer(Stamp, Base):
    __tablename__ = "transfers"
    doc_no: Mapped[str] = mapped_column(String(30), unique=True)
    from_warehouse_id: Mapped[int] = mapped_column(ForeignKey("warehouses.id"))
    to_warehouse_id: Mapped[int] = mapped_column(ForeignKey("warehouses.id"))
    note: Mapped[str | None] = mapped_column(Text)
    status: Mapped[str] = mapped_column(String(20), default="draft")  # draft, confirmed, cancelled
    created_by: Mapped[int | None] = mapped_column(ForeignKey("users.id"))
    confirmed_at: Mapped[datetime | None] = mapped_column(DateTime)
    lines: Mapped[list["TransferLine"]] = relationship(lazy="selectin", cascade="all, delete-orphan")


class TransferLine(Base):
    __tablename__ = "transfer_lines"
    id: Mapped[int] = mapped_column(primary_key=True)
    transfer_id: Mapped[int] = mapped_column(ForeignKey("transfers.id"))
    product_id: Mapped[int] = mapped_column(ForeignKey("products.id"))
    qty: Mapped[Decimal] = mapped_column(QTY)
    from_location_id: Mapped[int | None] = mapped_column(ForeignKey("locations.id"))  # empty = pick by FEFO
    to_location_id: Mapped[int] = mapped_column(ForeignKey("locations.id"))
    product: Mapped[Product] = relationship(lazy="selectin")


class StockCount(Stamp, Base):
    __tablename__ = "stock_counts"
    doc_no: Mapped[str] = mapped_column(String(30), unique=True)
    warehouse_id: Mapped[int] = mapped_column(ForeignKey("warehouses.id"))
    zone: Mapped[str | None] = mapped_column(String(30))  # count one zone (A, B...) or the whole warehouse
    note: Mapped[str | None] = mapped_column(Text)
    status: Mapped[str] = mapped_column(String(20), default="open")  # open, posted, cancelled
    created_by: Mapped[int | None] = mapped_column(ForeignKey("users.id"))
    posted_at: Mapped[datetime | None] = mapped_column(DateTime)
    lines: Mapped[list["StockCountLine"]] = relationship(lazy="selectin", cascade="all, delete-orphan",
                                                        order_by="StockCountLine.id")


class StockCountLine(Base):
    __tablename__ = "stock_count_lines"
    id: Mapped[int] = mapped_column(primary_key=True)
    count_id: Mapped[int] = mapped_column(ForeignKey("stock_counts.id"))
    product_id: Mapped[int] = mapped_column(ForeignKey("products.id"))
    location_id: Mapped[int] = mapped_column(ForeignKey("locations.id"))
    lot_id: Mapped[int | None] = mapped_column(ForeignKey("lots.id"))
    expected_qty: Mapped[Decimal] = mapped_column(QTY, default=0)  # system qty when the count was opened
    counted_qty: Mapped[Decimal | None] = mapped_column(QTY)
    counted_by: Mapped[int | None] = mapped_column(ForeignKey("users.id"))
    counted_at: Mapped[datetime | None] = mapped_column(DateTime)
    product: Mapped[Product] = relationship(lazy="selectin")
    location: Mapped[Location] = relationship(lazy="selectin")
    lot: Mapped[Lot | None] = relationship(lazy="selectin")


# ---------- phase 3: purchasing, sales orders, picking ----------
class Supplier(Stamp, Base):
    __tablename__ = "suppliers"
    code: Mapped[str] = mapped_column(String(30), unique=True)
    name: Mapped[str] = mapped_column(String(200))
    phone: Mapped[str | None] = mapped_column(String(50))
    email: Mapped[str | None] = mapped_column(String(120))
    tax_id: Mapped[str | None] = mapped_column(String(20))
    lead_days: Mapped[int] = mapped_column(Integer, default=7)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)


class PurchaseOrder(Stamp, Base):
    __tablename__ = "purchase_orders"
    doc_no: Mapped[str] = mapped_column(String(30), unique=True)
    supplier_id: Mapped[int] = mapped_column(ForeignKey("suppliers.id"))
    warehouse_id: Mapped[int] = mapped_column(ForeignKey("warehouses.id"))
    expected_date: Mapped[date | None] = mapped_column(Date)
    note: Mapped[str | None] = mapped_column(Text)
    status: Mapped[str] = mapped_column(String(20), default="draft")  # draft, approved, partial, received, closed, cancelled
    created_by: Mapped[int | None] = mapped_column(ForeignKey("users.id"))
    approved_by: Mapped[int | None] = mapped_column(ForeignKey("users.id"))
    received_at: Mapped[datetime | None] = mapped_column(DateTime)
    supplier: Mapped[Supplier] = relationship(lazy="selectin")
    lines: Mapped[list["POLine"]] = relationship(lazy="selectin", cascade="all, delete-orphan", order_by="POLine.id")


class POLine(Base):
    __tablename__ = "po_lines"
    id: Mapped[int] = mapped_column(primary_key=True)
    po_id: Mapped[int] = mapped_column(ForeignKey("purchase_orders.id"))
    product_id: Mapped[int] = mapped_column(ForeignKey("products.id"))
    qty: Mapped[Decimal] = mapped_column(QTY)
    unit_cost: Mapped[Decimal] = mapped_column(MONEY, default=0)
    received_qty: Mapped[Decimal] = mapped_column(QTY, default=0)
    product: Mapped[Product] = relationship(lazy="selectin")


class Customer(Stamp, Base):
    __tablename__ = "customers"
    code: Mapped[str] = mapped_column(String(30), unique=True)
    name: Mapped[str] = mapped_column(String(200))
    phone: Mapped[str | None] = mapped_column(String(50))
    address: Mapped[str | None] = mapped_column(Text)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)


class PickWave(Stamp, Base):
    __tablename__ = "pick_waves"
    doc_no: Mapped[str] = mapped_column(String(30), unique=True)
    warehouse_id: Mapped[int] = mapped_column(ForeignKey("warehouses.id"))
    status: Mapped[str] = mapped_column(String(20), default="open")  # open, done, cancelled
    created_by: Mapped[int | None] = mapped_column(ForeignKey("users.id"))
    done_at: Mapped[datetime | None] = mapped_column(DateTime)
    tasks: Mapped[list["PickTask"]] = relationship(lazy="selectin", cascade="all, delete-orphan", order_by="PickTask.seq")


class PickTask(Base):
    """One stop on the picking route: take qty of a product (lot) from a bin to the packing area."""
    __tablename__ = "pick_tasks"
    id: Mapped[int] = mapped_column(primary_key=True)
    wave_id: Mapped[int] = mapped_column(ForeignKey("pick_waves.id"))
    seq: Mapped[int] = mapped_column(Integer, default=0)
    product_id: Mapped[int] = mapped_column(ForeignKey("products.id"))
    location_id: Mapped[int] = mapped_column(ForeignKey("locations.id"))
    lot_id: Mapped[int | None] = mapped_column(ForeignKey("lots.id"))
    qty: Mapped[Decimal] = mapped_column(QTY)
    picked: Mapped[bool] = mapped_column(Boolean, default=False)
    product: Mapped[Product] = relationship(lazy="selectin")
    location: Mapped[Location] = relationship(lazy="selectin")
    lot: Mapped[Lot | None] = relationship(lazy="selectin")


class SalesOrder(Stamp, Base):
    __tablename__ = "sales_orders"
    doc_no: Mapped[str] = mapped_column(String(30), unique=True)
    customer_id: Mapped[int] = mapped_column(ForeignKey("customers.id"))
    warehouse_id: Mapped[int] = mapped_column(ForeignKey("warehouses.id"))
    due_date: Mapped[date | None] = mapped_column(Date)
    note: Mapped[str | None] = mapped_column(Text)
    # draft, confirmed, picking, picked, packed, shipped, cancelled
    status: Mapped[str] = mapped_column(String(20), default="draft")
    wave_id: Mapped[int | None] = mapped_column(ForeignKey("pick_waves.id"))
    boxes: Mapped[int | None] = mapped_column(Integer)
    carrier: Mapped[str | None] = mapped_column(String(60))
    tracking_no: Mapped[str | None] = mapped_column(String(60))
    created_by: Mapped[int | None] = mapped_column(ForeignKey("users.id"))
    shipped_at: Mapped[datetime | None] = mapped_column(DateTime)
    customer: Mapped[Customer] = relationship(lazy="selectin")
    lines: Mapped[list["SOLine"]] = relationship(lazy="selectin", cascade="all, delete-orphan", order_by="SOLine.id")


class SOLine(Base):
    __tablename__ = "so_lines"
    id: Mapped[int] = mapped_column(primary_key=True)
    order_id: Mapped[int] = mapped_column(ForeignKey("sales_orders.id"))
    product_id: Mapped[int] = mapped_column(ForeignKey("products.id"))
    qty: Mapped[Decimal] = mapped_column(QTY)
    unit_price: Mapped[Decimal] = mapped_column(MONEY, default=0)
    product: Mapped[Product] = relationship(lazy="selectin")


# ---------- phase 4: settings and safe retries ----------
class AccountRequest(Stamp, Base):
    """Someone asked for an account from the sign-in page. An admin approves it (choosing the role and
    warehouses) or rejects it. The user row is only created on approval."""
    __tablename__ = "account_requests"
    username: Mapped[str] = mapped_column(String(50), index=True)
    full_name: Mapped[str] = mapped_column(String(100))
    password_hash: Mapped[str] = mapped_column(String(255))
    note: Mapped[str | None] = mapped_column(String(300))
    status: Mapped[str] = mapped_column(String(20), default="pending")   # pending, approved, rejected
    decided_by: Mapped[int | None] = mapped_column(ForeignKey("users.id"))
    decided_at: Mapped[datetime | None] = mapped_column(DateTime)


class Setting(Base):
    __tablename__ = "settings"
    key: Mapped[str] = mapped_column(String(60), primary_key=True)
    value: Mapped[str | None] = mapped_column(Text)


class IdempotencyKey(Base):
    """Remembers requests that were already done, so a retried or offline-queued request is not done twice.
    The key is a hash of (user, the client's key), so two users never share keys; the kind is kept so a key
    reused for a different request is refused instead of returning the wrong document."""
    __tablename__ = "idempotency_keys"
    key: Mapped[str] = mapped_column(String(64), primary_key=True)
    kind: Mapped[str] = mapped_column(String(60))
    ref_id: Mapped[int] = mapped_column(Integer)
    at: Mapped[datetime] = mapped_column(DateTime, server_default=func.now())
