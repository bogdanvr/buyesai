const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../../assets/js/consultant.js'), 'utf8');

function harness({ fetch } = {}) {
    let component;
    let now = 0;
    let nextTimer = 0;
    const timers = new Map();
    const sockets = [];
    class Socket {
        static OPEN = 1;
        constructor() {
            this.readyState = 0;
            this.sent = [];
            sockets.push(this);
        }
        open() {
            this.readyState = 1;
            this.onopen();
        }
        send(payload) { this.sent.push(JSON.parse(payload)); }
        close() {
            this.readyState = 3;
            this.onclose?.({ code: 1000 });
        }
        receive(payload) {
            this.onmessage({ data: typeof payload === 'string' ? payload : JSON.stringify(payload) });
        }
    }
    vm.runInNewContext(source, {
        Vue: { createApp: options => { component = options; return { mount() {} }; }, nextTick: callback => callback() },
        document: { getElementById: () => ({ dataset: {} }), cookie: '' },
        window: { location: { href: 'https://buyes.pro/', pathname: '/', search: '' } },
        WebSocket: Socket,
        AbortController,
        URLSearchParams,
        fetch: fetch || (async () => ({ ok: true, json: async () => ({ ws_url: 'wss://chat.buyes.pro/ws/chat', token: 'test' }) })),
        setTimeout: (callback, delay) => { timers.set(++nextTimer, { callback, at: now + delay }); return nextTimer; },
        clearTimeout: id => timers.delete(id),
    });
    const app = Object.assign(component.data(), { $refs: {} });
    for (const [name, method] of Object.entries(component.methods)) app[name] = method.bind(app);
    async function flush() { for (let i = 0; i < 10; i++) await Promise.resolve(); }
    return {
        app, sockets, timers, component, flush,
        async advance(milliseconds) {
            now += milliseconds;
            for (const [id, timer] of [...timers]) {
                if (timer.at <= now && timers.delete(id)) timer.callback();
            }
            await flush();
        },
        async send(text = 'Здравствуйте') {
            app.sendMessage(text);
            await flush();
            sockets.at(-1).open();
            await flush();
            return sockets.at(-1);
        },
    };
}

test('assistant response completes typing and cancels the watchdog', async () => {
    const h = harness();
    const socket = await h.send();
    assert.equal(socket.sent[0].text, 'Здравствуйте');
    assert.equal(h.app.isTyping, true);
    socket.receive({ type: 'assistant', text: 'Здравствуйте! Чем помочь?' });
    assert.equal(h.app.isTyping, false);
    assert.equal(h.app.pendingBotReplies, 0);
    assert.equal(h.app.messages.at(-1).text, 'Здравствуйте! Чем помочь?');
    await h.advance(45000);
    assert.equal(h.app.messages.length, 2);
});

test('a silent server stops typing after the reply deadline', async () => {
    const h = harness();
    const socket = await h.send();
    await h.advance(44999);
    assert.equal(h.app.isTyping, true);
    await h.advance(1);
    assert.equal(h.app.isTyping, false);
    assert.equal(h.app.showLeadForm, true);
    assert.equal(h.app.pendingBotReplies, 0);
    assert.equal(socket.readyState, 3);
    assert.match(h.app.messages.at(-1).text, /не получается получить ответ/);
});

test('1011 or authentication closure stops typing and permits a fresh connection', async () => {
    const h = harness();
    const socket = await h.send();
    socket.onclose({ code: 1011 });
    assert.equal(h.app.isTyping, false);
    assert.equal(h.app.ws, null);
    const count = h.app.messages.length;
    await h.advance(45000);
    assert.equal(h.app.messages.length, count);
    h.app.sendMessage('Повторить');
    await h.flush();
    assert.equal(h.sockets.length, 2);
});

test('server error frames stop typing without exposing internal errors', async () => {
    const h = harness();
    const socket = await h.send();
    socket.receive({ type: 'error', text: 'Internal credentials or database error' });
    assert.equal(h.app.isTyping, false);
    assert.equal(h.app.messages.some(message => message.text.includes('credentials')), false);
});

test('history and service frames do not count as the pending answer', async () => {
    const h = harness();
    const socket = await h.send();
    socket.receive({ type: 'history', messages: [] });
    socket.receive({ type: 'pong' });
    assert.equal(h.app.isTyping, true);
    assert.equal(h.app.pendingBotReplies, 1);
    socket.receive({ type: 'assistant', text: 'Ответ' });
    assert.equal(h.app.isTyping, false);
});

test('a token request that never resolves is bounded and can be retried', async () => {
    let requestCount = 0;
    const h = harness({ fetch: () => { requestCount++; return new Promise(() => {}); } });
    h.app.sendMessage('Первый запрос');
    await h.advance(10000);
    assert.equal(h.app.isTyping, false);
    assert.equal(h.app.wsConnecting, false);
    assert.equal(h.app.wsConnectingPromise, null);
    h.app.sendMessage('Второй запрос');
    await h.flush();
    assert.equal(requestCount, 2);
});

test('socket connection deadline and early closure both release the UI', async () => {
    for (const closeEarly of [false, true]) {
        const h = harness();
        h.app.sendMessage('Сообщение');
        await h.flush();
        if (closeEarly) h.sockets[0].close();
        else await h.advance(10000);
        await h.flush();
        assert.equal(h.app.isTyping, false);
        assert.equal(h.app.wsConnectingPromise, null);
    }
});

test('messages cannot overlap while one answer is pending', async () => {
    const h = harness();
    const socket = await h.send();
    h.app.sendMessage('Второе сообщение');
    await h.flush();
    assert.equal(socket.sent.length, 1);
    assert.equal(h.app.messages.length, 1);
});

test('a send error is handled without leaving a pending reply', async () => {
    const h = harness();
    h.app.sendMessage('Сообщение');
    await h.flush();
    h.sockets[0].send = () => { throw new Error('closed while sending'); };
    h.sockets[0].open();
    await h.flush();
    assert.equal(h.app.isTyping, false);
    assert.equal(h.app.pendingBotReplies, 0);
    assert.equal(h.app.replyTimer, null);
});

test('unmount closes the socket and clears the reply timer', async () => {
    const h = harness();
    const socket = await h.send();
    h.component.beforeUnmount.call(h.app);
    assert.equal(socket.readyState, 3);
    assert.equal(h.timers.size, 0);
});
