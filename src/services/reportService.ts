import { buildSalesQuantityMatrix, buildSalesStoreMatrix } from "./salesStoreMatrix";
import { expenseRemainingAmount } from './expensePayments';
import { buildArticleStockRows } from "./stockByArticle";
import {
  Purchase, TreasuryFund, TreasuryMovement,
  Article,
  AuditLog,
  Category,
  Expense,
  CashHandover,
  ExpenseCategory,
  GeneralFilters,
  PaymentMethod,
  Production,
  ReportType,
  Sale,
  StockMovement,
  StockTransfer,
  Store,
  StoreStock
} from "../types";

export interface ReportData {
  purchases?: Purchase[];
  treasuryFunds?: TreasuryFund[];
  treasuryMovements?: TreasuryMovement[];
  articles: Article[];
  stores: Store[];
  stocks: StoreStock[];
  transfers: StockTransfer[];
  movements: StockMovement[];
  sales: Sale[];
  productions: Production[];
  auditLogs: AuditLog[];
  expenses?: Expense[];
  cashHandovers?: CashHandover[];
}

export const EXPENSE_CATEGORY_LABELS: Record<ExpenseCategory, string> = {
  RENT: "Loyer",
  ELECTRICITY: "Électricité",
  FUEL: "Carburant",
  TRANSPORT: "Transport",
  MAINTENANCE: "Entretien",
  SUPPLIES: "Fournitures",
  COMMUNICATION: "Communication",
  FOOD: "Nourriture",
  SALARY_ADVANCE: "Avance sur salaire",
  OTHER: "Autres frais"
};

export const PAYMENT_METHOD_LABELS: Partial<Record<PaymentMethod, string>> = {
  CASH: "Espèces",
  BANK_TRANSFER: "Virement bancaire",
  MVOLA: "MVola",
  AIRTEL_MONEY: "Airtel Money",
  ORANGE_MONEY: "Orange Money",
  CHECK: "Chèque"
};

// Les dépenses sans statut (anciennes données) sont considérées validées, comme dans le module Dépenses.
export const expenseStatus = (expense: Expense): "DRAFT" | "VALIDATED" | "CANCELLED" => expense.status || "VALIDATED";

export interface ReportKpi {
  label: string;
  value: string;
}

export const RESELLER_PAYMENT_LABELS = { ALL: "Tous les paiements", PENDING: "Non payé", PARTIAL: "Paiement partiel", PAID: "Soldé" };

export function resellerPaymentStatus(sale: Sale): "PENDING" | "PARTIAL" | "PAID" {
  return sale.amount_paid >= sale.total ? "PAID" : sale.amount_paid > 0 ? "PARTIAL" : "PENDING";
}

export interface ResellerCreditRow {
  id: string;
  name: string;
  phone: string;
  storeIds: string[];
  count: number;
  total: number;
  paid: number;
  balance: number;
  partialCount: number;
}

export function reportResellerId(sale: Sale): string {
  return sale.credit_customer_id || JSON.stringify([sale.customer_name.trim().toLocaleLowerCase("fr-FR"), sale.customer_phone || ""]);
}

export function buildSalesResellerMatrix(data: Pick<ReportData, "articles" | "stores" | "sales">, filters: GeneralFilters) {
  const storeIds = new Set(data.stores.filter(store => !filters.storeIds.length || filters.storeIds.includes(store.id)).map(store => store.id));
  const sales = data.sales.filter(sale => sale.status === "VALIDATED" && sale.customer_type === "REVENDEUR" &&
    storeIds.has(sale.store_id) && (!filters.resellerIds?.length || filters.resellerIds.includes(reportResellerId(sale))));
  const customers = new Map<string, Sale>();
  for (const sale of sales) {
    const id = reportResellerId(sale);
    const previous = customers.get(id);
    if (!previous || sale.created_at > previous.created_at) customers.set(id, sale);
  }
  const resellers = [...customers.entries()].map(([id, sale]) => ({ id, name: sale.customer_name, phone: sale.customer_phone }))
    .sort((a, b) => a.name.localeCompare(b.name, "fr-FR") || a.id.localeCompare(b.id));
  return { resellers, ...buildSalesQuantityMatrix({ articles: data.articles, sales }, filters, resellers.map(reseller => reseller.id), reportResellerId) };
}

