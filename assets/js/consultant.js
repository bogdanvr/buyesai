(() => {
    const { createApp, nextTick } = Vue;
    const root = document.getElementById('consultant');

    if (!root) {
        return;
    }

    const tokenUrl = root.dataset.tokenUrl || '/api/chat/token';
    const connectTimeoutMs = 10000;
    const replyTimeoutMs = 45000;
    const unavailableMessage = 'Сейчас не получается получить ответ консультанта. Попробуйте ещё раз или оставьте контакты.';

    createApp({
        delimiters: ['[[', ']]'],
        data() {
            return {
                isOpen: false,
                isTyping: false,
                hasOpened: false,
                unreadCount: 0,
                input: '',
                messages: [],
                quickReplies: [
                    'Нужна AI-стратегия продаж',
                    'Хотим автоматизировать поддержку',
                    'Интересует аудит данных',
                    'Оставить контакты',
                ],
                leadForm: {
                    name: '',
                    phone: '',
                    company: '',
                    comment: '',
                },
                leadSending: false,
                leadSent: false,
                leadConsent: false,
                leadTriedSubmit: false,
                showLeadForm: false,
                messageCounter: 0,
                nudgeTimer: null,
                ws: null,
                wsConnected: false,
                wsConnecting: false,
                wsConnectingPromise: null,
                replyTimer: null,
                pendingBotReplies: 0,
                pendingLocalMessages: [],
                historyLoaded: false,
                tokenUrl,
            };
        },
        computed: {
            leadPhoneDigits() {
                return (this.leadForm.phone || '').replace(/\D/g, '');
            },
            isLeadNameValid() {
                return !!(this.leadForm.name || '').trim();
            },
            isLeadPhoneValid() {
                return this.leadPhoneDigits.length === 11;
            },
            isLeadFormValid() {
                return this.isLeadNameValid && this.isLeadPhoneValid;
            },
            leadSubmitLabel() {
                if (this.leadSent) return 'Заявка отправлена';
                return this.leadSending ? 'Отправляем...' : 'Получить консультацию';
            },
        },
        methods: {
            toggleOpen() {
                this.isOpen = !this.isOpen;
                if (this.isOpen) {
                    this.handleOpen();
                }
            },
            handleOpen() {
                this.unreadCount = 0;
                if (!this.hasOpened) {
                    this.hasOpened = true;
                    if (window.BuyesTracker && typeof window.BuyesTracker.trackEvent === 'function') {
                        window.BuyesTracker.trackEvent('chat_opened', {
                            page_url: window.location.href,
                        }).catch(function () {});
                    }
                }
                this.scrollToBottom();
            },
            close() {
                this.isOpen = false;
            },
            formatPhone(raw) {
                let digits = (raw || '').replace(/\D/g, '');

                if (digits.startsWith('8')) digits = '7' + digits.slice(1);
                if (!digits.startsWith('7')) digits = '7' + digits;

                digits = digits.slice(0, 11);

                let res = '+7';
                if (digits.length > 1) res += ' (' + digits.slice(1, 4);
                if (digits.length >= 5) res += ') ' + digits.slice(4, 7);
                if (digits.length >= 8) res += '-' + digits.slice(7, 9);
                if (digits.length >= 10) res += '-' + digits.slice(9, 11);

                return res;
            },
            onLeadPhoneFocus() {
                if (!this.leadForm.phone) {
                    this.leadForm.phone = '+7';
                }
            },
            onLeadPhoneInput(e) {
                this.leadForm.phone = this.formatPhone(e.target.value);
            },
            createMessage(from, text) {
                this.messageCounter += 1;
                return {
                    id: this.messageCounter,
                    from,
                    text,
                    time: this.getTimeLabel(),
                };
            },
            getTimeLabel() {
                return new Date().toLocaleTimeString('ru-RU', {
                    hour: '2-digit',
                    minute: '2-digit',
                });
            },
            pushMessage(from, text, options = {}) {
                if (!text) return;
                this.messages.push(this.createMessage(from, text));
                if (!this.isOpen && !options.silent && from === 'bot') {
                    this.unreadCount += 1;
                }
                this.scrollToBottom();
            },
            scrollToBottom() {
                nextTick(() => {
                    const body = this.$refs.body;
                    if (!body) return;
                    body.scrollTop = body.scrollHeight;
                });
            },
            sendQuick(text) {
                this.sendMessage(text, { fromQuick: true });
            },
            sendMessage(text, options = {}) {
                const messageText = (typeof text === 'string' ? text : this.input).trim();
                if (!messageText || this.isTyping) return;

                if (window.BuyesTracker && typeof window.BuyesTracker.trackEvent === 'function') {
                    window.BuyesTracker.trackEvent('first_message_sent', {
                        page_url: window.location.href,
                        message: messageText,
                    }).catch(function () {});
                }

                this.pushMessage('user', messageText);
                if (!this.historyLoaded) {
                    this.pendingLocalMessages.push(messageText);
                }
                if (!options.fromQuick) {
                    this.input = '';
                }
                if (this.quickReplies.length) {
                    this.quickReplies = [];
                }
                this.handleBotReply(messageText);
            },
            async handleBotReply(text) {
                const lower = text.toLowerCase();
                const wantsContact =
                    lower.includes('контакт') || lower.includes('заявк') || lower.includes('связ');
                if (wantsContact) {
                    this.showLeadForm = true;
                }
                this.isTyping = true;
                try {
                    await this.sendWsMessage(text);
                } catch (error) {
                    this.finishBotReply();
                    this.showLeadForm = true;
                    this.pushMessage('bot', unavailableMessage);
                }
            },
            async ensureSocket() {
                if (this.wsConnected && this.ws && this.ws.readyState === WebSocket.OPEN) return;
                if (this.wsConnectingPromise) {
                    return this.wsConnectingPromise;
                }
                this.wsConnecting = true;
                const controller = new AbortController();
                let timer;
                let socket = null;
                const attempt = new Promise((resolve, reject) => {
                    const failConnection = (error) => {
                        controller.abort();
                        if (socket && this.ws === socket) {
                            this.closeSocket();
                        }
                        reject(error);
                    };
                    timer = setTimeout(() => failConnection(new Error('ws_connect_timeout')), connectTimeoutMs);
                    (async () => {
                        try {
                            const response = await fetch(this.tokenUrl, {
                                method: 'GET',
                                credentials: 'same-origin',
                                signal: controller.signal,
                            });
                            if (!response.ok) throw new Error('token_request_failed');
                            const data = await response.json();
                            if (controller.signal.aborted) return;
                            if (!data.ws_url || !data.token) throw new Error('token_missing');
                            const url = data.ws_url.includes('?')
                                ? `${data.ws_url}&token=${encodeURIComponent(data.token)}`
                                : `${data.ws_url}?token=${encodeURIComponent(data.token)}`;
                            socket = new WebSocket(url);
                            this.ws = socket;
                            socket.onopen = () => {
                                if (this.ws !== socket) return;
                                this.wsConnected = true;
                                resolve();
                            };
                            socket.onmessage = (event) => {
                                if (this.ws === socket) this.handleWsMessage(event);
                            };
                            socket.onerror = () => {
                                if (this.ws !== socket) return;
                                this.failBotReply();
                                failConnection(new Error('ws_error'));
                            };
                            socket.onclose = () => {
                                if (this.ws !== socket) return;
                                this.ws = null;
                                this.wsConnected = false;
                                this.failBotReply();
                                reject(new Error('ws_closed'));
                            };
                        } catch (error) {
                            failConnection(error);
                        }
                    })();
                });
                this.wsConnectingPromise = attempt;
                try {
                    await attempt;
                } finally {
                    clearTimeout(timer);
                    if (this.wsConnectingPromise === attempt) {
                        this.wsConnectingPromise = null;
                        this.wsConnecting = false;
                    }
                }
            },
            closeSocket() {
                const socket = this.ws;
                this.ws = null;
                this.wsConnected = false;
                if (socket) socket.close();
            },
            finishBotReply() {
                clearTimeout(this.replyTimer);
                this.replyTimer = null;
                this.pendingBotReplies = 0;
                this.isTyping = false;
            },
            failBotReply() {
                if (!this.pendingBotReplies) return;
                this.finishBotReply();
                this.showLeadForm = true;
                this.pushMessage('bot', unavailableMessage);
            },
            restoreHistory(items) {
                const restored = [];
                let counter = 0;
                items.forEach(item => {
                    if (!item || typeof item.text !== 'string') return;
                    const text = item.text.trim();
                    if (!text) return;
                    const role = item.role === 'assistant' ? 'bot' : 'user';
                    counter += 1;
                    restored.push({
                        id: counter,
                        from: role,
                        text,
                        time: this.getTimeLabel(),
                    });
                });

                this.messages = restored;
                this.messageCounter = counter;
                this.unreadCount = 0;
                this.historyLoaded = true;

                if (this.pendingLocalMessages.length) {
                    this.pendingLocalMessages.forEach(text => {
                        const last = this.messages[this.messages.length - 1];
                        if (last && last.from === 'user' && last.text === text) {
                            return;
                        }
                        this.pushMessage('user', text, { silent: true });
                    });
                    this.pendingLocalMessages = [];
                }

                this.scrollToBottom();
            },
            handleWsMessage(event) {
                let reply = '';
                if (typeof event.data === 'string') {
                    try {
                        const parsed = JSON.parse(event.data);
                        if (parsed && parsed.type === 'history' && Array.isArray(parsed.messages)) {
                            this.restoreHistory(parsed.messages);
                            return;
                        }
                        if (parsed && parsed.type === 'error') {
                            this.failBotReply();
                            return;
                        }
                        if (parsed && ['ping', 'pong', 'typing', 'ack', 'connected'].includes(parsed.type)) {
                            return;
                        }
                        if (parsed && typeof parsed.text === 'string') {
                            reply = parsed.text;
                        } else if (parsed && typeof parsed.message === 'string') {
                            reply = parsed.message;
                        } else if (typeof parsed === 'string') {
                            reply = parsed;
                        }
                    } catch (e) {
                        reply = event.data;
                    }
                }
                if (reply.trim()) {
                    this.pushMessage('bot', reply);
                    this.finishBotReply();
                }
            },
            async sendWsMessage(text) {
                await this.ensureSocket();
                if (!this.wsConnected || !this.ws || this.ws.readyState !== WebSocket.OPEN) {
                    throw new Error('ws_not_open');
                }
                const payload = JSON.stringify({ text });
                this.pendingBotReplies = 1;
                this.replyTimer = setTimeout(() => {
                    this.failBotReply();
                    this.closeSocket();
                }, replyTimeoutMs);
                this.ws.send(payload);
            },
            async submitLead() {
                if (this.leadSending || this.leadSent) return;
                this.leadTriedSubmit = true;
                if (!this.leadConsent) return;
                if (!this.isLeadFormValid) {
                    return;
                }
                this.leadSending = true;
                try {
                    await window.submitBuyesForm('consultant_lead', {
                        consent: this.leadConsent,
                        topic: 'Заявка из чата',
                        ...this.leadForm,
                        message: this.leadForm.comment || '',
                    });
                    this.leadSent = true;
                    this.pushMessage('bot', 'Спасибо! Мы получили заявку и свяжемся с вами в ближайшее рабочее время.');
                    this.showLeadForm = false;
                } catch (error) {
                    this.pushMessage('bot', 'Не удалось отправить заявку. Проверьте соединение и попробуйте ещё раз.');
                    // eslint-disable-next-line no-console
                    console.error(error);
                } finally {
                    this.leadSending = false;
                }
            },
            scheduleNudge() {
                this.nudgeTimer = setTimeout(() => {
                    if (!this.isOpen && !this.hasOpened) {
                        this.pushMessage('bot', 'Могу быстро подсказать, где AI даст максимальный эффект. Напишите пару слов о вашей задаче.');
                    }
                }, 12000);
            },
        },
        mounted() {
            this.pushMessage('bot', 'Здравствуйте! Я онлайн-консультант BUYES AI. Чем могу помочь?', { silent: true });
            this.scheduleNudge();
        },
        beforeUnmount() {
            this.finishBotReply();
            this.closeSocket();
            if (this.nudgeTimer) {
                clearTimeout(this.nudgeTimer);
            }
        },
    }).mount(root);
})();
