import type { ReportType } from "../types";

export function reportHistory(type: ReportType): "audit" | null {
  return type === "AUDIT_LOG" ? "audit" : null;
}

export function usesMovementReport(type: ReportType): boolean {
  return type === "STOCK_LEDGER" || type === "STOCK_MOVEMENTS" || type === "RAW_MATERIAL_CONSUMPTION";
}

export function reportSources(type: ReportType): string[] {
  if (type === "SUPPLIER_PURCHASES") return ["Achats", "Fournisseurs", "Magasins", "Articles"];
  if (type === "TREASURY") return [];
  const base = ["Magasins", "Articles", "Catégories"];
  if (type === "STOCK_BY_ARTICLE" || type === "STOCK_STATUS" || type === "STOCK_LEDGER") return [...base, "Stocks"];
  if (type.startsWith("SALES") || type === "RESELLER_CREDIT") return [...base, "Ventes"];
  if (["TRANSFERS", "RECEIPTS", "DISCREPANCIES", "RETURNS"].includes(type)) return [...base, "Transferts"];
  if (type === "PRODUCTION" || type === "PRODUCTION_CONSOLIDATED" || type === "RAW_MATERIAL_CONSUMPTION") return [...base, "Productions"];
  if (type === "EXPENSES") return [...base, "Dépenses"];
  return base;
}