export function buildResellerCreditRows(sales: Sale[]): ResellerCreditRow[] {
  const groups = new Map<string, ResellerCreditRow>();
  for (const sale of sales) {
    if (sale.customer_type !== "REVENDEUR" || sale.status !== "VALIDATED") continue;
    const id = reportResellerId(sale);
    const row = groups.get(id) || { id, name: sale.customer_name, phone: sale.customer_phone || "", storeIds: [], count: 0, total: 0, paid: 0, balance: 0, partialCount: 0 };
    const paid = Math.min(sale.total, Math.max(0, sale.amount_paid));
    row.count += 1;
    row.total += sale.total;
    // amount_paid already includes credit_payments: never add those twice.
    row.paid += paid;
    row.balance += Math.max(0, sale.total - paid);
    row.partialCount += resellerPaymentStatus(sale) === "PARTIAL" ? 1 : 0;
    if (!row.storeIds.includes(sale.store_id)) row.storeIds.push(sale.store_id);
    groups.set(id, row);
  }
  return [...groups.values()].sort((a, b) => b.balance - a.balance || a.name.localeCompare(b.name, "fr-FR"));
}

const normalize = (value: unknown) => String(value || "").toLocaleLowerCase("fr-FR");

function isInPeriod(timestamp: number, filters: GeneralFilters): boolean {
  const date = new Date(timestamp);
  if (filters.startDate) {
    const start = new Date(`${filters.startDate}T00:00:00`).getTime();
    if (timestamp < start) return false;
  }
  if (filters.endDate) {
    const end = new Date(`${filters.endDate}T23:59:59.999`).getTime();
    if (timestamp > end) return false;
  }
  return Number.isFinite(date.getTime());
}

function matchesQuantity(quantity: number, filters: GeneralFilters): boolean {
  return (filters.minQty === undefined || quantity >= filters.minQty) &&
    (filters.maxQty === undefined || quantity <= filters.maxQty);
}

export function isDirectConsumption(movement: StockMovement): boolean {
  return movement.movement_type === "CONSUMPTION" && movement.reference_type === "CONSUMPTION" && movement.quantity < 0;
}

export interface ConsolidatedProductionRow {
  id: string;
  storeId: string;
  articleId: string;
  code: string;
  name: string;
  unit: string;
  quantity: number;
  productionIds: Set<string>;
}

export function consolidateProduction(productions: Production[]): ConsolidatedProductionRow[] {
  const groups = new Map<string, ConsolidatedProductionRow>();
  for (const production of productions) {
    if (production.status !== "COMPLETED") continue;
    for (const output of production.outputs) {
      const id = JSON.stringify([production.manufacturer_store_id, output.article_id, output.unit]);
      const row = groups.get(id) ?? {
        id, storeId: production.manufacturer_store_id, articleId: output.article_id,
        code: output.article_code, name: output.article_name, unit: output.unit,
        quantity: 0, productionIds: new Set<string>(),
      };
      row.quantity += output.quantity;
      row.productionIds.add(production.id);
      groups.set(id, row);
    }
  }
  return [...groups.values()].sort((a, b) => a.name.localeCompare(b.name, "fr") || a.storeId.localeCompare(b.storeId));
}

