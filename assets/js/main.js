const { createApp } = Vue;

createApp({
    // Options API
    delimiters: ['[[', ']]'],
    data() {
        return {
            name: '',
            phone: '',
            company: '',
            direction: '',
            heroError: false,
            isSending: false,
            sent: false,
            heroConsent: false,
            heroTriedSubmit: false,
            companySuggestions: [],
            isCompanySuggesting: false,
            companySuggestTimer: null,
            companyAutoBlurTimer: null,
            companySuggestAbort: null,
            companySuggestionsOpen: false,
            companyBlurTimer: null,
            isCompanySuggestionInteracting: false,
            companySuggestionPointerStartY: null,
            companySuggestionPointerMoved: false,
            pendingCompanySuggestion: null,
            lastCompanySuggestionSelectionKey: '',
            lastCompanySuggestionSelectionAt: 0,
            selectedCompanyData: null,
            activeCase: 'sales',
            volume: 1000,
            minutes: 10,
            share: 30,
            estimate: null,
            planError: false,
            discussError: false,
            discussTopic: '',
            PlanForm: {
                name: '',
                phone: '',
                company: '',
                comment: '',
            },
            isSendingPlan: false,
            planSent: false,
            planConsent: false,
            planTriedSubmit: false,
            discussForm: {
                name: '',
                phone: '',
                company: '',
                comment: '',
            },
            discussCompanySuggestions: [],
            isDiscussCompanySuggesting: false,
            discussCompanySuggestTimer: null,
            discussCompanyAutoBlurTimer: null,
            discussCompanySuggestAbort: null,
            discussCompanySuggestionsOpen: false,
            discussCompanyBlurTimer: null,
            isDiscussCompanySuggestionInteracting: false,
            discussCompanySuggestionPointerStartY: null,
            discussCompanySuggestionPointerMoved: false,
            pendingDiscussCompanySuggestion: null,
            lastDiscussCompanySuggestionSelectionKey: '',
            lastDiscussCompanySuggestionSelectionAt: 0,
            selectedDiscussCompanyData: null,
            isSendingDiscuss: false,
            discussSent: false,
            discussConsent: false,
            discussTriedSubmit: false,
            outsideClickHandler: null,

        };
    },
    mounted() {
        this.outsideClickHandler = (event) => {
            this.handleOutsideClick(event);
        };
        document.addEventListener('click', this.outsideClickHandler);
        const {page, topic} = document.getElementById('app').dataset;
        if (page === 'case' || page === 'solution') {
            this.track(page + '_viewed', topic);
        }
        this.$refs.heroForm?.addEventListener('input', () => this.track('form_started', 'hero'), { once: true });
    },
    beforeUnmount() {
        if (this.outsideClickHandler) {
            document.removeEventListener('click', this.outsideClickHandler);
        }
        if (this.companySuggestTimer) {
            clearTimeout(this.companySuggestTimer);
        }
        if (this.companyBlurTimer) {
            clearTimeout(this.companyBlurTimer);
        }
        if (this.companyAutoBlurTimer) {
            clearTimeout(this.companyAutoBlurTimer);
        }
        if (this.discussCompanySuggestTimer) {
            clearTimeout(this.discussCompanySuggestTimer);
        }
        if (this.discussCompanyAutoBlurTimer) {
            clearTimeout(this.discussCompanyAutoBlurTimer);
        }
        if (this.discussCompanyBlurTimer) {
            clearTimeout(this.discussCompanyBlurTimer);
        }
        if (this.companySuggestAbort) {
            this.companySuggestAbort.abort();
        }
        if (this.discussCompanySuggestAbort) {
            this.discussCompanySuggestAbort.abort();
        }
    },
    computed: {
        isHeroPhoneValid() {
            return (this.phone || '').replace(/\D/g, '').length === 11;
        },
        totalHours() {
            return (this.volume * this.minutes / 60).toLocaleString('ru-RU', {maximumFractionDigits: 2});
        },
        hours() {
            return (this.volume * this.minutes * this.share / 6000).toLocaleString('ru-RU', {maximumFractionDigits: 2});
        },
        discussModalTitle() {
            return this.discussTopic || 'Внедрение AI под вашу задачу';
        },
        discussSubmitLabel() {
            return this.isSendingDiscuss ? 'Отправляем...' : 'Обсудить проект';
        },
        planPhoneDigits() {
            return (this.PlanForm.phone || '').replace(/\D/g, '');
        },
        isPlanPhoneValid() {
            return this.planPhoneDigits.length === 11;
        },
        discussPhoneDigits() {
            return (this.discussForm.phone || '').replace(/\D/g, '');
        },
        isDiscussPhoneValid() {
            return this.discussPhoneDigits.length === 11;
        },
    },
    methods: {
        track(event, label) {
            window.BuyesTracker?.trackEvent(event, { label }).catch(() => {});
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
        
          // универсальный геттер/сеттер по строковому пути типа "discussForm.phone"
          getByPath(path) {
            return path.split('.').reduce((obj, key) => obj && obj[key], this);
          },
          setByPath(path, value) {
            const parts = path.split('.');
            let obj = this;
            for (let i = 0; i < parts.length - 1; i++) {
              obj = obj[parts[i]];
            }
            obj[parts[parts.length - 1]] = value;
          },
        
          onPhoneFocus(path) {
            const current = this.getByPath(path);
            if (!current) {
              this.setByPath(path, '+7');
            }
          },
        
          onPhoneInput(path, e) {
            const formatted = this.formatPhone(e.target.value);
            this.setByPath(path, formatted);
          },

          getItemValue(item) {
            return String((item && item.value) || '').trim();
          },

          getItemInn(item) {
            return String((item && item.inn) || '').trim();
          },

          getEventClientY(event) {
            if (event && typeof event.clientY === 'number') {
              return event.clientY;
            }
            if (
              event &&
              event.changedTouches &&
              event.changedTouches[0] &&
              typeof event.changedTouches[0].clientY === 'number'
            ) {
              return event.changedTouches[0].clientY;
            }
            return null;
          },

          normalizeSelectedCompanyData(item, fallbackName = '') {
            if (!item || typeof item !== 'object') {
              return fallbackName ? { name: fallbackName } : null;
            }
            const name = String(item.name || item.value || fallbackName || '').trim();
            const inn = String(item.inn || '').trim();
            const kpp = String(item.kpp || '').trim();
            const ogrn = String(item.ogrn || '').trim();
            const address = String(item.address || '').trim();
            const industry = String(item.industry || '').trim();
            const okved = String(item.okved || '').trim();
            const legalName = String(item.legal_name || '').trim();
            const normalized = { name };
            if (inn) normalized.inn = inn;
            if (kpp) normalized.kpp = kpp;
            if (ogrn) normalized.ogrn = ogrn;
            if (address) normalized.address = address;
            if (industry) normalized.industry = industry;
            if (okved) normalized.okved = okved;
            if (legalName) normalized.legal_name = legalName;
            if (Array.isArray(item.okveds) && item.okveds.length) normalized.okveds = item.okveds;
            if (item.director && typeof item.director === 'object') normalized.director = item.director;
            return normalized;
          },

          buildCompanyPayload(companyName, selectedCompanyData) {
            const normalizedName = String(companyName || '').trim();
            const selected = this.normalizeSelectedCompanyData(selectedCompanyData, normalizedName);
            if (!selected || !selected.name) {
              return {};
            }
            return {
              company_data: selected,
              company_name: selected.name,
              company_inn: selected.inn || '',
              company_kpp: selected.kpp || '',
              company_ogrn: selected.ogrn || '',
              company_address: selected.address || '',
              company_industry: selected.industry || '',
              company_okved: selected.okved || '',
              company_legal_name: selected.legal_name || '',
            };
          },

          formatSelectedCompanyLabel(selectedCompanyData, fallbackName = '') {
            const selected = this.normalizeSelectedCompanyData(selectedCompanyData, fallbackName);
            if (!selected || !selected.name) {
              return String(fallbackName || '').trim();
            }
            if (!selected.inn) {
              return selected.name;
            }
            return `${selected.name} (ИНН ${selected.inn})`;
          },

          isMatchingSelectedCompanyLabel(query, selectedCompanyData, fallbackName = '') {
            const normalizedQuery = String(query || '').trim();
            if (!normalizedQuery) {
              return false;
            }
            const selected = this.normalizeSelectedCompanyData(selectedCompanyData, fallbackName);
            if (!selected || !selected.name) {
              return false;
            }
            return normalizedQuery === selected.name || normalizedQuery === this.formatSelectedCompanyLabel(selected);
          },

          syncHeroCompanyDisplay() {
            if (!this.selectedCompanyData) {
              return;
            }
            this.company = this.formatSelectedCompanyLabel(this.selectedCompanyData, this.company);
          },

          syncDiscussCompanyDisplay() {
            if (!this.selectedDiscussCompanyData) {
              return;
            }
            this.discussForm.company = this.formatSelectedCompanyLabel(
              this.selectedDiscussCompanyData,
              this.discussForm.company,
            );
          },

          async enrichCompanySelection(selectedCompanyData) {
            const normalized = this.normalizeSelectedCompanyData(selectedCompanyData);
            if (!normalized || !normalized.inn) {
              return normalized;
            }
            try {
              const response = await fetch(`/api/dadata/party/by-inn/?inn=${encodeURIComponent(normalized.inn)}`, {
                credentials: 'same-origin',
              });
              if (!response.ok) {
                return normalized;
              }
              const data = await response.json();
              if (!data || !data.profile || typeof data.profile !== 'object') {
                return normalized;
              }
              return {
                ...normalized,
                ...this.normalizeSelectedCompanyData(data.profile, normalized.name),
                okveds: Array.isArray(data.profile.okveds) ? data.profile.okveds : normalized.okveds,
                director: data.profile.director && typeof data.profile.director === 'object'
                  ? data.profile.director
                  : normalized.director,
              };
            } catch (_) {
              return normalized;
            }
          },

          onCompanyInput(e) {
            const query = (e && e.target && e.target.value) ? e.target.value : this.company;
            if (
              this.selectedCompanyData &&
              !this.isMatchingSelectedCompanyLabel(query, this.selectedCompanyData, this.company)
            ) {
              this.selectedCompanyData = null;
            }
            this.companySuggestionsOpen = true;
            this.fetchCompanySuggestions(query);
          },

          onCompanyFocus() {
            if (this.companyBlurTimer) {
                clearTimeout(this.companyBlurTimer);
            }
            if (this.selectedCompanyData && this.isMatchingSelectedCompanyLabel(this.company, this.selectedCompanyData, this.company)) {
                return;
            }
            if (this.companySuggestions.length > 0) {
                this.companySuggestionsOpen = true;
            }
          },

          onCompanyBlur() {
            if (this.companyBlurTimer) {
                clearTimeout(this.companyBlurTimer);
            }
            if (this.isCompanySuggestionInteracting) {
                const pendingItem = this.pendingCompanySuggestion;
                this.isCompanySuggestionInteracting = false;
                if (pendingItem && !this.companySuggestionPointerMoved) {
                    this.pendingCompanySuggestion = null;
                    this.companySuggestionPointerStartY = null;
                    this.companySuggestionPointerMoved = false;
                    this.selectCompanySuggestion(pendingItem, 'blur');
                }
                return;
            }
            this.companyBlurTimer = setTimeout(() => {
                this.syncHeroCompanyDisplay();
                this.companySuggestionsOpen = false;
            }, 180);
          },

          startCompanySuggestionInteraction(item = null) {
            if (this.companyBlurTimer) {
                clearTimeout(this.companyBlurTimer);
            }
            this.isCompanySuggestionInteracting = true;
            this.pendingCompanySuggestion = item || null;
          },

          isFocusedElement(element) {
            return !!(element && document.activeElement === element);
          },

          isTouchLikeDevice() {
            if (typeof window === 'undefined' || typeof navigator === 'undefined') {
              return false;
            }
            if (window.matchMedia && window.matchMedia('(pointer: coarse)').matches) {
              return true;
            }
            return navigator.maxTouchPoints > 0;
          },

          scheduleCompanyInputBlur(refName) {
            if (!this.isTouchLikeDevice()) {
              return;
            }
            const input = this.$refs[refName];
            if (!this.isFocusedElement(input)) {
              return;
            }
            const timerKey = refName === 'heroCompanyInput' ? 'companyAutoBlurTimer' : 'discussCompanyAutoBlurTimer';
            if (this[timerKey]) {
              clearTimeout(this[timerKey]);
            }
            this[timerKey] = setTimeout(() => {
              const currentInput = this.$refs[refName];
              if (this.isFocusedElement(currentInput) && currentInput && typeof currentInput.blur === 'function') {
                currentInput.blur();
              }
            }, 120);
          },

          async handleCompanySuggestionPointerDown(event, item) {
            this.startCompanySuggestionPointer(event, item);
            const input = this.$refs.heroCompanyInput;
            const isTouchTap = !!(event && event.pointerType === 'touch');
            if (isTouchTap && this.isFocusedElement(input)) {
              if (event && typeof event.preventDefault === 'function') {
                event.preventDefault();
              }
              if (event && typeof event.stopPropagation === 'function') {
                event.stopPropagation();
              }
              this.pendingCompanySuggestion = null;
              this.companySuggestionPointerStartY = null;
              this.companySuggestionPointerMoved = false;
              await this.selectCompanySuggestion(item, 'pointerdown');
            }
          },

          startCompanySuggestionPointer(event, item) {
            this.startCompanySuggestionInteraction(item);
            const clientY = this.getEventClientY(event);
            this.companySuggestionPointerStartY = clientY;
            this.companySuggestionPointerMoved = false;
          },

          moveCompanySuggestionPointer(event) {
            const clientY = this.getEventClientY(event);
            if (clientY === null || this.companySuggestionPointerStartY === null) {
              return;
            }
            if (Math.abs(clientY - this.companySuggestionPointerStartY) > 12) {
              this.companySuggestionPointerMoved = true;
            }
          },

          async endCompanySuggestionPointer(item) {
            if (this.companySuggestionPointerMoved) {
              this.isCompanySuggestionInteracting = false;
              this.pendingCompanySuggestion = null;
              this.companySuggestionPointerStartY = null;
              this.companySuggestionPointerMoved = false;
              return;
            }
            this.pendingCompanySuggestion = null;
            this.companySuggestionPointerStartY = null;
            this.companySuggestionPointerMoved = false;
            await this.selectCompanySuggestion(item, 'pointerup');
          },

          cancelCompanySuggestionPointer() {
            this.isCompanySuggestionInteracting = false;
            this.pendingCompanySuggestion = null;
            this.companySuggestionPointerStartY = null;
            this.companySuggestionPointerMoved = false;
          },

          async handleCompanySuggestionClick(item) {
            await this.selectCompanySuggestion(item, 'click');
          },

          shouldSkipCompanySuggestionSelection(item) {
            const key = `${this.getItemValue(item)}:${this.getItemInn(item)}`;
            const now = Date.now();
            if (
              this.lastCompanySuggestionSelectionKey === key &&
              now - this.lastCompanySuggestionSelectionAt < 700
            ) {
              return true;
            }
            this.lastCompanySuggestionSelectionKey = key;
            this.lastCompanySuggestionSelectionAt = now;
            return false;
          },

          async selectCompanySuggestion(item, source = 'direct') {
            if (!item) return;
            if (this.shouldSkipCompanySuggestionSelection(item)) return;
            this.isCompanySuggestionInteracting = false;
            const selected = this.normalizeSelectedCompanyData(item, item.value || this.company);
            this.selectedCompanyData = selected;
            this.syncHeroCompanyDisplay();
            this.companySuggestionsOpen = false;
            this.companySuggestions = [];
            this.$nextTick(() => {
              const input = this.$refs.heroCompanyInput;
              if (input && typeof input.blur === 'function') {
                input.blur();
              }
            });
            const enriched = await this.enrichCompanySelection(selected);
            if (
              this.selectedCompanyData &&
              String(this.selectedCompanyData.inn || '').trim() === String(selected.inn || '').trim() &&
              this.isMatchingSelectedCompanyLabel(this.company, selected, this.company)
            ) {
              this.selectedCompanyData = enriched;
              this.syncHeroCompanyDisplay();
            }
          },

          fetchCompanySuggestions(query) {
            const value = (query || '').trim();
            if (this.companySuggestTimer) {
                clearTimeout(this.companySuggestTimer);
            }
            if (value.length < 2) {
                this.companySuggestions = [];
                this.companySuggestionsOpen = false;
                return;
            }
            this.companySuggestTimer = setTimeout(() => {
                this.requestCompanySuggestions(value);
            }, 250);
          },

          async requestCompanySuggestions(query) {
            if (this.companySuggestAbort) {
                this.companySuggestAbort.abort();
            }
            const controller = new AbortController();
            this.companySuggestAbort = controller;
            this.isCompanySuggesting = true;
            try {
                const resp = await fetch(`/api/dadata/party/?q=${encodeURIComponent(query)}`, {
                    signal: controller.signal,
                });
                if (!resp.ok) {
                    this.companySuggestions = [];
                    return;
                }
                const data = await resp.json();
                this.companySuggestions = Array.isArray(data.suggestions) ? data.suggestions : [];
                this.companySuggestionsOpen = this.companySuggestions.length > 0;
                if (this.companySuggestionsOpen) {
                  this.scheduleCompanyInputBlur('heroCompanyInput');
                }
            } catch (e) {
                if (e && e.name !== 'AbortError') {
                    this.companySuggestions = [];
                }
            } finally {
                this.isCompanySuggesting = false;
            }
          },

          onDiscussCompanyInput(e) {
            const query = (e && e.target && e.target.value) ? e.target.value : this.discussForm.company;
            if (
              this.selectedDiscussCompanyData &&
              !this.isMatchingSelectedCompanyLabel(query, this.selectedDiscussCompanyData, this.discussForm.company)
            ) {
              this.selectedDiscussCompanyData = null;
            }
            this.discussCompanySuggestionsOpen = true;
            this.fetchDiscussCompanySuggestions(query);
          },

          onDiscussCompanyFocus() {
            if (this.discussCompanyBlurTimer) {
                clearTimeout(this.discussCompanyBlurTimer);
            }
            if (
              this.selectedDiscussCompanyData &&
              this.isMatchingSelectedCompanyLabel(
                this.discussForm.company,
                this.selectedDiscussCompanyData,
                this.discussForm.company,
              )
            ) {
                return;
            }
            if (this.discussCompanySuggestions.length > 0) {
                this.discussCompanySuggestionsOpen = true;
            }
          },

          onDiscussCompanyBlur() {
            if (this.discussCompanyBlurTimer) {
                clearTimeout(this.discussCompanyBlurTimer);
            }
            if (this.isDiscussCompanySuggestionInteracting) {
                const pendingItem = this.pendingDiscussCompanySuggestion;
                this.isDiscussCompanySuggestionInteracting = false;
                if (pendingItem && !this.discussCompanySuggestionPointerMoved) {
                    this.pendingDiscussCompanySuggestion = null;
                    this.discussCompanySuggestionPointerStartY = null;
                    this.discussCompanySuggestionPointerMoved = false;
                    this.selectDiscussCompanySuggestion(pendingItem);
                }
                return;
            }
            this.discussCompanyBlurTimer = setTimeout(() => {
                this.syncDiscussCompanyDisplay();
                this.discussCompanySuggestionsOpen = false;
            }, 180);
          },

          startDiscussCompanySuggestionInteraction(item = null) {
            if (this.discussCompanyBlurTimer) {
                clearTimeout(this.discussCompanyBlurTimer);
            }
            this.isDiscussCompanySuggestionInteracting = true;
            this.pendingDiscussCompanySuggestion = item || null;
          },

          async handleDiscussCompanySuggestionPointerDown(event, item) {
            this.startDiscussCompanySuggestionPointer(event, item);
            const input = this.$refs.discussCompanyInput;
            const isTouchTap = !!(event && event.pointerType === 'touch');
            if (isTouchTap && this.isFocusedElement(input)) {
              if (event && typeof event.preventDefault === 'function') {
                event.preventDefault();
              }
              if (event && typeof event.stopPropagation === 'function') {
                event.stopPropagation();
              }
              this.pendingDiscussCompanySuggestion = null;
              this.discussCompanySuggestionPointerStartY = null;
              this.discussCompanySuggestionPointerMoved = false;
              await this.selectDiscussCompanySuggestion(item);
            }
          },

          startDiscussCompanySuggestionPointer(event, item) {
            this.startDiscussCompanySuggestionInteraction(item);
            const clientY = this.getEventClientY(event);
            this.discussCompanySuggestionPointerStartY = clientY;
            this.discussCompanySuggestionPointerMoved = false;
          },

          moveDiscussCompanySuggestionPointer(event) {
            const clientY = this.getEventClientY(event);
            if (clientY === null || this.discussCompanySuggestionPointerStartY === null) {
              return;
            }
            if (Math.abs(clientY - this.discussCompanySuggestionPointerStartY) > 12) {
              this.discussCompanySuggestionPointerMoved = true;
            }
          },

          async endDiscussCompanySuggestionPointer(item) {
            if (this.discussCompanySuggestionPointerMoved) {
              this.isDiscussCompanySuggestionInteracting = false;
              this.pendingDiscussCompanySuggestion = null;
              this.discussCompanySuggestionPointerStartY = null;
              this.discussCompanySuggestionPointerMoved = false;
              return;
            }
            this.pendingDiscussCompanySuggestion = null;
            this.discussCompanySuggestionPointerStartY = null;
            this.discussCompanySuggestionPointerMoved = false;
            await this.selectDiscussCompanySuggestion(item);
          },

          cancelDiscussCompanySuggestionPointer() {
            this.isDiscussCompanySuggestionInteracting = false;
            this.pendingDiscussCompanySuggestion = null;
            this.discussCompanySuggestionPointerStartY = null;
            this.discussCompanySuggestionPointerMoved = false;
          },

          shouldSkipDiscussCompanySuggestionSelection(item) {
            const key = `${this.getItemValue(item)}:${this.getItemInn(item)}`;
            const now = Date.now();
            if (
              this.lastDiscussCompanySuggestionSelectionKey === key &&
              now - this.lastDiscussCompanySuggestionSelectionAt < 700
            ) {
              return true;
            }
            this.lastDiscussCompanySuggestionSelectionKey = key;
            this.lastDiscussCompanySuggestionSelectionAt = now;
            return false;
          },

          async selectDiscussCompanySuggestion(item) {
            if (!item) return;
            if (this.shouldSkipDiscussCompanySuggestionSelection(item)) return;
            this.isDiscussCompanySuggestionInteracting = false;
            const selected = this.normalizeSelectedCompanyData(item, item.value || this.discussForm.company);
            this.selectedDiscussCompanyData = selected;
            this.syncDiscussCompanyDisplay();
            this.discussCompanySuggestionsOpen = false;
            this.discussCompanySuggestions = [];
            this.$nextTick(() => {
              const input = this.$refs.discussCompanyInput;
              if (input && typeof input.blur === 'function') {
                input.blur();
              }
            });
            const enriched = await this.enrichCompanySelection(selected);
            if (
              this.selectedDiscussCompanyData &&
              String(this.selectedDiscussCompanyData.inn || '').trim() === String(selected.inn || '').trim() &&
              this.isMatchingSelectedCompanyLabel(this.discussForm.company, selected, this.discussForm.company)
            ) {
              this.selectedDiscussCompanyData = enriched;
              this.syncDiscussCompanyDisplay();
            }
          },

          isEventInsideRef(event, refName) {
            const element = this.$refs[refName];
            if (!element) {
                return false;
            }
            if (typeof event.composedPath === 'function') {
                const path = event.composedPath();
                if (Array.isArray(path) && path.includes(element)) {
                    return true;
                }
            }
            return element.contains(event.target);
          },

          handleOutsideClick(event) {
            if (
                this.companySuggestionsOpen &&
                !this.isEventInsideRef(event, 'heroCompanySuggestionsWrapper')
            ) {
                this.isCompanySuggestionInteracting = false;
                this.companySuggestionsOpen = false;
            }
            if (
                this.discussCompanySuggestionsOpen &&
                !this.isEventInsideRef(event, 'discussCompanySuggestionsWrapper')
            ) {
                this.isDiscussCompanySuggestionInteracting = false;
                this.discussCompanySuggestionsOpen = false;
            }
          },

          fetchDiscussCompanySuggestions(query) {
            const value = (query || '').trim();
            if (this.discussCompanySuggestTimer) {
                clearTimeout(this.discussCompanySuggestTimer);
            }
            if (value.length < 2) {
                this.discussCompanySuggestions = [];
                this.discussCompanySuggestionsOpen = false;
                return;
            }
            this.discussCompanySuggestTimer = setTimeout(() => {
                this.requestDiscussCompanySuggestions(value);
            }, 250);
          },

          async requestDiscussCompanySuggestions(query) {
            if (this.discussCompanySuggestAbort) {
                this.discussCompanySuggestAbort.abort();
            }
            const controller = new AbortController();
            this.discussCompanySuggestAbort = controller;
            this.isDiscussCompanySuggesting = true;
            try {
                const resp = await fetch(`/api/dadata/party/?q=${encodeURIComponent(query)}`, {
                    signal: controller.signal,
                });
                if (!resp.ok) {
                    this.discussCompanySuggestions = [];
                    return;
                }
                const data = await resp.json();
                this.discussCompanySuggestions = Array.isArray(data.suggestions) ? data.suggestions : [];
                this.discussCompanySuggestionsOpen = this.discussCompanySuggestions.length > 0;
                if (this.discussCompanySuggestionsOpen) {
                  this.scheduleCompanyInputBlur('discussCompanyInput');
                }
            } catch (e) {
                if (e && e.name !== 'AbortError') {
                    this.discussCompanySuggestions = [];
                }
            } finally {
                this.isDiscussCompanySuggesting = false;
            }
          },
    
        
        async submitHeroForm() {
            if (this.isSending || this.sent) return;
            this.heroTriedSubmit = true;
            if (!this.heroConsent) return;
            this.heroError = false;
            if (!this.isHeroPhoneValid) {
                document.getElementById('hero-phone').focus();
                return;
            }
            const name = this.name.trim();
            const phone = this.phone.trim();
            const company = this.company.trim();
            const companyPayload = this.buildCompanyPayload(company, this.selectedCompanyData);
            const direction = (this.direction || '').trim();
            this.isSending = true;
            try {
                await window.submitBuyesForm('hero', {
                    consent: this.heroConsent,
                    name,
                    phone,
                    company,
                    ...companyPayload,
                    direction,
                });
                this.sent = true;
                this.heroTriedSubmit = false;
            this.heroConsent = false;
            } catch (e) {
                this.heroError = true;
                console.error(e);
            } finally {
                this.isSending = false;
            }
        },
        async submitPlanForm() {
            if (this.isSendingPlan || this.planSent) return;
            this.planError = false;
            this.planTriedSubmit = true;
            if (!this.planConsent) return;
            if (!this.isPlanPhoneValid) {
                document.getElementById('plan-phone').focus();
                return;
            }
            this.isSendingPlan = true;
            try {
                await window.submitBuyesForm('plan', {
                    consent: this.planConsent,
                    ...this.PlanForm,
                    ...this.buildCompanyPayload(this.PlanForm.company, null),
                    message: this.PlanForm.comment || '',
                });
                this.planSent = true;
                this.planTriedSubmit = false;
            this.planConsent = false;
                this.PlanForm = { name: '', phone: '', company: '', comment: '' };
            } catch (e) {
                this.planError = true;
                console.error(e);
            } finally {
                this.isSendingPlan = false;
            }
        },
        openDiscuss(topic, includeEstimate = false) {
            if (this.isSendingDiscuss) return;
            this.discussTopic = topic;
            this.discussSent = false;
            this.discussError = false;
            this.discussTriedSubmit = false;
            this.discussConsent = false;
            this.estimate = includeEstimate ? {
                operations: this.volume,
                minutes: this.minutes,
                percent: this.share,
                hours: this.hours,
            } : null;
            this.$nextTick(() => this.$refs.discussDialog.showModal());
            this.track('form_started', topic);
        },
        closeDiscuss() {
            this.$refs.discussDialog.close();
        },

        async submitDiscuss() {
            if (this.isSendingDiscuss || this.discussSent) return;
            this.discussError = false;
            this.discussTriedSubmit = true;
            if (!this.discussConsent) return;
            if (!this.isDiscussPhoneValid) {
                document.getElementById('discuss-phone').focus();
                return;
            }
            this.isSendingDiscuss = true;
            try {
                await window.submitBuyesForm('discuss', {
                    consent: this.discussConsent,
                    ...this.discussForm,
                    ...this.buildCompanyPayload(this.discussForm.company, this.selectedDiscussCompanyData),
                    topic: this.discussTopic,
                    estimate: this.estimate,
                    message: this.discussForm.comment || '',
                });
                this.discussSent = true;
                this.discussTriedSubmit = false;
            this.discussConsent = false;
                this.discussForm = { name: '', phone: '', company: '', comment: '' };
                this.selectedDiscussCompanyData = null;
            } catch (e) {
                this.discussError = true;
                console.error(e);
            } finally {
                this.isSendingDiscuss = false;
            }
        },
    }
}).mount('#app');
