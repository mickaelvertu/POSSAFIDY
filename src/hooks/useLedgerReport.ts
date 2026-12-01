import { useEffect, useState } from "react";
import { getDocsFromServer, limit, orderBy, query, startAfter, where, type QueryConstraint, type QueryDocumentSnapshot } from "firebase/firestore";
import type { GeneralFilters, ReportType, StockMovement } from "../types";
import { collectionQuery } from "../services/liveDataService";
import { describeReadError } from "../services/dataSyncPolicy";
import { withReadDeadline } from "../services/historyPaging";
import { ledgerDateBounds, ledgerStoreScope } from "../services/ledgerLoadPolicy";
import { usesMovementReport } from "../services/reportReadiness";
import { isDirectConsumption } from "../services/reportService";

export function useLedgerReport(request: { type: ReportType; filters: GeneralFilters } | null, scope: string, allowedStoreIds?: string[]) {
  const key = request && usesMovementReport(request.type) ? JSON.stringify([scope, allowedStoreIds, request.type, request.filters]) : "";
  const [state, setState] = useState<{ key: string; rows: StockMovement[]; loadedCount: number; loading: boolean; error: string | null }>({ key: "", rows: [], loadedCount: 0, loading: false, error: null });
  const [retryVersion, setRetryVersion] = useState(0);
  useEffect(() => {
    if (!key || !request) return;
    let active = true;
    setState({ key, rows: [], loadedCount: 0, loading: true, error: null });
    const load = async () => {
      const { start, end } = ledgerDateBounds(request.filters);
      const stores = ledgerStoreScope(request.filters.storeIds, allowedStoreIds);
      const rows = new Map<string, StockMovement>();
      for (const storeId of stores) {
        const constraints: QueryConstraint[] = [];
        if (storeId !== undefined) constraints.push(where("store_id", "==", storeId));
        if (start !== undefined) constraints.push(where("created_at", ">=", start));
        if (end !== undefined) constraints.push(where("created_at", "<=", end));
        const source = collectionQuery("movements", ...constraints, orderBy("created_at", "desc"));
        let cursor: QueryDocumentSnapshot | undefined;
        while (active) {
          const snapshot = await withReadDeadline(getDocsFromServer(query(source, ...(cursor ? [startAfter(cursor)] : []), limit(500))));
          if (!active) return;
          if (snapshot.metadata.fromCache) throw Object.assign(new Error("Une connexion au serveur est nécessaire pour une grille complète."), { code: "unavailable" });
          for (const document of snapshot.docs) {
            const movement = { ...document.data(), id: document.id } as StockMovement;
            if (request.type !== "RAW_MATERIAL_CONSUMPTION" || isDirectConsumption(movement)) rows.set(movement.id, movement);
          }
          setState(previous => ({ ...previous, loadedCount: rows.size }));
          if (snapshot.size < 500) break;
          cursor = snapshot.docs.at(-1);
        }
      }
      if (active) setState({ key, rows: [...rows.values()].sort((a, b) => b.created_at - a.created_at), loadedCount: rows.size, loading: false, error: null });
    };
    void load().catch(error => {
      if (active) setState(previous => ({ ...previous, loading: false, error: describeReadError(error) }));
    });
    return () => { active = false; };
  }, [key, retryVersion]);
  return { ...state, ready: !!key && state.key === key && !state.loading && !state.error, retry: () => setRetryVersion(value => value + 1) };
}
