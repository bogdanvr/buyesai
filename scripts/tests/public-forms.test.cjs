const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../../assets/js/main.js'), 'utf8');

function page(submitBuyesForm) {
    let component;
    vm.runInNewContext(source, {
        Vue: { createApp(options) { component = options; return { mount() {} }; } },
        document: { getElementById: () => ({ focus() {} }) },
        window: { submitBuyesForm },
    });
    const app = Object.assign(component.data(), component.methods);
    for (const [name, get] of Object.entries(component.computed)) {
        Object.defineProperty(app, name, { get });
    }
    return app;
}

test('audit rejects partial numbers, accepts just a phone and prevents a second submission', async () => {
    const calls = [];
    const app = page(async (type, payload) => calls.push({ type, payload }));
    app.phone = '+7 (999)';
    await app.submitHeroForm();
    assert.equal(calls.length, 0);
    app.phone = app.formatPhone('89000000001');
    await app.submitHeroForm();
    assert.equal(calls.length, 0);
    app.heroConsent = true;
    await Promise.all([app.submitHeroForm(), app.submitHeroForm()]);
    await app.submitHeroForm();
    assert.equal(app.sent, true);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].type, 'hero');
    assert.equal(calls[0].payload.phone, '+7 (900) 000-00-01');
    assert.equal(calls[0].payload.direction, '');
});

test('failed audit keeps the optional details for retry', async () => {
    let attempts = 0;
    const app = page(async (type, payload) => {
        if (++attempts === 1) throw Error('offline');
        assert.equal(payload.company, 'Альфа');
        assert.equal(payload.direction, 'Маркетинг');
    });
    app.phone = app.formatPhone('89000000002');
    app.heroConsent = true;
    app.company = 'Альфа';
    app.direction = 'Маркетинг';
    await app.submitHeroForm();
    assert.equal(app.heroError, true);
    assert.equal(app.sent, false);
    await app.submitHeroForm();
    assert.equal(app.sent, true);
    assert.equal(app.heroError, false);
});

test('only calculator enquiries attach the selected estimate', () => {
    const app = page();
    app.$nextTick = () => {};
    app.volume = 5000;
    app.minutes = 10;
    app.share = 30;
    app.openDiscuss('Проверить расчёт на аудите', true);
    assert.equal(app.estimate.hours, '250');
    assert.equal(app.estimate.operations, 5000);
    app.openDiscuss('Обсудить проект');
    assert.equal(app.estimate, null);
});