export function filterReportData(data: ReportData, filters: GeneralFilters, reportType?: ReportType): ReportData {
  const articleById = new Map(data.articles.map(article => [article.id, article]));
  const storeById = new Map(data.stores.map(store => [store.id, store]));
  const query = normalize(filters.searchRef?.trim());
  const articleFiltersActive = Boolean(filters.articleId || filters.articleIds?.length || filters.categoryIds.length || (filters.articleType && filters.articleType !== "ALL"));
  const matchesArticle = (articleId: string) => {
    const article = articleById.get(articleId);
    if (filters.articleId && articleId !== filters.articleId) return false;
    if (filters.articleIds?.length && !filters.articleIds.includes(articleId)) return false;
    if (filters.categoryIds.length && (!article || !filters.categoryIds.includes(article.category_id))) return false;
    if (filters.articleType && filters.articleType !== "ALL" && article?.article_type !== filters.articleType) return false;
    return true;
  };
  const matchesStore = (storeId: string) => filters.storeIds.length === 0 || filters.storeIds.includes(storeId);
  const matchesStatus = (status: string) => filters.statuses.length === 0 || filters.statuses.includes(status);
  const matchesQuery = (...values: Array<string | undefined>) => !query || values.some(value => normalize(value).includes(query));

  let stockRows = data.stocks;
  if (reportType === "STOCK_STATUS") {
    const latestByStoreAndArticle = new Map<string, StoreStock>();
    for (const stock of stockRows) {
      const key = JSON.stringify([stock.store_id, stock.article_id]);
      const current = latestByStoreAndArticle.get(key);
      const updatedAt = stock.updated_at ?? -Infinity;
      const currentUpdatedAt = current?.updated_at ?? -Infinity;
      if (!current || updatedAt > currentUpdatedAt || (updatedAt === currentUpdatedAt && stock.id < current.id)) {
        latestByStoreAndArticle.set(key, stock);
      }
    }
    stockRows = [...latestByStoreAndArticle.values()];
  }

  const stocks = stockRows.filter(stock => {
    const article = articleById.get(stock.article_id);
    const store = storeById.get(stock.store_id);
    return matchesStore(stock.store_id) && isInPeriod(stock.updated_at, filters) && matchesArticle(stock.article_id) &&
      matchesQuantity(stock.quantity, filters) && matchesQuery(article?.code, article?.name, store?.name, store?.code);
  });

  const movements = data.movements.filter(movement => {
    const article = articleById.get(movement.article_id);
    const store = storeById.get(movement.store_id);
    return matchesStore(movement.store_id) && isInPeriod(movement.created_at, filters) &&
      (!filters.movementTypes.length || filters.movementTypes.includes(movement.movement_type)) &&
      (!filters.movementDirection || filters.movementDirection === "ALL" || (filters.movementDirection === "IN" ? movement.quantity > 0 : movement.quantity < 0)) &&
      matchesArticle(movement.article_id) && matchesQuantity(Math.abs(movement.quantity), filters) &&
      matchesQuery(movement.reference_number, movement.reference_type, movement.notes, article?.code, article?.name, store?.name);
  });

  const transfers = data.transfers.filter(transfer => {
    const source = storeById.get(transfer.source_store_id);
    const destination = storeById.get(transfer.destination_store_id);
    const hasSelectedStore = filters.storeIds.length === 0 || filters.storeIds.includes(transfer.source_store_id) || filters.storeIds.includes(transfer.destination_store_id);
    const linesMatch = !articleFiltersActive || transfer.lines.some(line => matchesArticle(line.article_id));
    const totalSent = transfer.lines.reduce((sum, line) => sum + line.quantity_sent, 0);
    return hasSelectedStore && isInPeriod(transfer.created_at, filters) && matchesStatus(transfer.status) && linesMatch &&
      matchesQuantity(totalSent, filters) && matchesQuery(transfer.transfer_number, source?.name, destination?.name, transfer.note, ...transfer.lines.flatMap(line => [line.article_code, line.article_name]));
  });

  const sales = data.sales.filter(sale => {
    if (reportType === "SALES_BY_RESELLER_ARTICLE" && (sale.status !== "VALIDATED" || sale.customer_type !== "REVENDEUR")) return false;
    if (filters.resellerIds?.length && (sale.customer_type !== "REVENDEUR" || !filters.resellerIds.includes(reportResellerId(sale)))) return false;
    if (filters.resellerPaymentStatus !== undefined && (
      sale.customer_type !== "REVENDEUR" || sale.status !== "VALIDATED" ||
      (filters.resellerPaymentStatus !== "ALL" && resellerPaymentStatus(sale) !== filters.resellerPaymentStatus)
    )) return false;
    const matchingLines = sale.lines.filter(line => matchesArticle(line.article_id));
    const lineQuantity = matchingLines.reduce((sum, line) => sum + line.quantity, 0);
    return matchesStore(sale.store_id) && isInPeriod(sale.created_at, filters) && matchesStatus(sale.status) &&
      (!filters.customerName || normalize(sale.customer_name).includes(normalize(filters.customerName.trim()))) &&
      (!articleFiltersActive || matchingLines.length > 0) && matchesQuantity(lineQuantity, filters) &&
      matchesQuery(sale.sale_number, sale.customer_name, sale.seller_name, sale.notes, ...sale.lines.flatMap(line => [line.article_code, line.article_name]));
  });

  const productionLineKey = reportType === "RAW_MATERIAL_CONSUMPTION" ? "consumptions"
    : reportType === "PRODUCTION_CONSOLIDATED" ? "outputs" : undefined;
  const productions = productionLineKey
    ? data.productions.flatMap(production => {
      if (production.status !== "COMPLETED" || !matchesStore(production.manufacturer_store_id) ||
          !isInPeriod(production.validated_at ?? production.created_at, filters)) return [];
      const store = storeById.get(production.manufacturer_store_id);
      const lines = production[productionLineKey].filter(line =>
        matchesArticle(line.article_id) && matchesQuantity(line.quantity, filters) &&
        matchesQuery(production.production_number, production.notes, store?.name, line.article_code, line.article_name));
      return lines.length ? [{ ...production, [productionLineKey]: lines }] : [];
    })
    : data.productions.filter(production => {
      const store = storeById.get(production.manufacturer_store_id);
      const lines = [...production.consumptions, ...production.outputs];
      const matchingLines = lines.filter(line => matchesArticle(line.article_id));
      const quantity = matchingLines.reduce((sum, line) => sum + line.quantity, 0);
      return matchesStore(production.manufacturer_store_id) && isInPeriod(production.created_at, filters) &&
        matchesStatus(production.status) && (!articleFiltersActive || matchingLines.length > 0) && matchesQuantity(quantity, filters) &&
        matchesQuery(production.production_number, production.notes, store?.name, ...lines.flatMap(line => [line.article_code, line.article_name]));
    });

  const auditLogs = data.auditLogs.filter(log => {
    const storeMatches = !log.store_id || matchesStore(log.store_id);
    return storeMatches && isInPeriod(log.created_at, filters) && matchesStatus(log.action) &&
      matchesQuery(log.action, log.entity_type, log.entity_id, log.user_name, log.device_id, log.store_id);
  });

  const expenses = data.expenses?.filter(expense =>
    (!filters.expenseScope || filters.expenseScope === "ALL" || (filters.expenseScope === "STORE" ? Boolean(expense.store_id) : !expense.store_id)) &&
    (filters.storeIds.length === 0 || (Boolean(expense.store_id) && filters.storeIds.includes(expense.store_id as string))) &&
    (!filters.expenseCategory || expense.category === filters.expenseCategory) &&
    isInPeriod(expense.expense_date, filters) && matchesStatus(expenseStatus(expense)) && matchesQuantity(expense.amount, filters) &&
    matchesQuery(expense.expense_number, expense.description, EXPENSE_CATEGORY_LABELS[expense.category], expense.store_name, expense.payee, expense.employee_name, expense.reference, expense.created_by_name)
  );

  const cashHandovers = data.cashHandovers?.filter(handover =>
    matchesStore(handover.store_id) && matchesStatus(handover.status) &&
    (!filters.startDate || handover.business_date >= filters.startDate) &&
    (!filters.endDate || handover.business_date <= filters.endDate) &&
    matchesQuery(handover.handover_number, handover.store_name, handover.declared_by_name,
      handover.received_by_name, handover.discrepancy_note, handover.reference_note,
      handover.payment_method === "MVOLA" ? "MVola" : handover.payment_method === "OTHER" ? "Autre mode de paiement" : "Espèces",
      ...handover.deposits.flatMap(deposit => [deposit.bank_name, deposit.reference]))
  );
  const purchases = data.purchases?.filter(purchase => matchesStore(purchase.store_id) &&
    (!(filters.startDate || filters.endDate) || (purchase.payments || []).some(payment => isInPeriod(payment.paid_at, filters))) &&
    matchesStatus(purchase.status || "RECEIVED") && (!filters.supplierId || purchase.supplier_id === filters.supplierId) &&
    (!articleFiltersActive || purchase.lines.some(line => matchesArticle(line.article_id))) &&
    matchesQuery(purchase.purchase_number, purchase.supplier_name, purchase.invoice_number, purchase.notes));
  return { ...data, purchases, stocks, transfers, movements, sales, productions, auditLogs, expenses, cashHandovers };
}

