import type { AppUser, StockTransfer, Store } from "../types";

type TransferRoute = Pick<StockTransfer, "source_store_id" | "destination_store_id" | "type" | "purchase_id">;
type ApprovalTransfer = TransferRoute & Pick<StockTransfer, "status" | "requested_by">;
type Operator = Pick<AppUser, "uid" | "roleId" | "storeIds" | "permissions" | "isActive">;

export function isWorkshopTransfer(transfer: TransferRoute, stores: Store[]): boolean {
  return transfer.purchase_id === undefined
    && ["MANUFACTURER_TO_STORE", "STORE_TO_STORE"].includes(transfer.type)
    && transfer.source_store_id !== transfer.destination_store_id
    && [transfer.source_store_id, transfer.destination_store_id].every(id =>
      stores.some(store => store.id === id && store.store_type === "MANUFACTURER" && store.is_active));
}

export function canApproveTransfer(user: Operator, transfer: ApprovalTransfer, stores: Store[]): boolean {
  if (!user.isActive || transfer.status !== "DRAFT") return false;
  const admin = ["ADMIN", "SUPER_ADMIN"].includes(user.roleId);
  const canShipFromSource = user.storeIds.includes(transfer.source_store_id)
    && ["transfers.create", "transfers.ship"].every(permission => user.permissions.includes(permission));
  const depotCreatorApproval = user.uid === transfer.requested_by
    && (admin || canShipFromSource)
    && transfer.purchase_id === undefined
    && ["CENTRAL_TO_MANUFACTURER", "STORE_TO_STORE"].includes(transfer.type)
    && stores.some(store => store.id === transfer.source_store_id && store.store_type === "CENTRAL_WAREHOUSE" && store.is_active)
    && stores.some(store => store.id === transfer.destination_store_id && store.store_type === "MANUFACTURER" && store.is_active);
  const sourceApproval = isWorkshopTransfer(transfer, stores)
    && (canShipFromSource || (admin && user.storeIds.includes(transfer.source_store_id)));
  return depotCreatorApproval || sourceApproval || (admin && user.uid !== transfer.requested_by);
}
