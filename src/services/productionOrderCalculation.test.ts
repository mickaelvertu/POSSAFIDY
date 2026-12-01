import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { aggregateProductionSales, productionPeriod } from './productionOrderCalculation';
import { consolidateProduction, filterReportData, getReportKpis, type ReportData } from './reportService';
import type { Article, GeneralFilters, Production, Sale } from '../types';

test('consolidated production counts each validated order once and keeps workshops and units distinct', () => {
  const validatedAt = new Date(2026, 10, 1, 12).getTime();
  const output = { id: 'line', article_id: 'a', article_code: 'A', article_name: 'Article A', unit: 'kg', quantity: 2 };
  const production: Production = {
    id: 'order-1', production_number: 'PRD-1', manufacturer_store_id: 'atelier-1', status: 'COMPLETED',
    created_at: new Date(2026, 9, 31, 12).getTime(), validated_at: validatedAt,
    created_by: 'user', created_by_name: 'Utilisateur', consumptions: [],
    outputs: [output, { ...output, id: 'line-2', quantity: 3 },
      { ...output, id: 'line-3', unit: 'g', quantity: 100 },
      { ...output, id: 'line-4', article_id: 'b', article_name: 'Article B' }],
  };
  const data: ReportData = {
    purchases: [], articles: [], stores: [], stocks: [], transfers: [], movements: [], sales: [], auditLogs: [],
    productions: [
      production,
      { ...production, id: 'order-2', manufacturer_store_id: 'atelier-2', outputs: [output], created_at: validatedAt, validated_at: undefined },
      { ...production, id: 'draft', status: 'DRAFT' },
      { ...production, id: 'cancelled', status: 'CANCELLED' },
      { ...production, id: 'outside', validated_at: new Date(2026, 10, 2, 12).getTime() },
    ],
  };
  const filters: GeneralFilters = {
    startDate: '2026-11-01', endDate: '2026-11-01', articleIds: ['a'],
    storeIds: [], statuses: [], categoryIds: [], movementTypes: [],
  };
  const filtered = filterReportData(data, filters, 'PRODUCTION_CONSOLIDATED');
  const rows = consolidateProduction(filtered.productions);
  assert.deepEqual(rows.map(row => [row.storeId, row.unit, row.quantity, row.productionIds.size]), [
    ['atelier-1', 'kg', 5, 1], ['atelier-1', 'g', 100, 1], ['atelier-2', 'kg', 2, 1],
  ]);
  assert.deepEqual(getReportKpis('PRODUCTION_CONSOLIDATED', filtered, [], filters).map(kpi => kpi.value), ['2', '1', '2']);
  const forOneWorkshop = filterReportData(data, { ...filters, storeIds: ['atelier-2'] }, 'PRODUCTION_CONSOLIDATED');
  assert.deepEqual(forOneWorkshop.productions.map(order => order.id), ['order-2']);
});

test('calendar week crosses month and includes Monday through Sunday in UTC+3', () => {
  const range = productionPeriod('WEEK', '2026-11-01');
  assert.equal(new Date(range.start).toISOString(), '2026-10-25T21:00:00.000Z');
  assert.equal(new Date(range.end).toISOString(), '2026-11-01T21:00:00.000Z');
});
test('calendar month handles leap years and invalid dates', () => {
  const r = productionPeriod('MONTH', '2028-02-17');
  assert.equal(r.end-r.start, 29*86400000);
  assert.throws(() => productionPeriod('MONTH', '2026-02-30'));
});
test('totals only validated product quantities, with exclusive end and active resale catalogue', () => {
  const articles = [{id:'a',code:'A',name:'Article',unit:'Pot',is_active:true,article_type:'RESALE'}, {id:'raw',is_active:true,article_type:'RAW_MATERIAL'}] as Article[];
  const make = (status: string, created_at: number, quantity: number) => ({status,created_at,lines:[{article_id:'a',quantity},{article_id:'raw',quantity:20},{article_id:'a',quantity:100,line_type:'SERVICE'}]}) as Sale;
  const lines = aggregateProductionSales([make('VALIDATED',10,0.1),make('VALIDATED',19,0.2),make('DRAFT',12,20),make('CANCELLED',12,20),make('REFUNDED',12,20),make('VALIDATED',20,20),make('VALIDATED',9,20)],articles,10,20);
  assert.equal(lines.length,1); assert.equal(lines[0].quantity,0.3);
});
