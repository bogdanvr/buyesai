const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.join(__dirname, '../..');
const runtime = {};
vm.runInNewContext(fs.readFileSync(path.join(root, 'assets/js/vendor/vue.global.prod.js'), 'utf8'), runtime);
const template = fs.readFileSync(path.join(root, 'crm/templates/crm.html'), 'utf8');
const innInput = template.match(/<input\s+v-if="isCompanySummaryEditing\('inn'\)"[\s\S]*?\/>/)[0];
const renderInnInput = runtime.Vue.compile(innInput);

function harness() {
    let component;
    vm.runInNewContext(fs.readFileSync(path.join(root, 'assets/js/crm-app.js'), 'utf8'), {
        Vue: { createApp(options) { component = options; return { config: { compilerOptions: {} }, mount() {} }; } },
        document: { getElementById: () => ({ dataset: {}, innerHTML: '' }) },
        window: {},
    });
    const app = component.data();
    for (const [name, method] of Object.entries(component.methods)) app[name] = method.bind(app);
    app.activeSection = 'companies';
    app.showModal = true;
    app.startCompanySummaryEdit('inn');
    const calls = { saves: 0, closes: 0 };
    app.createItem = async () => { calls.saves++; app.showModal = false; };
    app.closeModal = () => { calls.closes++; app.showModal = false; };
    return { app, calls, render: () => renderInnInput(app, []) };
}

function keyEvent(key) {
    return {
        key,
        target: { tagName: 'INPUT' },
        defaultPrevented: false,
        preventDefault() { this.defaultPrevented = true; },
    };
}

test('mobile blur after three or four digits keeps the INN editor open for continued typing', async () => {
    for (const prefix of ['770', '7701']) {
        const { app, calls, render } = harness();
        for (const digit of prefix) {
            await app.handleGlobalKeydown(keyEvent(digit));
            render().props['onUpdate:modelValue'](app.forms.companies.inn + digit);
        }
        render().props.onBlur({ type: 'blur', relatedTarget: null });
        assert.equal(render().type, 'input');
        assert.equal(app.forms.companies.inn, prefix);
        render().props['onUpdate:modelValue']('7701234567');
        assert.equal(app.forms.companies.inn, '7701234567');
        assert.equal(app.showModal, true);
        assert.deepEqual(calls, { saves: 0, closes: 0 });
    }
});

test('INN uses a numeric keyboard and preserves leading zeroes and 12-digit values', () => {
    const { app, render } = harness();
    assert.equal(render().props.type, 'text');
    assert.equal(render().props.inputmode, 'numeric');
    for (const value of ['0123456789', '012345678901']) {
        render().props['onUpdate:modelValue'](value);
        render().props.onBlur({ type: 'blur', relatedTarget: null });
        assert.equal(app.forms.companies.inn, value);
        assert.equal(render().type, 'input');
    }
});

test('moving focus to another control finishes INN editing and keeps the company form open', () => {
    const { app, calls, render } = harness();
    render().props['onUpdate:modelValue']('7701');
    render().props.onBlur({ type: 'blur', relatedTarget: { tagName: 'BUTTON' } });
    assert.equal(app.companySummaryEditingField, '');
    assert.notEqual(render().type, 'input');
    assert.equal(app.forms.companies.inn, '7701');
    assert.equal(app.showModal, true);
    assert.deepEqual(calls, { saves: 0, closes: 0 });
});

test('Enter and Escape handled by the INN field do not save or close the company form', async () => {
    for (const key of ['Enter', 'Escape']) {
        const { app, calls, render } = harness();
        const event = keyEvent(key);
        for (const handler of render().props.onKeydown) handler(event);
        await app.handleGlobalKeydown(event);
        assert.equal(app.companySummaryEditingField, '');
        assert.equal(event.defaultPrevented, true);
        assert.equal(app.showModal, true);
        assert.deepEqual(calls, { saves: 0, closes: 0 });
    }
});

test('unhandled modal shortcuts still save with Enter and close with Escape', async () => {
    const enter = harness();
    await enter.app.handleGlobalKeydown(keyEvent('Enter'));
    assert.deepEqual(enter.calls, { saves: 1, closes: 0 });
    const escape = harness();
    await escape.app.handleGlobalKeydown(keyEvent('Escape'));
    assert.deepEqual(escape.calls, { saves: 0, closes: 1 });
});
