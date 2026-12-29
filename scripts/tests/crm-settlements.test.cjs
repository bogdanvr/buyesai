const assert = require("node:assert/strict");
const test = require("node:test");
const harness = require("./crm-harness.cjs");

test("settlement search covers all pages and combines text and type", async () => {
  const app = harness();
  app.apiRequest = async url => url === "/next"
    ? {results: [{id: 2, document_type: "invoice", deal_title: "Расчёт"}]}
    : {results: [{id: 1, document_type: "realization", title: "Расчет"}], next: "/next"};
  const records = await app.fetchSettlementRecords("documents", 3);
  app.companySettlementDocuments = records.map(item => app.normalizeCompanySettlementDocument(item));
  app.settlementQuery = " РАСЧЕТ ";
  assert.equal(app.filteredSettlementDocuments.length, 2);
  app.settlementType = "invoice";
  assert.equal(app.filteredSettlementDocuments[0].id, 2);
  app.resetCompanySettlementState();
  assert.equal(app.settlementQuery, "");
  assert.equal(app.settlementType, "");
});

test("allocation matches currencies and contracts, with a partial payment limit", () => {
  const app = harness();
  app.$nextTick = () => {};
  const payment = {id: 1, canAllocateAsSource: true, currency: "RUB", contractId: 7, openAmount: 125.5};
  const act = {id: 2, canAllocateAsTarget: true, currency: "RUB", contractId: 7, openAmount: 200};
  app.companySettlementDocuments = [payment, act, {...payment, id: 3, contractId: 8},
    {...payment, id: 4, currency: "USD"}, {...payment, id: 5, contractId: null}];
  app.openSettlementAllocation(act);
  assert.deepEqual(app.companySettlementSourceDocuments().map(item => item.id), [1, 5]);
  app.companySettlementAllocationForm.sourceDocumentId = 1;
  app.syncAllocationAmount();
  assert.equal(app.companySettlementAllocationForm.amount, "125.50");
  app.companySettlementAllocationForm.sourceDocumentId = null;
  app.syncAllocationAmount();
  assert.equal(app.companySettlementAllocationForm.amount, "");
});

test("an act based on an invoice preserves the lines without editing the invoice", async () => {
  const app = harness();
  app.editingDealId = 8;
  app.forms.deals.amount = 5000;
  app.ensureOwnCompaniesLoaded = async () => {};
  app.loadDealDocumentGeneratorContracts = async () => {
    app.dealDocumentGeneratorContracts = [{id: 1, hourlyRate: 500}];
  };
  const item = {description: "Монтаж", quantity: "1", price: "750", unit: "шт"};
  const source = {originalName: "Счёт 103", generatorPayload: {executor_company_id: 4, contract_id: null, items: [item]}};
  await app.openDealDocumentGenerator("act", source);
  assert.equal(app.dealDocumentGeneratorMeta.endpoint, "/api/v1/deal-documents/generate-act/");
  assert.equal(app.buildDealActGeneratorPayload().contract, null);
  assert.equal(app.dealActGeneratorTotal, 750);
  app.dealActGeneratorForm.items[0].price = "800";
  assert.equal(item.price, "750");
});

test("line totals match decimal half-even rounding before summation", () => {
  const app = harness();
  app.dealActGeneratorForm.items = ["2,01", "2,01", "2,03"].map(price => ({quantity: "0,5", price}));
  assert.equal(app.dealActGeneratorTotal, 3.02);
});

test("new documents use contract currency, edited documents keep their original currency", () => {
  const app = harness();
  app.dealDocumentGeneratorContracts = [{id: 7, currency: "KZT"}];
  app.hydrateDealDocumentGeneratorForm({contract_id: 7, currency: "USD"});
  assert.equal(app.dealActGeneratorCurrency, "KZT");
  app.dealDocumentGeneratorMode = "edit";
  assert.equal(app.dealActGeneratorCurrency, "USD");
});

test("currency rows prefer individual balances to a combined amount", () => {
  const app = harness();
  const by_currency = {USD: {balance: 100}, KZT: {balance: 200}};
  assert.equal(app.settlementCurrencyRows({balance: 300, by_currency}, "USD"), by_currency);
  assert.equal(app.settlementCurrencyRows({balance: 50}, "KZT").KZT.balance, 50);
});
