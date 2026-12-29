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

function settlementEditor() {
  const app = harness();
  app.editingCompanyId = 41;
  app.datasets.companies = [{id: 5, companyType: "own", name: "Студия"}];
  app.datasets.deals = [{id: 7, clientId: 41, title: "Работы в ноябре", amount: 19000}];
  app.companySettlementContracts = [{id: 9, hourlyRate: 1000, currency: "RUB"}];
  app.toggleCompanySettlementDocumentForm();
  app.companySettlementDocumentForm.dealId = 7;
  app.$nextTick = fn => fn();
  return app;
}

for (const [type, endpoint] of [["invoice", "generate-invoice"], ["realization", "generate-act"]]) {
  test(`company journal creates a single ${type} using the selected deal`, async () => {
    const app = settlementEditor();
    app.forms.deals.title = "Другая сделка";
    app.forms.deals.amount = 999;
    app.companySettlementDocumentForm.documentType = type;
    assert.equal(app.settlementGenerateMode, true);
    await app.openSettlementGenerator();
    assert.equal(app.showDealActGenerator, true);
    assert.equal(app.dealActGeneratorTotal, 19000);
    app.dealActGeneratorForm.documentDate = "2026-03-10";
    app.dealActGeneratorForm.dueDate = "2026-03-20";
    const requests = [];
    app.apiRequest = async (url, opts) => {
      requests.push({url, ...opts});
      return {id: 27, settlement_document_id: 38};
    };
    let refreshed = 0;
    app.loadCompanySettlements = async () => { refreshed++; };
    await app.generateDealDocumentFromGenerator();
    assert.equal(requests.length, 1);
    const {url, method, body} = requests[0];
    assert.equal(url, `/api/v1/deal-documents/${endpoint}/`);
    assert.equal(method, "POST");
    assert.equal(body.deal, 7);
    assert.equal(body.contract, 9);
    assert.equal(body.executor_company, 5);
    assert.equal(body.document_date, "2026-03-10");
    assert.equal(body.due_date, "2026-03-20");
    assert.equal(body.items[0].description, "Работы в ноябре");
    assert.equal(app.editingDealId, null);
    assert.equal(app.showDealActGenerator, false);
    assert.equal(app.showCompanySettlementDocumentForm, false);
    assert.equal(refreshed, 1);
  });
}

test("company generator rejects a different company and retains manual registration", async () => {
  const app = settlementEditor();
  app.datasets.deals[0].clientId = 42;
  await app.openSettlementGenerator();
  assert.equal(app.showDealActGenerator, false);
  assert.match(app.modalErrorMessage, /сделку/);
  app.registerExistingDocument = true;
  app.companySettlementDocumentForm.dealId = null;
  app.companySettlementDocumentForm.amount = "200";
  let request;
  app.apiRequest = async (url, opts) => { request = {url, ...opts}; return {id: 28}; };
  app.loadCompanySettlements = async () => {};
  await app.createCompanySettlementDocument();
  assert.equal(request.url, "/api/v1/settlements/documents/");
  assert.equal(request.body.deal, null);
});

test("email draft uses the attached deal document, not the settlement record", async () => {
  const app = settlementEditor();
  const row = app.normalizeCompanySettlementDocument({id: 38, deal: 7, deal_document_id: 27});
  app.closeModal = () => { app.editingCompanyId = null; };
  let draft;
  app.openCommunicationsSection = async options => { draft = options; };
  await app.openCommunicationsFromDealDocument({id: row.dealDocumentId}, row);
  assert.equal(draft.companyId, 41);
  assert.equal(draft.dealId, 7);
  assert.equal(draft.composeMode, "email");
  assert.equal(draft.preselectedDocumentKeys[0], "deal:27");
});