const money = (amount: number) => `${Math.round(amount).toLocaleString("fr-FR")} Ar`;

export function getReportKpis(reportType: ReportType, data: ReportData, categories: Category[], filters: GeneralFilters): ReportKpi[] {
  const stockValue = data.stocks.reduce((sum, stock) => {
    const article = data.articles.find(item => item.id === stock.article_id);
    return sum + stock.quantity * (article?.prix_normal || 0);
  }, 0);
  const saleLines = data.sales.flatMap(sale => sale.lines.filter(line => {
    const article = data.articles.find(item => item.id === line.article_id);
    return (!filters.articleId || filters.articleId === line.article_id) &&
      (!filters.categoryIds.length || Boolean(article && filters.categoryIds.includes(article.category_id))) &&
      (!filters.articleType || filters.articleType === "ALL" || article?.article_type === filters.articleType) &&
      (filters.minQty === undefined || line.quantity >= filters.minQty) &&
      (filters.maxQty === undefined || line.quantity <= filters.maxQty);
  }));
  const salesByArticleRevenue = saleLines.reduce((sum, line) => sum + line.total, 0);
  const salesByArticleQuantity = saleLines.reduce((sum, line) => sum + line.quantity, 0);
  const revenue = reportType === "SALES_BY_ARTICLE" || reportType === "SALES_BY_CATEGORY"
    ? salesByArticleRevenue
    : data.sales.reduce((sum, sale) => sum + sale.total, 0);
  const soldUnits = reportType === "SALES_BY_ARTICLE" || reportType === "SALES_BY_CATEGORY"
    ? salesByArticleQuantity
    : data.sales.reduce((sum, sale) => sum + sale.lines.reduce((lineSum, line) => lineSum + line.quantity, 0), 0);
  const movementEntries = data.movements.filter(movement => movement.quantity > 0).length;
  const movementExits = data.movements.filter(movement => movement.quantity < 0).length;
  const discrepancies = data.transfers.filter(transfer => transfer.has_discrepancy || transfer.status === "DISCREPANCY").length;
  const validatedTransfers = data.transfers.filter(transfer => transfer.status === "VALIDATED").length;
  const completedProduction = data.productions.filter(production => production.status === "COMPLETED").length;
  const allSalesLines = data.sales.flatMap(sale => sale.lines);

  switch (reportType) {
    case "SUPPLIER_PURCHASES": {
      const rows = (data.purchases || []).filter(row => row.status !== "CANCELLED");
      return [{ label: "Achats hors annulations", value: String(rows.length) },
        { label: "Total achats", value: money(rows.reduce((sum, row) => sum + row.total, 0)) },
        { label: "Montant payé", value: money(rows.reduce((sum, row) => sum + row.amount_paid, 0)) },
        { label: "Reste à payer", value: money(rows.reduce((sum, row) => sum + Math.max(0, row.total - row.amount_paid), 0)) }];
    }
    case "TREASURY": {
      const rows = buildTreasuryReportRows(data.treasuryFunds || [], data.treasuryMovements || [], filters, data.sales, data.auditLogs);
      return [{ label: "Fonds", value: String(rows.length) }, ...(["incoming", "outgoing", "balance"] as const).map((key, index) => ({
        label: ["Entrées de la période", "Sorties de la période", "Reste en fin de période"][index], value: money(rows.reduce((sum, row) => sum + row[key], 0))
      }))];
    }
    case "SALES_BY_RESELLER_ARTICLE": {
      const matrix = buildSalesResellerMatrix(data, filters);
      return [
        { label: "Articles", value: String(matrix.rows.length) },
        { label: "Clients revendeurs", value: String(matrix.resellers.length) },
        { label: "Quantités vendues", value: matrix.total.toLocaleString("fr-FR") },
      ];
    }
    case "SALES_BY_STORE_ARTICLE": {
      const matrix = buildSalesStoreMatrix(data, filters);
      return [
        { label: "Articles", value: String(matrix.rows.length) },
        { label: "Magasins", value: String(matrix.stores.length) },
        { label: "Quantités vendues", value: matrix.total.toLocaleString("fr-FR") },
        { label: "Statut des ventes", value: "Validées uniquement" }
      ];
    }
    case "RESELLER_CREDIT": {
      const rows = buildResellerCreditRows(data.sales);
      return [
        { label: "Revendeurs", value: String(rows.length) },
        { label: "Total facturé", value: money(rows.reduce((sum, row) => sum + row.total, 0)) },
        { label: "Déjà encaissé", value: money(rows.reduce((sum, row) => sum + row.paid, 0)) },
        { label: "Crédit en cours", value: money(rows.reduce((sum, row) => sum + row.balance, 0)) }
      ];
    }
    case "STOCK_BY_ARTICLE": {
      const catalog = new Map(data.articles.map(article => [article.id, article]));
      const rows = buildArticleStockRows(data.stocks, id => catalog.get(id));
      return [
        { label: "Articles", value: String(rows.length) },
        { label: "Magasins", value: String(new Set(rows.flatMap(row => row.storeIds)).size) },
        { label: "Articles disponibles", value: String(rows.filter(row => row.available > 0).length) },
        { label: "Articles sans disponible", value: String(rows.filter(row => row.available === 0).length) }
      ];
    }
    case "STOCK_STATUS":
      return [
        { label: "Lignes de stock", value: String(data.stocks.length) },
        { label: "Valeur estimée", value: money(stockValue) },
        { label: "Articles concernés", value: String(new Set(data.stocks.map(stock => stock.article_id)).size) },
        { label: "Magasins concernés", value: String(new Set(data.stocks.map(stock => stock.store_id)).size) }
      ];
    case "STOCK_MOVEMENTS":
    case "STOCK_LEDGER":
      return [
        { label: "Mouvements", value: String(data.movements.length) },
        { label: "Entrées", value: String(movementEntries) },
        { label: "Sorties", value: String(movementExits) },
        { label: "Magasins concernés", value: String(new Set(data.movements.map(movement => movement.store_id)).size) }
      ];
    case "TRANSFERS":
    case "RECEIPTS":
    case "DISCREPANCIES":
    case "RETURNS":
      {
        const scopedTransfers = reportType === "RETURNS"
          ? data.transfers.filter(transfer => transfer.type === "RETURN")
          : reportType === "RECEIPTS"
            ? data.transfers.filter(transfer => transfer.status === "RECEIVED" || transfer.status === "VALIDATED")
            : reportType === "DISCREPANCIES"
              ? data.transfers.filter(transfer => transfer.has_discrepancy || transfer.status === "DISCREPANCY" || transfer.lines.some(line => line.quantity_rejected > 0))
              : data.transfers;
        return [
          { label: reportType === "RETURNS" ? "Retours" : reportType === "RECEIPTS" ? "Réceptions" : reportType === "DISCREPANCIES" ? "Transferts avec écart" : "Transferts", value: String(scopedTransfers.length) },
          { label: "Lignes d'articles", value: String(scopedTransfers.reduce((sum, transfer) => sum + transfer.lines.length, 0)) },
          { label: "Réceptions validées", value: String(scopedTransfers.filter(transfer => transfer.status === "VALIDATED").length) },
          { label: "Avec écart", value: String(scopedTransfers.filter(transfer => transfer.has_discrepancy || transfer.status === "DISCREPANCY").length) }
        ];
      }
    case "SALES":
    case "SALES_BY_CUSTOMER":
    case "SALES_BY_ARTICLE":
    case "SALES_BY_CATEGORY":
      return [
        { label: "Chiffre d'affaires", value: money(revenue) },
        { label: "Ventes", value: String(data.sales.length) },
        { label: "Panier moyen", value: money(data.sales.length ? revenue / data.sales.length : 0) },
        { label: "Articles vendus", value: String(soldUnits) }
      ];
    case "RAW_MATERIAL_CONSUMPTION": {
      const completed = data.productions.filter(p => p.status === "COMPLETED");
      const direct = data.movements.filter(isDirectConsumption);
      return [
        { label: "Consommations directes", value: String(direct.length) },
        { label: "Lignes consommées", value: String(direct.length + completed.reduce((sum, production) => sum + production.consumptions.length, 0)) },
        { label: "Productions terminées", value: String(completed.length) },
        { label: "Ateliers concernés", value: String(new Set([...completed.map(p => p.manufacturer_store_id), ...direct.map(m => m.store_id)]).size) }
      ];
    }
    case "PRODUCTION_CONSOLIDATED": {
      const rows = consolidateProduction(data.productions);
      return [
        { label: "Fabrications validées", value: String(new Set(rows.flatMap(row => [...row.productionIds])).size) },
        { label: "Articles produits", value: String(new Set(rows.map(row => row.articleId)).size) },
        { label: "Ateliers concernés", value: String(new Set(rows.map(row => row.storeId)).size) },
      ];
    }
    case "PRODUCTION":
      return [
        { label: "Ordres de production", value: String(data.productions.length) },
        { label: "Terminées", value: String(completedProduction) },
        { label: "En cours", value: String(data.productions.filter(production => production.status === "IN_PROGRESS").length) },
        { label: "Produits fabriqués", value: String(data.productions.reduce((sum, production) => sum + production.outputs.reduce((lineSum, line) => lineSum + line.quantity, 0), 0)) }
      ];
    case "AUDIT_LOG":
      return [
        { label: "Événements", value: String(data.auditLogs.length) },
        { label: "Utilisateurs concernés", value: String(new Set(data.auditLogs.map(log => log.user_id)).size) },
        { label: "Actions distinctes", value: String(new Set(data.auditLogs.map(log => log.action)).size) },
        { label: "Entités concernées", value: String(new Set(data.auditLogs.map(log => log.entity_type)).size) }
      ];
    case "CASH_HANDOVERS": {
      const rows = data.cashHandovers || [];
      return [
        { label: "Montant déclaré", value: money(rows.reduce((sum, row) => sum + row.declared_amount, 0)) },
        { label: "Montant reçu", value: money(rows.reduce((sum, row) => sum + (row.received_amount ?? 0), 0)) },
        { label: "Déposé en banque", value: money(rows.reduce((sum, row) => sum + row.deposited_amount, 0)) },
        { label: "Utilisé / transféré", value: money(rows.reduce((sum, row) => sum + (row.allocated_amount ?? 0), 0)) },
        { label: "Reste à déposer", value: money(rows.reduce((sum, row) => sum + (row.received_amount ?? 0) - row.deposited_amount - (row.allocated_amount ?? 0), 0)) }
      ];
    }
    case "EXPENSES": {
      const expenses = data.expenses || [];
      const validated = expenses.filter(expense => expenseStatus(expense) === "VALIDATED");
      return [
        { label: "Dépenses", value: String(expenses.length) },
        { label: "Total validé", value: money(validated.reduce((sum, expense) => sum + expense.amount, 0)) },
        { label: "En attente de paiement", value: money(validated.reduce((sum, expense) => sum + expenseRemainingAmount(expense), 0)) },
        { label: "Brouillons", value: String(expenses.filter(expense => expenseStatus(expense) === "DRAFT").length) },
        { label: "Annulées", value: String(expenses.filter(expense => expenseStatus(expense) === "CANCELLED").length) }
      ];
    }
    default:
      return [
        { label: "Enregistrements", value: String(data.stocks.length + data.transfers.length + data.movements.length + data.sales.length + data.productions.length + data.auditLogs.length) },
        { label: "Catégories", value: String(categories.length) },
        { label: "Ventes", value: String(data.sales.length) },
        { label: "Lignes de vente", value: String(allSalesLines.length) }
      ];
  }
}

