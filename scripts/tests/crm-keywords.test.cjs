const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

function harness() {
    let component;
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../../assets/js/crm-app.js'), 'utf8'), {
        Vue: { createApp(options) { component = options; return { config: { compilerOptions: {} }, mount() {} }; } },
        document: { getElementById: () => ({ dataset: {}, innerHTML: '' }) },
        window: {},
    });
    const app = component.data();
    for (const [name, method] of Object.entries(component.methods)) app[name] = method.bind(app);
    const calls = [];
    app.apiRequest = async (url, options) => {
        calls.push({ url, options });
        return options?.method === 'POST' ? { id: 7, seed: app.keywordForm.seed, result: {} } : { results: [], next: null };
    };
    return { app, calls };
}

test('submits regional Wordstat parameters, decimal CPC and zero economics without losing zero', async () => {
    const { app, calls } = harness();
    Object.assign(app.keywordForm, { seed: 'CRM', regions: '213, 2', queriesText: 'CRM цена;12,5\nCRM завод;0', average_order_value: '0', margin_percent: '0', conversion_percent: '0' });
    await app.analyzeKeywordForm();
    const body = JSON.parse(JSON.stringify(calls[0].options.body));
    assert.deepEqual(body.regions, [213, 2]);
    assert.deepEqual(body.queries, [{ phrase: 'CRM цена', cpc: 12.5 }, { phrase: 'CRM завод', cpc: 0 }]);
    assert.equal(body.average_order_value, 0);
    assert.equal(body.margin_percent, 0);
    assert.equal(body.conversion_percent, 0);
    assert.equal(app.keywordAnalysis.id, 7);
    assert.equal(app.keywordBusy, false);
    assert.equal(app.keywordError, '');
});

test('invalid CPC and region codes never reach the API', async () => {
    for (const fields of [{ queriesText: 'CRM;NaN' }, { queriesText: 'CRM;-1' }, { queriesText: 'CRM;10;20' }, { regions: 'Москва' }]) {
        const { app, calls } = harness();
        Object.assign(app.keywordForm, { seed: 'CRM', ...fields });
        await app.analyzeKeywordForm();
        assert.equal(calls.length, 0);
        assert.ok(app.keywordError);
        assert.equal(app.keywordBusy, false);
    }
});

test('duplicate clicks cannot start concurrent provider calls', async () => {
    const { app } = harness();
    let finish;
    let posts = 0;
    app.apiRequest = async (url, options) => {
        if (options?.method === 'POST') {
            posts++;
            return new Promise(resolve => { finish = resolve; });
        }
        return { results: [], next: null };
    };
    const pending = app.analyzeKeywordForm();
    await app.analyzeKeywordForm();
    assert.equal(posts, 1);
    finish({ id: 1 });
    await pending;
    assert.equal(app.keywordBusy, false);
});

test('failed provider request preserves the previous saved result and releases the form', async () => {
    const { app } = harness();
    app.keywordAnalysis = { id: 12 };
    app.apiRequest = async () => { throw new Error('Wordstat недоступен'); };
    await app.analyzeKeywordForm();
    assert.equal(app.keywordAnalysis.id, 12);
    assert.equal(app.keywordBusy, false);
    assert.equal(app.keywordError, 'Wordstat недоступен');
});

test('opening history restores parameters and CPC, and supports subsequent pagination', async () => {
    const { app } = harness();
    app.apiRequest = async () => ({ id: 2, seed: 'ERP', inputs: { business: 'Заводы', regions: [213], limit: 60, queries: [{ phrase: 'ERP цена', cpc: 0 }], average_order_value: 0 } });
    await app.openKeywordAnalysis(2);
    assert.equal(app.keywordForm.regions, '213');
    assert.equal(app.keywordForm.queriesText, 'ERP цена;0');
    assert.equal(app.keywordForm.average_order_value, 0);
    assert.equal(app.keywordForm.conversion_percent, '');
    assert.equal(app.keywordDetailBusy, false);
    app.keywordHistory = [{ id: 2 }];
    app.keywordHistoryNext = '/api/v1/keyword-analyses/?page=2';
    app.apiRequest = async url => {
        assert.equal(url, app.keywordHistoryNext);
        return { results: [{ id: 1 }], next: null };
    };
    await app.loadKeywordHistory(true);
    assert.deepEqual(JSON.parse(JSON.stringify(app.keywordHistory)), [{ id: 2 }, { id: 1 }]);
    assert.equal(app.keywordHistoryNext, '');
});
