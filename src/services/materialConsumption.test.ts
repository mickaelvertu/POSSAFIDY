import assert from "node:assert/strict";
import test from "node:test";
import type { Article, Store, UserProfile } from "../types";
import { canConsumeMaterials, canStoreRawMaterials, validateMaterialConsumption } from "./materialConsumption";
import { filterReportData, isDirectConsumption, type ReportData } from "./reportService";

const material = { is_active: true, article_type: "RAW_MATERIAL" } as Article;
const manager = { roleId: "RESPONSABLE_MAGASIN", storeIds: ["depot"], permissions: ["stock.edit"] } as UserProfile;
const depot = { id: "depot", store_type: "CENTRAL_WAREHOUSE", is_active: true } as Store;

test("consumption report uses the validation date and filters individual material lines", () => {
  const consumptions = [
    { article_id: "material", article_name: "Résine", quantity: 2 },
    { article_id: "other", article_name: "Pigment", quantity: 20 },
  ];
  const completed = {
    id: "completed", manufacturer_store_id: "depot", status: "COMPLETED",
    created_at: new Date(2026, 9, 31).getTime(), validated_at: new Date(2026, 10, 1).getTime(),
    consumptions, outputs: [],
  };
  const direct = { id: "direct", store_id: "depot", article_id: "material", created_at: completed.validated_at,
    movement_type: "CONSUMPTION", reference_type: "CONSUMPTION", quantity: -3 };
  const data = {
    articles: [], stores: [], stocks: [], transfers: [], sales: [], auditLogs: [],
    productions: [completed, { ...completed, id: "legacy", created_at: completed.validated_at, validated_at: undefined },
      { ...completed, id: "draft", status: "DRAFT" }],
    movements: [direct, { ...direct, id: "production-movement", reference_type: "PRODUCTION" }],
  } as unknown as ReportData;
  const result = filterReportData(data, {
    storeIds: ["depot"], statuses: [], categoryIds: [], movementTypes: [],
    startDate: "2026-11-01", endDate: "2026-11-01", articleId: "material", maxQty: 5,
  }, "RAW_MATERIAL_CONSUMPTION");
  assert.deepEqual(result.productions.map(row => row.id), ["completed", "legacy"]);
  assert.deepEqual(result.productions.map(row => row.consumptions), [[consumptions[0]], [consumptions[0]]]);
  assert.deepEqual(result.movements.filter(isDirectConsumption).map(row => row.id), ["direct"]);
});

test("assigned manufacturer managers can consume materials, without access to other stores", () => {
  const factory = { ...depot, store_type: "MANUFACTURER" } as Store;
  assert.equal(canConsumeMaterials(manager, factory), true);
  assert.equal(canConsumeMaterials(manager, { ...depot, id: "other" }), false);
  assert.equal(canConsumeMaterials({ ...manager, permissions: ["stock.view"] }, depot), false);
  assert.equal(canConsumeMaterials({ ...manager, permissions: ["production.create"] }, factory), true);
  assert.equal(canConsumeMaterials(manager, { ...depot, store_type: "MANUFACTURER" }), true);
});

test("POS and reseller stores cannot consume raw materials, including as administrator", () => {
  for (const roleId of ["RESPONSABLE_MAGASIN", "ADMIN", "SUPER_ADMIN"] as const) {
    for (const store_type of ["CENTRAL_WAREHOUSE", "POS", "RESELLER"] as const) {
      assert.equal(canConsumeMaterials({ ...manager, roleId }, { ...depot, store_type }), false);
    }
  }
  assert.equal(canConsumeMaterials(manager, { ...depot, is_active: false }), false);
});

test("depots still accept raw materials for storage and transfers", () => {
  assert.equal(canStoreRawMaterials(depot), true);
  assert.equal(canConsumeMaterials(manager, depot), false);
  assert.equal(canStoreRawMaterials({ ...depot, store_type: "MANUFACTURER" }), true);
});

test("material consumption supports fractional quantities and consuming the remaining stock", () => {
  assert.doesNotThrow(() => validateMaterialConsumption(material, 0.25, 1, "Fabrication locale"));
  assert.doesNotThrow(() => validateMaterialConsumption(material, 1, 1, "Utilisation"));
});

test("material consumption rejects overspending, invalid quantities, products and missing reasons", () => {
  for (const quantity of [0, -1, NaN, Infinity, 2]) {
    assert.throws(() => validateMaterialConsumption(material, quantity, 1, "Utilisation"));
  }
  assert.throws(() => validateMaterialConsumption(material, 1, 1, "  "));
  assert.throws(() => validateMaterialConsumption({ ...material, is_active: false }, 1, 1, "Utilisation"));
  assert.throws(() => validateMaterialConsumption({ ...material, article_type: "RESALE" }, 1, 1, "Utilisation"));
  assert.throws(() => validateMaterialConsumption(undefined, 1, 1, "Utilisation"));
});