export interface TreasuryReportRow { id: string; owner: string; reference: string; reseller: string; nature: string; opening: number; incoming: number; outgoing: number; balance: number; }
export function buildTreasuryReportRows(funds: TreasuryFund[], movements: TreasuryMovement[], filters: GeneralFilters, sales: Sale[] = [], auditLogs: AuditLog[] = []): TreasuryReportRow[] {
  const start = filters.startDate ? new Date(filters.startDate + "T00:00:00").getTime() : -Infinity;
  const end = filters.endDate ? new Date(filters.endDate + "T23:59:59.999").getTime() : Infinity;
  const salesByNumber = new Map(sales.map(sale => [sale.sale_number, sale]));
  return funds.filter(fund => fund.created_at <= end && (!filters.treasuryAdminId || fund.owner_id === filters.treasuryAdminId)).map(fund => {
    let incoming = 0, outgoing = 0, after = 0;
    for (const movement of movements) {
      const credit = movement.destination_fund_id === fund.id ? movement.amount : 0;
      const debit = movement.fund_id === fund.id ? movement.amount : 0;
      if (movement.created_at > end) after += credit - debit;
      else if (movement.created_at >= start) { incoming += credit; outgoing += debit; }
    }
    const balance = fund.balance - after;
    const reference = fund.source_reference || "";
    const manual = reference.startsWith("Règlement dette manuelle ");
    const recovery = reference.startsWith("Règlement revendeur ");
    let reseller = "—";
    if (manual || recovery) {
      const prefix = manual ? "Règlement dette manuelle " : "Règlement revendeur ";
      const [documentReference, paymentId, ...nameParts] = reference.slice(prefix.length).split(" · ");
      const savedName = nameParts.join(" · ");
      if (manual) {
        const payment = auditLogs.find(log => log.action === "MANUAL_CREDIT_PAYMENT" && log.new_value?.id === paymentId);
        const debt = auditLogs.find(log => log.action === "MANUAL_CREDIT_CREATED" &&
          (payment?.new_value?.debt_id ? log.new_value?.id === payment.new_value.debt_id :
            log.new_value?.reference === documentReference && log.new_value?.payments?.some((item: { id: string }) => item.id === paymentId)));
        reseller = savedName || debt?.new_value?.customer_name || salesByNumber.get(documentReference)?.customer_name || "Revendeur non renseigné";
      } else reseller = savedName || salesByNumber.get(documentReference)?.customer_name || "Revendeur non renseigné";
    }
    const nature = manual ? "Dette" : recovery ? "Recouvrement" : ({ POS: "Remise de caisse", BANK: "Retrait bancaire", OPENING: "Solde initial", OTHER: "Autre source" }[fund.source] || "Autre source");
    return { id: fund.id, owner: fund.owner_name, reference, reseller, nature, opening: balance - incoming + outgoing, incoming, outgoing, balance };
  }).filter(row => (!filters.searchRef || (row.owner + " " + row.reference + " " + row.reseller + " " + row.nature).toLocaleLowerCase('fr-FR').includes(filters.searchRef.toLocaleLowerCase('fr-FR'))) &&
    (filters.treasuryView === "IN" ? row.incoming > 0 : filters.treasuryView === "OUT" ? row.outgoing > 0 : filters.treasuryView === "BALANCE" ? row.balance !== 0 : true));
}
