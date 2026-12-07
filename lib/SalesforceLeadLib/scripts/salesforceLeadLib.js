// SALESFORCE LEAD LIBRARY

(function() {
    'use strict';

    const STANDARD_SALESFORCE_LEAD_FIELDS = {
        // Must always be offered so it can be mapped to the SF External ID (LS_LeadId__c)
        // for upsert — without this mapping every transfer creates duplicates.
        'Id': { label: 'ID (→ LS_LeadId__c)', required: false },
        'Salutation': { label: 'Salutation', required: false },
        'FirstName': { label: 'First Name', required: false },
        'LastName': { label: 'Last Name', required: true },
        'Company': { label: 'Company', required: true },
        'Email': { label: 'Email', required: false },
        'Phone': { label: 'Phone', required: false },
        'MobilePhone': { label: 'Mobile Phone', required: false },
        'Fax': { label: 'Fax', required: false },
        'Title': { label: 'Title', required: false },
        'Website': { label: 'Website', required: false },
        'Street': { label: 'Street', required: false },
        'City': { label: 'City', required: false },
        'State': { label: 'State', required: false },
        'PostalCode': { label: 'Postal Code', required: false },
        'Country': { label: 'Country', required: false },
        'Description': { label: 'Description', required: false }
    };

    // --ColorAccent can be any CSS color format; color-mix() isn't available in
    // older WebViews, so resolve it to "r, g, b" here and expose it as
    // --sf-accent-rgb for rgba(var(--sf-accent-rgb), .x) tints in the CSS.
    function syncAccentRgbToken() {
        try {
            const accent = getComputedStyle(document.documentElement)
                .getPropertyValue('--ColorAccent').trim();
            if (!accent || !document.body) return;
            const probe = document.createElement('div');
            probe.style.cssText = 'display:none;color:' + accent;
            document.body.appendChild(probe);
            const rgb = getComputedStyle(probe).color.match(/\d+/g);
            probe.remove();
            if (rgb && rgb.length >= 3) {
                document.documentElement.style.setProperty('--sf-accent-rgb', rgb.slice(0, 3).join(', '));
            }
        } catch (e) { /* keep the CSS fallback value */ }
    }

    function injectCSS() {
        syncAccentRgbToken();

        const cssContent = `
            ::-webkit-scrollbar {
                width: 8px;
                height: 8px;
            }
            ::-webkit-scrollbar-track {
                background: #f1f1f1;
            }
            .cnv-ui-dark ::-webkit-scrollbar-track {
                background: #374151;
            }
            ::-webkit-scrollbar-thumb {
                background: #888;
                border-radius: 4px;
            }
            ::-webkit-scrollbar-thumb:hover {
                background: #555;
            }

        `;

        const styleElement = document.createElement('style');
        styleElement.id = 'salesforce-lead-lib-styles';
        styleElement.textContent = cssContent;

        if (!document.getElementById('salesforce-lead-lib-styles')) {
            document.head.appendChild(styleElement);
        }
    }

    function toWinJSPromise(promise) {
        if (typeof WinJS !== 'undefined' && WinJS.Promise) {
            return new WinJS.Promise(function (complete, error) {
                promise.then(complete).catch(error);
            });
        }
        return promise;
    }

    class ConnectionPersistenceManager {
        static CONNECTION_KEY = 'sf_connection_status';
        static USER_INFO_KEY = 'sf_user_info';
        static CONNECTED_AT_KEY = 'sf_connected_at';
        static CONNECTION_TIMEOUT = 24 * 60 * 60 * 1000; // 24 hours

        static saveConnection(userInfo) {
            try {
                const orgId = localStorage.getItem('orgId') || 'default';
                const connectionData = {
                    status: 'connected',
                    userInfo: userInfo,
                    orgId: orgId,
                    connectedAt: Date.now(),
                    expiresAt: Date.now() + this.CONNECTION_TIMEOUT
                };

                localStorage.setItem(this.CONNECTION_KEY, 'connected');
                localStorage.setItem(this.USER_INFO_KEY, JSON.stringify(connectionData));
                localStorage.setItem(this.CONNECTED_AT_KEY, Date.now().toString());

                this.syncPendingModifications();

                return true;
            } catch (error) {
                return false;
            }
        }

        static syncPendingModifications() {
            try {
                const eventId = sessionStorage.getItem('selectedEventId');
                if (!eventId) return;

                const storageKey = `lead_edits_${eventId}`;
                const pendingEdits = localStorage.getItem(storageKey);

                if (pendingEdits) {
                    const editData = JSON.parse(pendingEdits);
                    const changesCount = Object.keys(editData.changes || {}).length;

                    if (changesCount > 0) {
                    }
                }
            } catch (error) {
                // ignored
            }
        }

        static loadConnection() {
            try {
                const status = localStorage.getItem(this.CONNECTION_KEY);
                const userInfoStr = localStorage.getItem(this.USER_INFO_KEY);
                const connectedAt = localStorage.getItem(this.CONNECTED_AT_KEY);

                if (status !== 'connected' || !userInfoStr || !connectedAt) {
                    return null;
                }

                const connectionData = JSON.parse(userInfoStr);
                const connectionAge = Date.now() - parseInt(connectedAt);

                if (connectionAge > this.CONNECTION_TIMEOUT) {
                    this.clearConnection();
                    return null;
                }

                return connectionData;
            } catch (error) {
                this.clearConnection();
                return null;
            }
        }

        static clearConnection() {
            try {
                const orgId = localStorage.getItem('orgId') || 'default';
                localStorage.removeItem(this.CONNECTION_KEY);
                localStorage.removeItem(this.USER_INFO_KEY);
                localStorage.removeItem(this.CONNECTED_AT_KEY);
                return true;
            } catch (error) {
                return false;
            }
        }

        static isConnected() {
            const connection = this.loadConnection();
            return connection !== null;
        }

        static getUserInfo() {
            const connection = this.loadConnection();
            return connection ? connection.userInfo : null;
        }
    }

    class LeadEditsManager {
        constructor(options = {}) {
            this.MAX_LEADS = options.maxLeads || 30;
            this.STORAGE_PREFIX = 'lead_edits_';
            this.AUTO_CLEANUP_ON_SAVE = options.autoCleanup !== false;
        }

        saveEdits(eventId, edits) {
            if (!eventId) return false;

            const key = `${this.STORAGE_PREFIX}${eventId}`;

            try {
                const existing = this.getMetadata(eventId);

                const data = {
                    data: edits,
                    lastAccessed: new Date().toISOString(),
                    lastModified: new Date().toISOString(),
                    editCount: Object.keys(edits).length,
                    createdAt: existing?.createdAt || new Date().toISOString()
                };

                localStorage.setItem(key, JSON.stringify(data));

                if (this.AUTO_CLEANUP_ON_SAVE) {
                    this.cleanup();
                }

                return true;
            } catch (error) {
                console.error(`Failed to save edits for ${eventId}:`, error);

                if (error.name === 'QuotaExceededError') {
                    this.cleanup(true);

                    try {
                        localStorage.setItem(key, JSON.stringify(data));
                        return true;
                    } catch (retryError) {
                        return false;
                    }
                }

                return false;
            }
        }

        saveFieldEdit(eventId, fieldName, value) {
            if (!eventId || !fieldName) return false;

            let edits = this.loadEdits(eventId) || {};
            edits[fieldName] = value;
            return this.saveEdits(eventId, edits);
        }

        loadEdits(eventId) {
            if (!eventId) return null;

            const key = `${this.STORAGE_PREFIX}${eventId}`;
            const stored = localStorage.getItem(key);

            if (!stored) {
                return null;
            }

            try {
                const parsed = JSON.parse(stored);
                parsed.lastAccessed = new Date().toISOString();
                localStorage.setItem(key, JSON.stringify(parsed));

                return parsed.data;
            } catch (error) {
                return null;
            }
        }

        getMetadata(eventId) {
            if (!eventId) return null;

            const key = `${this.STORAGE_PREFIX}${eventId}`;
            const stored = localStorage.getItem(key);

            if (!stored) return null;

            try {
                return JSON.parse(stored);
            } catch (error) {
                return null;
            }
        }

        cleanup(aggressive = false) {
            const allLeads = [];

            for (let i = 0; i < localStorage.length; i++) {
                const key = localStorage.key(i);
                if (key.startsWith(this.STORAGE_PREFIX)) {
                    try {
                        const data = JSON.parse(localStorage.getItem(key));
                        allLeads.push({
                            key: key,
                            eventId: key.replace(this.STORAGE_PREFIX, ''),
                            lastAccessed: new Date(data.lastAccessed),
                            editCount: data.editCount || 0,
                            size: localStorage.getItem(key).length
                        });
                    } catch (error) {
                        localStorage.removeItem(key);
                    }
                }
            }

            allLeads.sort((a, b) => a.lastAccessed - b.lastAccessed);

            const maxLeads = aggressive ? Math.floor(this.MAX_LEADS * 0.7) : this.MAX_LEADS;
            const toRemove = allLeads.length - maxLeads;

            if (toRemove > 0) {
                for (let i = 0; i < toRemove; i++) {
                    localStorage.removeItem(allLeads[i].key);
                }

                return toRemove;
            } else {
                return 0;
            }
        }

    }

    function showTransferLoadingModal(message = 'Processing...') {
        const modal = document.createElement('div');
        modal.className = 'sf-lib-transfer-loading-modal sf-modal-overlay';

        modal.innerHTML = `
            <div class="sf-modal sf-modal--sm" role="dialog" aria-modal="true" aria-busy="true">
                <div class="sf-modal__body" style="text-align:center;padding:32px 24px;">
                    <span class="sf-spinner sf-spinner--lg" style="margin-bottom:16px;"></span>
                    <p style="font-size:15px;font-weight:600;margin:0;">${message}</p>
                </div>
            </div>
        `;

        document.body.appendChild(modal);
        return modal;
    }


    // Bolds field names/values in error text, e.g. "Email: invalid: test@x.com" -> "**Email**: invalid: **test@x.com**"
    function formatErrorMessage(message) {
        if (!message) return '';

        let formatted = message.replace(/^([A-Za-z_][A-Za-z0-9_]*)\s*:\s*(.+?):\s*(.+)$/gm, (_match, field, error, value) => {
            return `<strong>${field}</strong>: ${error}: <strong>${value}</strong>`;
        });

        formatted = formatted.replace(/^([A-Za-z_][A-Za-z0-9_]*)\s*:\s*(.+)$/gm, (match, field, error) => {
            if (match.includes('<strong>')) return match;
            return `<strong>${field}</strong>: ${error}`;
        });

        formatted = formatted.replace(/:\s*([A-Za-z_][A-Za-z0-9_]*(?:,\s*[A-Za-z_][A-Za-z0-9_]*)+)/g, (_match, fields) => {
            const boldFields = fields.split(/,\s*/).map(f => `<strong>${f.trim()}</strong>`).join(', ');
            return `: ${boldFields}`;
        });

        return formatted;
    }

    function showErrorModal(title, message) {
        const modal = document.createElement('div');
        modal.className = 'sf-lib-transfer-error-modal sf-modal-overlay';

        const formattedMessage = formatErrorMessage(message);

        modal.innerHTML = `
            <div class="sf-modal" role="alertdialog" aria-modal="true" aria-labelledby="sf-lib-error-title">
                <div class="sf-modal__header">
                    <span class="sf-icon-badge sf-icon-badge--error" aria-hidden="true">
                        <i class="fa-solid fa-circle-xmark"></i>
                    </span>
                    <h2 class="sf-modal__title" id="sf-lib-error-title">${title}</h2>
                </div>
                <div class="sf-modal__body">
                    <p style="margin:0;white-space:pre-wrap;">${formattedMessage}</p>
                </div>
                <div class="sf-modal__footer">
                    <button id="ok" class="sf-lib-close-error-modal sf-btn sf-btn--danger">
                        Close
                    </button>
                </div>
            </div>
        `;

        document.body.appendChild(modal);

        const closeBtn = modal.querySelector('.sf-lib-close-error-modal');
        closeBtn.addEventListener('click', () => modal.remove());
        closeBtn.focus();

        modal.addEventListener('click', (e) => {
            if (e.target === modal) modal.remove();
        });
    }

    function showSuccessModal(title, message) {
        const modal = document.createElement('div');
        modal.className = 'sf-lib-transfer-success-modal sf-modal-overlay';
        modal.id = 'sf-lib-persistent-success-modal';
        modal.style.zIndex = '999999';

        modal.innerHTML = `
            <div class="sf-modal" role="dialog" aria-modal="true" aria-labelledby="sf-lib-success-title">
                <div class="sf-modal__header">
                    <span class="sf-icon-badge sf-icon-badge--success" aria-hidden="true">
                        <i class="fa-solid fa-circle-check"></i>
                    </span>
                    <h2 class="sf-modal__title" id="sf-lib-success-title">${title}</h2>
                </div>
                <div class="sf-modal__body">
                    <p style="margin:0;white-space:pre-wrap;">${message}</p>
                </div>
                <div class="sf-modal__footer sf-modal__footer--split">
                    <span id="sf-lib-auto-close-countdown" style="color:var(--sf-text-2);font-size:13px;"></span>
                    <button id="ok" class="sf-lib-close-success-modal sf-btn sf-btn--primary">
                        Close
                    </button>
                </div>
            </div>
        `;

        document.body.appendChild(modal);

        const closeBtn = modal.querySelector('.sf-lib-close-success-modal');
        const countdownSpan = modal.querySelector('#sf-lib-auto-close-countdown');

        let secondsLeft = 15;
        countdownSpan.textContent = `${_t('sforce.autoClosingIn', 'Auto-closing in')} ${secondsLeft}s...`;

        const countdownInterval = setInterval(() => {
            secondsLeft--;
            if (secondsLeft > 0) {
                countdownSpan.textContent = `${_t('sforce.autoClosingIn', 'Auto-closing in')} ${secondsLeft}s...`;
            } else {
                clearInterval(countdownInterval);
                modal.remove();
            }
        }, 1000);

        const closeModal = () => {
            clearInterval(countdownInterval);
            modal.remove();
        };

        closeBtn.addEventListener('click', closeModal);
        closeBtn.focus();

        modal.addEventListener('click', (e) => {
            if (e.target === modal) closeModal();
        });
    }

    // Toast messages often embed a field name the user typed or an error
    // string from an external API (Salesforce/HubSpot) — neither is trusted
    // input, so it must never reach innerHTML unescaped.
    function escapeHtml(str) {
        return String(str)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function showModernToast(message, type = 'info', duration = 4000) {
        let container = document.getElementById('sf-lib-toast-container');
        if (!container) {
            container = document.createElement('div');
            container.id = 'sf-lib-toast-container';
            container.className = 'sf-toast-container';
            document.body.appendChild(container);
        }

        const icons = {
            success: '<i class="fa-solid fa-circle-check"></i>',
            error: '<i class="fa-solid fa-circle-xmark"></i>',
            warning: '<i class="fa-solid fa-triangle-exclamation"></i>',
            info: '<i class="fa-solid fa-circle-info"></i>'
        };
        const validType = icons[type] ? type : 'info';

        const toast = document.createElement('div');
        toast.className = `sf-toast sf-toast--${validType}`;
        toast.setAttribute('role', validType === 'error' ? 'alert' : 'status');

        toast.innerHTML = `
            <span class="sf-toast__icon" aria-hidden="true">${icons[validType]}</span>
            <div style="flex: 1;">${escapeHtml(message)}</div>
        `;

        container.appendChild(toast);

        setTimeout(() => {
            toast.classList.add('is-leaving');
            setTimeout(() => {
                toast.remove();
                if (container.children.length === 0) container.remove();
            }, 300);
        }, duration);
    }

    // Native <dialog> with showModal() stacks correctly above WinJS panels, unlike
    // the legacy WinJS confirmModal.
    function showConfirmDialog(title, message, options = {}) {
        return new Promise((resolve) => {
            const confirmText = options.confirmText || 'OK';
            const cancelText = options.cancelText || 'Cancel';
            const isDanger = options.type === 'danger';
            const iconClass = isDanger ? 'fa-triangle-exclamation' : 'fa-circle-question';
            const badgeClass = isDanger ? 'sf-icon-badge--error' : 'sf-icon-badge--accent';
            const confirmBtnClass = isDanger ? 'sf-btn--danger' : 'sf-btn--primary';

            const esc = SalesforceLeadLib._escapeHtml;
            const dialog = document.createElement('dialog');
            dialog.className = 'sf-lib-dialog sf-dialog sf-dialog--sm';
            dialog.setAttribute('aria-labelledby', 'sf-confirm-dlg-title');
            dialog.innerHTML = `
                <div class="sf-modal__header">
                    <span class="sf-icon-badge ${badgeClass}" aria-hidden="true">
                        <i class="fa-solid ${iconClass}"></i>
                    </span>
                    <h3 class="sf-modal__title" id="sf-confirm-dlg-title">${esc(title)}</h3>
                </div>
                <div class="sf-modal__body">
                    <p style="margin:0;white-space:pre-line;color:var(--sf-text-2);">${esc(message)}</p>
                </div>
                <div class="sf-modal__footer">
                    <button id="sf-confirm-cancel" class="sf-btn sf-btn--secondary">${esc(cancelText)}</button>
                    <button id="sf-confirm-ok" class="sf-btn ${confirmBtnClass}">${esc(confirmText)}</button>
                </div>
            `;

            if (document.body.classList.contains('cnv-ui-dark')) {
                dialog.classList.add('cnv-ui-dark');
            }
            document.body.appendChild(dialog);
            dialog.showModal();

            const close = (result) => {
                dialog.close();
                dialog.remove();
                resolve(result);
            };
            dialog.querySelector('#sf-confirm-ok').addEventListener('click', () => close(true));
            dialog.querySelector('#sf-confirm-cancel').addEventListener('click', () => close(false));
            dialog.querySelector('#sf-confirm-cancel').focus();
            dialog.addEventListener('cancel', (e) => { e.preventDefault(); close(false); });
            dialog.addEventListener('click', (e) => { if (e.target === dialog) close(false); });
        });
    }

    function showAlertDialog(title, message, options = {}) {
        return new Promise((resolve) => {
            const fullMessage = title ? `${title}\n\n${message}` : message;

            if (typeof alert === 'function' && alert !== window.alert) {
                alert(fullMessage, function(result) {
                    resolve(true);
                });
            } else if (typeof Application !== 'undefined' && Application.alert) {
                Application.alert(fullMessage, function(result) {
                    resolve(true);
                });
            } else {
                window.alert(fullMessage);
                resolve(true);
            }
        });
    }

    function showEditLabelDialog(title, fieldName, currentLabel, options = {}) {
        return new Promise((resolve) => {
            const saveText = options.saveText || 'Save Changes';
            const cancelText = options.cancelText || 'Cancel';
            const providerLabel = options.providerLabel || 'Salesforce';
            const fieldNameExample = providerLabel === 'Salesforce' ? 'a custom field ending in __c' : 'a lowercase property name, e.g. lead_source';

            const dialog = document.createElement('dialog');
            dialog.className = 'sf-lib-dialog sf-dialog';
            dialog.setAttribute('aria-labelledby', 'sf-lib-dialog-title');

            dialog.innerHTML = `
                <div class="sf-modal__header">
                    <span class="sf-icon-badge sf-icon-badge--accent" aria-hidden="true">
                        <i class="fa-solid fa-pen-to-square"></i>
                    </span>
                    <h3 class="sf-modal__title" id="sf-lib-dialog-title">${title}</h3>
                    <button id="sf-lib-close-x" class="sf-icon-btn" aria-label="${cancelText}">
                        <i class="fa-solid fa-xmark"></i>
                    </button>
                </div>
                <div class="sf-modal__body">
                    <div style="margin-bottom: 16px;">
                        <label class="sf-field-label" for="sf-lib-field-name">${_t('crmSettings.fieldNameReadonly', 'Field Name (Read-only)')}</label>
                        <input type="text" id="sf-lib-field-name" class="sf-input" readonly value="${fieldName}" />
                    </div>
                    <div>
                        <label class="sf-field-label" for="sf-lib-custom-label">${_t('crmSettings.providerTargetField', '{0} target field').replace('{0}', providerLabel)}</label>
                        <input type="text" id="sf-lib-custom-label" class="sf-input" value="${currentLabel}" />
                        <p class="sf-field-hint">
                            ${_t('crmSettings.enterTargetFieldHint', 'Enter the {0} field this maps to (e.g. {1}). Use {2} to remove the mapping and restore the original behavior.')
                                .replace('{0}', providerLabel)
                                .replace('{1}', fieldNameExample)
                                .replace('{2}', `<b>${_t('crmSettings.resetToDefault', 'Reset to default')}</b>`)}
                        </p>
                    </div>
                </div>
                <div class="sf-modal__footer sf-modal__footer--split">
                    <button id="sf-lib-reset-edit" class="sf-btn sf-btn--ghost sf-btn--sm">
                        <i class="fa-solid fa-rotate-left" aria-hidden="true"></i> ${_t('crmSettings.resetToDefault', 'Reset to default')}
                    </button>
                    <div style="display: flex; gap: 10px;">
                        <button id="sf-lib-cancel-edit" class="sf-btn sf-btn--secondary">
                            ${cancelText}
                        </button>
                        <button id="sf-lib-save-edit" class="sf-btn sf-btn--primary">
                            <i class="fa-solid fa-check" aria-hidden="true"></i> ${saveText}
                        </button>
                    </div>
                </div>
            `;

            if (document.body.classList.contains('cnv-ui-dark')) {
                dialog.classList.add('cnv-ui-dark');
            }

            document.body.appendChild(dialog);
            dialog.showModal();

            const closeXBtn = dialog.querySelector('#sf-lib-close-x');
            const cancelBtn = dialog.querySelector('#sf-lib-cancel-edit');
            const saveBtn = dialog.querySelector('#sf-lib-save-edit');
            const resetBtn = dialog.querySelector('#sf-lib-reset-edit');
            const labelInput = dialog.querySelector('#sf-lib-custom-label');

            labelInput.focus();
            labelInput.select();

            const closeDialog = (result) => {
                dialog.close();
                dialog.remove();
                resolve(result);
            };

            closeXBtn.addEventListener('click', () => closeDialog(null));
            cancelBtn.addEventListener('click', () => closeDialog(null));
            saveBtn.addEventListener('click', () => closeDialog(labelInput.value));
            // Reset returns a sentinel so the caller can remove the custom mapping
            if (resetBtn) resetBtn.addEventListener('click', () => closeDialog('__RESET__'));

            labelInput.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') {
                    e.preventDefault();
                    closeDialog(labelInput.value);
                }
            });

            dialog.addEventListener('click', (e) => {
                if (e.target === dialog) {
                    closeDialog(null);
                }
            });

            dialog.addEventListener('cancel', (e) => {
                e.preventDefault();
                closeDialog(null);
            });
        });
    }

    function showAddCustomFieldDialog(options = {}) {
        return new Promise((resolve) => {
            const saveText = options.saveText || 'Save Field';
            const cancelText = options.cancelText || 'Cancel';
            const providerLabel = options.providerLabel || 'Salesforce';
            const fieldNameExample = providerLabel === 'Salesforce' ? 'Area__c' : 'lead_source_detail';

            // Use native <dialog> element to ensure proper stacking above WinJS panels
            const dialog = document.createElement('dialog');
            dialog.className = 'sf-lib-dialog sf-dialog';
            dialog.setAttribute('aria-labelledby', 'sf-lib-dialog-title');

            dialog.innerHTML = `
                <div class="sf-modal__header">
                    <span class="sf-icon-badge sf-icon-badge--accent" aria-hidden="true">
                        <i class="fa-solid fa-plus"></i>
                    </span>
                    <h3 class="sf-modal__title" id="sf-lib-dialog-title">${_t('crmSettings.addCustomField', 'Add Custom Field')}</h3>
                    <button id="sf-lib-close-x" class="sf-icon-btn" aria-label="${cancelText}">
                        <i class="fa-solid fa-xmark"></i>
                    </button>
                </div>
                <div class="sf-modal__body">
                    <div style="margin-bottom: 16px;">
                        <label class="sf-field-label" for="sf-lib-field-name">${_t('crmSettings.fieldName', 'Field Name *')}</label>
                        <input type="text" id="sf-lib-field-name" class="sf-input" placeholder="${_t('crmSettings.fieldNamePlaceholder', 'e.g., {0}').replace('{0}', fieldNameExample)}" />
                        <p id="sf-lib-field-name-error" class="sf-field-error" role="alert"></p>
                        <p class="sf-field-hint">${_t('crmSettings.verifyFieldName', 'You must first verify the exact field name in {0} and enter it here without spaces.').replace('{0}', providerLabel)}</p>
                    </div>
                    <div>
                        <label class="sf-field-label" for="sf-lib-field-value">${_t('crmSettings.defaultValue', 'Default Value')}</label>
                        <textarea id="sf-lib-field-value" class="sf-textarea" rows="3" placeholder="${_t('crmSettings.defaultValuePlaceholder', 'e.g., Germany, France')}"></textarea>
                        <p class="sf-field-hint">${_t('crmSettings.optionalDefaultValue', 'Optional default value for this custom field')}</p>
                    </div>
                </div>
                <div class="sf-modal__footer">
                    <button id="sf-lib-cancel" class="sf-btn sf-btn--secondary">
                        ${cancelText}
                    </button>
                    <button id="sf-lib-save" class="sf-btn sf-btn--primary">
                        <i class="fa-solid fa-check" aria-hidden="true"></i> ${saveText}
                    </button>
                </div>
            `;

            if (document.body.classList.contains('cnv-ui-dark')) {
                dialog.classList.add('cnv-ui-dark');
            }

            document.body.appendChild(dialog);
            dialog.showModal();

            const closeXBtn = dialog.querySelector('#sf-lib-close-x');
            const cancelBtn = dialog.querySelector('#sf-lib-cancel');
            const saveBtn = dialog.querySelector('#sf-lib-save');
            const nameInput = dialog.querySelector('#sf-lib-field-name');
            const valueInput = dialog.querySelector('#sf-lib-field-value');

            nameInput.focus();

            const closeDialog = (result) => {
                dialog.close();
                dialog.remove();
                resolve(result);
            };

            const errorEl = dialog.querySelector('#sf-lib-field-name-error');

            const validateAndSave = () => {
                const fieldName = nameInput.value.trim();
                const fieldValue = valueInput.value.trim();

                if (!fieldName) {
                    errorEl.textContent = _t('crmSettings.fieldNameRequired', 'Field name is required.');
                    errorEl.style.display = 'block';
                    nameInput.classList.add('sf-input--error');
                    nameInput.focus();
                    return;
                }
                if (!fieldName.match(/^[a-zA-Z][a-zA-Z0-9_]*(__c)?$/)) {
                    errorEl.textContent = _t('crmSettings.fieldNameInvalid', 'Invalid field name: no spaces allowed. Use only letters, numbers and underscores (e.g. {0}).').replace('{0}', fieldNameExample);
                    errorEl.style.display = 'block';
                    nameInput.classList.add('sf-input--error');
                    nameInput.focus();
                    return;
                }

                closeDialog({ fieldName, fieldValue });
            };

            nameInput.addEventListener('input', () => {
                errorEl.style.display = 'none';
                nameInput.classList.remove('sf-input--error');
            });

            closeXBtn.addEventListener('click', () => closeDialog(null));
            cancelBtn.addEventListener('click', () => closeDialog(null));
            saveBtn.addEventListener('click', validateAndSave);

            nameInput.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') {
                    e.preventDefault();
                    validateAndSave();
                }
            });

            dialog.addEventListener('click', (e) => {
                if (e.target === dialog) {
                    closeDialog(null);
                }
            });

            dialog.addEventListener('cancel', (e) => {
                e.preventDefault();
                closeDialog(null);
            });
        });
    }

    function showEditCustomFieldDialog(fieldName, currentValue, options = {}) {
        return new Promise((resolve) => {
            const saveText = options.saveText || 'Save Changes';
            const cancelText = options.cancelText || 'Cancel';
            const currentLabel = options.currentLabel || '';
            const providerLabel = options.providerLabel || 'Salesforce';
            const fieldNameExample = providerLabel === 'Salesforce' ? 'Branch__c' : 'branch';
            const providerFieldNameLabel = providerLabel === 'Salesforce' ? 'SF Field Name' : _t('crmSettings.providerFieldName', '{0} Field Name').replace('{0}', providerLabel);

            const dialog = document.createElement('dialog');
            dialog.className = 'sf-lib-dialog sf-dialog';
            dialog.setAttribute('aria-labelledby', 'sf-lib-dialog-title');

            dialog.innerHTML = `
                <div class="sf-modal__header">
                    <span class="sf-icon-badge sf-icon-badge--accent" aria-hidden="true">
                        <i class="fa-solid fa-pen-to-square"></i>
                    </span>
                    <h3 class="sf-modal__title" id="sf-lib-dialog-title">${_t('crmSettings.editCustomField', 'Edit Custom Field')}</h3>
                    <button id="sf-lib-close-x" class="sf-icon-btn" aria-label="${cancelText}">
                        <i class="fa-solid fa-xmark"></i>
                    </button>
                </div>
                <div class="sf-modal__body">
                    <div style="margin-bottom: 16px;">
                        <label class="sf-field-label" for="sf-lib-field-name">${providerFieldNameLabel}</label>
                        <input type="text" id="sf-lib-field-name" class="sf-input" value="${fieldName}" />
                        <p class="sf-field-hint">${_t('crmSettings.exactFieldApiName', 'Exact field API name in {0} (e.g. {1})').replace('{0}', providerLabel).replace('{1}', fieldNameExample)}</p>
                    </div>
                    <div style="margin-bottom: 16px;">
                        <label class="sf-field-label" for="sf-lib-field-label">Display Label</label>
                        <input type="text" id="sf-lib-field-label" class="sf-input" placeholder="${fieldName}" value="${currentLabel}" />
                        <p class="sf-field-hint">${_t('crmSettings.fieldListNameHint', 'Name shown in the field list (leave empty to use the {0} field name)').replace('{0}', providerLabel)}</p>
                    </div>
                    <div>
                        <label class="sf-field-label" for="sf-lib-field-value">${_t('crmSettings.defaultValue', 'Default Value')}</label>
                        <textarea id="sf-lib-field-value" class="sf-textarea" rows="3">${currentValue}</textarea>
                        <p class="sf-field-hint">${_t('crmSettings.updateDefaultValue', 'Update the default value for this custom field')}</p>
                    </div>
                </div>
                <div class="sf-modal__footer">
                    <button id="sf-lib-cancel" class="sf-btn sf-btn--secondary">
                        ${cancelText}
                    </button>
                    <button id="sf-lib-save" class="sf-btn sf-btn--primary">
                        <i class="fa-solid fa-check" aria-hidden="true"></i> ${saveText}
                    </button>
                </div>
            `;

            if (document.body.classList.contains('cnv-ui-dark')) {
                dialog.classList.add('cnv-ui-dark');
            }

            document.body.appendChild(dialog);
            dialog.showModal();

            const closeXBtn = dialog.querySelector('#sf-lib-close-x');
            const cancelBtn = dialog.querySelector('#sf-lib-cancel');
            const saveBtn = dialog.querySelector('#sf-lib-save');
            const sfNameInput = dialog.querySelector('#sf-lib-field-name');
            const labelInput = dialog.querySelector('#sf-lib-field-label');
            const valueInput = dialog.querySelector('#sf-lib-field-value');

            sfNameInput.focus();
            sfNameInput.select();

            const closeDialog = (result) => {
                dialog.close();
                dialog.remove();
                resolve(result);
            };

            const doSave = () => closeDialog({
                sfFieldName: sfNameInput.value.trim(),
                label: labelInput.value.trim(),
                value: valueInput.value
            });

            closeXBtn.addEventListener('click', () => closeDialog(null));
            cancelBtn.addEventListener('click', () => closeDialog(null));
            saveBtn.addEventListener('click', doSave);

            [sfNameInput, labelInput].forEach(input => {
                input.addEventListener('keydown', (e) => {
                    if (e.key === 'Enter') {
                        e.preventDefault();
                        doSave();
                    }
                });
            });

            dialog.addEventListener('click', (e) => {
                if (e.target === dialog) {
                    closeDialog(null);
                }
            });

            dialog.addEventListener('cancel', (e) => {
                e.preventDefault();
                closeDialog(null);
            });
        });
    }

    function isStandardSalesforceField(fieldName) {
        const standardFields = [
            'Address', 'AnnualRevenue', 'City', 'CleanStatus', 'Company',
            'CompanyDunsNumber', 'ConvertedAccountId', 'ConvertedContactId',
            'ConvertedDate', 'ConvertedOpportunityId', 'Country', 'CountryCode',  'CreatedById', 'CreatedDate', 'DandbCompanyId', 'Description', 'Email', 'EmailBouncedDate', 'EmailBouncedReason', 'Fax', 'FirstName',  'GeocodeAccuracy', 'Id', 'IndividualId', 'Industry', 'IsConverted',
            'IsDeleted', 'IsPriorityRecord', 'IsUnreadByOwner', 'Jigsaw',
            'JigsawContactId', 'LastActivityDate', 'LastModifiedById',
            'LastModifiedDate', 'LastName', 'LastReferencedDate', 'LastViewedDate',
            'Latitude', 'LeadSource', 'Longitude', 'MasterRecordId', 'MobilePhone',
            'Name', 'NumberOfEmployees', 'OwnerId', 'Phone', 'PhotoUrl',
            'PostalCode', 'Rating', 'Salutation', 'State', 'StateCode', 'Status',
            'Street', 'SystemModstamp', 'Title', 'Website'
        ];

        return standardFields.includes(fieldName);
    }

    function isSystemField(fieldName) {
        const systemFields = [
            '__metadata', 'KontaktViewId', 'Id', 'ContactId', 'CreatedDate', 'LastModifiedDate', 'CreatedById', 'LastModifiedById', 'SystemModstamp', 'DeviceId',
                 'DeviceRecordId', 'EventId', 'RequestBarcode', 'StatusMessage'
        ];
        return systemFields.includes(fieldName);
    }

    // Guard: a user may map a read-only LS source (e.g. CreatedById) TO a writable
    // SF custom field, but never use one of these read-only fields as the SF
    // TARGET — Salesforce would reject the create/update.
    function isNonWritableSalesforceField(fieldName) {
        const nonWritable = [
            'Id', 'IsDeleted', 'MasterRecordId',
            'CreatedById', 'CreatedDate', 'LastModifiedById', 'LastModifiedDate',
            'SystemModstamp', 'LastActivityDate', 'LastViewedDate', 'LastReferencedDate',
            'Name', 'IsConverted', 'ConvertedDate', 'ConvertedAccountId',
            'ConvertedContactId', 'ConvertedOpportunityId', 'PhotoUrl', 'CleanStatus',
            'Jigsaw', 'JigsawContactId', 'GeocodeAccuracy', 'EmailBouncedReason',
            'EmailBouncedDate', 'IndividualId'
        ];
        return nonWritable.includes((fieldName || '').trim());
    }

    // Single source of truth for "is this a legal mapping TARGET", called from
    // every place a target field name can be set: editing an existing
    // mapping's label, adding a brand-new custom field, and editing an
    // existing custom field's name. A QA pass found "Edit Custom Field" had
    // none of these checks (only the other two did), letting a field silently
    // get re-pointed at a read-only HubSpot property through that one path -
    // this function exists so a future 4th entry point can't repeat that by
    // duplicating (and forgetting) the same three checks again.
    // Returns an error message string to show and reject, or null if fine.
    async function validateTargetFieldName(fieldName, fieldMappingService) {
        const targetApiEndpoint = fieldMappingService?.apiEndpointValue || 'LeadSuccess_Event_API';
        const trimmed = (fieldName || '').trim();

        if (targetApiEndpoint === 'LeadSuccess_Event_API' && isNonWritableSalesforceField(trimmed)) {
            return `"${trimmed}" is a read-only Salesforce system field and cannot be a mapping target. Use a writable field (e.g. a custom field ending in __c).`;
        }
        if (targetApiEndpoint === 'HubSpot' && trimmed !== trimmed.toLowerCase()) {
            return `"${trimmed}" must be lowercase — HubSpot property names cannot contain uppercase letters (e.g. use "address", not "Address").`;
        }
        if (targetApiEndpoint === 'HubSpot' && window.HubspotLeadLib) {
            const readOnlyFields = await window.HubspotLeadLib.getReadOnlyPropertyNames();
            if (readOnlyFields.has(trimmed.toLowerCase())) {
                return `"${trimmed}" is a read-only property in your HubSpot account — HubSpot ignores values written to it. Map to a different property instead.`;
            }
        }
        // Pipedrive targets are labels or keys; only unwritable fields are rejected.
        if (targetApiEndpoint === 'Pipedrive' && window.PipedriveLeadLib) {
            const readOnlyFields = await window.PipedriveLeadLib.getReadOnlyPropertyNames();
            if (readOnlyFields.has(trimmed.toLowerCase())) {
                return `"${trimmed}" is a Pipedrive field LeadSuccess cannot write (system field or unsupported type). Map to a different field instead.`;
            }
        }
        return null;
    }

    // Unlike validateTargetFieldName (which blocks a definitely-invalid
    // target), this only WARNS — a custom field name that doesn't exist YET
    // in HubSpot isn't necessarily wrong: the customer may create that
    // property right after (the field stays active either way - deliberately
    // NOT auto-deactivated - so the warning must be loud enough that it
    // can't be missed). QA found "Add Custom Field" silently accepted a
    // nonexistent name (e.g. "test_field") with no signal at all, only
    // failing much later via checkFieldsExistence's 422 at actual transfer
    // time — by then disconnected from the moment the typo was made, AND
    // that 422 blocks the ENTIRE batch (every lead, not just ones using this
    // field) until the property is created or the field is deactivated. That
    // blast radius is why this is shown as an 'error'-styled toast even
    // though it isn't blocking the save itself. Returns a warning message to
    // show, or null if the name is confirmed to exist (or its existence
    // couldn't be checked).
    async function checkTargetFieldExistsWarning(fieldName, fieldMappingService) {
        const targetApiEndpoint = fieldMappingService?.apiEndpointValue || 'LeadSuccess_Event_API';
        if (targetApiEndpoint === 'Pipedrive' && window.PipedriveLeadLib) {
            const typed = (fieldName || '').trim();
            const pdNames = await window.PipedriveLeadLib.getAllPropertyNames();
            if (!pdNames || pdNames.has(typed.toLowerCase())) return null;
            return _t('crmSettings.targetFieldMissingWarningPipedrive', 'Make sure "{0}" exists as a person field in your Pipedrive account, otherwise every batch transfer will show an error for this field until you create it there, or deactivate it here.').replace('{0}', typed);
        }
        if (targetApiEndpoint !== 'HubSpot' || !window.HubspotLeadLib) return null;
        const trimmed = (fieldName || '').trim().toLowerCase();
        const allNames = await window.HubspotLeadLib.getAllPropertyNames();
        // null means the check itself failed (offline, backend error) - stay
        // silent rather than warn about something we couldn't verify.
        if (!allNames) return null;
        if (!allNames.has(trimmed)) {
            return _t('crmSettings.targetFieldMissingWarning', 'Make sure "{0}" exists as a property in your HubSpot account, otherwise every batch transfer will show an error for this field until you create it there, or deactivate it here.').replace('{0}', trimmed);
        }
        return null;
    }

    // QA found "Add Custom Field" happily accepted "jobtitle" as a target
    // even though "LS: Title" was already explicitly mapped there - two
    // active fields silently writing the same HubSpot property, with
    // whichever one buildContactData processes second winning (see
    // buildContactData's "if (contactData[hubspotProperty] === undefined)"
    // guard - the first writer wins, actually, making the second field's
    // value silently dropped instead of overwriting, which is its own subtle
    // trap). Checks only the sources that would ACTUALLY collide at transfer
    // time: other active custom fields, and other fields with an explicit
    // customLabels mapping to this same target - not every possible implicit
    // lowercase target, which would flag harmless coincidences on inactive
    // fields. excludeFieldName lets a rename check against every OTHER
    // target without flagging the field's own prior name.
    function checkDuplicateTargetWarning(fieldName, fieldMappingService, excludeFieldName) {
        const targetApiEndpoint = fieldMappingService?.apiEndpointValue || 'LeadSuccess_Event_API';
        if (targetApiEndpoint !== 'HubSpot' && targetApiEndpoint !== 'Pipedrive') return null;
        const providerField = targetApiEndpoint === 'Pipedrive' ? 'Pipedrive field' : 'HubSpot property';
        const trimmed = (fieldName || '').trim().toLowerCase();

        const customLabels = fieldMappingService?.customLabels || {};
        for (const [sourceField, target] of Object.entries(customLabels)) {
            if (sourceField === excludeFieldName) continue;
            if ((target || '').trim().toLowerCase() === trimmed) {
                return `"${trimmed}" is already mapped from "${sourceField}". Both fields would write the same ${providerField} — only one value will actually be sent.`;
            }
        }

        const customFields = fieldMappingService?.customFields || [];
        for (const cf of customFields) {
            const cfName = cf.sfFieldName || cf.fieldName || cf.name;
            if (cfName === excludeFieldName) continue;
            if (cf.active && (cfName || '').trim().toLowerCase() === trimmed) {
                return `"${trimmed}" is already used by another active custom field. Both fields would write the same ${providerField} — only one value will actually be sent.`;
            }
        }
        return null;
    }

    function _t(key, fallback) {
        try {
            if (typeof WinJS !== 'undefined' && WinJS.Resources && WinJS.Resources.getString) {
                const result = WinJS.Resources.getString(key);
                if (result && !result.empty) return result.value;
            }
        } catch (e) { /* ignore */ }
        return fallback;
    }

    // Each CRM uses its official logo (crm-icon-* classes in
    // salesforceLeadLib.css); Font Awesome has no Dynamics glyph at all.
    // Unknown providers fall back to a generic plug icon.
    function _providerIconClass(apiEndpointValue) {
        if (apiEndpointValue === 'LeadSuccess_Event_API') return 'crm-icon-salesforce';
        if (apiEndpointValue === 'HubSpot') return 'crm-icon-hubspot';
        if (apiEndpointValue === 'Dynamics365') return 'crm-icon-dynamics';
        if (apiEndpointValue === 'Pipedrive') return 'crm-icon-pipedrive';
        return 'fa-solid fa-plug';
    }

    class SalesforceLeadLib {
        constructor(config = {}) {
            this.config = {
                backendUrl: config.backendUrl || (window.location.hostname === 'localhost'
                    ? 'http://localhost:5001'
                    : 'https://lsapisfbackend.convey.de/'),
                serverName: 'lstest.convey.de',
                apiName: 'apisftest',
                ...config
            };

            injectCSS();

            this.connectionManager = ConnectionPersistenceManager;
            this.leadEditsManager = new LeadEditsManager();
            this.fieldMappingService = new CrmProviders.FieldMappingService({
                serverName: config.serverName,
                apiName: config.apiName,
                // Defaults keep Salesforce's own behavior for callers that don't pass these;
                // openFieldMapping passes HubSpot's own values for its instance instead.
                apiEndpointValue: config.apiEndpointValue || 'LeadSuccess_Event_API',
                defaultMappings: config.defaultMappings || STANDARD_SALESFORCE_LEAD_FIELDS,
                // Provider-scoped cache so HubSpot's fieldmap/apifields entries never collide with Salesforce's for the same eventId
                dataCache: config.dataCache || SalesforceLeadLib._dataCache,
                portalConfig: SalesforceLeadLib._portalConfig
            });

            this.currentLeadData = null;
            this.currentContainer = null;
            this.isTransferInProgress = false;

            console.log(`SalesforceLeadLib v${this.version} initialized`);
        }

        async initialize(container, leadData, credentials, options = {}) {
            try {
                this.currentContainer = container;
                this.currentLeadData = leadData;

                if (credentials) {
                    sessionStorage.setItem('credentials', credentials);
                }

                const eventId = options.eventId || leadData?.EventId || leadData?.Id;
                if (eventId) {
                    sessionStorage.setItem('selectedEventId', eventId);
                    await this.fieldMappingService.initializeFields(leadData, eventId);
                }

                return toWinJSPromise(Promise.resolve({ success: true }));
            } catch (error) {
                console.error('Initialization error:', error);
                return toWinJSPromise(Promise.reject(error));
            }
        }

        async loadLead(container, leadData, eventId) {
            try {
                this.currentContainer = container;
                this.currentLeadData = leadData;

                if (eventId) {
                    sessionStorage.setItem('selectedEventId', eventId);
                    await this.fieldMappingService.initializeFields(leadData, eventId);
                }

                const html = this._generateLeadHTML(leadData);
                container.innerHTML = html;

                this._attachEventListeners();

                return toWinJSPromise(Promise.resolve({ success: true }));
            } catch (error) {
                console.error('Load lead error:', error);
                return toWinJSPromise(Promise.reject(error));
            }
        }

        async transferLead(leadData) {
            try {
                if (this.isTransferInProgress) {
                    throw new Error('Transfer already in progress');
                }

                this.isTransferInProgress = true;
                this.fieldMappingService.setTransferMode(true);

                const { salesforceData: activeFields, externalIdField } = this._collectActiveFieldsOnly(leadData);

                if (!activeFields || Object.keys(activeFields).length === 0) {
                    throw new Error('No active fields with values to transfer');
                }

                const hasLastName = activeFields.LastName && String(activeFields.LastName).trim() !== '';
                const hasCompany = activeFields.Company && String(activeFields.Company).trim() !== '';

                if (!hasLastName && !hasCompany) {
                    throw new Error('Both Last Name and Company are required fields.');
                }

                const modal = showTransferLoadingModal('Transferring lead to Salesforce...');

                const response = await this._transferToSalesforce(activeFields, externalIdField);

                if (modal) modal.remove();

                if (!response.ok) {
                    const errorData = await response.json().catch(() => ({}));
                    throw new Error(errorData.message || `Transfer failed with status ${response.status}`);
                }

                const result = await response.json();

                this.isTransferInProgress = false;
                this.fieldMappingService.setTransferMode(false);

                return toWinJSPromise(Promise.resolve({
                    success: true,
                    salesforceId: result.salesforceId,
                    message: result.message
                }));

            } catch (error) {
                this.isTransferInProgress = false;
                this.fieldMappingService.setTransferMode(false);
                console.error('Transfer error:', error);
                return toWinJSPromise(Promise.reject(error));
            }
        }

        async connect(credentials) {
            try {
                if (credentials) {
                    sessionStorage.setItem('credentials', credentials);
                }

                const orgId = 'default';
                localStorage.setItem('orgId', orgId);

                const authUrl = `${this.config.backendUrl}/auth/salesforce?orgId=${encodeURIComponent(orgId)}`;

                // Centered on the BROWSER WINDOW (not the physical screen) so it lands correctly on multi-monitor / RDP setups.
                const width = 600;
                const height = 750;
                const dualLeft = window.screenLeft ?? window.screenX ?? 0;
                const dualTop = window.screenTop ?? window.screenY ?? 0;
                const winW = window.outerWidth || screen.width;
                const winH = window.outerHeight || screen.height;
                const left = Math.round(dualLeft + (winW - width) / 2);
                const top = Math.round(dualTop + (winH - height) / 2);

                const popup = window.open(
                    authUrl,
                    'salesforce-auth',
                    `width=${width},height=${height},left=${left},top=${top},scrollbars=yes,resizable=yes`
                );

                if (!popup) {
                    throw new Error("Popup was blocked. Please allow popups for this site.");
                }

                return new Promise((resolve, reject) => {
                    const messageListener = (event) => {
                        if (event.data && event.data.type === 'SALESFORCE_AUTH_SUCCESS') {
                            console.log('OAuth success message received:', event.data);

                            const realOrgId = event.data.orgId;
                            const userInfo = event.data.userInfo;
                            localStorage.setItem('orgId', realOrgId);
                            if (event.data.sessionToken) {
                                localStorage.setItem('sf_session_token', event.data.sessionToken);
                            }
                            if (event.data.accessToken) {
                                localStorage.setItem('sf_access_token', event.data.accessToken);
                            }
                            if (event.data.instanceUrl) {
                                localStorage.setItem('sf_instance_url', event.data.instanceUrl);
                            }
                            if (event.data.refreshToken) {
                                localStorage.setItem('sf_refresh_token', event.data.refreshToken);
                            }

                            popup.close();
                            clearInterval(checkClosed);
                            window.removeEventListener('message', messageListener);

                            if (userInfo) {
                                console.log('Using userInfo from OAuth event:', userInfo);
                                this.connectionManager.saveConnection(userInfo);
                                localStorage.setItem('sf_user_info', JSON.stringify(userInfo));
                                resolve({ success: true, userInfo });
                            } else {
                                this._checkAuthenticationStatus().then(resolve).catch(reject);
                            }
                        }
                    };

                    window.addEventListener('message', messageListener);

                    const checkClosed = setInterval(() => {
                        if (popup.closed) {
                            clearInterval(checkClosed);
                            window.removeEventListener('message', messageListener);
                            this._checkAuthenticationStatus().then(resolve).catch(reject);
                        }
                    }, 1000);
                });

            } catch (error) {
                console.error('Connection error:', error);
                return toWinJSPromise(Promise.reject(error));
            }
        }

        async disconnect() {
            try {
                // Must read these BEFORE clearing localStorage — the backend needs
                // X-Org-Id/X-Session-Token to find the connection to remove, or the
                // disk-persisted connection survives the logout.
                const orgId = localStorage.getItem('orgId') || '';
                const sessionToken = localStorage.getItem('sf_session_token') || '';

                this.connectionManager.clearConnection();
                localStorage.removeItem('orgId');
                localStorage.removeItem('sf_session_token');
                localStorage.removeItem('sf_access_token');
                localStorage.removeItem('sf_instance_url');
                localStorage.removeItem('sf_refresh_token');
                localStorage.removeItem('sf_user_info');
                localStorage.removeItem('sf_connected');
                localStorage.removeItem('sf_connected_at');

                await fetch(`${this.config.backendUrl}/api/logout`, {
                    method: 'POST',
                    credentials: 'include',
                    headers: {
                        'Content-Type': 'application/json',
                        ...(orgId && { 'X-Org-Id': orgId }),
                        ...(sessionToken && { 'X-Session-Token': sessionToken })
                    }
                }).catch(err => console.warn('Server logout failed:', err));

                return { success: true };

            } catch (error) {
                console.error('Disconnect error:', error);
                throw error;
            }
        }

        clear(container) {
            if (container) {
                container.innerHTML = '';
            }
            this.currentLeadData = null;
            this.currentContainer = null;
        }

        _generateLeadHTML(leadData) {
            return `
                <div class="sf-lib-container">
                    <div class="sf-lib-header">
                        <h2>Lead Information</h2>
                        <button id="sf-lib-transfer-btn" class="sf-lib-btn-primary">Transfer to Salesforce</button>
                    </div>
                    <div class="sf-lib-fields">
                        ${this._generateFieldsHTML(leadData)}
                    </div>
                </div>
            `;
        }

        _generateFieldsHTML(leadData) {
            const processedData = this.fieldMappingService.applyCustomLabels(leadData);
            let html = '';

            for (const [fieldName, fieldInfo] of Object.entries(processedData)) {
                if (isSystemField(fieldName)) continue;

                html += `
                    <div class="sf-lib-field-row" data-field-name="${fieldName}">
                        <div class="sf-lib-field-label">${fieldInfo.label || fieldName}</div>
                        <div class="sf-lib-field-value">${fieldInfo.value || '-'}</div>
                        <div class="sf-lib-field-actions">
                            <label class="sf-lib-toggle-switch">
                                <input type="checkbox" ${fieldInfo.active ? 'checked' : ''}>
                                <span class="sf-lib-toggle-slider"></span>
                            </label>
                        </div>
                    </div>
                `;
            }

            return html;
        }

        _attachEventListeners() {
            if (!this.currentContainer) return;

            const transferBtn = this.currentContainer.querySelector('#sf-lib-transfer-btn');
            if (transferBtn) {
                transferBtn.addEventListener('click', () => {
                    this.transferLead(this.currentLeadData)
                        .then(result => {
                            showSuccessModal(_t('sforce.transferSuccessTitle', 'Transfer Successful'), result.message);
                        })
                        .catch(error => {
                            showErrorModal(_t('sforce.transferFailedTitle', 'Transfer Failed'), error.message);
                        });
                });
            }

            const toggles = this.currentContainer.querySelectorAll('.sf-lib-toggle-switch input');
            toggles.forEach(toggle => {
                toggle.addEventListener('change', async (e) => {
                    const row = e.target.closest('.sf-lib-field-row');
                    const fieldName = row.dataset.fieldName;
                    const isActive = e.target.checked;

                    await this.fieldMappingService.setFieldConfig(fieldName, { active: isActive });
                });
            });
        }

        // Returns { salesforceData, externalIdField }; non-standard SF fields get __c suffix automatically.
        _collectActiveFieldsOnly(leadData) {
            const salesforceData = {};
            const excludedFields = new Set(['__metadata', 'KontaktViewId']);
            const fieldConfigArray = this.fieldMappingService.fieldConfig?.config?.fields || [];
            const hasFieldConfig = fieldConfigArray.length > 0;

            console.log('_collectActiveFieldsOnly - fieldConfig has', fieldConfigArray.length, 'fields');
            console.log('_collectActiveFieldsOnly - customLabels:', JSON.stringify(this.fieldMappingService.customLabels || {}));

            if (!hasFieldConfig) {
                console.warn('No field config found - using default standard SF fields');
                for (const [fieldName, value] of Object.entries(leadData)) {
                    if (excludedFields.has(fieldName)) continue;
                    if (!isStandardSalesforceField(fieldName)) continue;
                    if (!value || (typeof value === 'string' && value.trim() === '')) continue;

                    salesforceData[fieldName] = typeof value === 'string' ? value.trim() : value;
                }
                return { salesforceData, externalIdField: null };
            }

            const activeFieldsMap = new Map();
            for (const configField of fieldConfigArray) {
                if (configField.active === true) {
                    activeFieldsMap.set(configField.fieldName, configField);
                }
            }

            const customFields = this.fieldMappingService.customFields || [];
            for (const customField of customFields) {
                if (customField.active === true && customField.sfFieldName) {
                    activeFieldsMap.set(customField.id || customField.sfFieldName, {
                        fieldName: customField.sfFieldName,
                        isCustomField: true,
                        value: customField.value
                    });
                }
            }

            console.log('_collectActiveFieldsOnly - Active fields:', Array.from(activeFieldsMap.keys()));

            for (const [fieldName, configField] of activeFieldsMap) {
                if (excludedFields.has(fieldName)) continue;

                let value = leadData[fieldName];

                if (configField.isCustomField && configField.value) {
                    value = configField.value;
                }

                if (!value || (typeof value === 'string' && (value.trim() === '' || value === 'N/A'))) {
                    continue;
                }

                let sfFieldName = fieldName;
                if (!isStandardSalesforceField(fieldName)) {
                    const customLabel = this.fieldMappingService.customLabels?.[fieldName];
                    if (customLabel) sfFieldName = customLabel;
                    if (!sfFieldName.endsWith('__c')) {
                        sfFieldName = sfFieldName + '__c';
                    }
                }

                // Numeric fields must be sent as numbers, not strings
                if (sfFieldName === 'AnnualRevenue' || sfFieldName === 'NumberOfEmployees') {
                    const numValue = Number(value);
                    if (!isNaN(numValue)) salesforceData[sfFieldName] = numValue;
                    continue;
                }

                salesforceData[sfFieldName] = typeof value === 'string' ? value.trim() : value;
            }

            // Force required SF fields (LastName, Company) - SF rejects leads without these
            const requiredSfFields = ['LastName', 'Company'];
            for (const reqField of requiredSfFields) {
                if (!salesforceData[reqField]) {
                    const customLabels = this.fieldMappingService?.customLabels || {};
                    for (const [odataField, sfField] of Object.entries(customLabels)) {
                        if (sfField === reqField && leadData[odataField]) {
                            salesforceData[reqField] = typeof leadData[odataField] === 'string'
                                ? leadData[odataField].trim() : leadData[odataField];
                            break;
                        }
                    }
                    if (!salesforceData[reqField] && leadData[reqField]) {
                        salesforceData[reqField] = typeof leadData[reqField] === 'string'
                            ? leadData[reqField].trim() : leadData[reqField];
                    }
                }
            }

            const externalIdSfField = this.fieldMappingService?.customLabels?.['Id'];
            if (externalIdSfField?.trim()?.endsWith('__c') && leadData.Id) {
                salesforceData[externalIdSfField.trim()] = leadData.Id;
            }
            const externalIdField = externalIdSfField?.trim()?.endsWith('__c')
                ? externalIdSfField.trim() : null;

            return { salesforceData, externalIdField };
        }

        async _reactivateSession() {
            const orgId = localStorage.getItem('orgId') || 'default';
            const refreshToken = localStorage.getItem('sf_refresh_token');

            if (refreshToken) {
                try {
                    const response = await fetch(`${this.config.backendUrl}/api/salesforce/refresh`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        credentials: 'include',
                        body: JSON.stringify({ refreshToken, organizationId: orgId })
                    });
                    if (response.ok) {
                        const data = await response.json();
                        if (data.sessionId) localStorage.setItem('sf_session_token', data.sessionId);
                        if (data.accessToken) localStorage.setItem('sf_access_token', data.accessToken);
                        if (data.instanceUrl) localStorage.setItem('sf_instance_url', data.instanceUrl);
                        if (data.refreshToken) localStorage.setItem('sf_refresh_token', data.refreshToken);
                        return true;
                    }
                    localStorage.removeItem('sf_refresh_token');
                } catch { /* fall through to accessToken attempt */ }
            }

            // Fallback: existing access token (valid ~2h)
            const accessToken = localStorage.getItem('sf_access_token');
            const instanceUrl = localStorage.getItem('sf_instance_url');
            if (!accessToken || !instanceUrl) return false;

            try {
                const response = await fetch(`${this.config.backendUrl}/api/salesforce/login`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    credentials: 'include',
                    body: JSON.stringify({ accessToken, instanceUrl, organizationId: orgId })
                });
                if (!response.ok) return false;
                const data = await response.json();
                if (data.sessionId) localStorage.setItem('sf_session_token', data.sessionId);
                return true;
            } catch {
                return false;
            }
        }

        async _transferToSalesforce(leadData, externalIdField = null) {
            const apiUrl = `${this.config.backendUrl}/api/salesforce/leads`;
            const orgId = localStorage.getItem('orgId') || 'default';
            const sessionToken = localStorage.getItem('sf_session_token') || '';

            const payload = {
                leadData: leadData,
                attachments: [],
                leadId: this.currentLeadData?.KontaktViewId || this.currentLeadData?.Id,
                ...(externalIdField && { externalIdField })
            };

            const doFetch = async () => {
                const token = localStorage.getItem('sf_session_token') || '';
                return fetch(apiUrl, {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        'Accept': 'application/json',
                        'X-Org-Id': orgId,
                        ...(token && { 'X-Session-Token': token })
                    },
                    credentials: 'include',
                    body: JSON.stringify(payload)
                });
            };

            let response = await doFetch();

            if (response.status === 401) {
                const reactivated = await this._reactivateSession();
                if (reactivated) {
                    response = await doFetch();
                } else {
                    return {
                        ok: false,
                        status: 401,
                        sessionExpired: true,
                        json: async () => ({ message: 'Salesforce session expired. Please reconnect to Salesforce and try again.' })
                    };
                }
            }

            if (!response.ok) {
                const errorData = await response.json();
                return {
                    ok: false,
                    status: response.status,
                    json: async () => errorData
                };
            }

            const result = await response.json();

            return {
                ok: true,
                status: 200,
                json: async () => ({
                    success: result.success,
                    salesforceId: result.salesforceId,
                    isUpdate: result.isUpdate || false,
                    message: result.message || 'Lead transferred successfully'
                })
            };
        }

        async _checkAuthenticationStatus() {
            const isPortalContext = !this.config.backendUrl ||
                this.config.backendUrl.includes('localhost') ||
                window.location.hostname.includes('convey.de') ||
                window.location.hostname.includes('leadsuccess') ||
                SalesforceLeadLib._portalConfig;

            if (isPortalContext) {
                console.log('Portal context detected - checking localStorage for saved auth');
                const accessToken = localStorage.getItem('sf_access_token');
                const instanceUrl = localStorage.getItem('sf_instance_url');
                const savedUserInfo = localStorage.getItem('sf_user_info');
                const sfConnected = localStorage.getItem('sf_connected');

                if ((accessToken && instanceUrl) || sfConnected === 'true') {
                    console.log('Found saved Salesforce connection');
                    const userInfo = savedUserInfo ? JSON.parse(savedUserInfo) : { display_name: 'Salesforce User' };
                    return { success: true, userInfo };
                }

                return { success: false, reason: 'Portal context - no saved credentials' };
            }

            const orgId = localStorage.getItem('orgId') || 'default';

            const response = await fetch(`${this.config.backendUrl}/api/salesforce/check`, {
                method: 'GET',
                credentials: 'include',
                headers: {
                    'Content-Type': 'application/json',
                    'X-Org-Id': orgId
                }
            });

            if (response.ok) {
                const responseData = await response.json();
                const userInfo = responseData.userInfo || responseData;

                this.connectionManager.saveConnection(userInfo);

                if (responseData.tokens) {
                    localStorage.setItem('sf_access_token', responseData.tokens.access_token);
                    localStorage.setItem('sf_instance_url', responseData.tokens.instance_url);
                }

                localStorage.setItem('sf_user_info', JSON.stringify(userInfo));

                return { success: true, userInfo };
            } else {
                this.connectionManager.clearConnection();
                throw new Error('Authentication failed');
            }
        }

        /**
         * Static so it survives WinJS page destroy/re-create on every tab switch.
         * Keys: 'contacts:{eventId}' -> { items, skip, hasMore, savedAt } (SWR);
         * 'fieldmap:{eventId}:{apiEndpointValue}' -> { configDataStr } (raw JSON,
         * re-parsed on hit so local mutations never alias the cache).
         */
        static _dataCache = new Map();

        static init(serverUrl, apiName, user, password) {
            this._portalConfig = {
                serverUrl: serverUrl,
                apiName: apiName,
                user: user,
                password: password,
                baseUrl: `${serverUrl}/${apiName}`
            };

            this._instance = null;

            return true;
        }

        static _detectEnvironment() {
            const hostname = window.location.hostname;
            const port = window.location.port;

            // Anchored suffix match (exact host or "*.domain"), not a bare substring
            // check — `includes('convey.de')` would also match an attacker-controlled
            // host like "convey.de.evil.com".
            const isProductionDomain = (host, domain) => host === domain || host.endsWith('.' + domain);
            const isProductionHost = isProductionDomain(hostname, 'convey.de') ||
                                   isProductionDomain(hostname, 'azurewebsites.net') ||
                                   isProductionDomain(hostname, 'azurestaticapps.net');

            // Any localhost/127.0.0.1 is dev regardless of port — dev servers pick random
            // high ports, and treating "port !== 3000" as production wrongly pointed
            // the client at the prod backend, which CORS then blocked.
            const isLocalhost = hostname === 'localhost' ||
                                hostname === '127.0.0.1' ||
                                hostname === '[::1]';

            const isProduction = isProductionHost && !isLocalhost;

            return isProduction;
        }

        static _getInstance() {
            if (!this._portalConfig) {
                console.error('Portal configuration not initialized. Call init() first.');
                return null;
            }

            if (!this._instance) {
                const isProduction = this._detectEnvironment();
                const backendUrl = isProduction
                    ? 'https://lsapisfbackend.convey.de'
                    : 'http://localhost:5001';

                this._instance = new SalesforceLeadLib({
                    backendUrl: backendUrl,
                    serverName: this._portalConfig.serverUrl.replace(/^https?:\/\//, ''),
                    apiName: this._portalConfig.apiName
                });

                if (this._portalConfig.user && this._portalConfig.password) {
                    const creds = btoa(`${this._portalConfig.user}:${this._portalConfig.password}`);
                    this._instance.fieldMappingService.credentials = creds;
                    this._instance.credentials = creds;
                    sessionStorage.setItem('credentials', creds);
                }
            }

            return this._instance;
        }

        static clear(rootElement) {
            if (!rootElement) {
                return;
            }

            // renderContactList's infinite-scroll IntersectionObserver keeps firing on its
            // now-detached sentinel until explicitly disconnected — without this, navigating
            // away mid-scroll can trigger a stale loadNextPage() writing into a gone tbody.
            if (rootElement._sfScrollObserver) {
                rootElement._sfScrollObserver.disconnect();
                rootElement._sfScrollObserver = null;
            }

            while (rootElement.firstChild) {
                rootElement.removeChild(rootElement.firstChild);
            }
        }

        // eventId is a UUID from UniqueRecordId; null + options.recordId means localStorage-only mode.
        static async openFieldMapping(rootElement, eventId, options = {}) {
            injectCSS();
            const localStorageOnlyMode = !eventId && options.recordId;
            const storageKey = localStorageOnlyMode ? `event_${options.recordId}` : eventId;
            // Defaults to Salesforce so existing callers keep today's behavior; HubSpot's adapter passes its own values.
            const providerConfig = {
                apiEndpointValue: options.apiEndpointValue || 'LeadSuccess_Event_API',
                providerLabel: options.providerLabel || 'Salesforce',
                defaultMappings: options.defaultMappings || STANDARD_SALESFORCE_LEAD_FIELDS,
                dataCache: options.dataCache || null,
                normalizeCrmField: options.normalizeCrmField || null,
                crmAdapter: options.crmAdapter || null,
                getReadOnlyTargetFieldNames: options.getReadOnlyTargetFieldNames || null,
                // Mantis 8917: per-CRM duplicate handling card. Only providers whose
                // backend supports the modes pass this (HubSpot today); without it
                // the card is not rendered and nothing changes for that CRM.
                duplicateHandling: options.duplicateHandling || null,
                // HubSpot only: { load } returning the account's marketing events.
                marketingEvents: options.marketingEvents || null
            };
            // Salesforce is opened directly (its adapter passes no provider
            // options), so it gets its own duplicate-handling config here
            // (Mantis 8917: all three options for every connected CRM).
            if (!providerConfig.duplicateHandling && providerConfig.apiEndpointValue === 'LeadSuccess_Event_API') {
                providerConfig.duplicateHandling = SalesforceLeadLib.DUPLICATE_HANDLING;
            }

            // Stored on rootElement (same pattern as _currentFilter/_fieldMappingService
            // below) so Add/Edit Custom Field dialogs can read the active provider's
            // label without threading providerConfig through every call site.
            if (rootElement) {
                rootElement._providerLabel = providerConfig.providerLabel;
            }

            if (!rootElement) {
                throw new Error('rootElement is required');
            }

            if (!eventId && !options.recordId) {
                throw new Error('eventId (UUID) or options.recordId is required');
            }

            if (!this._portalConfig) {
                throw new Error('Library not initialized. Call init() first with Portal Admin credentials');
            }

            try {
                this.clear(rootElement);
                // Skip the loading skeleton only when BOTH config AND API fields are cached —
                // the grid needs apiFields to render, so a config-only hit would still flash an empty grid.
                const dataCache = providerConfig.dataCache || SalesforceLeadLib._dataCache;
                const configCached = !localStorageOnlyMode &&
                    dataCache.has(`fieldmap:${eventId}:${providerConfig.apiEndpointValue}`) &&
                    dataCache.has(`apifields:${eventId}:${providerConfig.apiEndpointValue}`);
                if (!configCached) {
                rootElement.innerHTML = `
                    <div class="sf-fieldmap-root" aria-busy="true" aria-label="Loading fields">
                        <div class="sf-cl-page-header">
                            <div class="sf-cl-page-header__main">
                                <div class="sf-skeleton" style="width: 40px; height: 40px; border-radius: var(--sf-radius-sm);"></div>
                                <div style="flex: 1; min-width: 260px;">
                                    <div class="sf-skeleton" style="height: 20px; max-width: 220px; margin-bottom: 8px;"></div>
                                    <div class="sf-skeleton" style="height: 13px; max-width: 320px;"></div>
                                </div>
                            </div>
                            <div class="sf-fieldmap-actions">
                                <div class="sf-skeleton" style="height: 38px; width: 150px; border-radius: var(--sf-radius-pill);"></div>
                                <div class="sf-skeleton" style="height: 38px; width: 120px;"></div>
                                <div class="sf-skeleton" style="height: 38px; width: 90px;"></div>
                            </div>
                        </div>
                        <div class="sf-cl-stat-cards">
                            <div class="sf-skeleton" style="height: 58px;"></div>
                            <div class="sf-skeleton" style="height: 58px;"></div>
                            <div class="sf-skeleton" style="height: 58px;"></div>
                            <div class="sf-skeleton" style="height: 58px;"></div>
                        </div>
                        <div class="sf-card" style="padding: 16px;">
                            <div class="sf-skeleton" style="height: 38px; max-width: 400px; margin-bottom: 16px;"></div>
                            <div class="sf-skeleton" style="height: 32px; max-width: 480px; border-radius: var(--sf-radius-pill); margin-bottom: 16px;"></div>
                            <div class="sf-fieldmap-grid">
                                ${'<div class="sf-skeleton" style="height: 56px;"></div>'.repeat(9)}
                            </div>
                        </div>
                    </div>
                `;
                }

                if (typeof WinJS !== 'undefined' && WinJS.Resources && WinJS.Resources.processAll) {
                    WinJS.Resources.processAll(rootElement);
                }

                if (localStorageOnlyMode) {
                    sessionStorage.setItem('selectedEventId', '');
                    sessionStorage.setItem('localStorageOnlyMode', 'true');
                    sessionStorage.setItem('localStorageKey', storageKey);
                } else {
                    sessionStorage.setItem('selectedEventId', eventId);
                    sessionStorage.setItem('localStorageOnlyMode', 'false');
                    sessionStorage.removeItem('localStorageKey');
                }

                const credentials = btoa(`${this._portalConfig.user}:${this._portalConfig.password}`);
                sessionStorage.setItem('credentials', credentials);
                sessionStorage.setItem('serverName', this._portalConfig.serverUrl.replace(/^https?:\/\//, ''));
                sessionStorage.setItem('apiName', this._portalConfig.apiName);

                // `this` is already the class SalesforceLeadLib is invoked as
                // (static method), so `new this(...)` builds the right instance
                // whether called as SalesforceLeadLib.openFieldMapping(...) or
                // through a future subclass — same object `new SalesforceLeadLib`
                // would have built, just not hardcoding the class name.
                const instance = new this({
                    backendUrl: this._portalConfig.baseUrl,
                    serverName: this._portalConfig.serverUrl.replace(/^https?:\/\//, ''),
                    apiName: this._portalConfig.apiName,
                    apiEndpointValue: providerConfig.apiEndpointValue,
                    defaultMappings: providerConfig.defaultMappings,
                    // Without this, the constructor's own default (SalesforceLeadLib._dataCache,
                    // see the constructor below) kicks in instead of the provider-scoped Map
                    // computed above (HubspotLeadLib._dataCache for HubSpot, etc.) — so a HubSpot
                    // toggle/save here lands in the wrong Map while renderContactList's crmExport
                    // reads/writes the right one, permanently desyncing the two views for every
                    // non-Salesforce provider.
                    dataCache: providerConfig.dataCache
                });

                const html = `
                    <div class="contenthost-background sf-fieldmap-root">
                        <div style="flex: 1; display: flex; flex-direction: column; overflow: hidden;">
                            <header class="sf-cl-page-header">
                                <div class="sf-cl-page-header__main">
                                    <div class="sf-cl-page-header__icon"><i class="fa-solid fa-sliders" aria-hidden="true"></i></div>
                                    <div class="sf-cl-page-header__text">
                                        <h1 class="sf-cl-page-header__title">${_t('crmSettings.pageTitle', 'CRM Export Settings')}</h1>
                                        <div class="sf-cl-page-header__sub">
                                            <i class="${_providerIconClass(providerConfig.apiEndpointValue)}" aria-hidden="true"></i>
                                            <span>${this._escapeHtml(providerConfig.providerLabel)}</span>
                                            <span class="sf-cl-page-header__dot">&middot;</span>
                                            <span id="sf-status-indicator" class="sf-dot sf-dot--neutral sf-dot--pulse"></span>
                                            <span id="sf-status-text" class="sf-connection-chip__text">${_t('sforce.statusChecking', 'Checking…')}</span>
                                            <span id="sf-user-section" class="sf-connection-chip__user">
                                                <span class="sf-cl-page-header__dot">|</span>
                                                <span id="sf-user-name" class="sf-connection-chip__text">Unknown</span>
                                            </span>
                                        </div>
                                    </div>
                                </div>
                                <div class="sf-fieldmap-actions">
                                    <button id="sf-connect-btn" class="sf-btn sf-btn--primary" style="display:none;">
                                        <i class="${_providerIconClass(providerConfig.apiEndpointValue)}" aria-hidden="true"></i> <span>Connect to ${providerConfig.providerLabel}</span>
                                    </button>
                                    <button id="sf-disconnect-btn" class="sf-btn sf-btn--danger-outline" style="display:none;">
                                        <i class="fa-solid fa-right-from-bracket" aria-hidden="true"></i> <span data-win-res="{textContent: 'sforce.btnDisconnect'}">Disconnect</span>
                                    </button>
                                </div>
                            </header>
                            <div class="sf-fieldmap-info-banner">
                                <i class="fa-solid fa-sliders" aria-hidden="true"></i>
                                <p id="event-info" class="sf-fieldmap-desc"><strong>${this._escapeHtml(_t('crmSettings.fieldConfigurator', 'Field Configurator'))} · ${this._escapeHtml(providerConfig.providerLabel)}</strong> ${this._escapeHtml(_t('crmSettings.fieldConfiguratorIntro', 'Configure which fields will be transferred to {0} for this event.').replace('{0}', providerConfig.providerLabel))} ${this._escapeHtml(providerConfig.apiEndpointValue === 'Pipedrive' || providerConfig.apiEndpointValue === 'Dynamics365'
                                    ? _t('crmSettings.requiredFieldLastName', 'The required field (LastName) is always included and cannot be disabled.')
                                    : _t('crmSettings.requiredFieldsLastNameCompany', 'Required fields (LastName, Company) are always included and cannot be disabled.'))}</p>
                            </div>
                            ${providerConfig.duplicateHandling ? SalesforceLeadLib._renderDuplicateHandlingCard(providerConfig) : ''}
                            ${providerConfig.marketingEvents ? SalesforceLeadLib._renderMarketingEventCard(providerConfig) : ''}
                            ${/* Temporarily hidden (05.10, Vision/Allied Vision incident) - the
                                backend endpoint this toggle depends on
                                (POST /api/salesforce/accounts-contacts) was only confirmed
                                merged on a separate feature branch, not verified live on the
                                production crm-backend. Re-enable only after that is confirmed
                                deployed, by restoring the apiEndpointValue check below. */ false ? `
                            <div class="sf-fieldmap-info-banner" id="sf-transfer-mode-banner" style="align-items: center;">
                                <i class="fa-solid fa-sitemap" aria-hidden="true"></i>
                                <div style="flex: 1; display: flex; align-items: center; justify-content: space-between; gap: 12px;">
                                    <div>
                                        <p class="sf-fieldmap-desc" style="margin: 0;"><strong>${_t('crmSettings.transferModeTitle', 'Transfer as Account + Contact')}</strong></p>
                                        <p class="sf-fieldmap-desc" style="margin: 2px 0 0; font-weight: 400;">${_t('crmSettings.transferModeDesc', 'Group leads by company into a Salesforce Account, instead of one standalone Lead per lead. Leads from the same company are linked to the same Account.')}</p>
                                    </div>
                                    <label class="sf-switch" style="flex-shrink: 0;">
                                        <input type="checkbox" id="sf-transfer-mode-toggle" ${instance.fieldMappingService.transferMode === 'account_contact' ? 'checked' : ''} />
                                        <span class="sf-switch__slider" aria-hidden="true"></span>
                                    </label>
                                </div>
                            </div>
                            ` : ''}
                            ${/* Temporarily hidden (05.10, Vision/Allied Vision incident) - will
                                come back once the no-upsert-key messaging is revisited.
                                providerConfig.apiEndpointValue === 'LeadSuccess_Event_API' &&
                                !SalesforceLeadLib.detectExternalIdField(instance.fieldMappingService) */ false ? `
                            <div class="sf-fieldmap-info-banner sf-fieldmap-info-banner--warning" id="sf-no-upsert-key-banner" style="align-items: center;">
                                <i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i>
                                <p class="sf-fieldmap-desc" style="margin: 0;">
                                    <strong>No upsert key configured.</strong> The <code>LS: Id</code> field isn't mapped to a
                                    Salesforce External ID field (one ending in <code>__c</code>, e.g. <code>LS_LeadId__c</code>).
                                    Without it, every export creates a NEW Lead instead of updating the same one on re-export.
                                    Click the <code>LS: Id</code> row's edit icon below to set it.
                                </p>
                            </div>
                            ` : ''}

                            <main style="flex: 1; overflow: hidden; padding: 16px 0; display: flex; flex-direction: column;">
                                <div id="virtual-mode-info" class="sf-card" style="display: none; padding: 16px; margin-bottom: 16px;">
                                    <div style="display: flex; align-items: flex-start; gap: 12px;">
                                        <span class="sf-icon-badge sf-icon-badge--info" style="width: 36px; height: 36px; font-size: 15px;" aria-hidden="true">
                                            <i class="fa-solid fa-circle-info"></i>
                                        </span>
                                        <div>
                                            <p style="font-size: 14px; font-weight: 600; margin: 0; color: var(--sf-text);" data-win-res="{textContent: 'crmSettings.noContactsFound'}">No contacts found for this event.</p>
                                            <p style="font-size: 13px; margin: 4px 0 0; color: var(--sf-text-2);" data-win-res="{textContent: 'crmSettings.configureTestData'}">You can configure test data below for testing the transfer. All fields are editable for testing purposes.</p>
                                        </div>
                                    </div>
                                </div>

                                <div class="sf-cl-stat-cards">
                                    <button type="button" class="sf-cl-stat-card" style="cursor: default;">
                                        <div class="sf-cl-stat-card__text">
                                            <div class="sf-cl-stat-card__label" data-win-res="{textContent: 'crmSettings.totalFields'}">Total Fields</div>
                                            <div class="sf-cl-stat-card__sub" data-win-res="{textContent: 'crmSettings.totalFieldsSub'}">All available fields</div>
                                        </div>
                                        <div id="totalFieldsCount" class="sf-cl-stat-card__value" style="color: var(--sf-accent);">0</div>
                                    </button>
                                    <button type="button" class="sf-cl-stat-card" style="cursor: default;">
                                        <div class="sf-cl-stat-card__text">
                                            <div class="sf-cl-stat-card__label" data-win-res="{textContent: 'crmSettings.activeFields'}">Active Fields</div>
                                            <div class="sf-cl-stat-card__sub" data-win-res="{textContent: 'crmSettings.activeFieldsSub'}">Ready for export</div>
                                        </div>
                                        <div id="activeFieldsCount" class="sf-cl-stat-card__value" style="color: var(--sf-success);">0</div>
                                    </button>
                                    <button type="button" class="sf-cl-stat-card" style="cursor: default;">
                                        <div class="sf-cl-stat-card__text">
                                            <div class="sf-cl-stat-card__label" data-win-res="{textContent: 'crmSettings.inactiveFields'}">Inactive Fields</div>
                                            <div class="sf-cl-stat-card__sub" data-win-res="{textContent: 'crmSettings.inactiveFieldsSub'}">Not exported</div>
                                        </div>
                                        <div id="inactiveFieldsCount" class="sf-cl-stat-card__value" style="color: var(--sf-text-2);">0</div>
                                    </button>
                                    <button type="button" class="sf-cl-stat-card" style="cursor: default;">
                                        <div class="sf-cl-stat-card__text">
                                            <div class="sf-cl-stat-card__label" data-win-res="{textContent: 'crmSettings.customFields'}">Custom Fields</div>
                                            <div class="sf-cl-stat-card__sub" data-win-res="{textContent: 'crmSettings.customFieldsSub'}">User-defined</div>
                                        </div>
                                        <div id="customFieldsCount" class="sf-cl-stat-card__value" style="color: var(--sf-accent);">0</div>
                                    </button>
                                </div>

                                <div class="sf-card" style="padding: 16px; flex: 1; display: flex; flex-direction: column; overflow: hidden;">
                                    <div class="sf-fieldmap-toolbar">
                                        <div class="sf-fieldmap-search">
                                            <i class="fa-solid fa-magnifying-glass sf-fieldmap-search__icon" aria-hidden="true"></i>
                                            <input type="text" id="searchField" class="sf-input" data-win-res="{placeholder: 'crmSettings.searchFields'}" placeholder="Search fields..." aria-label="Search fields" />
                                        </div>

                                        <div class="sf-tabs" role="tablist">
                                            <button class="sf-tabs__tab filter-tab" role="tab" aria-selected="false" data-filter="all" data-win-res="{textContent: 'crmSettings.allFields'}">
                                                All Fields
                                            </button>
                                            <button class="sf-tabs__tab filter-tab active" role="tab" aria-selected="true" data-filter="active" data-win-res="{textContent: 'crmSettings.activeFields'}">
                                                Active Fields
                                            </button>
                                            <button class="sf-tabs__tab filter-tab" role="tab" aria-selected="false" data-filter="inactive" data-win-res="{textContent: 'crmSettings.inactiveFields'}">
                                                Inactive Fields
                                            </button>
                                            <button class="sf-tabs__tab filter-tab" role="tab" aria-selected="false" data-filter="required" data-win-res="{textContent: 'crmSettings.required'}">
                                                Required
                                            </button>
                                            <button class="sf-tabs__tab filter-tab" role="tab" aria-selected="false" data-filter="custom" data-win-res="{textContent: 'crmSettings.customFields'}">
                                                Custom Fields
                                            </button>
                                        </div>
                                    </div>

                                    <button id="addCustomFieldBtn" class="sf-btn sf-btn--primary sf-btn--sm" style="display: none; margin-bottom: 16px;">
                                        <i class="fa-solid fa-plus" aria-hidden="true"></i>
                                        <span data-win-res="{textContent: 'crmSettings.addCustomField'}">Add Custom Field</span>
                                    </button>

                                    <div id="fieldsContainer" style="flex: 1; overflow: hidden; display: flex; flex-direction: column;">
                                        <div class="sf-fieldmap-grid" aria-hidden="true">
                                            <div class="sf-skeleton" style="height: 56px;"></div>
                                            <div class="sf-skeleton" style="height: 56px;"></div>
                                            <div class="sf-skeleton" style="height: 56px;"></div>
                                            <div class="sf-skeleton" style="height: 56px;"></div>
                                            <div class="sf-skeleton" style="height: 56px;"></div>
                                            <div class="sf-skeleton" style="height: 56px;"></div>
                                        </div>
                                    </div>

                                    <div class="sf-fieldmap-footer">
                                        <span id="settings-active-count" class="sf-fieldmap-footer__count"></span>
                                        <button id="settings-save-btn" class="sf-btn sf-btn--primary sf-fieldmap-footer__save">
                                            <i class="fa-solid fa-floppy-disk" aria-hidden="true"></i> <span data-win-res="{textContent: 'crmSettings.save'}">Save</span>
                                        </button>
                                    </div>
                                </div>

                            </main>
                        </div>
                    </div>
                `;

                // WinJS's navigator appends the new page before removing the old one, so
                // rootElement can already be detached here if the page navigated away.
                if (!rootElement.isConnected) return;
                rootElement.innerHTML = html;

                if (typeof WinJS !== 'undefined' && WinJS.Resources && WinJS.Resources.processAll) {
                    WinJS.Resources.processAll(rootElement);
                }

                try {
                    rootElement._currentFilter = 'active';
                    rootElement._fieldMappingService = instance.fieldMappingService;
                    rootElement._localStorageOnlyMode = localStorageOnlyMode;

                    const effectiveEventId = localStorageOnlyMode ? null : eventId;
                    const svc = instance.fieldMappingService;
                    // Switching events re-renders this same container. A load still in
                    // flight for the previous event must not paint its grid or bind its
                    // service onto the new event's page (QA F3: the duplicate-handling
                    // card showed the previous event's option, and Save then wrote it to
                    // the new event). The newest render owns rootElement._fieldMappingService.
                    const isCurrentRender = () => rootElement.isConnected && rootElement._fieldMappingService === svc;

                    // Start the marketing event list now, in parallel with the field metadata.
                    this._marketingEventsRequest(rootElement, providerConfig, true).catch(() => { /* shown by the card */ });

                    if (configCached) {
                        // Apply the cached config synchronously and render immediately (no
                        // spinner/empty-grid flash), then revalidate in the background.
                        svc.currentEventId = effectiveEventId;
                        svc._applyConfigData(
                            svc.dataCache.get(`fieldmap:${eventId}:${svc.apiEndpointValue}`).configDataStr
                        );
                        svc.apiFields = svc.dataCache.get(`apifields:${eventId}:${svc.apiEndpointValue}`).apiFields;

                        this._renderFieldsGrid(rootElement, svc, 'active');
                        this._attachFieldConfiguratorListeners(rootElement, svc, providerConfig);

                        // Re-render only if #fieldsContainer is still present, i.e. the page hasn't navigated away.
                        Promise.all([
                            svc.initializeFields({}, effectiveEventId),
                            this._loadApiFieldsInBackground(rootElement, svc),
                            this._loadReadOnlyTargetFieldsInBackground(svc, providerConfig)
                        ]).then(() => {
                            if (isCurrentRender() && rootElement.querySelector('#fieldsContainer')) {
                                this._renderFieldsGrid(rootElement, svc, rootElement._currentFilter || 'active');
                                this._attachFieldConfiguratorListeners(rootElement, svc, providerConfig);
                            }
                        }).catch(() => { /* keep cached view */ });
                    } else {
                        await Promise.all([
                            svc.initializeFields({}, effectiveEventId),
                            this._loadApiFieldsInBackground(rootElement, svc),
                            this._loadReadOnlyTargetFieldsInBackground(svc, providerConfig)
                        ]);

                        // Page may have navigated away, or another event been opened, while
                        // the cold load was in flight.
                        if (!isCurrentRender()) return;

                        if (localStorageOnlyMode) {
                            const infoBox = rootElement.querySelector('#virtual-mode-info');
                            if (infoBox) {
                                infoBox.style.display = 'block';
                            }
                        }

                        this._renderFieldsGrid(rootElement, svc, 'active');
                        this._attachFieldConfiguratorListeners(rootElement, svc, providerConfig);
                    }

                } catch (error) {
                    console.error('Failed to initialize field mappings:', error);
                    const fieldsContainer = rootElement.querySelector('#fieldsContainer');
                    if (fieldsContainer) {
                        fieldsContainer.innerHTML = `
                            <div style="color: red; padding: 10px;">
                                <strong>Error loading field mappings:</strong><br>
                                ${error.message}
                            </div>
                        `;
                    }
                }

                return { success: true };

            } catch (error) {
                console.error('openFieldMapping error:', error);
                throw error;
            }
        }

        static async _loadApiFieldsInBackground(rootElement, fieldMappingService) {
            try {
                const eventId = fieldMappingService.currentEventId;
                let apiFields = null;

                // Serve the cached field list instantly (avoids the empty-grid flash on
                // every tab switch); the fetch below still runs to refresh it.
                const dataCache = fieldMappingService.dataCache || SalesforceLeadLib._dataCache;
                if (eventId) {
                    const cachedApiFields = dataCache.get(`apifields:${eventId}:${fieldMappingService.apiEndpointValue}`);
                    if (cachedApiFields && cachedApiFields.apiFields) {
                        fieldMappingService.apiFields = cachedApiFields.apiFields;
                    }
                }

                if (eventId) {
                    const endpoint = `LS_LeadReport?$filter=EventId eq '${eventId}'&$top=1&$select=*&$format=json`;
                    const leadDataResponse = await this._callPortalODataAPI(endpoint);

                    if (leadDataResponse && leadDataResponse.d && leadDataResponse.d.results && leadDataResponse.d.results[0]) {
                        const sampleData = leadDataResponse.d.results[0];
                        apiFields = {};

                        for (const key in sampleData) {
                            if (key !== '__metadata') {
                                apiFields[key] = key;
                            }
                        }
                    }
                }

                if (!apiFields) {
                    apiFields = await this._loadFieldsFromMetadata();
                }

                if (apiFields && Object.keys(apiFields).length > 0) {
                    fieldMappingService.apiFields = apiFields;
                    if (eventId) {
                        dataCache.set(`apifields:${eventId}:${fieldMappingService.apiEndpointValue}`, { apiFields });
                    }
                }
            } catch (apiError) {
                console.warn('[Background Load] Failed to load API fields:', apiError);
            }
        }

        // Stashes the connected provider's read-only target field names on
        // fieldMappingService.readOnlyTargetFields so _renderFieldsGrid can
        // show a badge on already-mapped fields synchronously (matching how
        // apiFields is preloaded above) instead of each row awaiting its own
        // network call. Providers without a read-only concept (Salesforce
        // today, Dynamics until it gets one) simply don't register
        // getReadOnlyTargetFieldNames and this is a no-op.
        static async _loadReadOnlyTargetFieldsInBackground(fieldMappingService, providerConfig) {
            try {
                const getNames = providerConfig?.getReadOnlyTargetFieldNames;
                if (typeof getNames !== 'function') return;
                fieldMappingService.readOnlyTargetFields = await getNames();
            } catch (e) {
                console.warn('[Background Load] Failed to load read-only target fields:', e);
            }
        }

        static async _loadFieldsFromMetadata() {
            try {
                if (!SalesforceLeadLib._portalConfig) {
                    return null;
                }

                const { serverUrl, apiName, user, password } = SalesforceLeadLib._portalConfig;
                const metadataUrl = `${serverUrl}/${apiName}/$metadata`;

                const credentials = btoa(`${user}:${password}`);

                const response = await fetch(metadataUrl, {
                    method: 'GET',
                    headers: {
                        'Authorization': `Basic ${credentials}`,
                        'Accept': 'application/xml',
                        'X-Requested-With': 'XMLHttpRequest'
                    }
                });

                if (!response.ok) {
                    throw new Error(`Failed to fetch metadata: ${response.status} ${response.statusText}`);
                }

                const xmlText = await response.text();

                const parser = new DOMParser();
                const xmlDoc = parser.parseFromString(xmlText, 'text/xml');

                const parseError = xmlDoc.querySelector('parsererror');
                if (parseError) {
                    return null;
                }

                const entityTypes = xmlDoc.getElementsByTagName('EntityType');

                let targetEntity = null;

                for (let entity of entityTypes) {
                    const entityName = entity.getAttribute('Name');
                    if (entityName === 'LS_LeadReport') {
                        targetEntity = entity;
                        break;
                    }
                }

                if (!targetEntity) {
                    return null;
                }

                const properties = targetEntity.getElementsByTagName('Property');

                const apiFields = {};

                // 'Id' is intentionally not excluded: it must stay mappable to LS_LeadId__c (upsert key).
                const excludedFields = ['__metadata', 'CreatedDate', 'LastModifiedDate', 'SystemModstamp', 'IsDeleted'];

                for (let prop of properties) {
                    const name = prop.getAttribute('Name');
                    if (name && !excludedFields.includes(name)) {
                        apiFields[name] = name;
                    }
                }

                return apiFields;

            } catch (error) {
                return null;
            }
        }

        static async saveFieldMapping(eventId) {
            try {
                console.log('[saveFieldMapping] Called with eventId:', eventId);

                let container = document.querySelector('#fieldmappings-container');
                if (!container || !container._fieldMappingService) {
                    container = document.querySelector('#fieldConfiguratorContainer');
                }

                if (!container || !container._fieldMappingService) {
                    console.warn('[saveFieldMapping] Field mapping service not found in any container');
                    return Promise.resolve(false);
                }

                const fieldMappingService = container._fieldMappingService;
                console.log('[saveFieldMapping] fieldMappingService.currentEventId:', fieldMappingService.currentEventId);
                console.log('[saveFieldMapping] fieldMappingService.modified:', fieldMappingService.modified);

                const saveEventId = fieldMappingService.currentEventId || eventId;
                console.log('[saveFieldMapping] Using saveEventId:', saveEventId);

                if (!fieldMappingService.modified) {
                    console.log('[saveFieldMapping] No modifications to save');
                    return Promise.resolve(true);
                }

                fieldMappingService.saveConfig();
                const success = await fieldMappingService.saveFieldMappingsToAPI('bulk_save', 'auto_save');

                if (success) {
                    console.log('Field mappings saved successfully');
                    fieldMappingService.modified = false;
                    return Promise.resolve(true);
                } else {
                    console.error('Failed to save field mappings to API');
                    return Promise.resolve(false);
                }

            } catch (error) {
                console.error('Error saving field mappings:', error);
                return Promise.reject(error);
            }
        }

        static _showToast(message, type = 'success', duration = 3000) {
            showModernToast(message, type, duration);
        }

        static _renderFieldsGrid(rootElement, fieldMappingService, currentFilter) {
            const fieldsContainer = rootElement.querySelector('#fieldsContainer');
            if (!fieldsContainer) return;

            currentFilter = currentFilter || 'active';
            // Read the default field list off the instance (not the Salesforce-only module
            // constant) so this grid renders correctly for whichever provider is active.
            const standardSalesforceFields = fieldMappingService.defaultMappings || STANDARD_SALESFORCE_LEAD_FIELDS;
            // Short target-provider prefix shown as "<prefix>: fieldName" (e.g. 'SF', 'HS').
            // Defaults to 'SF' so existing Salesforce callers that construct a plain FieldMappingService
            // (no explicit short label) keep today's exact text.
            const targetLabel = fieldMappingService.targetLabel ||
                (fieldMappingService.apiEndpointValue === 'LeadSuccess_Event_API' ? 'SF' : fieldMappingService.apiEndpointValue);
            const fieldConfig = fieldMappingService.fieldConfig?.config?.fields || [];
            const customLabels = fieldMappingService.customLabels || {};
            const apiFields = fieldMappingService.apiFields || {};
            const allFields = [];
            const processedFields = new Set();

            // standardSalesforceFields (fieldMappingService.defaultMappings) is
            // keyed by OData SOURCE name for Salesforce (PascalCase, matches
            // fieldName directly) but by lowercase HubSpot TARGET property
            // name for HubSpot (HS_DEFAULT_MAPPINGS) - a direct
            // standardSalesforceFields[fieldName] lookup always misses for
            // HubSpot. Same source->target translation as buildContactData:
            // an explicit customLabels mapping, else HS_SOURCE_TO_TARGET
            // (the handful of fields whose real HubSpot property isn't just
            // their own lowercased name - see that table's own comment),
            // else fieldName.toLowerCase().
            const hsSourceToTarget = window.CrmProviders?.HS_SOURCE_TO_TARGET || {};
            const resolveDefaultInfo = (fieldName) => {
                if (standardSalesforceFields.hasOwnProperty(fieldName)) return standardSalesforceFields[fieldName];
                const explicitTarget = customLabels[fieldName];
                const lowerTarget = (explicitTarget && explicitTarget.trim()) || hsSourceToTarget[fieldName] || fieldName.toLowerCase();
                return standardSalesforceFields.hasOwnProperty(lowerTarget) ? standardSalesforceFields[lowerTarget] : null;
            };

            for (const fieldName in apiFields) {
                if (apiFields.hasOwnProperty(fieldName) && !processedFields.has(fieldName)) {
                    const sfInfo = resolveDefaultInfo(fieldName);
                    const isStandardSalesforce = !!sfInfo;
                    const config = fieldConfig.find(f => f.fieldName === fieldName);
                    const customLabel = customLabels[fieldName];

                    const defaultLabel = sfInfo ? sfInfo.label : fieldName.replace(/([A-Z])/g, ' $1').replace(/^./, str => str.toUpperCase()).trim();

                    const isRequired = sfInfo ? sfInfo.required : false;
                    // A required field (LastName, Company) is ALWAYS active,
                    // even if a stale config row says active:false - required
                    // fields are meant to be non-optional and never need a
                    // manual toggle (per the customer manual: "LastName and
                    // Company are required fields and always go along").
                    // A saved config with a stale false (e.g. written back
                    // when this field's required-ness was still miscalculated
                    // for HubSpot - see the defaultMappings casing bug fixed
                    // earlier) must not be able to silently drop a required
                    // field from every active-fields view and the transfer
                    // payload with no warning anywhere.
                    // No saved config: defaultActive fields (Pipedrive) start on,
                    // same rule as FieldMappingService._isActiveWithoutConfig.
                    const isActive = isRequired || (config ? config.active === true : !!(sfInfo && sfInfo.defaultActive));

                    allFields.push({
                        name: fieldName,
                        label: customLabel || defaultLabel,
                        defaultLabel: defaultLabel,
                        hasCustomLabel: !!customLabel,
                        customLabel: customLabel || null,
                        active: isActive,
                        required: isRequired,
                        isCustomField: false,
                        isApiField: true,
                        isStandardSalesforce: isStandardSalesforce
                    });
                    processedFields.add(fieldName);
                }
            }

            if (Object.keys(apiFields).length === 0) {
                for (const fieldName in standardSalesforceFields) {
                    if (!processedFields.has(fieldName)) {
                        const sfInfo = standardSalesforceFields[fieldName];
                        const config = fieldConfig.find(f => f.fieldName === fieldName);
                        const customLabel = customLabels[fieldName];
                        const defaultLabel = sfInfo.label;

                        const isRequired = sfInfo.required || false;
                        let isActive = config ? config.active === true : (isRequired || !!sfInfo.defaultActive);

                        allFields.push({
                            name: fieldName,
                            label: customLabel || defaultLabel,
                            defaultLabel: defaultLabel,
                            hasCustomLabel: !!customLabel,
                            customLabel: customLabel || null,
                            active: isActive,
                            required: isRequired,
                            isCustomField: false,
                            isApiField: false,
                            isStandardSalesforce: true
                        });
                        processedFields.add(fieldName);
                    }
                }
            }

            const customFields = fieldMappingService.customFields || [];
            customFields.forEach(cf => {
                const fieldName = cf.sfFieldName || cf.fieldName || cf.name || 'Unnamed';
                const customLabel = customLabels[fieldName];
                allFields.push({
                    name: fieldName,
                    label: customLabel || cf.label || fieldName,
                    defaultLabel: cf.label || fieldName,
                    hasCustomLabel: !!customLabel,
                    customLabel: customLabel || null,
                    value: cf.value || '',
                    active: cf.active === true,
                    required: false,
                    isCustomField: true,
                    id: cf.id
                });
            });

            let filteredFields = allFields.filter(field => {
                if (currentFilter === 'custom') return field.isCustomField;
                if (currentFilter === 'active') return field.active;
                if (currentFilter === 'inactive') return !field.active;
                if (currentFilter === 'required') return field.required;
                return true; // 'all'
            });

            const activeCount = allFields.filter(f => f.active).length;
            const inactiveCount = allFields.filter(f => !f.active).length;
            const customCount = allFields.filter(f => f.isCustomField).length;

            rootElement.querySelector('#totalFieldsCount').textContent = allFields.length;
            rootElement.querySelector('#activeFieldsCount').textContent = activeCount;
            rootElement.querySelector('#inactiveFieldsCount').textContent = inactiveCount;
            rootElement.querySelector('#customFieldsCount').textContent = customCount;

            const activeCountFooter = rootElement.querySelector('#settings-active-count');
            if (activeCountFooter) activeCountFooter.textContent = `${activeCount} ${_t('crmSettings.fieldsActive', 'fields active')}`;

            const addBtn = rootElement.querySelector('#addCustomFieldBtn');
            if (addBtn) {
                addBtn.style.display = currentFilter === 'custom' ? 'flex' : 'none';
            }

            if (filteredFields.length === 0) {
                const labels = { all: 'All Fields', active: 'Active Fields', inactive: 'Inactive Fields', required: 'Required Fields', custom: 'Custom Fields' };
                fieldsContainer.innerHTML = `
                    <div class="sf-empty">
                        <i class="fa-solid fa-magnifying-glass sf-empty__icon" aria-hidden="true"></i>
                        <div class="sf-empty__title">No fields found</div>
                        <p class="sf-empty__hint">No ${labels[currentFilter] || currentFilter} match your criteria</p>
                    </div>
                `;
            } else {
                let html = `
                    <div class="sf-fieldmap-table-wrap">
                        <table class="sf-fieldmap-table">
                            <thead>
                                <tr>
                                    <th class="sf-fieldmap-table__col-name">${_t('crmSettings.colFieldName', 'Field Name')}</th>
                                    <th>${_t('crmSettings.colSourceField', 'Source Field')}</th>
                                    <th class="sf-fieldmap-table__col-center">${_t('crmSettings.colRequired', 'Required')}</th>
                                    <th class="sf-fieldmap-table__col-center">${_t('crmSettings.colCustom', 'Custom')}</th>
                                    <th class="sf-fieldmap-table__col-center">${_t('crmSettings.colStatus', 'Status')}</th>
                                    <th class="sf-fieldmap-table__col-center">${_t('crmSettings.colActive', 'Active')}</th>
                                    <th class="sf-fieldmap-table__col-actions"></th>
                                </tr>
                            </thead>
                            <tbody>`;

                const checkOrDot = (on, colorClass) => on
                    ? `<i class="fa-solid fa-check ${colorClass}" aria-hidden="true"></i>`
                    : `<i class="fa-regular fa-circle sf-fieldmap-table__dot-off" aria-hidden="true"></i>`;

                filteredFields.forEach(field => {
                    const isActive = field.active || field.required;
                    const isRequired = field.required;
                    const isCustom = field.isCustomField;

                    html += `
                        <tr class="field-item sf-fieldmap-row${isRequired ? ' required' : ''}${isActive ? ' active' : ''}${isCustom ? ' user-custom-field' : ''}"
                            data-field="${field.name}"
                            data-is-custom="${isCustom}"
                            data-field-id="${field.id || ''}">
                            <td class="sf-fieldmap-table__col-name">
                                ${isCustom ? `
                                    <div class="sf-fieldmap-card__name">${field.label}</div>
                                    <div class="sf-fieldmap-card__mapping">
                                        <span class="sf-fieldmap-card__muted">${targetLabel}:</span> ${field.name}${
                                            fieldMappingService.readOnlyTargetFields?.has(field.name.trim().toLowerCase())
                                                ? '<span class="sf-pill sf-pill--warning sf-pill--xs" style="margin-left: 6px;" title="Read-only in your connected account — this field\'s value is silently dropped at transfer time. Use a different property instead.">READ-ONLY</span>'
                                                : ''
                                        }
                                    </div>
                                ` : `
                                    <div class="sf-fieldmap-card__name">
                                        <span class="sf-fieldmap-card__muted">LS:</span> ${field.name}
                                        ${(fieldMappingService.apiEndpointValue === 'LeadSuccess_Event_API' && isNonWritableSalesforceField(field.name)) ? '<span class="sf-pill sf-pill--info sf-pill--xs" style="margin-left: 6px;" title="Salesforce system field — it cannot be a mapping TARGET, but you may map it as a SOURCE to a writable custom field.">SYSTEM</span>' : ''}
                                    </div>
                                `}
                            </td>
                            <td class="sf-fieldmap-card__mapping sf-fieldmap-table__col-source">
                                ${isCustom ? `
                                    <input type="text" class="field-input field-value-input custom-field-value-input sf-input"
                                           data-custom-field="true"
                                           data-custom-field-id="${field.id || ''}"
                                           data-field-id="${field.id || ''}"
                                           data-field-name="${field.name}"
                                           data-sf-field="${field.name}"
                                           value="${field.value || ''}"
                                           placeholder="Enter default value..."
                                           onclick="event.stopPropagation();">
                                ` : (field.hasCustomLabel
                                    ? `<span class="sf-fieldmap-card__muted">${targetLabel}:</span> ${field.customLabel}${
                                        fieldMappingService.readOnlyTargetFields?.has(field.customLabel.trim().toLowerCase())
                                            ? '<span class="sf-pill sf-pill--warning sf-pill--xs" style="margin-left: 6px;" title="Read-only in your connected account — this mapping\'s value is silently dropped at transfer time. Map to a different property instead.">READ-ONLY</span>'
                                            : ''
                                    }`
                                    : (fieldMappingService.apiEndpointValue === 'Pipedrive' && (window.CrmProviders?.PD_SOURCE_TO_TARGET || {})[field.name]
                                        // Pipedrive's default target (Company -> Organization,
                                        // Website -> Organization website, ...) instead of the source name.
                                        ? `<span class="sf-fieldmap-card__muted">${targetLabel}:</span> ${field.defaultLabel}`
                                        : `<span class="sf-fieldmap-card__muted">LS:</span> ${field.name}`))}
                            </td>
                            <td class="sf-fieldmap-table__col-center">${checkOrDot(isRequired, 'sf-fieldmap-table__dot-required')}</td>
                            <td class="sf-fieldmap-table__col-center">${checkOrDot(isCustom, 'sf-fieldmap-table__dot-custom')}</td>
                            <td class="sf-fieldmap-table__col-center">
                                <span class="sf-pill sf-pill--${isActive ? 'success' : 'neutral'} sf-pill--xs">${isActive ? _t('crmSettings.active', 'Active') : _t('crmSettings.inactive', 'Inactive')}</span>
                            </td>
                            <td class="sf-fieldmap-table__col-center">
                                <label class="sf-toggle" onclick="event.stopPropagation();">
                                    <input type="checkbox" class="field-checkbox"
                                           ${isActive ? 'checked' : ''}
                                           ${isRequired ? 'disabled' : ''}
                                           role="switch" aria-checked="${isActive}"
                                           aria-label="${field.name}" />
                                    <span class="sf-toggle__track"></span>
                                </label>
                            </td>
                            <td class="sf-fieldmap-table__col-actions">
                                <div class="sf-fieldmap-table__actions-group">
                                    ${isCustom ? `
                                        <button class="edit-custom-field-btn sf-icon-btn"
                                                data-field-id="${field.id || ''}"
                                                data-field-name="${field.name}"
                                                title="Edit custom field"
                                                aria-label="Edit custom field ${field.name}"
                                                onclick="event.stopPropagation();">
                                            <i class="fa-solid fa-pen" aria-hidden="true"></i>
                                        </button>
                                        <button class="delete-custom-field-btn sf-icon-btn"
                                                data-field-id="${field.id || ''}"
                                                data-field-name="${field.name}"
                                                title="Delete custom field"
                                                aria-label="Delete custom field ${field.name}"
                                                onclick="event.stopPropagation();">
                                            <i class="fa-solid fa-trash-can" aria-hidden="true"></i>
                                        </button>
                                    ` : !isRequired ? `
                                        <button class="edit-field-label-btn sf-icon-btn" data-field-name="${field.name}"
                                                title="${field.name === 'Id' ? 'Set SF External ID field name (e.g. LS_LeadId__c)' : 'Edit SF target field'}"
                                                aria-label="Edit SF target field for ${field.name}"
                                                onclick="event.stopPropagation();">
                                            <i class="fa-solid fa-pen" aria-hidden="true"></i>
                                        </button>
                                    ` : ''}
                                </div>
                            </td>
                        </tr>
                    `;
                });

                html += '</tbody></table></div>';
                fieldsContainer.innerHTML = html;

                this._attachInlineListeners(rootElement, fieldMappingService);
            }
        }

        static _attachInlineListeners(rootElement, fieldMappingService) {
            rootElement.querySelectorAll('.field-checkbox').forEach(checkbox => {
                checkbox.addEventListener('change', async (e) => {
                    const fieldItem = e.target.closest('.field-item');
                    const fieldName = fieldItem.getAttribute('data-field');
                    const isCustomField = fieldItem.getAttribute('data-is-custom') === 'true';
                    const fieldId = fieldItem.getAttribute('data-field-id');
                    const isActive = e.target.checked;

                    // Guard fieldConfig while the save round-trip is in flight, so a user
                    // can't jump to crmExport and see stale data, and so a concurrent
                    // background revalidation can't reassign it out from under this save.
                    fieldMappingService._editInFlight = true;

                    // Captured so a rollback can restore it exactly, rather than forcing false -
                    // an earlier unsaved change (this field or another) would otherwise have its
                    // "unsaved changes" state wiped by this toggle's own failure (QA Addendum 14).
                    const modifiedBeforeToggle = fieldMappingService.modified;

                    // Re-render the whole grid rather than patching the row in place: the
                    // Status pill, the footer "N fields active" count, and the header tiles
                    // all derive from the same allFields/activeCount computed inside
                    // _renderFieldsGrid, and only patching the <tr> class here (as before)
                    // left the pill and footer counter stale until the next full re-render
                    // (tab switch or reload) - see QA A11. Done optimistically, right after
                    // the local model update and before the API await, so the UI updates in
                    // sync with the checkbox instead of ~1s later once the network call
                    // resolves (QA Addendum 12: functionally correct but felt laggy).
                    //
                    // The re-render replaces this checkbox's DOM node, so the in-flight
                    // disable has to be re-applied to the NEW node after each render - the
                    // original e.target is detached and setting its .disabled afterwards is
                    // a no-op that wouldn't actually block a second click.
                    const currentFilter = rootElement._currentFilter || 'active';
                    const disableCurrentCheckbox = () => {
                        const cb = rootElement.querySelector(
                            `.field-item[data-field="${CSS.escape(fieldName)}"] .field-checkbox`
                        );
                        if (cb) cb.disabled = true;
                    };

                    // Roll the model and the grid back to the pre-toggle state - shared by the
                    // exception path and the "saveFieldMappingsToAPI resolved false" path below.
                    // QA (Addendum 13, O4/O5) found saveFieldMappingsToAPI never throws: on a
                    // DELETE+POST+PUT failure it logs and resolves false, so this toggle handler
                    // must check that return value itself - awaiting it and ignoring the result
                    // left the optimistic render stuck showing the flipped state (and no toast)
                    // while the DB still held the old value, invisible until the next reload.
                    const rollBack = () => {
                        if (isCustomField && fieldId) {
                            const customField = (fieldMappingService.customFields || []).find(cf => cf.id === fieldId);
                            if (customField) customField.active = !isActive;
                        } else {
                            const existingIndex = fieldMappingService.fieldConfig.config?.fields?.findIndex(
                                f => f.fieldName === fieldName
                            );
                            if (existingIndex >= 0) fieldMappingService.fieldConfig.config.fields[existingIndex].active = !isActive;
                        }
                        fieldMappingService.modified = modifiedBeforeToggle;
                        SalesforceLeadLib._renderFieldsGrid(rootElement, fieldMappingService, currentFilter);
                    };

                    try {
                        if (isCustomField && fieldId) {
                            const customField = (fieldMappingService.customFields || []).find(cf => cf.id === fieldId);
                            if (customField) {
                                customField.active = isActive;
                                fieldMappingService.modified = true;
                                fieldMappingService.saveConfig();
                                SalesforceLeadLib._renderFieldsGrid(rootElement, fieldMappingService, currentFilter);
                                disableCurrentCheckbox();

                                if (fieldMappingService.currentEventId) {
                                    const saved = await fieldMappingService.saveFieldMappingsToAPI(fieldName, isActive ? 'custom_activate' : 'custom_deactivate');
                                    if (!saved) {
                                        rollBack();
                                        SalesforceLeadLib._showToast('Could not save — change reverted. Please try again.', 'error');
                                    }
                                }
                            }
                        } else {
                            if (!fieldMappingService.fieldConfig.config) {
                                fieldMappingService.fieldConfig.config = { fields: [] };
                            }

                            const existingIndex = fieldMappingService.fieldConfig.config.fields.findIndex(
                                f => f.fieldName === fieldName
                            );

                            if (existingIndex >= 0) {
                                fieldMappingService.fieldConfig.config.fields[existingIndex].active = isActive;
                            } else {
                                fieldMappingService.fieldConfig.config.fields.push({
                                    fieldName: fieldName,
                                    active: isActive
                                });
                            }

                            fieldMappingService.modified = true;
                            fieldMappingService.saveConfig();
                            SalesforceLeadLib._renderFieldsGrid(rootElement, fieldMappingService, currentFilter);
                            disableCurrentCheckbox();

                            if (fieldMappingService.currentEventId) {
                                const saved = await fieldMappingService.saveFieldMappingsToAPI(fieldName, isActive ? 'activate' : 'deactivate');
                                if (!saved) {
                                    rollBack();
                                    SalesforceLeadLib._showToast('Could not save — change reverted. Please try again.', 'error');
                                }
                            }
                        }
                    } catch (error) {
                        console.error('Failed to toggle field:', error);
                        // Roll the grid back too - the optimistic render above already
                        // shows the failed state, so it must be undone along with the
                        // checkbox, or the pill/footer would disagree with the reverted
                        // model until the next unrelated re-render.
                        rollBack();
                        SalesforceLeadLib._showToast('Could not save — change reverted. Please try again.', 'error');
                    } finally {
                        fieldMappingService._editInFlight = false;
                        const cb = rootElement.querySelector(
                            `.field-item[data-field="${CSS.escape(fieldName)}"] .field-checkbox`
                        );
                        if (cb) cb.disabled = false;
                    }
                });
            });

            // Delete custom field listeners
            rootElement.querySelectorAll('.delete-custom-field-btn').forEach(button => {
                button.addEventListener('click', async (e) => {
                    e.stopPropagation();
                    const fieldId = button.getAttribute('data-field-id');
                    const fieldName = button.getAttribute('data-field-name');

                    const confirmed = await showConfirmDialog(
                        'Delete Custom Field?',
                        `Are you sure you want to delete the custom field "${fieldName}"?\n\nThis action cannot be undone.`,
                        {
                            confirmText: 'Delete',
                            cancelText: 'Cancel',
                            type: 'danger'
                        }
                    );

                    if (confirmed) {
                        try {
                            fieldMappingService.customFields = (fieldMappingService.customFields || []).filter(
                                cf => cf.id !== fieldId
                            );
                            fieldMappingService.saveConfig();

                            if (fieldMappingService.currentEventId) {
                                await fieldMappingService.saveFieldMappingsToAPI(fieldName, 'custom_field_delete');
                            }

                            const currentFilter = rootElement._currentFilter || 'custom';
                            SalesforceLeadLib._renderFieldsGrid(rootElement, fieldMappingService, currentFilter);
                            SalesforceLeadLib._showToast(`Custom field "${fieldName}" deleted`, 'success');
                        } catch (error) {
                            console.error('Failed to delete custom field:', error);
                            SalesforceLeadLib._showToast('Failed to delete: ' + error.message, 'error');
                        }
                    }
                });
            });

            rootElement.querySelectorAll('.edit-custom-field-btn').forEach(button => {
                button.addEventListener('click', (e) => {
                    e.stopPropagation();
                    const fieldId = button.getAttribute('data-field-id');
                    const fieldName = button.getAttribute('data-field-name');
                    SalesforceLeadLib._openEditCustomFieldModal(rootElement, fieldMappingService, fieldId, fieldName);
                });
            });

            rootElement.querySelectorAll('.edit-field-label-btn').forEach(button => {
                button.addEventListener('click', (e) => {
                    e.stopPropagation();
                    const fieldName = button.getAttribute('data-field-name');
                    SalesforceLeadLib._openEditFieldLabelModal(rootElement, fieldMappingService, fieldName);
                });
            });

            rootElement.querySelectorAll('.custom-field-value-input').forEach(input => {
                let saveTimer;
                input.addEventListener('input', (e) => {
                    const fieldId = e.target.getAttribute('data-field-id');
                    const fieldName = e.target.getAttribute('data-field-name');
                    const newValue = e.target.value;

                    if (saveTimer) clearTimeout(saveTimer);
                    saveTimer = setTimeout(async () => {
                        try {
                            const customField = (fieldMappingService.customFields || []).find(cf => cf.id === fieldId);
                            if (customField) {
                                customField.value = newValue;
                                fieldMappingService.saveConfig();
                                if (fieldMappingService.currentEventId) {
                                    await fieldMappingService.saveFieldMappingsToAPI(fieldName, 'update');
                                }
                            }
                        } catch (error) {
                            console.error('Failed to update custom field value:', error);
                        }
                    }, 500);
                });
            });
        }

        // ---- Duplicate handling (Mantis 8917) ---------------------------------
        // Card in CRM settings: what happens when a scanned lead's e-mail already
        // exists in the CRM. Three radio cards, each with the same before/after
        // example (Anna Schmidt) so the client sees the effect before choosing.
        // The choice is stored in ConfigData (per event and CRM) and applied
        // with the page's Save button, like the field mapping itself.
        static _renderDuplicateHandlingCard(providerConfig) {
            const cfg = providerConfig.duplicateHandling || {};
            const esc = (v) => SalesforceLeadLib._escapeHtml(String(v == null ? '' : v));
            const crm = esc(providerConfig.providerLabel);
            const record = esc(cfg.recordKey ? _t(cfg.recordKey, /Lead$/.test(cfg.recordKey) ? 'lead' : 'contact') : _t('crmSettings.dupRecordLead', 'lead'));
            // Salesforce/Dynamics get no per-lead note (only the lead's files).
            const mergeFoot = cfg.notesSupported === false
                ? `<i class="fa-regular fa-file" aria-hidden="true"></i> ${esc(_t('crmSettings.dupFilesAdded', '+ Lead files attached to the {0}').replace('{0}', record))}`
                : `<i class="fa-regular fa-note-sticky" aria-hidden="true"></i> ${esc(_t('crmSettings.dupNoteAdded', '+ Note with trade-show data on the {0}').replace('{0}', record))}`;
            const disabled = cfg.disabled || {};
            const disabledKeys = cfg.disabledKeys || {};
            const empty = `<span class="sf-dup-empty">${esc(_t('crmSettings.dupEmpty', 'empty'))}</span>`;
            const chips = (values, added) => `<span class="sf-dup-chip">${esc(values)}</span>${added ? ` <span class="sf-dup-chip sf-dup-chip--added">+ ${esc(added)}</span>` : ''}`;
            const rows = {
                company: _t('crmSettings.dupFieldCompany', 'Company'),
                phone: _t('crmSettings.dupFieldPhone', 'Phone'),
                mobile: _t('crmSettings.dupFieldMobile', 'Mobile'),
                street: _t('crmSettings.dupFieldStreet', 'Street'),
                topics: _t('crmSettings.dupFieldTopics', 'Topic interest')
            };
            // [label, col1, col2, col2 state] - state: kept | filled | overwritten
            const merged = (overwrite) => [
                [rows.company, 'ACME GmbH', overwrite ? 'ACME Group' : 'ACME GmbH', overwrite ? 'overwritten' : 'kept'],
                [rows.phone, '+49 89 111', overwrite ? '+49 89 222' : '+49 89 111', overwrite ? 'overwritten' : 'kept'],
                [rows.mobile, null, '+49 170 333', 'filled'],
                [rows.street, null, 'Hauptstr. 5', 'filled'],
                [rows.topics, 'Security', { chips: ['Security', 'Cloud'] }, 'filled']
            ];
            const options = [
                {
                    mode: 'always_new',
                    title: _t('crmSettings.dupAlwaysNewTitle', 'Always create a new record'),
                    desc: _t('crmSettings.dupAlwaysNewDesc', 'Every lead is created as a new record, even if the e-mail already exists.'),
                    head: [_t('crmSettings.dupColField', 'Field'), _t('crmSettings.dupColRecord1', 'Record 1'), _t('crmSettings.dupColRecord2', 'Record 2 (new)')],
                    rows: [
                        [rows.company, 'ACME GmbH', 'ACME Group', 'new'],
                        [rows.phone, '+49 89 111', '+49 89 222', 'new'],
                        [rows.mobile, null, '+49 170 333', 'new'],
                        [rows.street, null, 'Hauptstr. 5', 'new'],
                        [rows.topics, 'Security', 'Cloud', 'new']
                    ],
                    foot: `<i class="fa-regular fa-copy" aria-hidden="true"></i> ${esc(_t('crmSettings.dupAlwaysNewResult', 'Result: 2 records with anna.schmidt@acme.de'))}`
                },
                {
                    mode: 'fill_empty',
                    title: _t('crmSettings.dupFillEmptyTitle', 'Merge, only fill empty fields'),
                    desc: cfg.notesSupported === false
                        ? _t('crmSettings.dupFillEmptyDescFiles', 'Find the record by e-mail, only fill empty fields, attach the lead\'s files.')
                        : _t('crmSettings.dupFillEmptyDesc', 'Find the record by e-mail, only fill empty fields, attach the trade-show data as a note.'),
                    head: [_t('crmSettings.dupColField', 'Field'), _t('crmSettings.dupColBefore', 'Before'), _t('crmSettings.dupColAfter', 'After')],
                    rows: merged(false),
                    foot: mergeFoot
                },
                {
                    mode: 'overwrite',
                    title: _t('crmSettings.dupOverwriteTitle', 'Merge and update'),
                    desc: _t('crmSettings.dupOverwriteDesc', 'Like "fill empty fields", but values from LeadSuccess overwrite existing CRM values.'),
                    head: [_t('crmSettings.dupColField', 'Field'), _t('crmSettings.dupColBefore', 'Before'), _t('crmSettings.dupColAfter', 'After')],
                    rows: merged(true),
                    foot: mergeFoot
                }
            ];
            const cell = (value) => value === null ? empty : (value && value.chips ? chips(value.chips[0], value.chips[1]) : esc(value));
            const card = (o) => {
                const reason = disabled[o.mode] ? _t(disabledKeys[o.mode] || '', disabled[o.mode]) : '';
                const isDefault = o.mode === cfg.defaultMode;
                return `
                    <label class="sf-choice${reason ? ' is-disabled' : ''}" ${reason ? `title="${esc(reason)}"` : ''}>
                        <span class="sf-choice__head">
                            <input type="radio" name="sf-dup-mode" value="${o.mode}" ${reason ? 'disabled' : ''} />
                            <span class="sf-choice__title">${esc(o.title)}</span>
                            ${isDefault ? `<span class="sf-pill sf-pill--xs sf-pill--accent" title="${esc(_t('crmSettings.dupDefaultHint', 'Default for this CRM'))}">${esc(_t('crmSettings.dupDefault', 'Default'))}</span>` : ''}
                            ${reason ? `<i class="fa-solid fa-lock sf-choice__lock" aria-hidden="true" title="${esc(reason)}"></i>` : ''}
                        </span>
                        <span class="sf-choice__desc">${esc(o.desc)}</span>
                        <table class="sf-choice__table">
                            <thead><tr>${o.head.map(h => `<th scope="col">${esc(h)}</th>`).join('')}</tr></thead>
                            <tbody>${o.rows.map(r => `<tr><th scope="row">${esc(r[0])}</th><td class="sf-dup-cell--before">${cell(r[1])}</td><td class="sf-dup-cell--${r[3]}">${cell(r[2])}</td></tr>`).join('')}</tbody>
                        </table>
                        <span class="sf-choice__foot">${o.foot}</span>
                    </label>`;
            };
            return `
                <section class="sf-card sf-dup-card" id="sf-dup-card" aria-labelledby="sf-dup-title">
                    <div class="sf-dup-card__head">
                        <span class="sf-dup-card__icon" aria-hidden="true"><i class="fa-solid fa-code-merge"></i></span>
                        <div class="sf-dup-card__heading">
                            <h2 class="sf-dup-card__title" id="sf-dup-title">${esc(_t('crmSettings.dupTitle', 'Duplicate handling'))}</h2>
                            <p class="sf-dup-card__sub">${esc(_t('crmSettings.dupSubtitle', 'What happens when the e-mail address already exists in {0}?').replace('{0}', providerConfig.providerLabel))}</p>
                        </div>
                        <span class="sf-pill sf-pill--neutral">${crm}</span>
                    </div>
                    <p class="sf-dup-example">
                        <span class="sf-dup-example__tag">${esc(_t('crmSettings.dupExample', 'Example'))}</span>
                        ${esc(_t('crmSettings.dupInCrm', 'In the CRM'))}: <strong>Anna Schmidt</strong> · anna.schmidt@acme.de
                        <span class="sf-dup-example__sep"></span>
                        ${esc(_t('crmSettings.dupScanned', 'Scanned'))}: <strong>ACME Group</strong> · +49 89 222 · +49 170 333 · Hauptstr. 5 · Cloud
                    </p>
                    ${cfg.warning ? `<p class="sf-dup-warning"><i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i> ${esc(_t(cfg.warningKey || '', cfg.warning))}</p>` : ''}
                    <fieldset class="sf-choices is-loading" id="sf-dup-choices" aria-busy="true" data-default-mode="${esc(cfg.defaultMode || 'fill_empty')}" data-provider-label="${crm}" data-protected-fields="${cfg.protectedFields === false ? 'false' : 'true'}">
                        <legend class="sf-dup-sr-only">${esc(_t('crmSettings.dupTitle', 'Duplicate handling'))}</legend>
                        ${options.map(card).join('')}
                    </fieldset>
                    <div class="sf-dup-legend" aria-hidden="true">
                        <span><i class="sf-dup-swatch sf-dup-cell--filled"></i>${esc(_t('crmSettings.dupLegendFilled', 'filled (empty field)'))}</span>
                        <span><i class="sf-dup-swatch sf-dup-cell--overwritten"></i>${esc(_t('crmSettings.dupLegendOverwritten', 'overwritten'))}</span>
                        <span><i class="sf-dup-swatch sf-dup-cell--kept"></i>${esc(_t('crmSettings.dupLegendKept', 'unchanged'))}</span>
                    </div>
                    <p class="sf-dup-info"><i class="fa-solid fa-circle-info" aria-hidden="true"></i> ${esc(_t('crmSettings.dupMultiSelectInfo', 'Multi-select fields are merged: new values are added, existing values always stay.'))}</p>
                    <p class="sf-dup-info sf-dup-info--unsaved" id="sf-dup-unsaved" hidden><i class="fa-solid fa-floppy-disk" aria-hidden="true"></i> ${esc(_t('crmSettings.dupUnsaved', 'Changed. Click "Save" to apply it to future transfers.'))}</p>
                </section>`;
        }

        // Warning dialog shown only when switching TO "overwrite" (not on load).
        static _confirmDuplicateOverwrite(providerLabel, showProtectedFields = true) {
            return new Promise((resolve) => {
                const esc = (v) => SalesforceLeadLib._escapeHtml(String(v == null ? '' : v));
                const modal = document.createElement('div');
                modal.className = 'sf-modal-overlay sf-dup-confirm';
                modal.innerHTML = `
                    <div class="sf-modal" role="alertdialog" aria-modal="true" aria-labelledby="sf-dup-confirm-title">
                        <div class="sf-modal__header">
                            <span class="sf-icon-badge sf-icon-badge--warning" aria-hidden="true"><i class="fa-solid fa-triangle-exclamation"></i></span>
                            <div style="flex:1;min-width:0;">
                                <h2 class="sf-modal__title" id="sf-dup-confirm-title">${esc(_t('crmSettings.dupConfirmTitle', 'Activate "Merge and update"?'))}</h2>
                                <p class="sf-modal__subtitle">${esc(_t('crmSettings.dupConfirmScope', 'Applies to {0} in this event').replace('{0}', providerLabel))}</p>
                            </div>
                        </div>
                        <div class="sf-modal__body">
                            <p style="margin:0 0 10px;">${esc(_t('crmSettings.dupConfirmText', 'For future transfers, values from LeadSuccess overwrite existing data in {0}, e.g. company or phone.').replace('{0}', providerLabel))}</p>
                            <ul style="margin:0;padding-left:20px;">
                                <li>${esc(_t('crmSettings.dupConfirmNotRetro', 'Leads already transferred stay unchanged - the change is not retroactive.'))}</li>
                                <li>${esc(_t('crmSettings.dupConfirmEmpty', 'Empty values never overwrite existing data.'))}</li>
                                ${showProtectedFields ? `<li>${esc(_t('crmSettings.dupConfirmProtected', 'E-mail, owner, lifecycle stage and lead status are never overwritten once they have a value.'))}</li>` : ''}
                            </ul>
                        </div>
                        <div class="sf-modal__footer">
                            <button type="button" class="sf-btn sf-btn--secondary" data-action="cancel">${esc(_t('crmSettings.dupConfirmCancel', 'Cancel'))}</button>
                            <button type="button" class="sf-btn sf-btn--warning" data-action="ok">${esc(_t('crmSettings.dupConfirmOk', 'Activate'))}</button>
                        </div>
                    </div>`;
                const close = (ok) => {
                    document.removeEventListener('keydown', onKey);
                    modal.remove();
                    resolve(ok);
                };
                const onKey = (e) => { if (e.key === 'Escape') close(false); };
                modal.addEventListener('click', (e) => {
                    if (e.target === modal) return close(false);
                    const btn = e.target.closest('button[data-action]');
                    if (btn) close(btn.dataset.action === 'ok');
                });
                document.addEventListener('keydown', onKey);
                document.body.appendChild(modal);
                modal.querySelector('[data-action="cancel"]').focus();
            });
        }

        static _attachDuplicateHandlingListeners(rootElement, fieldMappingService) {
            const fieldset = rootElement.querySelector('#sf-dup-choices');
            if (!fieldset) return;
            const defaultMode = fieldset.dataset.defaultMode || 'fill_empty';
            const radios = Array.from(fieldset.querySelectorAll('input[name="sf-dup-mode"]'));
            // Always the service of the event currently shown (set by openFieldMapping),
            // never the one captured when the listener was first bound (QA F3).
            const service = () => rootElement._fieldMappingService || fieldMappingService;
            const current = () => {
                const saved = service().duplicateMode;
                // A saved mode this CRM can't offer (e.g. copied config) falls back to the default.
                return radios.some(r => r.value === saved && !r.disabled) ? saved : defaultMode;
            };
            // Same reason as the transfer-mode toggle: the card is first painted
            // before the saved config has loaded, so re-sync on every attach.
            const sync = () => {
                const mode = current();
                radios.forEach(r => {
                    r.checked = r.value === mode;
                    r.closest('.sf-choice').classList.toggle('is-selected', r.checked);
                });
                // The saved config is known from here on: the card becomes usable.
                fieldset.classList.remove('is-loading');
                fieldset.removeAttribute('aria-busy');
            };
            sync();
            if (fieldset.dataset.bound === 'true') return;
            fieldset.dataset.bound = 'true';
            fieldset.addEventListener('change', async (e) => {
                const radio = e.target;
                if (!radio || radio.name !== 'sf-dup-mode') return;
                if (radio.value === 'overwrite' && current() !== 'overwrite') {
                    const ok = await SalesforceLeadLib._confirmDuplicateOverwrite(fieldset.dataset.providerLabel || 'CRM', fieldset.dataset.protectedFields !== 'false');
                    if (!ok) { sync(); return; }
                }
                const svc = service();
                svc.duplicateMode = radio.value;
                // Saved with the Save button (or automatically when leaving the page).
                svc.modified = true;
                sync();
                const unsaved = rootElement.querySelector('#sf-dup-unsaved');
                if (unsaved) unsaved.hidden = false;
            });
            const saveBtn = rootElement.querySelector('#settings-save-btn');
            if (saveBtn) {
                saveBtn.addEventListener('click', () => {
                    const unsaved = rootElement.querySelector('#sf-dup-unsaved');
                    if (unsaved) unsaved.hidden = true;
                });
            }
        }

        static _renderMarketingEventCard(providerConfig) {
            const esc = (v) => SalesforceLeadLib._escapeHtml(String(v == null ? '' : v));
            return `
                <section class="sf-card sf-dup-card sf-me-card" id="sf-me-card" aria-labelledby="sf-me-title">
                    <div class="sf-dup-card__head">
                        <span class="sf-dup-card__icon" aria-hidden="true"><i class="fa-solid fa-calendar-check"></i></span>
                        <div class="sf-dup-card__heading">
                            <h2 class="sf-dup-card__title" id="sf-me-title">${esc(_t('crmSettings.meTitle', 'Marketing event'))}</h2>
                            <p class="sf-dup-card__sub">${esc(_t('crmSettings.meSubtitle', 'Every transferred lead is added to this {0} marketing event as an attendee, at the time it was scanned.').replace('{0}', providerConfig.providerLabel))}</p>
                        </div>
                        <span class="sf-pill sf-pill--neutral">${esc(providerConfig.providerLabel)}</span>
                    </div>
                    <div class="sf-me-row">
                        <label class="sf-dup-sr-only" for="sf-me-select">${esc(_t('crmSettings.meTitle', 'Marketing event'))}</label>
                        <select id="sf-me-select" class="sf-select" disabled>
                            <option value="">${esc(_t('crmSettings.meLoading', 'Loading marketing events...'))}</option>
                        </select>
                        <button type="button" id="sf-me-reload" class="sf-btn sf-btn--secondary" title="${esc(_t('crmSettings.meReload', 'Reload list'))}" aria-label="${esc(_t('crmSettings.meReload', 'Reload list'))}">
                            <i class="fa-solid fa-rotate" aria-hidden="true"></i>
                        </button>
                    </div>
                    <p class="sf-dup-info" id="sf-me-status" hidden></p>
                    <p class="sf-dup-info"><i class="fa-solid fa-circle-info" aria-hidden="true"></i> ${esc(_t('crmSettings.meCreateHint', 'Create the event in {0} first (Marketing > Events), then select it here.').replace('{0}', providerConfig.providerLabel))}</p>
                    <p class="sf-dup-info sf-dup-info--unsaved" id="sf-me-unsaved" hidden><i class="fa-solid fa-floppy-disk" aria-hidden="true"></i> ${esc(_t('crmSettings.dupUnsaved', 'Changed. Click "Save" to apply it to future transfers.'))}</p>
                </section>`;
        }

        // One list request per page: the account's events don't depend on the LS event.
        static _marketingEventsRequest(rootElement, providerConfig, fresh) {
            const me = providerConfig && providerConfig.marketingEvents;
            if (!me || typeof me.load !== 'function') return Promise.resolve(null);
            if (fresh || !rootElement._marketingEventsPromise) {
                const request = Promise.resolve().then(() => me.load());
                // A failed request is not reused.
                request.catch(() => {
                    if (rootElement._marketingEventsPromise === request) rootElement._marketingEventsPromise = null;
                });
                rootElement._marketingEventsPromise = request;
            }
            return rootElement._marketingEventsPromise;
        }

        static _attachMarketingEventListeners(rootElement, fieldMappingService, providerConfig) {
            const select = rootElement.querySelector('#sf-me-select');
            const me = providerConfig && providerConfig.marketingEvents;
            if (!select || !me || typeof me.load !== 'function') return;
            const esc = (v) => SalesforceLeadLib._escapeHtml(String(v == null ? '' : v));
            const service = () => rootElement._fieldMappingService || fieldMappingService;
            const status = rootElement.querySelector('#sf-me-status');
            const setStatus = (text, tone) => {
                if (!status) return;
                status.hidden = !text;
                status.className = `sf-dup-info${tone === 'warning' ? ' sf-dup-info--unsaved' : ''}`;
                status.innerHTML = text ? `<i class="fa-solid ${tone === 'warning' ? 'fa-triangle-exclamation' : 'fa-circle-info'}" aria-hidden="true"></i> ${esc(text)}` : '';
            };
            const formatDate = (iso) => {
                const d = iso ? new Date(iso) : null;
                return d && !isNaN(d) ? d.toLocaleDateString() : '';
            };
            const render = (events) => {
                const saved = service().marketingEvent;
                const savedId = saved && saved.id ? String(saved.id) : '';
                const list = events.slice();
                // Keep a saved event selectable even if it is no longer listed (deleted, or list failed).
                if (savedId && !list.some(e => e.id === savedId)) {
                    list.unshift({ id: savedId, name: `${saved.name || savedId} (${_t('crmSettings.meNotFound', 'not found')})` });
                }
                select.innerHTML = `<option value="">${esc(_t('crmSettings.meNone', 'No marketing event'))}</option>` +
                    list.map(e => {
                        const date = formatDate(e.startDateTime);
                        return `<option value="${esc(e.id)}">${esc(e.name)}${date ? ` · ${esc(date)}` : ''}</option>`;
                    }).join('');
                select.value = savedId;
            };
            // fresh = the reload button; otherwise reuse the request started with the page.
            const load = async (fresh) => {
                select.disabled = true;
                setStatus('', null);
                try {
                    const result = await SalesforceLeadLib._marketingEventsRequest(rootElement, providerConfig, Boolean(fresh));
                    if (result && result.missingScope) {
                        render([]);
                        setStatus(_t('crmSettings.meMissingScope', 'Reconnect HubSpot and accept the Marketing Events permission to use this option.'), 'warning');
                        return;
                    }
                    render((result && result.events) || []);
                    select.disabled = false;
                } catch (e) {
                    render([]);
                    setStatus(_t('crmSettings.meLoadFailed', 'Marketing events could not be loaded.'), 'warning');
                }
            };
            load();
            if (select.dataset.bound === 'true') return;
            select.dataset.bound = 'true';
            select.addEventListener('change', () => {
                const svc = service();
                const option = select.options[select.selectedIndex];
                svc.marketingEvent = select.value
                    ? { id: select.value, name: (option ? option.textContent : '').replace(/ · .*$/, '') }
                    : null;
                svc.modified = true;
                const unsaved = rootElement.querySelector('#sf-me-unsaved');
                if (unsaved) unsaved.hidden = false;
            });
            const reload = rootElement.querySelector('#sf-me-reload');
            if (reload) reload.addEventListener('click', load);
            const saveBtn = rootElement.querySelector('#settings-save-btn');
            if (saveBtn) {
                saveBtn.addEventListener('click', () => {
                    const unsaved = rootElement.querySelector('#sf-me-unsaved');
                    if (unsaved) unsaved.hidden = true;
                });
            }
        }

        static _attachFieldConfiguratorListeners(rootElement, fieldMappingService, providerConfig) {
            providerConfig = providerConfig || {};
            SalesforceLeadLib._attachDuplicateHandlingListeners(rootElement, fieldMappingService);
            SalesforceLeadLib._attachMarketingEventListeners(rootElement, fieldMappingService, providerConfig);

            const transferModeToggle = rootElement.querySelector('#sf-transfer-mode-toggle');
            // The toggle's initial `checked` attribute (in the page's template
            // string) is set from a brand-new FieldMappingService instance,
            // rendered BEFORE loadFieldMappingsFromAPI/initializeFields has had a
            // chance to run — so it always paints as unchecked on first load,
            // regardless of what's actually saved. This function is called every
            // time this listener-attach runs (initial cached render, background
            // revalidation, and cold load), which is after the real config has
            // loaded, so it re-syncs the checkbox to reflect the true state
            // instead of leaving it stuck on the default from the first paint.
            if (transferModeToggle) {
                transferModeToggle.checked = fieldMappingService.transferMode === 'account_contact';
                transferModeToggle.addEventListener('change', async (e) => {
                    fieldMappingService.transferMode = e.target.checked ? 'account_contact' : 'lead';
                    const saved = await fieldMappingService.saveFieldMappingsToAPI('transferMode', 'update');
                    if (!saved) {
                        // Revert the UI if the save failed so it doesn't silently drift
                        // from what's actually persisted.
                        e.target.checked = !e.target.checked;
                        fieldMappingService.transferMode = e.target.checked ? 'account_contact' : 'lead';
                    }
                });
            }

            const searchField = rootElement.querySelector('#searchField');
            if (searchField) {
                searchField.addEventListener('input', (e) => {
                    const searchTerm = e.target.value.toLowerCase();
                    const fieldItems = rootElement.querySelectorAll('.field-item');

                    fieldItems.forEach(item => {
                        const labelDiv = item.querySelector('.sf-fieldmap-card__name');
                        if (labelDiv) {
                            const label = labelDiv.textContent.toLowerCase();
                            item.style.display = label.includes(searchTerm) ? 'table-row' : 'none';
                        }
                    });
                });
            }

            const filterTabs = rootElement.querySelectorAll('.filter-tab');
            filterTabs.forEach(tab => {
                tab.addEventListener('click', () => {
                    filterTabs.forEach(t => {
                        t.classList.remove('active');
                        t.setAttribute('aria-selected', 'false');
                    });
                    tab.classList.add('active');
                    tab.setAttribute('aria-selected', 'true');

                    const filter = tab.getAttribute('data-filter');
                    rootElement._currentFilter = filter;

                    this._renderFieldsGrid(rootElement, rootElement._fieldMappingService, filter);
                });
            });

            const addCustomFieldBtn = rootElement.querySelector('#addCustomFieldBtn');
            if (addCustomFieldBtn) {
                addCustomFieldBtn.addEventListener('click', () => {
                    this._openAddCustomFieldModal(rootElement, fieldMappingService);
                });
            }

            const cancelBtn = rootElement.querySelector('#settings-cancel-btn');
            if (cancelBtn) {
                cancelBtn.addEventListener('click', async () => {
                    if (fieldMappingService.modified) {
                        const confirmed = await showConfirmDialog(
                            'Discard Changes?',
                            'You have unsaved changes. Are you sure you want to discard them?',
                            { confirmText: 'Discard', cancelText: 'Keep Editing' }
                        );
                        if (!confirmed) {
                            return;
                        }
                        fieldMappingService.modified = false;
                    }

                    if (typeof WinJS !== 'undefined' && WinJS.Navigation && WinJS.Navigation.back) {
                        WinJS.Navigation.back();
                    } else if (window.history && window.history.back) {
                        window.history.back();
                    }
                });
            }

            const saveBtn = rootElement.querySelector('#settings-save-btn');
            // _attachFieldConfiguratorListeners runs more than once against the SAME
            // DOM (the cached-config path re-renders #fieldsContainer and re-attaches
            // listeners once the background revalidation finishes, but this button
            // lives in the page's static shell, never recreated) - without this guard
            // the second call stacked a second click listener on top of the first,
            // so one real click ran saveFieldMappingsToAPI twice concurrently. Both
            // deleted the same backend row and raced to recreate it (see
            // updateRecord's own fix), producing a false "database sync failed" toast
            // even when the save had actually gone through (QA-reported).
            if (saveBtn && saveBtn.dataset.bound !== 'true') {
                saveBtn.dataset.bound = 'true';
                saveBtn.addEventListener('click', async () => {
                    if (saveBtn.disabled) return;
                    saveBtn.disabled = true;
                    try {
                        fieldMappingService.saveConfig();
                        console.log('Field configuration saved locally');

                        fieldMappingService.modified = false;

                        if (!fieldMappingService.currentEventId) {
                            console.log('localStorage-only mode: Configuration saved locally');
                            SalesforceLeadLib._showToast('Configuration saved locally!', 'success');
                            return;
                        }

                        const success = await fieldMappingService.saveFieldMappingsToAPI('bulk_save', 'manual_save');

                        if (success) {
                            console.log('Field configuration saved to database successfully');
                            SalesforceLeadLib._showToast('Field configuration saved successfully!', 'success');
                        } else {
                            console.warn('Saved locally but database save failed');
                            SalesforceLeadLib._showToast('Configuration saved locally, but database sync failed. Please try again.', 'error');
                        }
                    } catch (error) {
                        console.error('Failed to save configuration:', error);
                        SalesforceLeadLib._showToast('Failed to save configuration: ' + error.message, 'error');
                    } finally {
                        saveBtn.disabled = false;
                    }
                });
            }

            // providerConfig.crmAdapter is the CrmProviders registry adapter for whichever CRM is
            // active; falls back to Salesforce's own ...InSettings helpers when none is supplied.
            const crmAdapter = providerConfig.crmAdapter;
            const sfConnectBtn = rootElement.querySelector('#sf-connect-btn');
            const sfDisconnectBtn = rootElement.querySelector('#sf-disconnect-btn');

            if (sfConnectBtn) {
                sfConnectBtn.addEventListener('click', async () => {
                    if (crmAdapter) {
                        await crmAdapter.connect();
                        this._refreshConnectionStatusInSettings(rootElement, crmAdapter);
                    } else {
                        this._handleSalesforceConnectInSettings(rootElement);
                    }
                });
            }

            if (sfDisconnectBtn) {
                sfDisconnectBtn.addEventListener('click', async () => {
                    if (crmAdapter) {
                        await crmAdapter.disconnect();
                        this._refreshConnectionStatusInSettings(rootElement, crmAdapter);
                    } else {
                        this._handleSalesforceDisconnectInSettings(rootElement);
                    }
                });
            }

            if (crmAdapter) {
                this._refreshConnectionStatusInSettings(rootElement, crmAdapter);
            } else {
                this._checkSalesforceConnectionInSettings(rootElement);
            }
        }

        static async _refreshConnectionStatusInSettings(rootElement, crmAdapter) {
            if (!rootElement.isConnected) { return; }
            let result;
            try {
                result = await crmAdapter.checkConnection();
            } catch (err) {
                result = { connected: false };
            }
            if (!rootElement.isConnected) { return; }

            const statusCard = rootElement.querySelector('#sf-status-card');
            const indicator = rootElement.querySelector('#sf-status-indicator');
            const statusText = rootElement.querySelector('#sf-status-text');
            const userSection = rootElement.querySelector('#sf-user-section');
            const userAvatar = rootElement.querySelector('#sf-user-avatar');
            const userName = rootElement.querySelector('#sf-user-name');
            const connectBtn = rootElement.querySelector('#sf-connect-btn');
            const disconnectBtn = rootElement.querySelector('#sf-disconnect-btn');

            const connected = !!(result && result.connected);
            if (indicator) {
                // Drop the initial "checking" state (neutral + pulse) now that the
                // real status is known — sf-dot--neutral was never removed before,
                // and since it's declared after sf-dot--success in the stylesheet,
                // it silently won the cascade and kept the dot grey even when
                // sf-dot--success was also present.
                indicator.classList.remove('sf-dot--neutral', 'sf-dot--pulse');
                indicator.classList.toggle('sf-dot--success', connected);
                indicator.classList.toggle('sf-dot--warning', !connected);
            }
            if (statusText) { statusText.textContent = connected ? _t('sforce.statusConnected', 'Connected') : _t('sforce.statusDisconnected', 'Disconnected'); }
            if (statusText) { statusText.classList.toggle('connected', connected); }
            if (userSection) { userSection.classList.toggle('visible', connected); }
            if (connectBtn) { connectBtn.style.display = connected ? 'none' : 'flex'; }
            if (disconnectBtn) { disconnectBtn.style.display = connected ? 'flex' : 'none'; }

            if (connected && result.userInfo) {
                const display = result.userInfo;
                if (userName) { userName.textContent = display; }
                if (userAvatar) { userAvatar.textContent = display.split(' ').map(n => n[0]).join('').substring(0, 2).toUpperCase(); }
            }
        }

        static async _openAddCustomFieldModal(rootElement, fieldMappingService) {
            const result = await showAddCustomFieldDialog({
                saveText: 'Save Field',
                cancelText: 'Cancel',
                providerLabel: rootElement?._providerLabel || 'Salesforce'
            });

            if (!result) {
                return;
            }

            const { fieldName, fieldValue } = result;

            // A duplicate NAME (not just duplicate HubSpot target - see
            // checkDuplicateTargetWarning for that separate, non-blocking
            // check) is a structural inconsistency, not just a risk: two
            // customFields entries sharing one fieldName means
            // _openEditCustomFieldModal's own matchesName lookup can only
            // ever find one of them, silently making the other one
            // impossible to edit reliably. Blocking, unlike the target checks
            // below.
            const existingCustomFields = fieldMappingService.customFields || [];
            const trimmedName = (fieldName || '').trim();
            if (existingCustomFields.some(cf => (cf.sfFieldName || cf.fieldName || cf.name) === trimmedName)) {
                SalesforceLeadLib._showToast(`A custom field named "${trimmedName}" already exists. Edit that field instead of creating a duplicate.`, 'error');
                return;
            }

            // fieldName here IS the target CRM property name (see
            // showAddCustomFieldDialog's hint text), so a brand-new custom
            // field needs the same validation as relabeling an existing
            // mapping - see validateTargetFieldName's doc comment.
            const targetFieldError = await validateTargetFieldName(fieldName, fieldMappingService);
            if (targetFieldError) {
                SalesforceLeadLib._showToast(targetFieldError, 'error');
                return;
            }

            try {
                const newField = {
                    id: Date.now().toString(),
                    sfFieldName: fieldName,
                    fieldName: fieldName,
                    name: fieldName,
                    label: fieldName,
                    value: fieldValue,
                    active: true,
                    isCustomField: true
                };

                fieldMappingService.customFields = fieldMappingService.customFields || [];
                fieldMappingService.customFields.push(newField);

                fieldMappingService.modified = true;

                fieldMappingService.saveConfig();

                if (fieldMappingService.currentEventId) {
                    await fieldMappingService.saveFieldMappingsToAPI(fieldName, 'custom_field_add');
                    console.log('Custom field added and saved to database:', newField);
                } else {
                    console.log('Custom field added (localStorage only - no eventId):', newField);
                }

                rootElement._currentFilter = 'custom';
                this._renderFieldsGrid(rootElement, fieldMappingService, 'custom');

                const filterTabs = rootElement.querySelectorAll('.filter-tab');
                filterTabs.forEach(t => {
                    const isCustomTab = t.getAttribute('data-filter') === 'custom';
                    t.classList.toggle('active', isCustomTab);
                    t.setAttribute('aria-selected', String(isCustomTab));
                });

                SalesforceLeadLib._showToast('Custom field added successfully!', 'success');

                // QA found this always fired: newField was already pushed
                // into fieldMappingService.customFields above, so without
                // excluding fieldName here, checkDuplicateTargetWarning found
                // the field comparing against ITSELF in that same array and
                // always reported a false "duplicate".
                const dupWarning = checkDuplicateTargetWarning(fieldName, fieldMappingService, fieldName);
                if (dupWarning) {
                    SalesforceLeadLib._showToast(dupWarning, 'warning');
                }

                const existsWarning = await checkTargetFieldExistsWarning(fieldName, fieldMappingService);
                if (existsWarning) {
                    // 'error' styling, not 'warning' - this field being left
                    // active blocks the ENTIRE batch transfer, not just a
                    // cosmetic risk. See checkTargetFieldExistsWarning's doc.
                    SalesforceLeadLib._showToast(existsWarning, 'error', 7000);
                }

            } catch (error) {
                console.error('Failed to add custom field:', error);
                SalesforceLeadLib._showToast('Failed to add custom field: ' + error.message, 'error');
            }
        }

        static async _openEditFieldLabelModal(rootElement, fieldMappingService, fieldName) {
            const customLabels = fieldMappingService.customLabels || {};
            // A never-explicitly-mapped HubSpot field used to pre-fill with
            // the raw OData source name (e.g. "Phone") - which LOOKS like a
            // valid value, so a user who clicked Save without changing
            // anything got rejected by the lowercase check for a value they
            // never actually typed. Pre-fill with what buildContactData would
            // actually send by default (sourceField.toLowerCase()) instead,
            // so the field already shows a value that would save cleanly.
            const targetApiEndpoint = fieldMappingService?.apiEndpointValue || 'LeadSuccess_Event_API';
            const defaultTarget = targetApiEndpoint === 'HubSpot' ? fieldName.toLowerCase()
                : targetApiEndpoint === 'Pipedrive' ? ((window.CrmProviders?.PD_SOURCE_TO_TARGET || {})[fieldName] || fieldName)
                : fieldName;
            const currentLabel = customLabels[fieldName] || defaultTarget;

            // Blocks a concurrent background revalidation from reassigning fieldConfig to a
            // fresh object while this dialog is open, which would silently orphan the in-place
            // edit below and cause the save to persist the pre-edit config. Cleared in
            // `finally` so it can't get stuck if this method throws or returns early.
            fieldMappingService._editInFlight = true;
            try {
            const newLabel = await showEditLabelDialog('Edit Field Label', fieldName, currentLabel, {
                headerColor: '#3b82f6',
                saveText: 'Save Changes',
                cancelText: 'Cancel',
                providerLabel: rootElement?._providerLabel || 'Salesforce'
            });

            if (newLabel === null) {
                return;
            }

            // Reset to default OR an empty value → remove the custom mapping so the field
            // returns to its default behavior (no custom SF target). This is the way out of
            // a mapping whose original source name is itself a blocked system field.
            if (newLabel === '__RESET__' || !newLabel.trim()) {
                try {
                    if (fieldMappingService.customLabels) {
                        delete fieldMappingService.customLabels[fieldName];
                    }
                    const fc = fieldMappingService.getFieldConfig(fieldName);
                    if (fc) {
                        delete fc.customLabel;
                        fc.updatedAt = new Date().toISOString();
                    }
                    await fieldMappingService.saveFieldMappingsToAPI(fieldName, 'label');
                    SalesforceLeadLib._showToast(`"${fieldName}" mapping reset to default.`, 'success');
                    const currentFilter = rootElement._currentFilter || 'active';
                    this._renderFieldsGrid(rootElement, fieldMappingService, currentFilter);
                } catch (error) {
                    console.error('Failed to reset mapping:', error);
                    SalesforceLeadLib._showToast('Failed to reset mapping: ' + error.message, 'error');
                }
                return;
            }

            const targetFieldError = await validateTargetFieldName(newLabel, fieldMappingService);
            if (targetFieldError) {
                SalesforceLeadLib._showToast(targetFieldError, 'error');
                return;
            }

            try {
                fieldMappingService.customLabels = fieldMappingService.customLabels || {};
                fieldMappingService.customLabels[fieldName] = newLabel.trim();

                const fieldConfig = fieldMappingService.getFieldConfig(fieldName);
                if (fieldConfig) {
                    fieldConfig.customLabel = newLabel.trim();
                    fieldConfig.updatedAt = new Date().toISOString();
                } else {
                    if (!fieldMappingService.fieldConfig.config) {
                        fieldMappingService.fieldConfig.config = { fields: [] };
                    }
                    fieldMappingService.fieldConfig.config.fields.push({
                        fieldName: fieldName,
                        active: true,
                        customLabel: newLabel.trim(),
                        updatedAt: new Date().toISOString()
                    });
                }

                const saved = await fieldMappingService.saveFieldMappingsToAPI(fieldName, 'label');
                if (!saved) {
                    console.warn('Failed to save label to API');
                }

                console.log(`Label for field "${fieldName}" updated to "${newLabel}"`);

                // Exclude fieldName (this mapping's own source field) so it
                // doesn't flag itself as a duplicate of its own new target.
                const dupWarning = checkDuplicateTargetWarning(newLabel, fieldMappingService, fieldName);
                if (dupWarning) {
                    SalesforceLeadLib._showToast(dupWarning, 'warning');
                }
                const existsWarning = await checkTargetFieldExistsWarning(newLabel, fieldMappingService);
                if (existsWarning) {
                    // 'error' styling - see checkTargetFieldExistsWarning's doc.
                    SalesforceLeadLib._showToast(existsWarning, 'error', 7000);
                }

                const currentFilter = rootElement._currentFilter || 'active';
                this._renderFieldsGrid(rootElement, fieldMappingService, currentFilter);

            } catch (error) {
                console.error('Failed to update label:', error);
                SalesforceLeadLib._showToast('Failed to update label: ' + error.message, 'error');
            }
            } finally {
                fieldMappingService._editInFlight = false;
            }
        }

        static async _openEditCustomFieldModal(rootElement, fieldMappingService, fieldId, fieldName) {
            // Match by id first, but fall back to the SF field name: after a config reload the
            // service holds fresh objects, and a strict id match alone can wrongly miss.
            const customFields = fieldMappingService.customFields || [];
            const matchesName = (cf) => {
                const n = cf.sfFieldName || cf.fieldName || cf.name;
                return fieldName && n === fieldName;
            };
            let customField = null;
            if (fieldId) customField = customFields.find(cf => String(cf.id) === String(fieldId));
            if (!customField) customField = customFields.find(matchesName);

            if (!customField) {
                SalesforceLeadLib._showToast('Custom field not found', 'error');
                return;
            }

            if (!customField.id) {
                customField.id = `custom_${Date.now()}`;
            }

            const currentName = customField.sfFieldName || customField.fieldName || customField.name || '';
            const currentValue = customField.value || '';
            const currentLabel = customField.label || '';

            const result = await showEditCustomFieldDialog(currentName, currentValue, {
                headerColor: '#10b981',
                saveText: 'Save Changes',
                cancelText: 'Cancel',
                currentLabel: currentLabel,
                providerLabel: rootElement?._providerLabel || 'Salesforce'
            });

            if (result === null) {
                return;
            }

            // QA found this modal (unlike Add Custom Field and Edit Field
            // Label) had no target-name validation at all, letting a field
            // silently get re-pointed at e.g. a read-only HubSpot property
            // through this one path. Only re-validate when the name actually
            // changed - re-checking an unchanged name that was valid when
            // first saved is pointless.
            if (result.sfFieldName && result.sfFieldName !== currentName) {
                // Same structural check as _openAddCustomFieldModal - renaming
                // to another custom field's existing name would make
                // matchesName's lookup ambiguous between the two entries.
                const trimmedNewName = result.sfFieldName.trim();
                const otherCustomFields = customFields.filter(cf => cf !== customField);
                if (otherCustomFields.some(cf => (cf.sfFieldName || cf.fieldName || cf.name) === trimmedNewName)) {
                    // QA found "Edit that field instead of creating a
                    // duplicate" (the Add-path wording) reads oddly here -
                    // we're already editing a field, not creating one.
                    SalesforceLeadLib._showToast(`Another custom field already uses "${trimmedNewName}". Choose a different name.`, 'error');
                    return;
                }

                const targetFieldError = await validateTargetFieldName(result.sfFieldName, fieldMappingService);
                if (targetFieldError) {
                    SalesforceLeadLib._showToast(targetFieldError, 'error');
                    return;
                }
            }

            try {
                const oldName = customField.sfFieldName || customField.fieldName || customField.name;

                if (result.sfFieldName && result.sfFieldName !== '') {
                    customField.sfFieldName = result.sfFieldName;
                    customField.fieldName = result.sfFieldName;
                }
                customField.value = result.value;
                customField.label = result.label !== '' ? result.label : (customField.sfFieldName || currentName);

                fieldMappingService.saveConfig();

                if (fieldMappingService.currentEventId) {
                    await fieldMappingService.saveFieldMappingsToAPI(currentName, 'update');
                }

                console.log(`Custom field "${oldName}" updated — label: "${customField.label}", value: "${customField.value}"`);

                // Re-render grid (_renderFieldsGrid calls _attachInlineListeners internally)
                const currentFilter = rootElement._currentFilter || 'custom';
                SalesforceLeadLib._renderFieldsGrid(rootElement, fieldMappingService, currentFilter);

                SalesforceLeadLib._showToast('Custom field updated successfully!', 'success');

                if (result.sfFieldName && result.sfFieldName !== currentName) {
                    // Exclude currentName (this field's OWN prior name) so
                    // renaming doesn't flag itself as a duplicate of itself.
                    const dupWarning = checkDuplicateTargetWarning(result.sfFieldName, fieldMappingService, currentName);
                    if (dupWarning) {
                        SalesforceLeadLib._showToast(dupWarning, 'warning');
                    }

                    const existsWarning = await checkTargetFieldExistsWarning(result.sfFieldName, fieldMappingService);
                    if (existsWarning) {
                        // 'error' styling - see checkTargetFieldExistsWarning's doc.
                        SalesforceLeadLib._showToast(existsWarning, 'error', 7000);
                    }
                }

            } catch (error) {
                console.error('Failed to update custom field:', error);
                SalesforceLeadLib._showToast('Failed to update custom field: ' + error.message, 'error');
            }
        }

        static async openCrmExport(rootElement, contactId) {
            injectCSS();
            if (!rootElement) {
                throw new Error('rootElement is required');
            }

            if (!contactId) {
                throw new Error('contactId (UUID) is required');
            }

            if (!this._portalConfig) {
                throw new Error('Library not initialized. Call init() first');
            }

            try {
                this.clear(rootElement);

                rootElement.innerHTML = `
                    <div style="display: flex; flex-direction: column; align-items: center; justify-content: center; padding: 60px 20px; min-height: 300px;">
                        <span class="sf-spinner sf-spinner--lg"></span>
                        <p style="margin-top: 16px; font-size: 15px; color: var(--sf-text-2); font-family: var(--sf-font);" data-win-res="{textContent: 'sforce.loadingData'}">Loading lead data...</p>
                    </div>
                `;

                if (typeof WinJS !== 'undefined' && WinJS.Resources && WinJS.Resources.processAll) {
                    WinJS.Resources.processAll(rootElement);
                }

                const endpoint = `LS_LeadReportById?id='${contactId}'&$format=json`;
                const leadDataResponse = await this._callPortalODataAPI(endpoint);

                const leadData = leadDataResponse && leadDataResponse.d && leadDataResponse.d.results && leadDataResponse.d.results[0];

                if (!leadData) {
                    throw new Error('No lead data found for this contact');
                }

                const eventId = leadData.EventId || leadData.VeranstaltungVIEWID;

                const configData = await this._loadFieldConfigFromAPI(eventId);

                const fieldConfig = configData?.fieldConfig || null;
                const customFields = configData?.customFields || [];
                const customLabels = configData?.customLabels || {};

                const instance = this._getInstance();
                if (instance) {
                    instance.fieldMappingService.customLabels = customLabels;
                    if (fieldConfig) {
                        instance.fieldMappingService.fieldConfig = fieldConfig;
                    }
                }

                const allFields = this._buildActiveFieldsList(leadData, fieldConfig, customFields, customLabels);

                const html = this._buildCrmExportHTML(leadData, allFields, contactId);
                rootElement.innerHTML = html;

                if (typeof WinJS !== 'undefined' && WinJS.Resources && WinJS.Resources.processAll) {
                    WinJS.Resources.processAll(rootElement);
                }

                this._attachCrmExportListeners(rootElement, leadData, allFields);

                return { success: true, leadData };

            } catch (error) {
                console.error('openCrmExport error:', error);
                rootElement.innerHTML = `
                    <div style="padding: 20px; color: #dc2626;">
                        <h3 style="font-size: 18px; font-weight: bold; margin-bottom: 10px;"><i class="fa-solid fa-circle-xmark"></i> Error Loading Lead Data</h3>
                        <p>${error.message}</p>
                    </div>
                `;
                throw error;
            }
        }

        static async _callPortalAPI(endpoint, params) {
            if (!this._portalConfig) {
                throw new Error('Portal configuration not initialized');
            }

            const url = `${this._portalConfig.baseUrl}/${endpoint}`;
            console.log('Calling Portal API:', url, params);

            try {
                const credentials = btoa(`${this._portalConfig.user}:${this._portalConfig.password}`);

                const response = await fetch(url, {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        'Authorization': `Basic ${credentials}`,
                        'X-Requested-With': 'XMLHttpRequest'
                    },
                    body: JSON.stringify(params)
                });

                if (!response.ok) {
                    throw new Error(`API call failed: ${response.status} ${response.statusText}`);
                }

                const data = await response.json();
                console.log('Portal API response:', data);
                return data;

            } catch (error) {
                console.error('Portal API call error:', error);
                throw error;
            }
        }

        static async _callPortalODataAPI(endpoint) {
            if (!this._portalConfig) {
                throw new Error('Portal configuration not initialized');
            }

            const url = `${this._portalConfig.baseUrl}/${endpoint}`;

            try {
                const credentials = btoa(`${this._portalConfig.user}:${this._portalConfig.password}`);

                const response = await fetch(url, {
                    method: 'GET',
                    headers: {
                        'Accept': 'application/json',
                        'Authorization': `Basic ${credentials}`,
                        'X-Requested-With': 'XMLHttpRequest'
                    }
                });

                if (!response.ok) {
                    const errorText = await response.text();
                    console.error('OData API error:', response.status, errorText);
                    throw new Error(`OData API call failed: ${response.status} ${response.statusText} - ${errorText}`);
                }

                const text = await response.text();
                let data;
                try {
                    data = JSON.parse(text);
                } catch (jsonErr) {
                    // Bad control characters in data (e.g. in Description/Question fields) — sanitize
                    // eslint-disable-next-line no-control-regex
                    const cleaned = text.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '');
                    data = JSON.parse(cleaned);
                }
                return data;

            } catch (error) {
                console.error('Portal OData API call error:', error.message);
                throw error;
            }
        }

        static async _loadFieldConfigFromAPI(eventId) {
            if (!eventId) {
                console.warn('No eventId provided for loading field config');
                return null;
            }

            try {
                const endpoint = `LS_FieldMappings?$filter=EventId eq '${eventId}'&$format=json`;
                const data = await this._callPortalODataAPI(endpoint);

                if (!data || !data.d || !data.d.results || data.d.results.length === 0) {
                    console.log('No field mappings found in database for event:', eventId);
                    return null;
                }

                const configRecord = data.d.results[0];

                if (configRecord.ConfigData) {
                    try {
                        const parsedConfig = JSON.parse(configRecord.ConfigData);
                        console.log('Loaded config from API:', parsedConfig);
                        return parsedConfig;
                    } catch (parseError) {
                        console.error('Failed to parse ConfigData from database:', parseError);
                        return null;
                    }
                } else {
                    console.log('Configuration record found but no ConfigData');
                    return null;
                }

            } catch (error) {
                console.error('Failed to load field config from API:', error);
                return null;
            }
        }

        static _loadFieldConfig(eventId) {
            try {
                // Global key used by FieldMappingService; structure is { config: { fields: [...] } }
                const globalConfig = localStorage.getItem('salesforce_field_mapping');
                if (globalConfig) {
                    const parsed = JSON.parse(globalConfig);
                    return parsed;
                }
                return { config: { fields: [] } };
            } catch (error) {
                console.error('Failed to load field config:', error);
                return { config: { fields: [] } };
            }
        }

        static _loadCustomFields(eventId) {
            try {
                const customFields = localStorage.getItem(`customFields_${eventId}`);
                return customFields ? JSON.parse(customFields) : [];
            } catch (error) {
                console.error('Failed to load custom fields:', error);
                return [];
            }
        }

        static _loadCustomLabels(eventId) {
            try {
                const eventLabels = localStorage.getItem(`customLabels_${eventId}`);
                if (eventLabels) {
                    return JSON.parse(eventLabels);
                }

                const globalLabels = localStorage.getItem('salesforce_custom_labels');
                return globalLabels ? JSON.parse(globalLabels) : {};
            } catch (error) {
                console.error('Failed to load custom labels:', error);
                return {};
            }
        }

        static _loadTestFieldValues(eventId) {
            try {
                const testValues = localStorage.getItem(`testFieldValues_${eventId}`);
                return testValues ? JSON.parse(testValues) : {};
            } catch (error) {
                console.error('Failed to load test field values:', error);
                return {};
            }
        }

        static _saveTestFieldValues(eventId, fieldValues) {
            try {
                localStorage.setItem(`testFieldValues_${eventId}`, JSON.stringify(fieldValues));
                console.log('[Test Mode] Saved test field values to localStorage:', fieldValues);
            } catch (error) {
                console.error('Failed to save test field values:', error);
            }
        }

        static _saveTestFieldValue(eventId, fieldName, value) {
            const currentValues = this._loadTestFieldValues(eventId);
            currentValues[fieldName] = value;
            this._saveTestFieldValues(eventId, currentValues);
        }

        // Standard LS_LeadReport fields for previewing mappings when the event has no contacts yet
        static _getDefaultLeadReportFields() {
            const defaultFields = {
                'FirstName': 'FirstName',
                'LastName': 'LastName',
                'Company': 'Company',
                'Email': 'Email',
                'Phone': 'Phone',
                'MobilePhone': 'MobilePhone',
                'Title': 'Title',
                'Website': 'Website',
                'Street': 'Street',
                'City': 'City',
                'State': 'State',
                'PostalCode': 'PostalCode',
                'Country': 'Country',
                'Description': 'Description',
                'Industry': 'Industry',
                'AnnualRevenue': 'AnnualRevenue',
                'NumberOfEmployees': 'NumberOfEmployees',
                'LeadSource': 'LeadSource',
                'Status': 'Status',
                'Rating': 'Rating',
                'Salutation': 'Salutation',
                'Fax': 'Fax',
                'Id': 'Id',
                'KontaktViewId': 'KontaktViewId',
                'EventId': 'EventId',
                'ContactId': 'ContactId'
            };
            return defaultFields;
        }

        // Mirrors _renderFieldsGrid's active-field logic for consistency between crmSettings and crmExport
        static _buildActiveFieldsList(leadData, fieldConfig, customFields, customLabels = {}) {
            const standardSalesforceFields = STANDARD_SALESFORCE_LEAD_FIELDS;

            const requiredFieldNames = ['LastName', 'Company'];

            const allFields = [];
            const addedFieldNames = new Set();

            const fieldConfigArray = fieldConfig?.config?.fields || [];
            const hasFieldConfig = fieldConfigArray.length > 0;

            const isFieldActive = (fieldName, configField) => {
                if (configField) {
                    return configField.active === true;
                } else {
                    return false;
                }
            };

            if (hasFieldConfig) {
                fieldConfigArray.forEach(configField => {
                    const fieldName = configField.fieldName;

                    const isRequired = requiredFieldNames.includes(fieldName);
                    const isActive = isFieldActive(fieldName, configField);
                    const sfInfo = standardSalesforceFields[fieldName];

                    if (isActive || isRequired) {
                        const customLabel = customLabels[fieldName];
                        const defaultLabel = sfInfo ? sfInfo.label : fieldName.replace(/([A-Z])/g, ' $1').trim();

                        // QuestionXX holds the question title; AnswersXX holds the actual answer
                        let fieldValue = leadData[fieldName] || '';
                        let displayLabel = customLabel || defaultLabel;

                        const questionMatch = fieldName.match(/^Question(\d+)$/);
                        if (questionMatch) {
                            const num = questionMatch[1];
                            const answerFieldName = `Answers${num}`;
                            const questionTitle = leadData[fieldName];
                            if (questionTitle && !customLabel) {
                                displayLabel = questionTitle;
                            }
                            fieldValue = leadData[answerFieldName] || '';
                        }

                        allFields.push({
                            name: fieldName,
                            label: displayLabel,
                            value: fieldValue,
                            required: isRequired,
                            isCustomField: false
                        });
                        addedFieldNames.add(fieldName);
                    }
                });

                // Only add required fields if missing — do NOT auto-add other standard SF fields
                // not in config, so crmExport shows exactly what was configured in crmSettings.
                requiredFieldNames.forEach(reqFieldName => {
                    if (!addedFieldNames.has(reqFieldName)) {
                        const sfInfo = standardSalesforceFields[reqFieldName];
                        const customLabel = customLabels[reqFieldName];
                        allFields.push({
                            name: reqFieldName,
                            label: customLabel || (sfInfo ? sfInfo.label : reqFieldName),
                            value: leadData[reqFieldName] || '',
                            required: true,
                            isCustomField: false
                        });
                        addedFieldNames.add(reqFieldName);
                    }
                });
            } else {
                // No config saved yet — only required fields; the rest stay inactive until configured
                requiredFieldNames.forEach(reqFieldName => {
                    if (!addedFieldNames.has(reqFieldName)) {
                        const sfInfo = standardSalesforceFields[reqFieldName];
                        const customLabel = customLabels[reqFieldName];
                        allFields.push({
                            name: reqFieldName,
                            label: customLabel || (sfInfo ? sfInfo.label : reqFieldName),
                            value: leadData[reqFieldName] || '',
                            required: true,
                            isCustomField: false
                        });
                        addedFieldNames.add(reqFieldName);
                    }
                });
            }

            customFields.forEach(cf => {
                if (cf.active === true) {
                    const fieldName = cf.sfFieldName || cf.fieldName || cf.name;

                    if (!addedFieldNames.has(fieldName)) {
                        const customLabel = customLabels[fieldName];
                        allFields.push({
                            name: fieldName,
                            label: customLabel || cf.label || fieldName,
                            value: cf.value || leadData[fieldName] || '',
                            required: false,
                            isCustomField: true
                        });
                        addedFieldNames.add(fieldName);
                    }
                }
            });

            return allFields;
        }

        static _escapeHtml(text) {
            if (!text) return '';
            const div = document.createElement('div');
            div.textContent = text;
            return div.innerHTML;
        }

        static _buildCrmExportHTML(leadData, allFields, contactId, options = {}) {
            const isTestMode = options.isTestMode || false;
            const eventId = options.eventId || null;

            const lastStatus = (leadData.LastExportStatus || '').toLowerCase();
            const lastMessage = leadData.LastExportMessage || '';
            const lastTimestamp = leadData.LastExportTimestamp || '';

            const hasPreviousExport = !!lastStatus;
            const bannerState = lastStatus === 'success' ? 'success' : lastStatus === 'duplicate' ? 'warning' : lastStatus === 'failed' ? 'error' : '';
            const bannerIcon = lastStatus === 'success' ? 'fa-circle-check' : lastStatus === 'duplicate' ? 'fa-triangle-exclamation' : lastStatus === 'failed' ? 'fa-circle-xmark' : 'fa-circle-info';
            const formattedDate = lastTimestamp ? (() => { try { const d = new Date(parseInt(lastTimestamp.replace(/\/Date\((\d+)\)\//, '$1'))); return d.toLocaleString(); } catch(e) { return lastTimestamp; } })() : '';
            const exportInfo = hasPreviousExport
                ? `<div id="export-status-banner" class="sf-export-banner${bannerState ? ` sf-export-banner--${bannerState}` : ''}">
                       <i class="fa-solid ${bannerIcon} sf-export-banner__icon" aria-hidden="true"></i>
                       <div>
                           <div class="sf-export-banner__title">${leadData.LastExportStatus}</div>
                           <div class="sf-export-banner__meta">
                               ${lastMessage ? this._escapeHtml(lastMessage) : ''}
                               ${formattedDate ? `• ${formattedDate}` : ''}
                           </div>
                       </div>
                   </div>`
                : '<div id="export-status-banner" style="display:none;"></div>';

            return `
                <div class="contenthost-background sf-export-root">
                    ${exportInfo}

                    <div class="sf-export-card" style="padding: 20px 24px; margin-bottom: 20px; display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 16px;">
                        <div style="flex: 1; min-width: 250px;">
                            <h1 style="font-size: 22px; font-weight: 700; margin: 0; color: var(--sf-text);" data-win-res="{textContent: 'sforce.title'}">
                                Transfer Lead to Salesforce
                            </h1>
                        </div>
                        <div style="display: flex; align-items: center; gap: 12px; flex-wrap: wrap;">
                            <div id="api-status-user-card" class="sf-connection-chip">
                                <span id="api-status-indicator" class="sf-dot sf-dot--warning"></span>
                                <span id="api-status-text" class="sf-connection-chip__text" data-win-res="{textContent: 'sforce.statusDisconnected'}">Disconnected</span>
                                <div id="user-profile-section" class="sf-connection-chip__user">
                                    <span id="user-avatar-header" class="sf-avatar">?</span>
                                    <span id="user-name-header" class="sf-connection-chip__text"></span>
                                </div>
                            </div>

                            <button id="disconnect-sf-btn" class="sf-btn sf-btn--danger-outline" style="display: none;">
                                <i class="fa-solid fa-right-from-bracket" aria-hidden="true"></i> <span data-win-res="{textContent: 'sforce.btnDisconnect'}">Disconnect</span>
                            </button>

                            <button id="sf-connect-btn" class="sf-btn sf-btn--primary">
                                <i class="crm-icon-salesforce" aria-hidden="true"></i> <span data-win-res="{textContent: 'sforce.btnConnect'}">Connect to Salesforce</span>
                            </button>

                            <button id="transferToSalesforceBtnHeader" class="transferToSalesforceBtn sf-btn sf-btn--success" style="display: none;">
                                <i class="fa-solid fa-paper-plane" aria-hidden="true"></i> <span data-win-res="{textContent: 'sforce.btnTransfer'}">Transfer to Salesforce</span>
                            </button>
                        </div>
                    </div>

                    <div class="sf-export-card" style="padding: 24px;">
                        <div style="display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; margin-bottom: 16px; gap: 12px;">
                            <div style="flex: 1; min-width: 200px;">
                                <h2 style="font-size: 17px; font-weight: 700; margin: 0 0 4px 0; color: var(--sf-text);" data-win-res="{textContent: 'sforce.leadInformation'}">
                                    Lead Information
                                </h2>
                                <div style="font-size: 13px; color: var(--sf-text-2); display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
                                    <span data-win-res="{textContent: 'sforce.sourceLeadReport'}">Source: Lead Report</span>
                                    <span>•</span>
                                    <span>ID: ${this._escapeHtml(contactId)}</span>
                                    <span class="sf-pill sf-pill--success sf-pill--xs" data-win-res="{textContent: 'sforce.statusActive'}">Active</span>
                                    <span>${(() => { try { const raw = leadData.CreatedDate || ''; const ms = parseInt(raw.replace(/\/Date\((\d+)\)\//, '$1')); return ms ? 'Created: ' + new Date(ms).toLocaleDateString() : ''; } catch(e) { return ''; } })()}</span>
                                </div>
                            </div>
                            <div class="sf-tabs">
                                <button id="view-list-btn" class="view-toggle sf-tabs__tab is-active" data-view="list" aria-pressed="true">
                                    <i class="fa-solid fa-list" aria-hidden="true"></i>
                                    <span data-win-res="{textContent: 'sforce.viewList'}">List</span>
                                </button>
                                <button id="view-cards-btn" class="view-toggle sf-tabs__tab" data-view="cards" aria-pressed="false">
                                    <i class="fa-solid fa-grip" aria-hidden="true"></i>
                                    <span data-win-res="{textContent: 'sforce.viewCards'}">Cards</span>
                                </button>
                            </div>
                        </div>

                        <div id="list-view" style="overflow-x: auto;">
                            <table class="sf-export-table">
                                <thead>
                                    <tr>
                                        <th data-win-res="{textContent: 'sforce.colFieldName'}">FIELD NAME</th>
                                        <th data-win-res="{textContent: 'sforce.colValue'}">VALUE</th>
                                        <th data-win-res="{textContent: 'sforce.colStatus'}">STATUS</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    ${allFields.map(field => `
                                        <tr>
                                            <td>
                                                <div style="font-weight: 500;">${this._escapeHtml(field.label || field.name)}</div>
                                                ${field.label && field.label !== field.name
                                                    ? `<div style="font-size: 11px; color: var(--sf-text-2);">${this._escapeHtml(field.name)}</div>`
                                                    : ``
                                                }
                                                ${field.isCustomField
                                                    ? `<div style="font-size: 12px; color: var(--sf-accent);" data-win-res="{textContent: 'sforce.customField'}">Custom</div>`
                                                    : ``
                                                }
                                            </td>
                                            <td>
                                                ${isTestMode
                                                    ? `<input type="text"
                                                        class="test-field-input sf-input"
                                                        data-field-name="${this._escapeHtml(field.name)}"
                                                        data-event-id="${this._escapeHtml(eventId || '')}"
                                                        value="${this._escapeHtml(field.value || '')}"
                                                        placeholder="Enter test value..."
                                                    />`
                                                    : (field.value ? this._escapeHtml(field.value) : '<span style="font-style: italic; color: var(--sf-text-muted);" data-win-res="{textContent: \'sforce.noValue\'}">No value</span>')
                                                }
                                            </td>
                                            <td>
                                                <span class="sf-pill sf-pill--success sf-pill--xs" data-win-res="{textContent: 'sforce.statusActive'}">
                                                    Active
                                                </span>
                                            </td>
                                        </tr>
                                    `).join('')}
                                </tbody>
                            </table>
                        </div>

                        <div id="cards-view" style="display: none; grid-template-columns: repeat(auto-fill, minmax(300px, 1fr)); gap: 16px;">
                            ${allFields.map(field => `
                                <div class="sf-field-card">
                                    ${field.isCustomField
                                        ? `<div style="font-size: 12px; color: var(--sf-accent); margin-bottom: 4px;" data-win-res="{textContent: 'sforce.customField'}">Custom</div>`
                                        : ``
                                    }
                                    <div style="font-weight: 600; margin-bottom: 4px; color: var(--sf-text);">${this._escapeHtml(field.label || field.name)}</div>
                                    ${field.label && field.label !== field.name
                                        ? `<div style="font-size: 11px; margin-bottom: 8px; color: var(--sf-text-2);">${this._escapeHtml(field.name)}</div>`
                                        : `<div style="margin-bottom: 8px;"></div>`
                                    }
                                    <div style="font-size: 14px; margin-bottom: 8px; color: var(--sf-text);">
                                        ${isTestMode
                                            ? `<input type="text"
                                                class="test-field-input sf-input"
                                                data-field-name="${this._escapeHtml(field.name)}"
                                                data-event-id="${this._escapeHtml(eventId || '')}"
                                                value="${this._escapeHtml(field.value || '')}"
                                                placeholder="Enter test value..."
                                            />`
                                            : (field.value ? this._escapeHtml(field.value) : '<span style="font-style: italic; color: var(--sf-text-muted);" data-win-res="{textContent: \'sforce.noValue\'}">No value</span>')
                                        }
                                    </div>
                                    <span class="sf-pill sf-pill--success sf-pill--xs" data-win-res="{textContent: 'sforce.statusActive'}">
                                        Active
                                    </span>
                                </div>
                            `).join('')}
                        </div>
                    </div>

                    <!-- Attachments Section -->
                    ${(() => {
                        const attachmentIdList = leadData.AttachmentIdList;
                        if (!attachmentIdList) return '';
                        const ids = attachmentIdList.split(',').filter(id => id.trim() !== '');
                        if (ids.length === 0) return '';
                        const rows = ids.map((id, index) => `
                            <div class="sf-attach-row">
                                <span style="font-size:20px; color:var(--sf-text-2);">
                                    <i class="fa-solid fa-paperclip" aria-hidden="true"></i>
                                </span>
                                <div style="flex:1; min-width:0;">
                                    <div style="font-weight:500; font-size:13px; color:var(--sf-text);">Attachment ${index + 1}</div>
                                    <div style="font-size:11px; font-family:monospace; color:var(--sf-text-2); overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${this._escapeHtml(id.trim())}</div>
                                </div>
                                <button class="sf-view-attachment-btn sf-btn sf-btn--primary sf-btn--sm" data-attachment-id="${this._escapeHtml(id.trim())}">
                                    <i class="fa-solid fa-eye" aria-hidden="true"></i> Preview
                                </button>
                            </div>
                        `).join('');
                        return `
                            <div class="sf-export-card" style="padding:20px 24px; margin-top:20px;">
                                <div style="display:flex; align-items:center; gap:10px; margin-bottom:14px;">
                                    <i class="fa-solid fa-paperclip" style="color:var(--sf-accent); font-size:16px;" aria-hidden="true"></i>
                                    <h2 style="font-size:16px; font-weight:700; margin:0; color:var(--sf-text);">Attachments (${ids.length})</h2>
                                </div>
                                <div style="display:flex; flex-direction:column; gap:8px;">${rows}</div>
                            </div>
                        `;
                    })()}

                    <div style="margin-top: 20px; display: flex; flex-wrap: wrap; gap: 12px; justify-content: flex-end;">
                        <button id="cancel" class="cancelExportBtn sf-btn sf-btn--secondary" data-win-res="{textContent: 'sforce.btnCancel'}">
                            Cancel
                        </button>
                    </div>

                    <div id="exportStatusMessage" style="margin-top: 16px; padding: 12px; border-radius: 8px; display: none;"></div>
                </div>
            `;
        }

        static _attachCrmExportListeners(rootElement, leadData, allFields, options = {}) {
            const isTestMode = options.isTestMode || false;
            const eventId = options.eventId || null;

            // Update the #export-status-banner after a single transfer
            const updateStatusBanner = (status, message) => {
                const banner = rootElement.querySelector('#export-status-banner');
                if (!banner) return;
                const s = status.toLowerCase();
                const state = s === 'success' ? 'success' : s === 'duplicate' ? 'warning' : 'error';
                const icon = s === 'success' ? 'fa-circle-check' : s === 'duplicate' ? 'fa-triangle-exclamation' : 'fa-circle-xmark';
                banner.style.cssText = '';
                banner.className = `sf-export-banner sf-export-banner--${state}`;
                banner.innerHTML = `
                    <i class="fa-solid ${icon} sf-export-banner__icon" aria-hidden="true"></i>
                    <div>
                        <div class="sf-export-banner__title">${status}</div>
                        <div class="sf-export-banner__meta">${message}</div>
                    </div>`;
            };

            const transferBtns = rootElement.querySelectorAll('.transferToSalesforceBtn');
            const cancelBtn = rootElement.querySelector('.cancelExportBtn');
            const statusMessage = rootElement.querySelector('#exportStatusMessage');

            if (isTestMode && eventId) {
                const testInputs = rootElement.querySelectorAll('.test-field-input');
                testInputs.forEach(input => {
                    let saveTimeout = null;
                    input.addEventListener('input', (e) => {
                        const fieldName = e.target.dataset.fieldName;
                        const value = e.target.value;

                        if (leadData._fakeData) {
                            leadData._fakeData[fieldName] = value;
                        }

                        const fieldObj = allFields.find(f => f.name === fieldName);
                        if (fieldObj) {
                            fieldObj.value = value;
                            fieldObj.transferValue = value;
                        }

                        if (saveTimeout) clearTimeout(saveTimeout);
                        saveTimeout = setTimeout(() => {
                            this._saveTestFieldValue(eventId, fieldName, value);
                        }, 300);
                    });

                    input.addEventListener('change', (e) => {
                        const fieldName = e.target.dataset.fieldName;
                        const value = e.target.value;

                        const allInputsForField = rootElement.querySelectorAll(`.test-field-input[data-field-name="${fieldName}"]`);
                        allInputsForField.forEach(inp => {
                            if (inp !== e.target) {
                                inp.value = value;
                            }
                        });
                    });
                });
            }

            const listBtn = rootElement.querySelector('#view-list-btn');
            const cardsBtn = rootElement.querySelector('#view-cards-btn');
            const listView = rootElement.querySelector('#list-view');
            const cardsView = rootElement.querySelector('#cards-view');

            if (listBtn && cardsBtn && listView && cardsView) {
                const setView = (mode) => {
                    const isList = mode === 'list';
                    listView.style.display = isList ? 'block' : 'none';
                    cardsView.style.display = isList ? 'none' : 'grid';
                    listBtn.classList.toggle('is-active', isList);
                    listBtn.setAttribute('aria-pressed', String(isList));
                    cardsBtn.classList.toggle('is-active', !isList);
                    cardsBtn.setAttribute('aria-pressed', String(!isList));
                };
                listBtn.addEventListener('click', () => setView('list'));
                cardsBtn.addEventListener('click', () => setView('cards'));
            }

            rootElement.querySelectorAll('.sf-view-attachment-btn').forEach(btn => {
                btn.addEventListener('click', async () => {
                    const attachmentId = btn.dataset.attachmentId;
                    await this._showAttachmentModal(attachmentId);
                });
            });

            const connectBtn = rootElement.querySelector('#sf-connect-btn');
            const disconnectBtn = rootElement.querySelector('#disconnect-sf-btn');

            if (connectBtn) {
                connectBtn.addEventListener('click', () => {
                    this._handleSalesforceConnect(rootElement);
                });
            }

            if (disconnectBtn) {
                disconnectBtn.addEventListener('click', () => {
                    this._handleSalesforceDisconnect(rootElement);
                });
            }

            if (connectBtn) {
                this._checkInitialConnectionStatus(rootElement);
            }

            transferBtns.forEach(btn => {
                btn.addEventListener('click', async (event) => {
                    const clickedBtn = event.currentTarget;

                    const connectBtn = rootElement.querySelector('#sf-connect-btn');
                    if (connectBtn && connectBtn.style.display !== 'none') {
                        this._showToast('Please connect to Salesforce first', 'error');
                        return;
                    }

                    transferBtns.forEach(b => b.disabled = true);
                    const originalText = clickedBtn.innerHTML;
                    clickedBtn.innerHTML = `<span style="display: inline-block; width: 14px; height: 14px; border: 2px solid white; border-top-color: transparent; border-radius: 50%; animation: sf-spin 0.6s linear infinite; margin-right: 8px;"></span>${_t('sforce.transferring', 'Transferring...')}`;
                    clickedBtn.style.opacity = '0.8';

                    try {
                        const instance = this._getInstance();
                        if (!instance) {
                            throw new Error('SalesforceLeadLib instance not found');
                        }

                        const transferData = SalesforceLeadLib.buildLeadDataFromItem(leadData, instance.fieldMappingService);
                        const externalIdField = SalesforceLeadLib.detectExternalIdField(instance.fieldMappingService);

                        if (!transferData || Object.keys(transferData).length === 0) {
                            throw new Error('No active fields with values to transfer');
                        }

                        const backendUrl = instance.config.backendUrl;
                        const orgId = localStorage.getItem('orgId') || 'default';

                        // Fetch attachments from OData before transfer
                        const attachments = await SalesforceLeadLib.fetchAttachmentsForBatch(leadData.AttachmentIdList);

                        const payload = {
                            leadData: transferData,
                            attachments,
                            leadId: leadData.KontaktViewId || leadData.ContactId || null,
                            ...(externalIdField && { externalIdField }),
                            ...(instance.fieldMappingService?.duplicateMode && { duplicateMode: instance.fieldMappingService.duplicateMode })
                        };

                        const doFetch = async () => {
                            const token = localStorage.getItem('sf_session_token') || '';
                            return fetch(`${backendUrl}/api/salesforce/leads`, {
                                method: 'POST',
                                credentials: 'include',
                                headers: {
                                    'Content-Type': 'application/json',
                                    'X-Org-Id': orgId,
                                    ...(token && { 'X-Session-Token': token })
                                },
                                body: JSON.stringify(payload)
                            });
                        };

                        const transferStartTime = Date.now();
                        let response = await doFetch();

                        // Auto-reconnect if backend session expired
                        if (response.status === 401) {
                            const reactivated = await instance._reactivateSession();
                            if (reactivated) {
                                response = await doFetch();
                            } else {
                                return {
                                    success: false,
                                    status: 'failed',
                                    message: 'Salesforce session expired. Please reconnect to Salesforce and try again.',
                                    salesforceId: null,
                                    sessionExpired: true
                                };
                            }
                        }

                        let responseData = {};
                        const contentType = response.headers.get('content-type');

                        if (contentType && contentType.includes('application/json')) {
                            try {
                                responseData = await response.json();
                            } catch (parseError) {
                                console.error('Failed to parse JSON response:', parseError);
                                responseData = { message: 'Invalid response from server' };
                            }
                        } else {
                            const textResponse = await response.text();
                            console.error('Non-JSON response:', textResponse);
                            responseData = { message: textResponse || 'Invalid response format from server' };
                        }

                        if (!response.ok) {
                            console.error('Transfer failed:', {
                                status: response.status,
                                statusText: response.statusText,
                                data: responseData
                            });

                            // Handle 400 errors (validation errors, missing fields, etc.)
                            if (response.status === 400) {
                                let errorTitle = 'Validation Error';
                                if (responseData.error === 'MISSING_CUSTOM_FIELDS' || responseData.error === 'MISSING_FIELDS') {
                                    errorTitle = 'Missing Fields in Salesforce';
                                }

                                let errorMessage = responseData.message || 'A validation error occurred.';

                                if (responseData.data) {
                                    if (responseData.data.errors && Array.isArray(responseData.data.errors)) {
                                        const errorsList = responseData.data.errors.join('\n• ');
                                        errorMessage = `${responseData.data.message || responseData.message || 'Validation failed'}\n\n• ${errorsList}`;
                                    } else if (responseData.data.message) {
                                        errorMessage = responseData.data.message;
                                    }
                                }

                                if (responseData.errors && Array.isArray(responseData.errors)) {
                                    const errorsList = responseData.errors.join('\n• ');
                                    errorMessage = `${responseData.message || 'Validation failed'}\n\n• ${errorsList}`;
                                }

                                showErrorModal(errorTitle, errorMessage);

                                transferBtns.forEach(b => b.disabled = false);
                                clickedBtn.innerHTML = originalText;
                                clickedBtn.style.opacity = '1';
                                return;
                            }

                            // Handle 500 errors
                            if (response.status === 500) {
                                let errorDetails = responseData.message || responseData.error || 'Internal server error';

                                if (responseData.data) {
                                    if (responseData.data.errors && Array.isArray(responseData.data.errors)) {
                                        errorDetails = responseData.data.errors.join('\n• ');
                                    } else if (responseData.data.message) {
                                        errorDetails = responseData.data.message;
                                    }
                                }

                                showErrorModal(
                                    'Server Error',
                                    errorDetails
                                );

                                transferBtns.forEach(b => b.disabled = false);
                                clickedBtn.innerHTML = originalText;
                                clickedBtn.style.opacity = '1';
                                return;
                            }

                            // Handle 409 Conflict errors
                            if (response.status === 409) {
                                let errorMessage = responseData.message || 'Duplicate lead found';

                                if (responseData.data && responseData.data.existingLead) {
                                    const existing = responseData.data.existingLead;
                                    errorMessage = `${responseData.data.message || responseData.message || 'Duplicate lead found'}\n\n`;
                                    errorMessage += `Existing Lead in Salesforce:\n`;
                                    if (existing.name) errorMessage += `• Name: ${existing.name}\n`;
                                    if (existing.company) errorMessage += `• Company: ${existing.company}\n`;
                                    if (existing.email) errorMessage += `• Email: ${existing.email}\n`;
                                    if (existing.salesforceId) errorMessage += `• Salesforce ID: ${existing.salesforceId}`;
                                }

                                showErrorModal(_t('sforce.duplicateLeadTitle', 'Duplicate Lead'), errorMessage);
                                updateStatusBanner('Duplicate', responseData.message || 'Duplicate lead found');

                                SalesforceLeadLib.callSetLeadExportStatus(
                                    leadData.Id || leadData.KontaktViewId,
                                    'Duplicate',
                                    responseData.message || 'Duplicate lead found',
                                    Date.now() - transferStartTime
                                );

                                transferBtns.forEach(b => b.disabled = false);
                                clickedBtn.innerHTML = originalText;
                                clickedBtn.style.opacity = '1';
                                return;
                            }

                            throw new Error(responseData.message || responseData.data?.message || `Transfer failed with status ${response.status}`);
                        }

                        transferBtns.forEach(b => {
                            b.innerHTML = `<i class="fa-solid fa-check" aria-hidden="true"></i> ${_t('sforce.transferred', 'Transferred')}`;
                            b.style.background = '#059669';
                            b.style.opacity = '1';
                        });

                        const salesforceId = responseData.salesforceId || responseData.id || 'Unknown';
                        const isUpdate = responseData.isUpdate || false;
                        const backendMessage = responseData.message || (isUpdate ? 'Lead successfully updated in Salesforce' : 'Lead successfully created in Salesforce');
                        const contactId = leadData.KontaktViewId || leadData.ContactId || leadData.KontaktVIEWID;
                        if (contactId) {
                            this._saveExportStatus(contactId, salesforceId);
                        }

                        const contactGuid = leadData.Id || leadData.KontaktViewId;
                        SalesforceLeadLib.callSetLeadExportStatus(
                            contactGuid,
                            'Success',
                            backendMessage,
                            Date.now() - transferStartTime
                        );

                        updateStatusBanner('Success', `${backendMessage} • SF ID: ${salesforceId}`);
                        showSuccessModal(
                            isUpdate ? 'Lead Updated Successfully!' : 'Lead Created Successfully!',
                            `${backendMessage}\n\nSalesforce ID: ${salesforceId}`
                        );

                    } catch (error) {
                        console.error('Transfer error:', error);

                        SalesforceLeadLib.callSetLeadExportStatus(
                            leadData.Id || leadData.KontaktViewId,
                            'Failed',
                            error.message || 'Transfer failed',
                            typeof transferStartTime !== 'undefined' ? Date.now() - transferStartTime : 0
                        );

                        transferBtns.forEach(b => b.disabled = false);
                        clickedBtn.innerHTML = originalText;
                        clickedBtn.style.opacity = '1';

                        updateStatusBanner('Failed', error.message || 'Transfer failed');
                        showErrorModal('Transfer Error', error.message || 'An unexpected error occurred during transfer.');
                    }
                });
            });

            if (cancelBtn) {
                cancelBtn.addEventListener('click', () => {
                    if (WinJS && WinJS.Navigation && WinJS.Navigation.canGoBack === true) {
                        WinJS.Navigation.back(1).done();
                    }
                });
            }
        }

        static async _showAttachmentModal(attachmentId) {
            const dialog = document.createElement('dialog');
            dialog.className = 'sf-lib-dialog';
            dialog.style.cssText = `
                border: none;
                border-radius: 12px;
                padding: 0;
                width: 900px;
                max-width: 95vw;
                max-height: 90vh;
                box-shadow: 0 20px 40px rgba(0,0,0,0.5);
                background: var(--Window, white);
                color: var(--WindowText, #374151);
                display: flex;
                flex-direction: column;
                overflow: hidden;
            `;

            dialog.innerHTML = `
                <div style="display:flex; align-items:center; justify-content:space-between; padding:16px 20px; background:var(--sf-accent); color:white; flex-shrink:0;">
                    <div style="display:flex; align-items:center; gap:10px;">
                        <i class="fa-solid fa-paperclip"></i>
                        <span id="sf-attachment-modal-title" style="font-weight:700; font-size:15px;">${_t('sforce.loading', 'Loading...')}</span>
                    </div>
                    <div style="display:flex; align-items:center; gap:8px;">
                        <button id="sf-attachment-download-btn" style="display:none; padding:6px 14px; background:rgba(255,255,255,0.2); border:1px solid rgba(255,255,255,0.4); border-radius:6px; color:white; font-size:12px; font-weight:600; cursor:pointer;">
                            <i class="fa-solid fa-download" style="margin-right:4px;"></i>${_t('sforce.btnDownload', 'Download')}
                        </button>
                        <button id="sf-attachment-close-btn" aria-label="${_t('crmExport.btnClose', 'Close')}" style="background:none; border:none; color:white; font-size:18px; cursor:pointer; line-height:1; padding:4px 8px;"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button>
                    </div>
                </div>
                <div id="sf-attachment-modal-body" style="flex:1; overflow:auto; padding:20px; display:flex; align-items:center; justify-content:center; min-height:300px;">
                    <div style="color:var(--ColorLabel, #6b7280); font-size:14px; text-align:center;">
                        <span class="sf-spinner" style="margin:0 auto 12px;display:block;"></span>
                        ${_t('sforce.loading', 'Loading...')}
                    </div>
                </div>
            `;

            if (document.body.classList.contains('cnv-ui-dark')) {
                dialog.classList.add('cnv-ui-dark');
            }

            document.body.appendChild(dialog);
            dialog.showModal();

            const modalTitle = dialog.querySelector('#sf-attachment-modal-title');
            const modalBody = dialog.querySelector('#sf-attachment-modal-body');
            const downloadBtn = dialog.querySelector('#sf-attachment-download-btn');
            const closeBtn = dialog.querySelector('#sf-attachment-close-btn');

            const closeDialog = () => {
                dialog.close();
                if (dialog.parentNode) dialog.parentNode.removeChild(dialog);
            };

            closeBtn.addEventListener('click', closeDialog);
            dialog.addEventListener('click', (e) => { if (e.target === dialog) closeDialog(); });

            try {
                const endpoint = `LS_AttachmentById?Id=%27${encodeURIComponent(attachmentId)}%27&$format=json`;
                const data = await this._callPortalODataAPI(endpoint);

                let attachment = null;
                if (data?.d?.results?.length > 0) attachment = data.d.results[0];
                else if (data?.d) attachment = data.d;

                if (!attachment?.Body) {
                    modalBody.innerHTML = `<div style="color:var(--ColorLabel, #6b7280); text-align:center; padding:40px;">${_t('sforce.noAttachmentContent', 'No content available for this attachment.')}</div>`;
                    return;
                }

                const fileName = attachment.Name || 'attachment';
                const fileType = attachment.ContentType || 'application/octet-stream';
                const extension = fileName.split('.').pop().toLowerCase();
                modalTitle.textContent = fileName;

                // Process body
                let body = attachment.Body.replace(/\s+/g, '');
                let finalType = fileType;
                const isSVG = extension === 'svg' || fileType === 'image/svg+xml';

                if (isSVG) {
                    finalType = 'image/svg+xml';
                } else if (!finalType) {
                    const mime = { pdf:'application/pdf', jpg:'image/jpeg', jpeg:'image/jpeg', png:'image/png', gif:'image/gif', txt:'text/plain' };
                    finalType = mime[extension] || 'application/octet-stream';
                }

                const dataUrl = `data:${finalType};base64,${body}`;

                // Set up download button
                downloadBtn.style.display = 'inline-block';
                downloadBtn.onclick = () => {
                    const a = document.createElement('a');
                    a.href = dataUrl; a.download = fileName;
                    document.body.appendChild(a); a.click(); document.body.removeChild(a);
                };

                // Render preview
                if (isSVG) {
                    try {
                        const svgStr = atob(body);
                        modalBody.innerHTML = `<div style="width:100%; text-align:center;background:#fff;border-radius:8px;padding:12px;box-sizing:border-box;">${svgStr}</div>`;
                        const svgEl = modalBody.querySelector('svg');
                        if (svgEl) { svgEl.style.maxWidth = '100%'; svgEl.style.maxHeight = '70vh'; }
                        else modalBody.innerHTML = `<object data="${dataUrl}" type="image/svg+xml" style="width:100%;height:60vh;">${_t('sforce.svgNotSupported', 'SVG not supported')}</object>`;
                    } catch {
                        modalBody.innerHTML = `<object data="${dataUrl}" type="image/svg+xml" style="width:100%;height:60vh;">${_t('sforce.svgNotSupported', 'SVG not supported')}</object>`;
                    }
                } else if (finalType.startsWith('image/')) {
                    modalBody.innerHTML = `<img src="${dataUrl}" alt="${this._escapeHtml(fileName)}" style="max-width:100%; max-height:70vh; object-fit:contain;">`;
                } else if (finalType === 'application/pdf') {
                    modalBody.innerHTML = `<iframe src="${dataUrl}#view=Fit" style="width:100%; height:70vh; border:none;"><p>${_t('sforce.pdfNotSupported', 'PDF not supported.')} <a href="${dataUrl}" download="${this._escapeHtml(fileName)}">${_t('sforce.btnDownload', 'Download')}</a></p></iframe>`;
                } else if (finalType.startsWith('audio/')) {
                    modalBody.innerHTML = `<audio controls style="width:100%;"><source src="${dataUrl}" type="${finalType}">${_t('sforce.audioNotSupported', 'Your browser does not support audio.')}</audio>`;
                } else if (finalType.startsWith('video/')) {
                    modalBody.innerHTML = `<video controls style="max-width:100%; max-height:70vh;"><source src="${dataUrl}" type="${finalType}">${_t('sforce.videoNotSupported', 'Your browser does not support video.')}</video>`;
                } else {
                    modalBody.innerHTML = `<div style="text-align:center; padding:40px; color:#6b7280;"><i class="fa-solid fa-file" style="font-size:48px; margin-bottom:16px; display:block;"></i><div style="font-size:14px; margin-bottom:8px;">${this._escapeHtml(fileName)}</div><div style="font-size:12px;">${_t('sforce.previewNotAvailable', 'Preview not available for this file type')} (${this._escapeHtml(finalType)})</div><div style="margin-top:8px; font-size:12px;">${_t('sforce.useDownloadButton', 'Use the Download button to open the file.')}</div></div>`;
                }

            } catch (error) {
                modalBody.innerHTML = `<div style="color:#ef4444; text-align:center; padding:40px;">${_t('sforce.errorLoading', 'Error loading:')} ${this._escapeHtml(error.message)}</div>`;
            }
        }

        static async _checkInitialConnectionStatus(rootElement) {
            const statusCard = rootElement.querySelector('#api-status-user-card');
            const indicator = rootElement.querySelector('#api-status-indicator');
            const statusText = rootElement.querySelector('#api-status-text');
            const userSection = rootElement.querySelector('#user-profile-section');
            const userAvatar = rootElement.querySelector('#user-avatar-header');
            const userName = rootElement.querySelector('#user-name-header');
            const connectBtn = rootElement.querySelector('#sf-connect-btn');
            const disconnectBtn = rootElement.querySelector('#disconnect-sf-btn');

            if (!statusCard || !connectBtn) {
                return;
            }

            try {
                if (indicator) indicator.className = 'sf-dot sf-dot--warning';
                if (statusText) statusText.textContent = _t('sforce.statusChecking', 'Checking...');

                const instance = this._getInstance();
                if (!instance) {
                    throw new Error('Failed to get SalesforceLeadLib instance');
                }

                const authStatus = await instance._checkAuthenticationStatus();

                if (authStatus && authStatus.success) {
                    const userInfo = authStatus.userInfo || {};
                    const displayName = userInfo.display_name || userInfo.username || 'Unknown user';

                    if (statusCard) { statusCard.classList.add('is-connected'); statusCard.classList.remove('is-failed'); }
                    if (indicator) indicator.className = 'sf-dot sf-dot--success';
                    if (statusText) statusText.textContent = _t('sforce.statusConnected', 'Connected');

                    if (userSection) userSection.style.display = 'flex';
                    if (userName) userName.textContent = displayName;

                    const initials = displayName.split(' ').map(n => n[0]).join('').substring(0, 2).toUpperCase();
                    if (userAvatar) userAvatar.textContent = initials;

                    if (connectBtn) connectBtn.style.display = 'none';
                    if (disconnectBtn) disconnectBtn.style.display = 'flex';

                    const transferBtnHeader = rootElement.querySelector('#transferToSalesforceBtnHeader');
                    if (transferBtnHeader) transferBtnHeader.style.display = 'flex';
                } else {
                    if (statusCard) statusCard.classList.remove('is-connected', 'is-failed');
                    if (indicator) indicator.className = 'sf-dot sf-dot--warning';
                    if (statusText) statusText.textContent = _t('sforce.statusDisconnected', 'Disconnected');
                    if (userSection) userSection.style.display = 'none';
                    if (connectBtn) connectBtn.style.display = 'flex';
                    if (disconnectBtn) disconnectBtn.style.display = 'none';

                    const transferBtnHeader = rootElement.querySelector('#transferToSalesforceBtnHeader');
                    if (transferBtnHeader) transferBtnHeader.style.display = 'none';
                }

            } catch (error) {
                console.error('Failed to check connection status:', error);

                if (statusCard) statusCard.classList.remove('is-connected', 'is-failed');
                if (indicator) indicator.className = 'sf-dot sf-dot--warning';
                if (statusText) statusText.textContent = _t('sforce.statusDisconnected', 'Disconnected');
                if (userSection) userSection.style.display = 'none';
                if (connectBtn) connectBtn.style.display = 'flex';
                if (disconnectBtn) disconnectBtn.style.display = 'none';

                const transferBtnHeader = rootElement.querySelector('#transferToSalesforceBtnHeader');
                if (transferBtnHeader) transferBtnHeader.style.display = 'none';
            }
        }

        static async _handleSalesforceDisconnect(rootElement) {
            const statusCard = rootElement.querySelector('#api-status-user-card');
            const indicator = rootElement.querySelector('#api-status-indicator');
            const statusText = rootElement.querySelector('#api-status-text');
            const userSection = rootElement.querySelector('#user-profile-section');
            const connectBtn = rootElement.querySelector('#sf-connect-btn');
            const disconnectBtn = rootElement.querySelector('#disconnect-sf-btn');

            try {
                if (indicator) indicator.className = 'sf-dot sf-dot--warning';
                if (statusText) statusText.textContent = _t('sforce.statusDisconnecting', 'Disconnecting...');
                if (disconnectBtn) disconnectBtn.disabled = true;

                const instance = this._getInstance();
                if (!instance) {
                    throw new Error('Failed to get SalesforceLeadLib instance');
                }

                await instance.disconnect();

                if (statusCard) statusCard.classList.remove('is-connected', 'is-failed');
                if (indicator) indicator.className = 'sf-dot sf-dot--warning';
                if (statusText) statusText.textContent = _t('sforce.statusDisconnected', 'Disconnected');
                if (userSection) userSection.style.display = 'none';
                if (connectBtn) connectBtn.style.display = 'flex';
                if (disconnectBtn) {
                    disconnectBtn.style.display = 'none';
                    disconnectBtn.disabled = false;
                }

                const transferBtnHeader = rootElement.querySelector('#transferToSalesforceBtnHeader');
                if (transferBtnHeader) transferBtnHeader.style.display = 'none';

                this._showToast('Disconnected from Salesforce successfully', 'success');

            } catch (error) {
                console.error('Disconnect error:', error);

                if (statusCard) statusCard.classList.remove('is-connected', 'is-failed');
                if (indicator) indicator.className = 'sf-dot sf-dot--warning';
                if (statusText) statusText.textContent = _t('sforce.statusDisconnected', 'Disconnected');
                if (userSection) userSection.style.display = 'none';
                if (connectBtn) connectBtn.style.display = 'flex';
                if (disconnectBtn) {
                    disconnectBtn.style.display = 'none';
                    disconnectBtn.disabled = false;
                }

                const transferBtnHeaderErr = rootElement.querySelector('#transferToSalesforceBtnHeader');
                if (transferBtnHeaderErr) transferBtnHeaderErr.style.display = 'none';

                this._showToast('Disconnection failed: ' + (error.message || 'Unknown error'), 'error');
            }
        }

        static async _handleSalesforceConnect(rootElement) {
            const statusCard = rootElement.querySelector('#api-status-user-card');
            const indicator = rootElement.querySelector('#api-status-indicator');
            const statusText = rootElement.querySelector('#api-status-text');
            const userSection = rootElement.querySelector('#user-profile-section');
            const userAvatar = rootElement.querySelector('#user-avatar-header');
            const userName = rootElement.querySelector('#user-name-header');
            const connectBtn = rootElement.querySelector('#sf-connect-btn');
            const disconnectBtn = rootElement.querySelector('#disconnect-sf-btn');

            try {
                if (indicator) indicator.className = 'sf-dot sf-dot--warning';
                if (statusText) statusText.textContent = _t('sforce.statusConnecting', 'Connecting...');
                if (connectBtn) connectBtn.disabled = true;

                const instance = this._getInstance();
                if (!instance) {
                    throw new Error('Failed to get SalesforceLeadLib instance');
                }

                const authStatus = await instance.connect();

                if (authStatus && authStatus.success) {
                    const userInfo = authStatus.userInfo || {};
                    const orgName = userInfo.organization_name || userInfo.orgName || 'Salesforce';
                    const displayName = userInfo.display_name || userInfo.username || 'Unknown user';

                    localStorage.setItem('sf_user_info', JSON.stringify(userInfo));
                    localStorage.setItem('sf_connected', 'true');
                    localStorage.setItem('sf_connected_at', new Date().toISOString());

                    if (statusCard) { statusCard.classList.add('is-connected'); statusCard.classList.remove('is-failed'); }
                    if (indicator) indicator.className = 'sf-dot sf-dot--success';
                    if (statusText) statusText.textContent = _t('sforce.statusConnected', 'Connected');

                    if (userSection) userSection.style.display = 'flex';
                    if (userName) userName.textContent = displayName;

                    const initials = displayName.split(' ').map(n => n[0]).join('').substring(0, 2).toUpperCase();
                    if (userAvatar) userAvatar.textContent = initials;

                    if (connectBtn) connectBtn.style.display = 'none';
                    if (disconnectBtn) {
                        disconnectBtn.style.display = 'flex';
                        disconnectBtn.disabled = false;
                    }

                    const transferBtnHeader = rootElement.querySelector('#transferToSalesforceBtnHeader');
                    if (transferBtnHeader) transferBtnHeader.style.display = 'flex';

                    this._showToast(`Connected to ${orgName} as ${displayName}`, 'success');

                } else {
                    throw new Error('Authentication failed');
                }

            } catch (error) {
                console.error('Connection error:', error);

                if (statusCard) statusCard.classList.remove('is-connected', 'is-failed');
                if (indicator) indicator.className = 'sf-dot sf-dot--warning';
                if (statusText) statusText.textContent = _t('sforce.connectionFailed', 'Connection Failed');
                if (userSection) userSection.style.display = 'none';
                if (connectBtn) {
                    connectBtn.style.display = 'flex';
                    connectBtn.disabled = false;
                }
                if (disconnectBtn) disconnectBtn.style.display = 'none';

                const transferBtnHeaderErr = rootElement.querySelector('#transferToSalesforceBtnHeader');
                if (transferBtnHeaderErr) transferBtnHeaderErr.style.display = 'none';

                let errorMessage = 'Connection failed';
                if (error.message) {
                    if (error.message.includes('Popup was blocked')) {
                        errorMessage = 'Popup blocked. Please allow popups for this site.';
                    } else {
                        errorMessage = error.message;
                    }
                }

                this._showToast(errorMessage, 'error');

                setTimeout(() => {
                    if (indicator) indicator.className = 'sf-dot sf-dot--warning';
                    if (statusText) statusText.textContent = _t('sforce.statusDisconnected', 'Disconnected');
                }, 3000);
            }
        }

        static async _checkSalesforceConnectionInSettings(rootElement) {
            const statusCard = rootElement.querySelector('#sf-status-card');
            const indicator = rootElement.querySelector('#sf-status-indicator');
            const statusText = rootElement.querySelector('#sf-status-text');
            const userSection = rootElement.querySelector('#sf-user-section');
            const userAvatar = rootElement.querySelector('#sf-user-avatar');
            const userName = rootElement.querySelector('#sf-user-name');
            const connectBtn = rootElement.querySelector('#sf-connect-btn');
            const disconnectBtn = rootElement.querySelector('#sf-disconnect-btn');

            if (!statusCard || !connectBtn) return;

            try {
                // Fast path: cached flag from a previous connect on this device.
                // Fallback: ask the backend — the OAuth session survives page
                // reloads (it lives server-side), but localStorage 'sf_connected'
                // is only written by the connect buttons, so after a WinJS
                // page reload the settings header wrongly showed Disconnected.
                let connected = false;
                let displayName = 'Salesforce User';

                const sfConnected = localStorage.getItem('sf_connected');
                const savedUserInfo = localStorage.getItem('sf_user_info');
                if (sfConnected === 'true' && savedUserInfo) {
                    const userInfo = JSON.parse(savedUserInfo);
                    connected = true;
                    displayName = userInfo.display_name || userInfo.username || 'Salesforce User';
                } else {
                    const silent = await this._checkSfConnectionSilent();
                    if (silent.connected) {
                        connected = true;
                        displayName = silent.userInfo || 'Salesforce User';
                        // Re-seed the cache so the other views agree without
                        // their own backend round-trip.
                        localStorage.setItem('sf_connected', 'true');
                        localStorage.setItem('sf_user_info', JSON.stringify({ display_name: displayName }));
                    }
                }

                if (connected) {
                    if (statusCard) {
                        statusCard.classList.add('is-connected');
                        statusCard.classList.remove('is-failed');
                    }
                    if (indicator) indicator.className = 'sf-dot sf-dot--success';
                    if (statusText) statusText.textContent = _t('sforce.statusConnected', 'Connected');
                    if (userSection) userSection.style.display = 'flex';
                    if (userName) userName.textContent = displayName;

                    const initials = displayName.split(' ').map(n => n[0]).join('').substring(0, 2).toUpperCase();
                    if (userAvatar) userAvatar.textContent = initials;

                    if (connectBtn) connectBtn.style.display = 'none';
                    if (disconnectBtn) disconnectBtn.style.display = 'flex';

                    const transferBtn = rootElement.querySelector('#transferToSalesforceBtn');
                    if (transferBtn) transferBtn.style.display = 'flex';
                } else {
                    if (statusCard) statusCard.classList.remove('is-connected', 'is-failed');
                    if (indicator) indicator.className = 'sf-dot sf-dot--warning';
                    if (statusText) statusText.textContent = _t('sforce.statusDisconnected', 'Disconnected');
                    if (userSection) userSection.style.display = 'none';
                    if (connectBtn) connectBtn.style.display = 'flex';
                    if (disconnectBtn) disconnectBtn.style.display = 'none';

                    const transferBtn = rootElement.querySelector('#transferToSalesforceBtn');
                    if (transferBtn) transferBtn.style.display = 'none';
                }
            } catch (error) {
                console.error('Error checking SF connection:', error);

                const transferBtn = rootElement.querySelector('#transferToSalesforceBtn');
                if (transferBtn) transferBtn.style.display = 'none';
            }
        }

        static async _handleSalesforceConnectInSettings(rootElement) {
            const statusCard = rootElement.querySelector('#sf-status-card');
            const indicator = rootElement.querySelector('#sf-status-indicator');
            const statusText = rootElement.querySelector('#sf-status-text');
            const userSection = rootElement.querySelector('#sf-user-section');
            const userAvatar = rootElement.querySelector('#sf-user-avatar');
            const userName = rootElement.querySelector('#sf-user-name');
            const connectBtn = rootElement.querySelector('#sf-connect-btn');
            const disconnectBtn = rootElement.querySelector('#sf-disconnect-btn');

            try {
                if (indicator) indicator.className = 'sf-dot sf-dot--warning';
                if (statusText) statusText.textContent = _t('sforce.statusConnecting', 'Connecting...');
                if (connectBtn) connectBtn.disabled = true;

                const instance = this._getInstance();
                if (!instance) {
                    throw new Error('Failed to get SalesforceLeadLib instance');
                }

                const authStatus = await instance.connect();

                if (authStatus && authStatus.success) {
                    const userInfo = authStatus.userInfo || {};
                    const orgName = userInfo.organization_name || userInfo.orgName || 'Salesforce';
                    const displayName = userInfo.display_name || userInfo.username || 'Unknown user';

                    localStorage.setItem('sf_user_info', JSON.stringify(userInfo));
                    localStorage.setItem('sf_connected', 'true');
                    localStorage.setItem('sf_connected_at', new Date().toISOString());

                    if (statusCard) {
                        statusCard.classList.add('is-connected');
                        statusCard.classList.remove('is-failed');
                    }
                    if (indicator) indicator.className = 'sf-dot sf-dot--success';
                    if (statusText) statusText.textContent = _t('sforce.statusConnected', 'Connected');
                    if (userSection) userSection.style.display = 'flex';
                    if (userName) userName.textContent = displayName;

                    const initials = displayName.split(' ').map(n => n[0]).join('').substring(0, 2).toUpperCase();
                    if (userAvatar) userAvatar.textContent = initials;

                    if (connectBtn) connectBtn.style.display = 'none';
                    if (disconnectBtn) {
                        disconnectBtn.style.display = 'flex';
                        disconnectBtn.disabled = false;
                    }

                    const transferBtn = rootElement.querySelector('#transferToSalesforceBtn');
                    if (transferBtn) transferBtn.style.display = 'flex';

                    this._showToast(`Connected to ${orgName} as ${displayName}`, 'success');
                } else {
                    throw new Error('Authentication failed');
                }

            } catch (error) {
                console.error('Connection error:', error);

                if (statusCard) {
                    statusCard.classList.remove('is-connected');
                    statusCard.classList.add('is-failed');
                }
                if (indicator) indicator.className = 'sf-dot sf-dot--warning';
                if (statusText) statusText.textContent = _t('sforce.connectionFailed', 'Connection Failed');
                if (userSection) userSection.style.display = 'none';

                const transferBtnErr = rootElement.querySelector('#transferToSalesforceBtn');
                if (transferBtnErr) transferBtnErr.style.display = 'none';
                if (connectBtn) {
                    connectBtn.style.display = 'flex';
                    connectBtn.disabled = false;
                }
                if (disconnectBtn) disconnectBtn.style.display = 'none';

                let errorMessage = 'Connection failed';
                if (error.message && error.message.includes('Popup was blocked')) {
                    errorMessage = 'Popup blocked. Please allow popups for this site.';
                } else if (error.message) {
                    errorMessage = error.message;
                }

                this._showToast(errorMessage, 'error');

                setTimeout(() => {
                    if (statusText) statusText.textContent = _t('sforce.statusDisconnected', 'Disconnected');
                }, 3000);
            }
        }

        static async _handleSalesforceDisconnectInSettings(rootElement) {

            const statusCard = rootElement.querySelector('#sf-status-card');
            const indicator = rootElement.querySelector('#sf-status-indicator');
            const statusText = rootElement.querySelector('#sf-status-text');
            const userSection = rootElement.querySelector('#sf-user-section');
            const connectBtn = rootElement.querySelector('#sf-connect-btn');
            const disconnectBtn = rootElement.querySelector('#sf-disconnect-btn');

            try {
                if (indicator) indicator.className = 'sf-dot sf-dot--warning';
                if (statusText) statusText.textContent = _t('sforce.statusDisconnecting', 'Disconnecting...');
                if (disconnectBtn) disconnectBtn.disabled = true;

                const instance = this._getInstance();
                if (instance) {
                    await instance.disconnect();
                }

                localStorage.removeItem('sf_connected');
                localStorage.removeItem('sf_connected_at');
                localStorage.removeItem('sf_user_info');
                localStorage.removeItem('sf_access_token');
                localStorage.removeItem('sf_instance_url');
                localStorage.removeItem('sf_refresh_token');

                if (statusCard) statusCard.classList.remove('is-connected', 'is-failed');
                if (indicator) indicator.className = 'sf-dot sf-dot--warning';
                if (statusText) statusText.textContent = _t('sforce.statusDisconnected', 'Disconnected');
                if (userSection) userSection.style.display = 'none';
                if (connectBtn) connectBtn.style.display = 'flex';
                if (disconnectBtn) {
                    disconnectBtn.style.display = 'none';
                    disconnectBtn.disabled = false;
                }

                const transferBtn = rootElement.querySelector('#transferToSalesforceBtn');
                if (transferBtn) transferBtn.style.display = 'none';

                this._showToast('Disconnected from Salesforce', 'success');

            } catch (error) {
                console.error('Disconnect error:', error);

                localStorage.removeItem('sf_connected');
                localStorage.removeItem('sf_connected_at');
                localStorage.removeItem('sf_user_info');

                if (statusCard) statusCard.classList.remove('is-connected', 'is-failed');
                if (indicator) indicator.className = 'sf-dot sf-dot--warning';
                if (statusText) statusText.textContent = _t('sforce.statusDisconnected', 'Disconnected');
                if (userSection) userSection.style.display = 'none';
                if (connectBtn) connectBtn.style.display = 'flex';
                if (disconnectBtn) {
                    disconnectBtn.style.display = 'none';
                    disconnectBtn.disabled = false;
                }

                const transferBtnErr = rootElement.querySelector('#transferToSalesforceBtn');
                if (transferBtnErr) transferBtnErr.style.display = 'none';

                this._showToast('Disconnected from Salesforce', 'success');
            }
        }

        // ============================================
        // Export Status Tracking Methods
        // ============================================

        static _saveExportStatus(contactId, salesforceId) {
            try {
                const exportStatus = {
                    contactId: contactId,
                    salesforceId: salesforceId,
                    exportedAt: new Date().toISOString(),
                    exportedBy: localStorage.getItem('sf_user_info')
                        ? JSON.parse(localStorage.getItem('sf_user_info')).display_name
                        : 'Unknown'
                };

                const existingStatuses = this._getExportStatuses();
                existingStatuses[contactId] = exportStatus;
                localStorage.setItem('sf_export_statuses', JSON.stringify(existingStatuses));
            } catch (error) {
                console.error('Failed to save export status:', error);
            }
        }

        static _getExportStatuses() {
            try {
                const statuses = localStorage.getItem('sf_export_statuses');
                return statuses ? JSON.parse(statuses) : {};
            } catch (error) {
                console.error('Failed to load export statuses:', error);
                return {};
            }
        }

        static getExportStatus(contactId) {
            const statuses = this._getExportStatuses();
            return statuses[contactId] || null;
        }

        static isExported(contactId) {
            return this.getExportStatus(contactId) !== null;
        }

        static getExportedContactIds() {
            const statuses = this._getExportStatuses();
            return Object.keys(statuses);
        }

        static clearExportStatus(contactId) {
            try {
                const statuses = this._getExportStatuses();
                delete statuses[contactId];
                localStorage.setItem('sf_export_statuses', JSON.stringify(statuses));
            } catch (error) {
                console.error('Failed to clear export status:', error);
            }
        }

        static clearAllExportStatuses() {
            localStorage.removeItem('sf_export_statuses');
        }

        // ============================================================
        // BATCH TRANSFER SERVICE
        // ============================================================

        /** @private batch cancel flag */
        static _batchCancelled = false;

        /** @private System/metadata fields to exclude from Salesforce transfer */
        // Duplicate handling card for Salesforce (Mantis 8917). Default is
        // option 1, the current behavior (Allied Vision: every scan its own
        // Lead). Options 2/3 merge into an open Lead with the same e-mail.
        // No per-lead note in Salesforce: only the lead's files are attached.
        static DUPLICATE_HANDLING = {
            defaultMode: 'always_new',
            disabled: {},
            recordKey: 'crmSettings.dupRecordLead',
            notesSupported: false,
            protectedFields: false,
            warningKey: 'crmSettings.dupSfBlockRuleWarning',
            warning: 'A Salesforce duplicate rule with the action "Block" can still prevent a lead from being created.'
        };

        // Export message suffix from the backend's per-field changes on a merge
        // into an existing record (Salesforce and Dynamics; HubSpot has its own
        // variant that also reports the note).
        static _describeMergeChanges(changes) {
            if (!changes) return '';
            const parts = [];
            if (changes.filled && changes.filled.length) parts.push(`${_t('crmExport.changesFilled', 'Filled')}: ${changes.filled.join(', ')}`);
            if (changes.overwritten && changes.overwritten.length) parts.push(`${_t('crmExport.changesOverwritten', 'Updated')}: ${changes.overwritten.join(', ')}`);
            if (changes.multiSelectMerged && changes.multiSelectMerged.length) parts.push(`${_t('crmExport.changesMultiMerged', 'Multi-select merged')}: ${changes.multiSelectMerged.join(', ')}`);
            return parts.length ? parts.join(' | ') : _t('crmExport.changesNoneNoNote', 'No field changed');
        }

        static BATCH_EXCLUDED_FIELDS = new Set([
            'Id', 'CreatedDate', 'LastModifiedDate', 'CreatedById', 'LastModifiedById',
            'SystemModstamp', 'IsDeleted', 'MasterRecordId', 'LastActivityDate',
            'LastViewedDate', 'LastReferencedDate', 'Jigsaw', 'JigsawContactId',
            'CleanStatus', 'CompanyDunsNumber', 'DandbCompanyId', 'EmailBouncedReason','EmailBouncedDate', 'IndividualId', 'apiEndpoint', 'credentials', 'serverName', 'apiName', 'AttachmentIdList', 'EventID', '__metadata', 'KontaktViewId', 'LastExportStatus', 'LastExportTimestamp',
            'LastExportMilliseconds', 'LastExportMessage', 'ExportAttempts'
        ]);

        // Parses an OData /Date(ms)/ string into a JS Date, or returns null
        // if the value doesn't match that exact wrapper. Shared by
        // HubSpot/Dynamics buildContactData so a mapped date field doesn't
        // get sent to the CRM as the literal string "/Date(1513811596884)/"
        // - neither CRM's API understands that shape, only their own
        // date/datetime formats (see each provider's own value formatter for
        // the shape it actually sends). Deliberately narrow: only the exact
        // /Date(ms)/ wrapper matches, so a free-text value that happens to
        // start with digits (an order number, a reference code) is never
        // misread as a date.
        static parseODataDateValue(value) {
            if (value == null) return null;
            const s = String(value);
            const m = s.match(/^\/Date\((-?\d+)\)\/$/);
            if (!m) return null;
            const d = new Date(parseInt(m[1], 10));
            return isNaN(d) ? null : d;
        }

        /** @private Standard Salesforce Lead fields (no __c suffix needed) */
        static STANDARD_SF_FIELDS = new Set([
            'ActionCadenceAssigneeId', 'ActionCadenceId', 'ActionCadenceState',
            'ActiveTrackerCount', 'ActivityMetricId', 'ActivityMetricRollupId',
            'Address', 'AnnualRevenue', 'City', 'CleanStatus', 'Company',
            'CompanyDunsNumber', 'ConvertedAccountId', 'ConvertedContactId',
            'ConvertedDate', 'ConvertedOpportunityId', 'ConnectionReceivedId',
            'ConnectionSentId', 'Country', 'CountryCode', 'CurrencyIsoCode',
            'DandbCompanyId', 'Description', 'Division', 'Email',
            'EmailBouncedDate', 'EmailBouncedReason', 'ExportStatus', 'Fax',
            'FirstCallDateTime', 'FirstEmailDateTime', 'FirstName',
            'GeocodeAccuracy', 'GenderIdentity', 'HasOptedOutOfEmail',
            'HasOptedOutOfFax', 'IndividualId', 'Industry', 'IsConverted',
            'IsDeleted', 'IsPriorityRecord', 'IsUnreadByOwner', 'Jigsaw',
            'JigsawContactId', 'LastActivityDate', 'LastName', 'LastReferencedDate',
            'LastViewedDate', 'Latitude', 'LeadSource', 'Longitude',
            'MasterRecordId', 'MiddleName', 'MobilePhone', 'Name',
            'NumberOfEmployees', 'OwnerId', 'PartnerAccountId', 'Phone',
            'PhotoUrl', 'PostalCode', 'Pronouns', 'Rating', 'RecordTypeId',
            'Salutation', 'ScheduledResumeDateTime', 'ScoreIntelligenceId',
            'State', 'StateCode', 'Status', 'Street', 'Suffix', 'Title', 'Website', 'Id', 'CreatedDate', 'LastModifiedDate', 'SystemModstamp'
        ]);

        /** Extract GUID from OData __metadata.uri */
        static extractGuidFromMetadata(data) {
            try {
                const uri = data?.__metadata?.uri;
                if (!uri) return null;
                const match = uri.match(/guid'([0-9a-f-]{36})'/i);
                return match ? match[1] : null;
            } catch {
                return null;
            }
        }

        /** Get a display name for a lead item */
        static getLeadDisplayName(itemData) {
            const parts = [];
            if (itemData.FirstName) parts.push(itemData.FirstName);
            if (itemData.LastName) parts.push(itemData.LastName);
            if (parts.length === 0 && itemData.Company) parts.push(itemData.Company);
            if (parts.length === 0 && itemData.Email) parts.push(itemData.Email);
            return parts.join(' ') || 'Unknown Lead';
        }

        /** Build Salesforce lead data from an OData item using active field config */
        static buildLeadDataFromItem(itemData, fieldMappingService) {
            const salesforceData = {};

            const processedData = fieldMappingService?.applyCustomLabels(itemData) ||
                Object.fromEntries(Object.entries(itemData).map(([key, value]) => [key, {
                    value, label: key, active: true
                }]));


            if (fieldMappingService) {
                const customFields = typeof fieldMappingService.getAllCustomFields === 'function'
                    ? fieldMappingService.getAllCustomFields()
                    : (fieldMappingService.customFields || []);
                if (customFields) {
                    customFields.forEach(field => {
                        if (field.active) {
                            const editedValue = itemData[field.sfFieldName];
                            processedData[field.sfFieldName] = {
                                value: editedValue !== undefined ? editedValue : (field.value || ''),
                                label: field.label || field.sfFieldName,
                                active: true,
                                isCustomField: true
                            };
                        }
                    });
                }
            }

            Object.keys(processedData).forEach(apiFieldName => {
                // A system/LS-internal field is excluded by default — UNLESS the user has
                // explicitly mapped it to a different SF target (e.g. CreatedById ->
                // Campaign_AVT_Contact__c). In that case the mapping is deliberate and must
                // be honored, so we let it through and resolve its custom target below.
                const explicitTarget = fieldMappingService?.customLabels?.[apiFieldName];
                const hasExplicitMapping = explicitTarget && explicitTarget.trim() !== '' && explicitTarget !== apiFieldName;
                if (this.BATCH_EXCLUDED_FIELDS.has(apiFieldName) && !hasExplicitMapping) return;
                if (/\s/.test(apiFieldName)) return;

                const fieldInfo = processedData[apiFieldName];
                const isActive = typeof fieldInfo === 'object' ? (fieldInfo.active !== false) : true;
                if (!isActive) return;

                const value = typeof fieldInfo === 'object' ? fieldInfo.value : fieldInfo;

                if (!value || (typeof value === 'string' && (value.trim() === '' || value === 'N/A'))) return;

                let sfFieldName;
                // An explicit user mapping always wins — even for a "standard" source like
                // Id. The LS "Id" (GUID) must go to its mapped External ID field
                // (e.g. LS_LeadId__c), never to the SF standard "Id" (which SF rejects as
                // "Id field should not be specified in the sobject data").
                if (hasExplicitMapping) {
                    sfFieldName = explicitTarget.trim();
                    if (!this.STANDARD_SF_FIELDS.has(sfFieldName) && !sfFieldName.endsWith('__c')) {
                        sfFieldName = sfFieldName + '__c';
                    }
                } else if (this.STANDARD_SF_FIELDS.has(apiFieldName)) {
                    sfFieldName = apiFieldName;
                } else {
                    sfFieldName = apiFieldName;
                    if (!sfFieldName.endsWith('__c')) {
                        sfFieldName = sfFieldName + '__c';
                    }
                }

                if (sfFieldName === 'AnnualRevenue' || sfFieldName === 'NumberOfEmployees') {
                    const numValue = Number(value);
                    if (!isNaN(numValue)) salesforceData[sfFieldName] = numValue;
                    return;
                }

                if (salesforceData[sfFieldName] === undefined) {
                    salesforceData[sfFieldName] = typeof value === 'string' ? value.trim() : value;
                }
            });

            // Force required SF fields (LastName, Company) - SF rejects leads without these
            const SF_REQUIRED_FIELDS = ['LastName', 'Company'];
            for (const reqField of SF_REQUIRED_FIELDS) {
                if (!salesforceData[reqField]) {
                    const reverseMap = {};
                    if (fieldMappingService?.customLabels) {
                        for (const [odataField, sfField] of Object.entries(fieldMappingService.customLabels)) {
                            if (sfField === reqField) reverseMap[reqField] = odataField;
                        }
                    }
                    const odataFieldName = reverseMap[reqField] || reqField;
                    const val = itemData[odataFieldName] || itemData[reqField];
                    if (val && typeof val === 'string' && val.trim() !== '') {
                        salesforceData[reqField] = val.trim();
                    }
                }
            }

            // Auto-include External ID field if configured (for upsert support)
            const externalIdSfField = fieldMappingService?.customLabels?.['Id'];
            if (externalIdSfField?.trim()?.endsWith('__c') && itemData.Id) {
                salesforceData[externalIdSfField.trim()] = itemData.Id;
            }

            return salesforceData;
        }

        /** Detect the external ID field from customLabels['Id'], returns __c field name or null */
        static detectExternalIdField(fieldMappingService) {
            const customIdLabel = fieldMappingService?.customLabels?.['Id'];
            const result = customIdLabel?.trim()?.endsWith('__c') ? customIdLabel.trim() : null;
            return result;
        }

        // Lead field -> where it lands once split into Account + Contact. Same
        // resolved field names buildLeadDataFromItem already produces (labels,
        // __c suffixing, standard-field detection already applied), so this is
        // a pure re-routing step, not a second mapping engine. Every Lead field
        // not listed here (custom __c fields included) defaults to Contact —
        // matches the mental model "a Lead is basically a Contact that hasn't
        // been split from its Account yet".
        //
        // Note: buildLeadDataFromItem always force-fills the literal 'Company'
        // key for the required-fields check (see its SF_REQUIRED_FIELDS block),
        // even when Company is explicitly custom-mapped to a different SF
        // field. That means a client who remapped Company -> Firmenname__c will
        // see BOTH 'Company' (used here for Account.Name) and 'Firmenname__c'
        // in the split Contact payload — if the latter isn't a real field on
        // Contact, the backend's checkFieldsExistence guard fails the transfer
        // with a clear "field doesn't exist" message rather than silently
        // dropping it. Acceptable for this opt-in mode's first iteration;
        // revisit if a client actually hits it.
        // Address fields need renaming, not just re-routing: Lead has flat
        // Street/City/State/PostalCode/Country, but Account only has the
        // Billing-prefixed compound-address fields (BillingStreet, etc.) —
        // there is no plain Account.Country. Sending the Lead's raw field name
        // 422s with "field doesn't exist" (confirmed against a real org).
        static LEAD_TO_ACCOUNT_FIELDS = new Map([
            ['Website', 'Website'],
            ['Industry', 'Industry'],
            ['AnnualRevenue', 'AnnualRevenue'],
            ['NumberOfEmployees', 'NumberOfEmployees'],
            ['Phone', 'Phone'],
            ['Fax', 'Fax'],
            ['Street', 'BillingStreet'],
            ['City', 'BillingCity'],
            ['State', 'BillingState'],
            ['StateCode', 'BillingStateCode'],
            ['PostalCode', 'BillingPostalCode'],
            ['Country', 'BillingCountry'],
            ['CountryCode', 'BillingCountryCode']
        ]);

        /**
         * Split a Lead-shaped payload (as buildLeadDataFromItem produces) into
         * separate Account/Contact payloads. Company becomes the Account's Name;
         * address/company-level fields go to the Account (renamed to their
         * Account-object equivalent where needed), everything else (name,
         * email, title, custom __c fields, the external ID) to the Contact.
         */
        static splitLeadDataIntoAccountContact(leadData) {
            const accountData = {};
            const contactData = {};

            Object.entries(leadData).forEach(([field, value]) => {
                if (field === 'Company') {
                    accountData.Name = value;
                } else if (this.LEAD_TO_ACCOUNT_FIELDS.has(field)) {
                    accountData[this.LEAD_TO_ACCOUNT_FIELDS.get(field)] = value;
                } else {
                    contactData[field] = value;
                }
            });

            return { accountData, contactData };
        }

        /**
         * Salesforce-only transferAdapter for the "Account + Contact" mode
         * (opt-in per event via the Field Configurator toggle). Leads that share
         * the same Company name (case-insensitive, trimmed) are linked to the
         * same Account instead of each creating their own — resolved once per
         * unique company name per batch via an in-memory cache closed over this
         * adapter instance, so a 50-lead batch from the same exhibitor does one
         * Account lookup/create, not fifty (see /api/salesforce/accounts-contacts,
         * which itself only ever handles one Contact per call).
         */
        static _createAccountContactTransferAdapter() {
            const accountIdByNormalizedName = new Map();

            return {
                buildContactData: (item, fieldMappingService) => {
                    const leadData = SalesforceLeadLib.buildLeadDataFromItem(item, fieldMappingService);
                    return SalesforceLeadLib.splitLeadDataIntoAccountContact(leadData);
                },
                detectUpsertKey: (fieldMappingService) => SalesforceLeadLib.detectExternalIdField(fieldMappingService),
                transferOne: async ({ accountData, contactData }, attachments, externalIdField) => {
                    // Attachments aren't supported in this mode yet (backend
                    // endpoint doesn't accept them) — Account+Contact is a new,
                    // opt-in path and attachment upload on Contact would need its
                    // own design (ContentVersion FirstPublishLocationId on which
                    // record?). Surfacing that as "0 transferred" rather than
                    // silently pretending they went through.
                    const instance = SalesforceLeadLib._getInstance();
                    if (!instance) {
                        return { success: false, status: 'failed', message: 'SalesforceLeadLib not initialized', salesforceId: null };
                    }

                    const normalizedName = (accountData.Name || '').trim().toLowerCase();
                    if (!normalizedName) {
                        return { success: false, status: 'failed', message: 'Missing Company — required to resolve the Account', salesforceId: null };
                    }

                    try {
                        const apiUrl = `${instance.config.backendUrl}/api/salesforce/accounts-contacts`;
                        const orgId = localStorage.getItem('orgId') || 'default';
                        const token = localStorage.getItem('sf_session_token') || '';

                        const doFetch = async () => fetch(apiUrl, {
                            method: 'POST',
                            headers: {
                                'Content-Type': 'application/json',
                                'Accept': 'application/json',
                                'X-Org-Id': orgId,
                                ...(token && { 'X-Session-Token': token })
                            },
                            credentials: 'include',
                            body: JSON.stringify({
                                accountData,
                                contactData,
                                // Once this batch has already resolved this company's
                                // AccountId, skip the backend's own name lookup and
                                // just create the Contact under it directly.
                                ...(accountIdByNormalizedName.has(normalizedName) && {
                                    knownAccountId: accountIdByNormalizedName.get(normalizedName)
                                }),
                                ...(externalIdField && { externalIdField })
                            })
                        });

                        let response = await doFetch();
                        if (response.status === 401) {
                            const reactivated = await instance._reactivateSession();
                            if (!reactivated) {
                                return { success: false, status: 'failed', message: 'Salesforce session expired. Please reconnect to Salesforce and try again.', salesforceId: null, sessionExpired: true };
                            }
                            response = await doFetch();
                        }

                        if (!response.ok) {
                            const errorData = await response.json().catch(() => ({ message: `HTTP ${response.status}` }));
                            const sfMessage = errorData.sfErrors?.length
                                ? errorData.sfErrors.map(e => e.message).filter(Boolean).join(' | ')
                                : null;
                            return {
                                success: false,
                                status: 'failed',
                                message: sfMessage || errorData.message || `HTTP ${response.status}`,
                                salesforceId: null
                            };
                        }

                        const result = await response.json();
                        if (result.accountId) accountIdByNormalizedName.set(normalizedName, result.accountId);

                        return {
                            success: result.success !== false,
                            status: result.success !== false ? 'success' : 'failed',
                            message: result.message || 'Contact transferred',
                            salesforceId: result.contactId || null,
                            isUpdate: result.isUpdate || false,
                            attachmentsTransferred: 0
                        };
                    } catch (error) {
                        return { success: false, status: 'failed', message: error.message || 'Unexpected error', salesforceId: null };
                    }
                }
            };
        }

        /** Transfer a single lead to Salesforce via backend API */
        static async transferSingleLead(leadData, attachments, externalIdField = null, options = {}) {
            try {
                const instance = this._getInstance();
                if (!instance) throw new Error('SalesforceLeadLib not initialized');

                let salesforceLeadData = { ...leadData };

                Object.keys(salesforceLeadData).forEach(key => {
                    if (salesforceLeadData[key] === null || salesforceLeadData[key] === '' || salesforceLeadData[key] === 'N/A') {
                        delete salesforceLeadData[key];
                    }
                });

                const apiUrl = `${instance.config.backendUrl}/api/salesforce/leads`;
                const orgId = localStorage.getItem('orgId') || 'default';

                const payload = {
                    leadData: salesforceLeadData,
                    attachments: attachments || [],
                    ...(externalIdField && { externalIdField }),
                    // Duplicate handling chosen in CRM settings (Mantis 8917); none = always_new.
                    ...(options.duplicateMode && { duplicateMode: options.duplicateMode })
                };

                const doFetch = async () => {
                    const token = localStorage.getItem('sf_session_token') || '';
                    return fetch(apiUrl, {
                        method: 'POST',
                        headers: {
                            'Content-Type': 'application/json',
                            'Accept': 'application/json',
                            'X-Org-Id': orgId,
                            ...(token && { 'X-Session-Token': token })
                        },
                        credentials: 'include',
                        body: JSON.stringify(payload)
                    });
                };

                let response = await doFetch();

                // Auto-reconnect if backend session expired
                if (response.status === 401) {
                    const reactivated = await instance._reactivateSession();
                    if (reactivated) {
                        response = await doFetch();
                    } else {
                        return {
                            success: false,
                            status: 'failed',
                            message: 'Salesforce session expired. Please reconnect to Salesforce and try again.',
                            salesforceId: null,
                            sessionExpired: true
                        };
                    }
                }

                if (!response.ok) {
                    const errorData = await response.json().catch(() => ({ message: `HTTP ${response.status}` }));

                    // Handle 409 Conflict as duplicate (not failed)
                    if (response.status === 409) {
                        return {
                            success: false,
                            status: 'duplicate',
                            message: errorData.data?.message || errorData.message || `HTTP ${response.status}`,
                            salesforceId: errorData.data?.existingId || null,
                            duplicateWarning: true,
                            isUpdate: false
                        };
                    }

                    // Prefer Salesforce error messages over generic wrapper message
                    const sfMessage = errorData.sfErrors?.length
                        ? errorData.sfErrors.map(e => e.message).filter(Boolean).join(' | ')
                        : null;
                    // For MISSING_FIELDS: build a clean message from missingFields array
                    const missingFieldsMsg = errorData.error === 'MISSING_FIELDS' && errorData.missingFields?.length
                        ? `Unknown SF fields: ${errorData.missingFields.join(', ')}`
                        : null;
                    return {
                        success: false,
                        status: 'failed',
                        message: sfMessage || missingFieldsMsg || errorData.message || errorData.error || `HTTP ${response.status}`,
                        salesforceId: null,
                        duplicateWarning: null,
                        isUpdate: false
                    };
                }

                const result = await response.json();
                // The backend skips files this Lead already has (same name) with
                // skipped: 'duplicate_attachment'. When every file was skipped, report
                // it like HubSpot's note dedup ("Already synced" pill) instead of a
                // "1/1" that reads as a fresh upload (QA S-3, 16.10).
                const attachmentResults = Array.isArray(result.attachments) ? result.attachments : [];
                const attachmentsSkipped = attachmentResults.length > 0 && attachmentResults.every(a => a.skipped);
                return {
                    success: result.success !== false,
                    // Still 'success' - a Lead genuinely was created - not 'failed'/'duplicate'.
                    // recreatedAfterDeletion carries the distinction through to the grid's
                    // message column instead of a new status value, so the existing
                    // status-driven styling/retry/counter logic needs no new branch.
                    status: result.duplicateWarning ? 'duplicate' : (result.success !== false ? 'success' : 'failed'),
                    message: [result.message || `HTTP ${response.status}`, result.changes ? this._describeMergeChanges(result.changes) : ''].filter(Boolean).join(' | '),
                    salesforceId: result.salesforceId || null,
                    duplicateWarning: result.duplicateWarning || null,
                    recreatedAfterDeletion: result.recreatedAfterDeletion || false,
                    isUpdate: result.isUpdate || false,
                    attachmentsTransferred: attachmentsSkipped ? 0 : attachmentResults.filter(a => a.success).length,
                    attachmentsSkipped,
                    // Merged into an existing Lead with the same e-mail (Mantis 8917).
                    merged: result.merged || false
                };
            } catch (error) {
                return {
                    success: false,
                    status: 'failed',
                    message: error.message || `HTTP ${response?.status || 'unknown'}`,
                    salesforceId: null,
                    duplicateWarning: null,
                    isUpdate: false
                };
            }
        }

        /**
         * Call LS_SetLeadExportStatus stored procedure via Portal OData API
         * Records transfer status in the database (fire-and-forget)
         * @param {string} kontaktViewId - GUID of the lead
         * @param {string} status - Export status (Success/Failed/Duplicate)
         * @param {string} message - Status message
         * @param {number} milliseconds - Transfer duration in ms
         */
        static async callSetLeadExportStatus(kontaktViewId, status, message, milliseconds) {
            if (!kontaktViewId) {
                console.warn('LS_SetLeadExportStatus: Missing kontaktViewId');
                return null;
            }

            const safeStatus = (status || 'Unknown').substring(0, 32);
            const safeMessage = (message || '').replace(/[\r\n]+/g, ' ').replace(/'/g, "''").substring(0, 512);
            const safeMs = Math.max(0, Math.round(milliseconds || 0));

            const id = kontaktViewId.toLowerCase();
            const encodedMessage = encodeURIComponent(safeMessage);
            const endpoint = `LS_SetLeadExportStatus?id='${id}'&status='${safeStatus}'&message='${encodedMessage}'&milliseconds=${safeMs}&$format=json`;

            const credentials = (this._portalConfig?.user && this._portalConfig?.password)
                ? btoa(`${this._portalConfig.user}:${this._portalConfig.password}`)
                : sessionStorage.getItem('credentials');

            if (!credentials) {
                console.warn('[LS_SetLeadExportStatus] Missing portal credentials, skipping');
                return null;
            }

            try {
                // LS_SetLeadExportStatus is on odata_apisf, not odata_online
                // Derive apisf service name from apiName (e.g. "LSTEST-Client01odata_online" → "LSTEST-Client01odata_apisf")
                const url = `${this._portalConfig.baseUrl}/${endpoint}`;

                const response = await fetch(url, {
                    method: 'GET',
                    credentials: 'same-origin',
                    headers: {
                        'Accept': 'application/json',
                        'Authorization': `Basic ${credentials}`,
                        'X-Requested-With': 'XMLHttpRequest'
                    }
                });

                if (response.status === 401) {
                    console.warn('[LS_SetLeadExportStatus] 401 Unauthorized — user lacks access to odata_apisf on this server');
                    return null;
                }

                if (!response.ok) {
                    const errorText = await response.text();
                    console.error(`❌ LS_SetLeadExportStatus failed (${response.status}):`, errorText);
                    return null;
                }

                const data = await response.json();
                const result = data?.d?.results?.[0] || data?.d;
                console.log(`✅ LS_SetLeadExportStatus recorded:`, result);
                return result;
            } catch (error) {
                console.error('❌ LS_SetLeadExportStatus error:', error);
                return null;
            }
        }

        /**
         * Fetch attachments for a lead (batch-friendly, no DOM manipulation)
         * Uses Portal OData API to fetch attachment data
         * @param {string} attachmentIdList - Comma-separated attachment IDs
         * @returns {Array} Array of { Name, Body, ContentType }
         */
        static async fetchAttachmentsForBatch(attachmentIdList) {
            if (!attachmentIdList) return [];

            const attachmentIds = attachmentIdList.split(',').filter(id => id.trim() !== '');
            if (attachmentIds.length === 0) return [];

            const attachments = [];

            for (const attachmentId of attachmentIds) {
                try {
                    const endpoint = `LS_AttachmentById?Id=%27${encodeURIComponent(attachmentId)}%27&$format=json`;
                    const data = await this._callPortalODataAPI(endpoint);

                    let attachmentData = null;
                    if (data?.d?.results?.length > 0) {
                        attachmentData = data.d.results[0];
                    } else if (data?.d) {
                        attachmentData = data.d;
                    }

                    if (attachmentData?.Body) {
                        const fileName = attachmentData.Name || '';
                        const extension = fileName.split('.').pop().toLowerCase();
                        const isSVG = extension === 'svg' || attachmentData.ContentType === 'image/svg+xml';

                        let processedBody = attachmentData.Body;
                        let finalContentType = attachmentData.ContentType;

                        if (isSVG) {
                            try {
                                const testDecode = atob(attachmentData.Body.replace(/\s+/g, ''));
                                if (testDecode.includes('<svg') || testDecode.includes('<?xml')) {
                                    processedBody = attachmentData.Body.replace(/\s+/g, '');
                                } else {
                                    throw new Error('Not SVG Base64');
                                }
                            } catch {
                                if (attachmentData.Body.includes('<svg') || attachmentData.Body.includes('<?xml')) {
                                    processedBody = btoa(decodeURIComponent(encodeURIComponent(attachmentData.Body)));
                                } else {
                                    processedBody = attachmentData.Body.replace(/\s+/g, '');
                                }
                            }
                            finalContentType = 'image/svg+xml';
                        } else {
                            processedBody = attachmentData.Body.replace(/\s+/g, '');
                            if (!finalContentType) {
                                const mimeTypes = {
                                    'pdf': 'application/pdf', 'jpg': 'image/jpeg', 'jpeg': 'image/jpeg',
                                    'png': 'image/png', 'gif': 'image/gif', 'txt': 'text/plain',
                                    'doc': 'application/msword',
                                    'docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
                                };
                                finalContentType = mimeTypes[extension] || 'application/octet-stream';
                            }
                        }

                        attachments.push({
                            Name: fileName,
                            Body: processedBody,
                            ContentType: finalContentType
                        });
                    }
                } catch (error) {
                    console.error(`Error fetching attachment ${attachmentId}:`, error);
                }
            }

            return attachments;
        }

        /**
         * Cancel the current batch transfer
         */
        static cancelBatch() {
            this._batchCancelled = true;
            console.log('Batch transfer cancellation requested');
        }

        /**
         * Execute batch transfer of multiple leads
         * Sequential processing (1 at a time) to respect Salesforce API limits
         *
         * @param {Array} items - Array of itemData objects (from OData lead data)
         * @param {Object} options - Configuration
         * @param {Object} options.fieldMappingService - The FieldMappingService instance
         * @param {Function} options.onProgress - Callback(current, total, leadName)
         * @param {Function} options.onLeadComplete - Callback(result) per lead
         * @param {Object} [options.transferAdapter] - Provider-specific transfer
         *   logic: { buildContactData(itemData, fieldMappingService),
         *   detectUpsertKey(fieldMappingService), transferOne(contactData,
         *   attachments, upsertKey) -> result }. Omit for Salesforce's own
         *   behavior (buildLeadDataFromItem/detectExternalIdField/
         *   transferSingleLead) — other providers (HubspotLeadLib,
         *   DynamicsLeadLib) pass their own via providerConfig.transferAdapter.
         *   transferOne's return shape must match transferSingleLead's exactly
         *   (status/message/salesforceId/duplicateWarning/isUpdate/
         *   attachmentsTransferred) since the result handling below and in
         *   the click handler (~line 6900) is shared across all providers.
         * @returns {Object} Summary { results[], successCount, failedCount, duplicateCount, skippedCount, totalMs, cancelled }
         */
        /**
         * Pre-flight, client-side-only check of a selection before it's sent
         * to executeBatchTransfer. Never touches the network — everything it
         * looks at (item field values) is already loaded in memory. Reuses
         * the exact same buildContactData/transferAdapter resolution
         * executeBatchTransfer itself uses, so "will this fail" here matches
         * what would actually happen during the real transfer.
         * @param {Array} items - Array of itemData objects (from getSelectedItems)
         * @param {Object} options - { fieldMappingService, transferAdapter }
         * @returns {{ valid: Array, invalid: Array }} invalid entries are
         *   { item, reasons: string[] } where reasons is a subset of
         *   ['missingRequired', 'invalidEmail'].
         */
        static async validateLeadsForTransfer(items, options = {}) {
            const { fieldMappingService, transferAdapter } = options;
            // silent: true - this only previews what WOULD be sent, before
            // the user has confirmed the transfer. Without it, HubSpot's
            // dropped-read-only-field warning toast fired on every click of
            // "Start Batch Transfer" even when the user went on to cancel.
            const buildContactData = transferAdapter
                ? (item) => transferAdapter.buildContactData(item, fieldMappingService, { silent: true })
                : (item) => this.buildLeadDataFromItem(item, fieldMappingService);
            // Simple RFC 5322 "good enough" check — matches the level of
            // strictness already used elsewhere in this codebase (none), so
            // this only catches clearly-malformed values, not edge cases.
            const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

            const valid = [];
            const invalid = [];

            for (const item of items) {
                const reasons = [];

                const missingFields = this._missingRequiredFields(item, transferAdapter);
                if (missingFields.length > 0) {
                    reasons.push('missingRequired');
                }

                let contactData = null;
                try {
                    // Await works whether buildContactData is sync (Salesforce)
                    // or async (HubSpot, which fetches its read-only field
                    // cache) — awaiting a non-promise just resolves immediately.
                    contactData = await buildContactData(item);
                } catch (e) {
                    // If building the payload itself throws, treat as no email
                    // info available rather than failing the whole preview.
                }
                const emailValue = contactData ? (contactData.email || contactData.Email) : null;
                if (emailValue && !EMAIL_RE.test(String(emailValue).trim())) {
                    reasons.push('invalidEmail');
                }

                if (reasons.length > 0) {
                    invalid.push({ item, reasons, missingFields });
                } else {
                    valid.push(item);
                }
            }

            return { valid, invalid };
        }

        /**
         * Labels of the required fields this lead leaves empty. Each CRM has
         * its own rule (Dynamics only needs a last name), supplied through
         * transferAdapter.missingRequiredFields. Without one, the original
         * rule applies: a lead needs at least a last name or a company.
         */
        static _missingRequiredFields(item, transferAdapter) {
            if (transferAdapter && typeof transferAdapter.missingRequiredFields === 'function') {
                return transferAdapter.missingRequiredFields(item) || [];
            }
            return (!item.LastName && !item.Company) ? ['Last Name', 'Company'] : [];
        }

        // LastExportMessage is one value per lead shared by every CRM, so the
        // message has to say which CRM it came from ("HubSpot: Contact created
        // via upsert"). Messages that already name the CRM are left as is.
        static _withProviderLabel(message, providerLabel) {
            if (!message || !providerLabel) return message;
            if (String(message).toLowerCase().includes(String(providerLabel).toLowerCase())) return message;
            return `${providerLabel}: ${message}`;
        }

        static async executeBatchTransfer(items, options = {}) {
            const { fieldMappingService, onProgress, onLeadComplete, skipExportStatus, transferAdapter, bypassRequiredFieldsCheck, providerLabel } = options;
            const buildContactData = transferAdapter
                ? (item) => transferAdapter.buildContactData(item, fieldMappingService)
                : (item) => this.buildLeadDataFromItem(item, fieldMappingService);
            const detectUpsertKey = transferAdapter
                ? () => transferAdapter.detectUpsertKey(fieldMappingService)
                : () => this.detectExternalIdField(fieldMappingService);
            // sourceItem (the raw OData lead) lets a provider add lead context
            // that isn't a mapped field, e.g. HubSpot's per-lead timeline note
            // (capturer, capture time, questionnaire). Adapters that don't need
            // it simply ignore the 4th argument.
            const transferOne = transferAdapter
                ? (contactData, attachments, upsertKey, sourceItem) => transferAdapter.transferOne(contactData, attachments, upsertKey, sourceItem, fieldMappingService)
                : (contactData, attachments, upsertKey) => this.transferSingleLead(contactData, attachments, upsertKey, { duplicateMode: fieldMappingService && fieldMappingService.duplicateMode });

            this._batchCancelled = false;
            const results = [];
            const batchStartTime = Date.now();

            for (let i = 0; i < items.length; i++) {
                if (this._batchCancelled) {
                    for (let j = i; j < items.length; j++) {
                        const skippedItem = items[j];
                        results.push({
                            index: j,
                            itemData: skippedItem,
                            displayName: this.getLeadDisplayName(skippedItem),
                            status: 'skipped',
                            message: 'Cancelled by user',
                            salesforceId: null,
                            milliseconds: 0
                        });
                    }
                    break;
                }

                const item = items[i];
                const displayName = this.getLeadDisplayName(item);

                if (onProgress) onProgress(i + 1, items.length, displayName);

                const leadStartTime = Date.now();

                // Validate required fields — skipped when the user explicitly
                // chose "Export anyway" on the Preview & Validate modal after
                // being shown which leads would trigger this: at that point
                // sending them (and letting the CRM itself reject them) is a
                // deliberate, informed choice, not a silent auto-skip.
                const missingFields = bypassRequiredFieldsCheck ? [] : this._missingRequiredFields(item, transferAdapter);
                if (missingFields.length > 0) {
                    const result = {
                        index: i,
                        itemData: item,
                        displayName,
                        status: 'skipped',
                        message: `Missing required fields (${missingFields.join(', ')})`,
                        salesforceId: null,
                        milliseconds: Date.now() - leadStartTime
                    };
                    results.push(result);
                    if (onLeadComplete) onLeadComplete(result);
                    continue;
                }

                try {
                    // 1. Build the provider's payload shape
                    const leadData = await buildContactData(item);

                    // 2. Fetch attachments
                    const attachments = await this.fetchAttachmentsForBatch(item.AttachmentIdList);

                    // 3. Transfer (with upsert key if configured)
                    const upsertKey = detectUpsertKey();
                    const transferResult = await transferOne(leadData, attachments, upsertKey, item);
                    const labeledMessage = this._withProviderLabel(transferResult.message, providerLabel);

                    const milliseconds = Date.now() - leadStartTime;

                    // 4. Record export status in DB (fire-and-forget) — skipped for fake/demo data
                    const kontaktViewId = item.Id || this.extractGuidFromMetadata(item);
                    if (kontaktViewId && !skipExportStatus) {
                        this.callSetLeadExportStatus(
                            kontaktViewId,
                            transferResult.duplicateWarning ? 'Duplicate' : (transferResult.success ? 'Success' : 'Failed'),
                            labeledMessage,
                            milliseconds
                        );
                    }

                    const result = {
                        index: i,
                        itemData: item,
                        displayName,
                        status: transferResult.status,
                        message: labeledMessage,
                        salesforceId: transferResult.salesforceId,
                        duplicateWarning: transferResult.duplicateWarning,
                        attachmentsTransferred: transferResult.attachmentsTransferred || 0,
                        attachmentsExpected: attachments.length,
                        attachmentsSkipped: transferResult.attachmentsSkipped || false,
                        // Lead merged into an existing CRM record (same e-mail) - shown
                        // as an extra "Zusammengeführt" pill in the summary dialog.
                        merged: transferResult.merged || false,
                        duplicateMode: fieldMappingService && fieldMappingService.duplicateMode,
                        milliseconds
                    };

                    results.push(result);
                    if (onLeadComplete) onLeadComplete(result);

                } catch (error) {
                    const milliseconds = Date.now() - leadStartTime;
                    const result = {
                        index: i,
                        itemData: item,
                        displayName,
                        status: 'failed',
                        message: this._withProviderLabel(error.message || 'Unexpected error', providerLabel),
                        salesforceId: null,
                        milliseconds
                    };
                    results.push(result);
                    if (onLeadComplete) onLeadComplete(result);
                }
            }

            const summary = {
                results,
                total: items.length,
                successCount: results.filter(r => r.status === 'success').length,
                failedCount: results.filter(r => r.status === 'failed').length,
                duplicateCount: results.filter(r => r.status === 'duplicate').length,
                skippedCount: results.filter(r => r.status === 'skipped').length,
                totalMs: Date.now() - batchStartTime,
                cancelled: this._batchCancelled
            };

            console.log('Batch transfer complete:', summary);
            return summary;
        }

        // ============================================================
        // BATCH TRANSFER MODALS
        // ============================================================

        /** @private Status icons for batch modals */
        static BATCH_STATUS_ICONS = {
            success: '<i class="fa-solid fa-check"></i>',
            failed: '<i class="fa-solid fa-xmark"></i>',
            duplicate: '<i class="fa-solid fa-triangle-exclamation"></i>',
            skipped: '<i class="fa-solid fa-minus"></i>'
        };

        /** @private Maps batch statuses onto the semantic state classes (tokens) */
        static BATCH_STATUS_CLASS = {
            success: 'success',
            failed: 'error',
            duplicate: 'warning',
            skipped: 'neutral'
        };

        /**
         * Show batch progress modal with live updates
         * @param {number} totalCount - Total number of leads to transfer
         * @returns {Object} { modal, updateProgress(current, total, leadName), updateLeadStatus(result), close() }
         */
        static showBatchProgressModal(totalCount) {
            const modal = document.createElement('div');
            modal.id = 'batch-progress-modal';
            modal.className = 'sf-modal-overlay';
            modal.style.zIndex = '10001';

            modal.innerHTML = `
                <div class="sf-modal" role="dialog" aria-modal="true" aria-labelledby="batch-progress-title">
                    <div class="sf-modal__header">
                        <span class="sf-icon-badge sf-icon-badge--accent" aria-hidden="true">
                            <i class="fa-solid fa-paper-plane"></i>
                        </span>
                        <h2 class="sf-modal__title" id="batch-progress-title">${_t('crmExport.batchTransferTitle', 'Batch Transfer')}</h2>
                        <span id="batch-progress-counter" style="font-size: 14px; color: var(--sf-text-2); font-variant-numeric: tabular-nums;">0 / ${totalCount}</span>
                    </div>
                    <div class="sf-modal__body">
                        <div id="batch-current-lead" class="sf-tile" style="padding: 12px 16px; margin-bottom: 14px; font-size: 14px;">
                            ${_t('crmExport.preparing', 'Preparing...')}
                        </div>
                        <div class="sf-progress" style="margin-bottom: 16px;" role="progressbar" aria-valuemin="0" aria-valuemax="${totalCount}" aria-valuenow="0">
                            <div id="batch-progress-bar" class="sf-progress__bar"></div>
                        </div>
                        <div id="batch-results-list" class="sf-result-list" style="max-height: 300px;"></div>
                    </div>
                    <div class="sf-modal__footer" style="justify-content: center;">
                        <button id="batch-cancel-btn" class="sf-btn sf-btn--danger-outline">${_t('crmExport.btnCancel', 'Cancel')}</button>
                    </div>
                </div>
            `;

            document.body.classList.add('sf-modal-open');
            document.body.appendChild(modal);

            const cancelBtn = modal.querySelector('#batch-cancel-btn');
            cancelBtn.addEventListener('click', () => {
                SalesforceLeadLib.cancelBatch();
                cancelBtn.textContent = _t('crmExport.cancelling', 'Cancelling...');
                cancelBtn.disabled = true;
            });

            const STATUS_CLASS = this.BATCH_STATUS_CLASS;
            const STATUS_ICONS = this.BATCH_STATUS_ICONS;
            const progressTrack = modal.querySelector('.sf-progress');

            return {
                modal,

                updateProgress(current, total, leadName) {
                    const counter = modal.querySelector('#batch-progress-counter');
                    const bar = modal.querySelector('#batch-progress-bar');
                    const currentLead = modal.querySelector('#batch-current-lead');
                    if (counter) counter.textContent = `${current} / ${total}`;
                    if (bar) bar.style.width = `${(current / total) * 100}%`;
                    if (progressTrack) progressTrack.setAttribute('aria-valuenow', String(current));
                    if (currentLead) currentLead.textContent = `${_t('crmExport.transferring', 'Transferring:')} ${leadName}`;
                },

                updateLeadStatus(result) {
                    const list = modal.querySelector('#batch-results-list');
                    if (!list) return;
                    const stateClass = STATUS_CLASS[result.status] || 'neutral';
                    const icon = STATUS_ICONS[result.status] || '?';
                    const entry = document.createElement('div');
                    entry.className = 'sf-result-row';
                    entry.innerHTML = `
                        <span class="sf-pill sf-pill--${stateClass}" style="width: 22px; justify-content: center; padding: 4px 0;" aria-hidden="true">${icon}</span>
                        <span class="sf-result-row__name">${SalesforceLeadLib._escapeHtml(result.displayName)}</span>
                        <span class="sf-pill sf-pill--${stateClass}">${result.status}</span>
                        <span class="sf-result-row__meta">${result.milliseconds ? (result.milliseconds / 1000).toFixed(1) + 's' : ''}</span>
                    `;
                    list.appendChild(entry);
                    list.scrollTop = list.scrollHeight;
                },

                close() {
                    if (modal.parentNode) modal.parentNode.removeChild(modal);
                    document.body.classList.remove('sf-modal-open');
                }
            };
        }

        /**
         * Show batch summary modal after transfer completes
         * @param {Object} summary - Batch transfer summary from executeBatchTransfer
         * @returns {HTMLElement} The modal element
         */
        static showBatchSummaryModal(summary, onClose, crmIdLabel = 'SF', providerIconClass = 'crm-icon-salesforce') {
            const modal = document.createElement('div');
            modal.id = 'batch-summary-modal';
            modal.className = 'sf-modal-overlay';
            modal.style.zIndex = '10002';

            const totalSeconds = (summary.totalMs / 1000).toFixed(1);
            const STATUS_CLASS = this.BATCH_STATUS_CLASS;
            const STATUS_ICONS = this.BATCH_STATUS_ICONS;

            let headerState = 'success';
            let headerIcon = 'fa-circle-check';
            let headerText = _t('crmExport.batchTransferComplete', 'Batch Transfer Complete');
            if (summary.cancelled) {
                headerState = 'warning';
                headerIcon = 'fa-triangle-exclamation';
                headerText = _t('crmExport.batchTransferCancelled', 'Batch Transfer Cancelled');
            } else if (summary.failedCount > 0 && summary.successCount === 0) {
                headerState = 'error';
                headerIcon = 'fa-circle-xmark';
                headerText = _t('crmExport.batchTransferFailed', 'Batch Transfer Failed');
            } else if (summary.failedCount > 0) {
                headerState = 'warning';
                headerIcon = 'fa-triangle-exclamation';
                headerText = _t('crmExport.batchTransferPartial', 'Batch Transfer Partial');
            }

            // Clicking a stat tile filters the result list below to just that
            // status (success/failed/duplicate/skipped); clicking the active
            // tile again clears back to "all". data-status-filter carries the
            // status value the click handler below reads, rather than
            // re-deriving it from the label text.
            const buildStatBox = (label, count, stateClass, statusFilter) => `
                <button type="button" class="sf-stat sf-stat--${stateClass} sf-stat--clickable" data-status-filter="${statusFilter}" aria-pressed="false">
                    <div class="sf-stat__value">${count}</div>
                    <div class="sf-stat__label">${label}</div>
                </button>
            `;

            const buildResultRow = (r) => {
                const stateClass = STATUS_CLASS[r.status] || 'neutral';
                const icon = STATUS_ICONS[r.status] || '?';
                const time = r.milliseconds ? `${(r.milliseconds / 1000).toFixed(1)}s` : '';
                const sfId = r.salesforceId ? `<span class="sf-result-row__meta">${crmIdLabel}: ${r.salesforceId}</span>` : '';
                const msg = r.message ? `<span class="sf-result-row__meta sf-result-row__msg">${SalesforceLeadLib._escapeHtml(r.message)}</span>` : '';
                // Only shown when the lead actually had attachments to send -
                // silent for the common no-attachments case. A mismatch (e.g.
                // "0/3 files") is the one place in this report a client would
                // otherwise only discover by opening the contact in the CRM.
                // attachmentsSkipped (QA-found): a re-export correctly skips
                // re-adding a note this lead already has on the merged/updated
                // contact - "0/3" there is the dedup working as intended, not a
                // failed upload, so it gets its own neutral label instead of the
                // same orange warning pill a real failure would show.
                const attach = (r.attachmentsExpected > 0)
                    ? r.attachmentsSkipped
                        ? `<span class="sf-pill sf-pill--xs sf-pill--neutral" title="${_t('crmExport.filesAlreadySynced', 'Already synced - no new note added')}"><i class="fa-solid fa-paperclip" aria-hidden="true"></i> ${_t('crmExport.filesAlreadySyncedShort', 'Already synced')}</span>`
                        : `<span class="sf-pill sf-pill--xs sf-pill--${r.attachmentsTransferred === r.attachmentsExpected ? 'neutral' : 'warning'}" title="${_t('crmExport.filesTransferred', 'Files transferred')}"><i class="fa-solid fa-paperclip" aria-hidden="true"></i> ${r.attachmentsTransferred}/${r.attachmentsExpected}</span>`
                    : '';
                // Lead merged into an existing CRM record with the same e-mail (Mantis 8917).
                // Label follows the duplicate mode, so both modes don't look the same (Mantis 8894).
                const overwriteMode = r.duplicateMode === 'overwrite';
                const mergedLabel = overwriteMode ? _t('crmExport.mergedOverwrite', 'Overwritten') : _t('crmExport.mergedFill', 'Completed');
                const mergedHint = overwriteMode
                    ? _t('crmExport.mergedOverwriteHint', 'Merged into an existing record with the same e-mail, existing values replaced')
                    : _t('crmExport.mergedFillHint', 'Merged into an existing record with the same e-mail, only empty fields filled');
                const mergedPill = r.merged
                    ? `<span class="sf-pill sf-pill--xs sf-pill--info" title="${mergedHint}"><i class="fa-solid fa-code-merge" aria-hidden="true"></i> ${mergedLabel}</span>`
                    : '';
                return `
                    <div class="sf-result-row">
                        <span class="sf-pill sf-pill--${stateClass}" style="width: 22px; justify-content: center; padding: 4px 0;" aria-hidden="true">${icon}</span>
                        <div style="flex: 1; min-width: 0;">
                            <div class="sf-result-row__name">${SalesforceLeadLib._escapeHtml(r.displayName)}</div>
                            <div style="display: flex; gap: 8px; flex-wrap: wrap;">${sfId}${msg}</div>
                        </div>
                        ${mergedPill}
                        ${attach}
                        <span class="sf-pill sf-pill--${stateClass}">${r.status}</span>
                        <span class="sf-result-row__meta" style="min-width: 35px; text-align: right;">${time}</span>
                    </div>
                `;
            };

            modal.innerHTML = `
                <div class="sf-modal" role="dialog" aria-modal="true" aria-labelledby="batch-summary-title">
                    <div class="sf-modal__header">
                        <span class="sf-icon-badge sf-icon-badge--${headerState}" aria-hidden="true">
                            <i class="fa-solid ${headerIcon}"></i>
                        </span>
                        <div style="flex: 1; min-width: 0;">
                            <h2 class="sf-modal__title" id="batch-summary-title"><i class="${providerIconClass}" aria-hidden="true" style="margin-right: 8px;"></i>${headerText}</h2>
                            <p class="sf-modal__subtitle">${summary.total} ${_t('crmExport.leadsProcessed', 'leads processed in')} ${totalSeconds}s</p>
                        </div>
                    </div>
                    <div style="display: flex; border-bottom: 1px solid var(--sf-border);">
                        ${buildStatBox(_t('crmExport.statSuccess', 'Success'), summary.successCount, 'success', 'success')}
                        ${buildStatBox(_t('crmExport.statFailed', 'Failed'), summary.failedCount, 'error', 'failed')}
                        ${buildStatBox(_t('crmExport.statDuplicate', 'Duplicate'), summary.duplicateCount, 'warning', 'duplicate')}
                        ${buildStatBox(_t('crmExport.statSkipped', 'Skipped'), summary.skippedCount, 'neutral', 'skipped')}
                    </div>
                    <div id="batch-summary-results" style="flex: 1; overflow-y: auto; max-height: 350px; padding: 4px 12px;">
                        ${summary.results.map(r => buildResultRow(r)).join('')}
                    </div>
                    <div class="sf-modal__footer" style="justify-content: center;">
                        <button id="batch-summary-close" class="sf-btn sf-btn--primary" style="min-width: 140px;">${_t('crmExport.btnClose', 'Close')}</button>
                    </div>
                </div>
            `;

            document.body.classList.add('sf-modal-open');
            document.body.appendChild(modal);

            // Stat-tile filtering: click a tile to show only that status,
            // click the already-active tile to clear back to "all".
            const resultsContainer = modal.querySelector('#batch-summary-results');
            const statButtons = [...modal.querySelectorAll('.sf-stat--clickable')];
            let activeFilter = null;
            const applyFilter = () => {
                const visible = activeFilter
                    ? summary.results.filter(r => r.status === activeFilter)
                    : summary.results;
                resultsContainer.innerHTML = visible.length
                    ? visible.map(r => buildResultRow(r)).join('')
                    : `<p style="text-align:center;color:var(--sf-text-2);padding:24px;">${_t('crmExport.noResultsForFilter', 'No leads with this status.')}</p>`;
                statButtons.forEach(btn => {
                    const isActive = btn.dataset.statusFilter === activeFilter;
                    btn.setAttribute('aria-pressed', String(isActive));
                    btn.classList.toggle('sf-stat--active', isActive);
                });
            };
            statButtons.forEach(btn => {
                btn.addEventListener('click', () => {
                    const status = btn.dataset.statusFilter;
                    activeFilter = (activeFilter === status) ? null : status;
                    applyFilter();
                });
            });

            const closeBtn = modal.querySelector('#batch-summary-close');
            const closeSummary = () => {
                if (modal.parentNode) modal.parentNode.removeChild(modal);
                document.body.classList.remove('sf-modal-open');
                if (typeof onClose === 'function') {
                    onClose();
                }
                // No reload — cells are already updated in real-time by onLeadComplete
            };
            closeBtn.addEventListener('click', closeSummary);
            closeBtn.focus();
            modal.addEventListener('click', (e) => { if (e.target === modal) closeSummary(); });

            return modal;
        }

        /**
         * Show a confirmation modal for batch operations
         * @param {string} message - Confirmation message
         * @param {Object} options - { title, okText, cancelText, okColor }
         * @returns {Promise<boolean>} true if OK, false if Cancel
         */
        static showBatchConfirmModal(message, { title = _t('crmExport.confirmTitle', 'Confirm'), okText = _t('crmExport.btnOk', 'OK'), cancelText = _t('crmExport.btnCancel', 'Cancel'), okColor = '#2563eb' } = {}) {
            return new Promise((resolve) => {
                const modal = document.createElement('div');
                modal.className = 'sf-modal-overlay';
                modal.style.zIndex = '10003';
                modal.innerHTML = `
                    <div class="sf-modal sf-modal--sm" role="dialog" aria-modal="true" aria-labelledby="sf-confirm-title">
                        <div class="sf-modal__body" style="padding: 24px;">
                            <h3 class="sf-modal__title" id="sf-confirm-title" style="margin-bottom: 12px;">${this._escapeHtml(title)}</h3>
                            <p style="margin: 0; color: var(--sf-text-2); white-space: pre-line;">${this._escapeHtml(message)}</p>
                        </div>
                        <div class="sf-modal__footer">
                            <button id="confirm-cancel-btn" class="sf-btn sf-btn--secondary">${this._escapeHtml(cancelText)}</button>
                            <button id="confirm-ok-btn" class="sf-btn sf-btn--primary">${this._escapeHtml(okText)}</button>
                        </div>
                    </div>
                `;
                document.body.classList.add('sf-modal-open');
                document.body.appendChild(modal);
                const cleanup = (result) => {
                    if (modal.parentNode) modal.parentNode.removeChild(modal);
                    document.body.classList.remove('sf-modal-open');
                    resolve(result);
                };
                modal.querySelector('#confirm-ok-btn').addEventListener('click', () => cleanup(true));
                modal.querySelector('#confirm-cancel-btn').addEventListener('click', () => cleanup(false));
                modal.querySelector('#confirm-cancel-btn').focus();
                modal.addEventListener('click', (e) => { if (e.target === modal) cleanup(false); });
            });
        }

        /**
         * Show the pre-transfer validation report (built by
         * validateLeadsForTransfer). Only called when there's at least one
         * invalid lead — the caller skips straight to showBatchConfirmModal
         * when everything is already valid, so this never adds an extra
         * click for the common case.
         * @param {{ valid: Array, invalid: Array }} report
         * @param {string} providerLabel - e.g. 'Salesforce' / 'HubSpot'
         * @returns {Promise<'validOnly'|'all'|null>} which set to proceed
         *   with, or null if the user cancelled.
         */
        /**
         * Navigate to the app's own Edit Contact page (pages/contact/) for a
         * specific lead.
         *
         * KNOWN ISSUE (not fixed here): something reloads contactList's
         * master after this navigation and, not finding the record in its
         * own freshly-fetched page, zeroes AppData's Kontakt id and blanks
         * the right panel. A real fix needs a change in
         * pages/contactList/contactListController.js's selectRecordId()
         * (shared file, tracked separately — see conversation with Gilbert).
         */
        static _navigateToEditContact(kontaktViewId) {
            if (!kontaktViewId || typeof AppData === 'undefined' || typeof Application === 'undefined') return;
            // kontaktViewId arrives here as a string (it's read off a DOM dataset
            // attribute), but contactListController compares it with === against
            // contact.KontaktVIEWID, a number from the OData JSON response. Left
            // as a string, that comparison silently never matches ANY row, not
            // just ones outside the loaded pages - normalize it here, the one
            // place every edit-contact navigation funnels through.
            const numericId = Number(kontaktViewId);
            const recordId = Number.isFinite(numericId) ? numericId : kontaktViewId;
            AppData.setRecordId('Kontakt', recordId);
            // contactListController's selectRecordId clears the selection (and the
            // just-loaded detail page) when this contact isn't among the rows the
            // list has already paged in - true for an old lead (e.g. from 2018)
            // navigated to from CRM Export, since the list loads most-recently-edited
            // first and only a few pages deep. Flagging it as an external navigation
            // lets contactListController keep the detail page instead of wiping it
            // (QA Addendum 16 root-caused this as A4).
            AppData._externalContactRecordId = recordId;
            Application.navigateById('contact');
        }

        static showBatchValidationModal(report, providerLabel) {
            return new Promise((resolve) => {
                const modal = document.createElement('div');
                modal.className = 'sf-modal-overlay';
                modal.style.zIndex = '10003';

                const missingCount = report.invalid.filter(r => r.reasons.includes('missingRequired')).length;
                const emailCount = report.invalid.filter(r => r.reasons.includes('invalidEmail')).length;
                const total = report.valid.length + report.invalid.length;

                const REASON_LABEL = {
                    missingRequired: _t('crmExport.missingRequiredFields', 'Missing required fields (Last Name or Company)'),
                    invalidEmail: _t('crmExport.invalidEmail', 'Invalid email format')
                };

                // Clicking a stat tile filters the invalid-rows list below to
                // just that reason (mirrors showBatchSummaryModal's stat-tile
                // filtering exactly). "Valid" has no rows to show (valid leads
                // aren't listed here at all) so it's not clickable.
                const buildStatBox = (label, count, stateClass, reasonFilter) => reasonFilter ? `
                    <button type="button" class="sf-stat sf-stat--${stateClass} sf-stat--clickable" data-reason-filter="${reasonFilter}" aria-pressed="false">
                        <div class="sf-stat__value">${count}</div>
                        <div class="sf-stat__label">${label}</div>
                    </button>
                ` : `
                    <div class="sf-stat sf-stat--${stateClass}">
                        <div class="sf-stat__value">${count}</div>
                        <div class="sf-stat__label">${label}</div>
                    </div>
                `;

                // getLeadDisplayName falls back to 'Unknown Lead' when
                // FirstName/LastName/Company/Email are all empty — exactly
                // the leads flagged 'missingRequired' here. Fall back further
                // to the lead's own Id so rows stay distinguishable instead
                // of showing the same label repeated for every such lead.
                const displayNameFor = (item) => {
                    const name = this.getLeadDisplayName(item);
                    if (name !== 'Unknown Lead') return name;
                    const id = item.Id || item.KontaktViewId;
                    return id ? `${_t('crmExport.unknownLeadWithId', 'Unknown Lead')} (${id})` : name;
                };

                // Editing requires the local Kontakt id (KontaktViewId), not
                // the UUID (Id) used elsewhere for CRM transfer — see the
                // "contact" page (pages/contact/), which reads AppData's
                // stored "Kontakt" record id, keyed by KontaktViewId, not Id.
                const buildInvalidRow = (entry) => {
                    const name = displayNameFor(entry.item);
                    const reasonText = entry.reasons.map(r => (r === 'missingRequired' && entry.missingFields && entry.missingFields.length)
                        ? `${_t('crmExport.statMissingRequired', 'Missing fields')}: ${entry.missingFields.join(', ')}`
                        : (REASON_LABEL[r] || r)).join(' · ');
                    const kontaktViewId = entry.item.KontaktViewId;
                    const editBtn = kontaktViewId
                        ? `<button type="button" class="sf-result-row__edit" data-kontakt-view-id="${this._escapeHtml(String(kontaktViewId))}">${_t('crmExport.editContact', 'Edit')}</button>`
                        : '';
                    return `
                        <div class="sf-result-row" data-reasons="${entry.reasons.join(',')}">
                            <span class="sf-pill sf-pill--warning" style="width: 22px; justify-content: center; padding: 4px 0;" aria-hidden="true">!</span>
                            <div style="flex: 1; min-width: 0;">
                                <div class="sf-result-row__name">${this._escapeHtml(name)}</div>
                                <div class="sf-result-row__meta">${this._escapeHtml(reasonText)}</div>
                            </div>
                            ${editBtn}
                        </div>
                    `;
                };

                modal.innerHTML = `
                    <div class="sf-modal" role="dialog" aria-modal="true" aria-labelledby="sf-validate-title">
                        <div class="sf-modal__header">
                            <span class="sf-icon-badge sf-icon-badge--warning" aria-hidden="true">
                                <i class="fa-solid fa-triangle-exclamation"></i>
                            </span>
                            <div style="flex: 1; min-width: 0;">
                                <h2 class="sf-modal__title" id="sf-validate-title">${_t('crmExport.previewValidate', 'Preview & Validate')}</h2>
                                <p class="sf-modal__subtitle">${total} ${_t('crmExport.leadsToTransfer', 'leads to transfer to')} ${this._escapeHtml(providerLabel)}</p>
                            </div>
                        </div>
                        <div style="display: flex; border-bottom: 1px solid var(--sf-border);">
                            ${buildStatBox(_t('crmExport.statValid', 'Valid'), report.valid.length, 'success', null)}
                            ${missingCount > 0 ? buildStatBox(_t('crmExport.statMissingRequired', 'Missing fields'), missingCount, 'error', 'missingRequired') : ''}
                            ${emailCount > 0 ? buildStatBox(_t('crmExport.statInvalidEmail', 'Invalid email'), emailCount, 'warning', 'invalidEmail') : ''}
                        </div>
                        <div id="sf-validate-results" style="flex: 1; overflow-y: auto; max-height: 350px; padding: 4px 12px;">
                            ${report.invalid.map(entry => buildInvalidRow(entry)).join('')}
                        </div>
                        <div class="sf-modal__footer">
                            <button id="sf-validate-cancel" class="sf-btn sf-btn--secondary">${_t('crmExport.btnCancel', 'Cancel')}</button>
                            <button id="sf-validate-all" class="sf-btn sf-btn--secondary">${_t('crmExport.exportAnyway', 'Export anyway')}</button>
                            <button id="sf-validate-valid-only" class="sf-btn sf-btn--primary">${_t('crmExport.exportValidOnly', 'Export valid only')} (${report.valid.length})</button>
                        </div>
                    </div>
                `;

                document.body.classList.add('sf-modal-open');
                document.body.appendChild(modal);

                // Stat-tile filtering: click a tile to show only invalid rows
                // carrying that reason, click the already-active tile again
                // to clear back to "all invalid".
                const resultsContainer = modal.querySelector('#sf-validate-results');
                const statButtons = [...modal.querySelectorAll('.sf-stat--clickable')];
                let activeReasonFilter = null;
                const applyReasonFilter = () => {
                    const visible = activeReasonFilter
                        ? report.invalid.filter(entry => entry.reasons.includes(activeReasonFilter))
                        : report.invalid;
                    resultsContainer.innerHTML = visible.length
                        ? visible.map(entry => buildInvalidRow(entry)).join('')
                        : `<p style="text-align:center;color:var(--sf-text-2);padding:24px;">${_t('crmExport.noResultsForFilter', 'No leads with this status.')}</p>`;
                    statButtons.forEach(btn => {
                        const isActive = btn.dataset.reasonFilter === activeReasonFilter;
                        btn.setAttribute('aria-pressed', String(isActive));
                        btn.classList.toggle('sf-stat--active', isActive);
                    });
                };
                statButtons.forEach(btn => {
                    btn.addEventListener('click', () => {
                        const reason = btn.dataset.reasonFilter;
                        activeReasonFilter = (activeReasonFilter === reason) ? null : reason;
                        applyReasonFilter();
                    });
                });

                const cleanup = (result) => {
                    if (modal.parentNode) modal.parentNode.removeChild(modal);
                    document.body.classList.remove('sf-modal-open');
                    resolve(result);
                };
                modal.querySelector('#sf-validate-cancel').addEventListener('click', () => cleanup(null));
                modal.querySelector('#sf-validate-all').addEventListener('click', () => cleanup('all'));
                modal.querySelector('#sf-validate-valid-only').addEventListener('click', () => cleanup('validOnly'));
                modal.addEventListener('click', (e) => { if (e.target === modal) cleanup(null); });

                // "Edit" on a flagged lead — close this modal and jump to the
                // app's own Edit Contact page (pages/contact/) for that lead,
                // so the user can fix the data there. Delegated on the
                // container (not per-row) since applyReasonFilter re-renders
                // its innerHTML on every stat-tile click.
                resultsContainer.addEventListener('click', (e) => {
                    const btn = e.target.closest('.sf-result-row__edit');
                    if (!btn) return;
                    const kontaktViewId = btn.dataset.kontaktViewId;
                    if (!kontaktViewId) return;
                    cleanup(null); // treat as cancelled — the user left to go fix data, not to proceed with a transfer
                    SalesforceLeadLib._navigateToEditContact(kontaktViewId);
                });
            });
        }

        /**
         * Show the "Check Duplicates" result recap — same layout family as
         * showBatchValidationModal (stat tiles + scrollable flagged-row
         * list), but for the pre-flight duplicate check rather than field
         * validation. Purely a display of results already fetched from the
         * CRM — makes no network calls itself.
         * @param {{ clean: Array, flagged: Array }} report - flagged entries
         *   are { item, status: 'synced'|'email_conflict', hubspotId, url }
         * @param {string} providerLabel - e.g. 'HubSpot'
         * @returns {Promise<'exclude'|null>} 'exclude' if the user asked to
         *   exclude the flagged leads from the current selection, null if
         *   they just closed the modal.
         */
        /**
         * Progress modal shown while Check Duplicates' single batch request is
         * in flight. There's no real per-lead count from the server (unlike
         * the batch-transfer progress modal, this isn't a client-side loop),
         * so the bar is indeterminate — it communicates "working", not a
         * fake percentage.
         * @returns {{ modal: HTMLElement, close: Function }}
         */
        static showDuplicateCheckProgressModal(totalCount, providerLabel) {
            const modal = document.createElement('div');
            modal.id = 'dupcheck-progress-modal';
            modal.className = 'sf-modal-overlay';
            modal.style.zIndex = '10003';

            modal.innerHTML = `
                <div class="sf-modal" role="dialog" aria-modal="true" aria-labelledby="dupcheck-progress-title">
                    <div class="sf-modal__header">
                        <span class="sf-icon-badge sf-icon-badge--accent" aria-hidden="true">
                            <i class="fa-solid fa-layer-group"></i>
                        </span>
                        <div style="flex: 1; min-width: 0;">
                            <h2 class="sf-modal__title" id="dupcheck-progress-title">${_t('crmExport.dupCheckTitle', 'Duplicate Detection')}</h2>
                            <p class="sf-modal__subtitle">${_t('crmExport.dupCheckInProgress', 'Checking {0} lead(s) against {1}').replace('{0}', totalCount).replace('{1}', this._escapeHtml(providerLabel))}</p>
                        </div>
                    </div>
                    <div class="sf-modal__body">
                        <div class="sf-progress sf-progress--indeterminate" role="progressbar" aria-valuetext="${_t('crmExport.checking', 'Checking…')}">
                            <div class="sf-progress__bar"></div>
                        </div>
                    </div>
                </div>
            `;

            document.body.classList.add('sf-modal-open');
            document.body.appendChild(modal);

            return {
                modal,
                close() {
                    document.body.classList.remove('sf-modal-open');
                    modal.remove();
                }
            };
        }

        static showDuplicateCheckModal(report, providerLabel) {
            return new Promise((resolve) => {
                const modal = document.createElement('div');
                modal.className = 'sf-modal-overlay';
                modal.style.zIndex = '10003';

                const syncedCount = report.flagged.filter(f => f.status === 'synced').length;
                const conflictCount = report.flagged.filter(f => f.status === 'email_conflict').length;
                const total = report.clean.length + report.flagged.length;

                const STATUS_LABEL = {
                    synced: _t('crmExport.dupCheckSynced', 'Already in {0}').replace('{0}', providerLabel),
                    email_conflict: _t('crmExport.dupCheckEmailConflict', 'Email already used by a different contact')
                };

                const buildStatBox = (label, count, stateClass, statusFilter) => statusFilter ? `
                    <button type="button" class="sf-stat sf-stat--${stateClass} sf-stat--clickable" data-status-filter="${statusFilter}" aria-pressed="false">
                        <div class="sf-stat__value">${count}</div>
                        <div class="sf-stat__label">${label}</div>
                    </button>
                ` : `
                    <div class="sf-stat sf-stat--${stateClass}">
                        <div class="sf-stat__value">${count}</div>
                        <div class="sf-stat__label">${label}</div>
                    </div>
                `;

                const displayNameFor = (item) => {
                    const name = this.getLeadDisplayName(item);
                    if (name !== 'Unknown Lead') return name;
                    const id = item.Id || item.KontaktViewId;
                    return id ? `${_t('crmExport.unknownLeadWithId', 'Unknown Lead')} (${id})` : name;
                };

                const buildFlaggedRow = (entry) => {
                    const name = displayNameFor(entry.item);
                    const stateClass = entry.status === 'synced' ? 'success' : 'warning';
                    const linkHtml = entry.url
                        ? `<a href="${this._escapeHtml(entry.url)}" target="_blank" rel="noopener" class="sf-result-row__edit">${_t('crmExport.viewInCrm', 'View in {0}').replace('{0}', providerLabel)}</a>`
                        : '';
                    return `
                        <div class="sf-result-row" data-status="${entry.status}">
                            <span class="sf-pill sf-pill--${stateClass}" style="width: 22px; justify-content: center; padding: 4px 0;" aria-hidden="true"><i class="fa-solid ${entry.status === 'synced' ? 'fa-check' : 'fa-exclamation'}"></i></span>
                            <div style="flex: 1; min-width: 0;">
                                <div class="sf-result-row__name">${this._escapeHtml(name)}</div>
                                <div class="sf-result-row__meta">${STATUS_LABEL[entry.status]}</div>
                            </div>
                            ${linkHtml}
                        </div>
                    `;
                };

                modal.innerHTML = `
                    <div class="sf-modal" role="dialog" aria-modal="true" aria-labelledby="sf-dupcheck-title">
                        <div class="sf-modal__header">
                            <span class="sf-icon-badge sf-icon-badge--${report.flagged.length > 0 ? 'warning' : 'success'}" aria-hidden="true">
                                <i class="fa-solid ${report.flagged.length > 0 ? 'fa-triangle-exclamation' : 'fa-circle-check'}"></i>
                            </span>
                            <div style="flex: 1; min-width: 0;">
                                <h2 class="sf-modal__title" id="sf-dupcheck-title">${_t('crmExport.dupCheckTitle', 'Duplicate Detection')}</h2>
                                <p class="sf-modal__subtitle">${total} ${_t('crmExport.leadsChecked', 'leads checked against')} ${this._escapeHtml(providerLabel)}</p>
                            </div>
                        </div>
                        <div style="display: flex; border-bottom: 1px solid var(--sf-border);">
                            ${buildStatBox(_t('crmExport.dupCheckClean', 'Clean leads'), report.clean.length, 'success', null)}
                            ${syncedCount > 0 ? buildStatBox(_t('crmExport.filterAlreadyIn', 'Already in {0}').replace('{0}', providerLabel), syncedCount, 'success', 'synced') : ''}
                            ${conflictCount > 0 ? buildStatBox(_t('crmExport.filterEmailConflict', 'Email conflict'), conflictCount, 'error', 'email_conflict') : ''}
                        </div>
                        <div id="sf-dupcheck-results" style="flex: 1; overflow-y: auto; max-height: 350px; padding: 4px 12px;">
                            ${report.flagged.map(entry => buildFlaggedRow(entry)).join('')}
                        </div>
                        <div class="sf-modal__footer">
                            <button id="sf-dupcheck-close" class="sf-btn sf-btn--secondary">${_t('crmExport.btnClose', 'Close')}</button>
                            ${report.flagged.length > 0 ? `<button id="sf-dupcheck-exclude" class="sf-btn sf-btn--primary">${_t('crmExport.applyExclude', 'Apply & Exclude Duplicates')}</button>` : ''}
                        </div>
                    </div>
                `;

                document.body.classList.add('sf-modal-open');
                document.body.appendChild(modal);

                const resultsContainer = modal.querySelector('#sf-dupcheck-results');
                const statButtons = [...modal.querySelectorAll('.sf-stat--clickable')];
                let activeFilter = null;
                const applyFilter = () => {
                    const visible = activeFilter
                        ? report.flagged.filter(entry => entry.status === activeFilter)
                        : report.flagged;
                    resultsContainer.innerHTML = visible.length
                        ? visible.map(entry => buildFlaggedRow(entry)).join('')
                        : `<p style="text-align:center;color:var(--sf-text-2);padding:24px;">${_t('crmExport.noResultsForFilter', 'No leads with this status.')}</p>`;
                    statButtons.forEach(btn => {
                        const isActive = btn.dataset.statusFilter === activeFilter;
                        btn.setAttribute('aria-pressed', String(isActive));
                        btn.classList.toggle('sf-stat--active', isActive);
                    });
                };
                statButtons.forEach(btn => {
                    btn.addEventListener('click', () => {
                        const status = btn.dataset.statusFilter;
                        activeFilter = (activeFilter === status) ? null : status;
                        applyFilter();
                    });
                });

                const cleanup = (result) => {
                    if (modal.parentNode) modal.parentNode.removeChild(modal);
                    document.body.classList.remove('sf-modal-open');
                    resolve(result);
                };
                modal.querySelector('#sf-dupcheck-close').addEventListener('click', () => cleanup(null));
                modal.querySelector('#sf-dupcheck-exclude')?.addEventListener('click', () => cleanup('exclude'));
                modal.addEventListener('click', (e) => { if (e.target === modal) cleanup(null); });
            });
        }

        /**
         * Show a read-only detail view for a single lead — the columns
         * currently visible in the table (so it reflects the same active
         * field mapping the user already configured), plus its current
         * export status. Purely a display of already-loaded data, no
         * network calls.
         * @param {Object} item - The lead's raw itemData
         * @param {Array<string>} displayColumns - Same column list the
         *   table itself renders, passed in by the caller (renderContactList's
         *   closure) rather than recomputed here
         * @param {(col: string, val: any) => string} formatCell - Same date/
         *   value formatter the table uses, so dates render identically
         * @returns {Promise<void>}
         */
        static showLeadDetailModal(item, displayColumns, formatCell) {
            return new Promise((resolve) => {
                const modal = document.createElement('div');
                modal.className = 'sf-modal-overlay';
                modal.style.zIndex = '10003';

                const name = this.getLeadDisplayName(item);
                const statusRaw = item.LastExportStatus || '';
                const stateClass = statusRaw ? (this.BATCH_STATUS_CLASS[statusRaw.toLowerCase()] || 'neutral') : 'neutral';

                const rows = displayColumns
                    .filter(col => item[col] !== undefined && item[col] !== null && String(item[col]).trim() !== '')
                    .map(col => `
                        <div class="sf-result-row">
                            <div class="sf-result-row__name" style="flex: 0 0 180px; color: var(--sf-text-2); font-weight: 600;">${this._escapeHtml(col)}</div>
                            <div style="flex: 1; min-width: 0; overflow-wrap: anywhere;">${this._escapeHtml(String(formatCell(col, item[col])))}</div>
                        </div>
                    `).join('');

                modal.innerHTML = `
                    <div class="sf-modal" role="dialog" aria-modal="true" aria-labelledby="sf-leaddetail-title">
                        <div class="sf-modal__header">
                            <span class="sf-icon-badge sf-icon-badge--${stateClass === 'success' ? 'success' : stateClass === 'error' ? 'error' : 'warning'}" aria-hidden="true">
                                <i class="fa-solid fa-user"></i>
                            </span>
                            <div style="flex: 1; min-width: 0;">
                                <h2 class="sf-modal__title" id="sf-leaddetail-title">${this._escapeHtml(name)}</h2>
                                ${statusRaw ? `<p class="sf-modal__subtitle">${this._escapeHtml(statusRaw)}${item.LastExportMessage ? ' · ' + this._escapeHtml(item.LastExportMessage) : ''}</p>` : ''}
                            </div>
                            <button id="sf-leaddetail-close-x" class="sf-icon-btn" aria-label="${_t('crmExport.btnClose', 'Close')}">
                                <i class="fa-solid fa-xmark"></i>
                            </button>
                        </div>
                        <div style="flex: 1; overflow-y: auto; max-height: 450px; padding: 8px 20px;">
                            ${rows || `<p style="text-align:center;color:var(--sf-text-2);padding:24px;">${_t('crmExport.noFieldData', 'No field data to show.')}</p>`}
                        </div>
                        <div class="sf-modal__footer">
                            <button id="sf-leaddetail-close" class="sf-btn sf-btn--primary">${_t('crmExport.btnClose', 'Close')}</button>
                        </div>
                    </div>
                `;

                document.body.classList.add('sf-modal-open');
                document.body.appendChild(modal);

                const cleanup = () => {
                    if (modal.parentNode) modal.parentNode.removeChild(modal);
                    document.body.classList.remove('sf-modal-open');
                    resolve();
                };
                modal.querySelector('#sf-leaddetail-close').addEventListener('click', cleanup);
                modal.querySelector('#sf-leaddetail-close-x').addEventListener('click', cleanup);
                modal.addEventListener('click', (e) => { if (e.target === modal) cleanup(); });
            });
        }

        /**
         * Show an alert modal for batch operations
         * @param {string} message - Alert message
         * @param {Object} options - { title, okText, color }
         * @returns {Promise<void>}
         */
        /**
         * Render a contact list (LS_LeadReport) with checkboxes, toolbar, filter bar, and batch transfer support.
         * Call this once from your Portal page after SalesforceLeadLib is initialized.
         *
         * @param {HTMLElement} rootElement - Container element to inject the UI into
         * @param {string} eventId - Event GUID to filter LS_LeadReport
         * @param {Object} [options]
         * @param {number} [options.pageSize=200] - Max rows to load ($top)
         *
         * @example
         * await SalesforceLeadLib.renderContactList(
         *     document.getElementById('contact-list-container'),
         *     '00000000-0000-0000-0000-000000000000'
         * );
         */

        /**
         * Returns a file-type emoji icon based on content type or file extension.
         */
        static _getAttachmentIcon(contentType, fileName) {
            const ext = (fileName || '').split('.').pop().toLowerCase();
            const ct = (contentType || '').toLowerCase();
            let cls = 'fa-solid fa-file', color = '#6b7280';
            if (ct.startsWith('image/') || ['jpg','jpeg','png','gif','svg','webp'].includes(ext)) { cls = 'fa-solid fa-file-image'; color = '#8b5cf6'; }
            else if (ct === 'application/pdf' || ext === 'pdf') { cls = 'fa-solid fa-file-pdf'; color = '#dc2626'; }
            else if (ct.startsWith('audio/') || ['mp3','wav','ogg'].includes(ext)) { cls = 'fa-solid fa-file-audio'; color = '#16a34a'; }
            else if (ct.startsWith('video/') || ['mp4','webm','mov'].includes(ext)) { cls = 'fa-solid fa-file-video'; color = '#ea580c'; }
            else if (['doc','docx'].includes(ext)) { cls = 'fa-solid fa-file-word'; color = '#2563eb'; }
            else if (['xls','xlsx','csv'].includes(ext)) { cls = 'fa-solid fa-file-excel'; color = '#15803d'; }
            else if (['zip','rar','7z'].includes(ext)) { cls = 'fa-solid fa-file-zipper'; color = '#ca8a04'; }
            return `<i class="${cls}" style="color:${color};"></i>`;
        }

        /**
         * Shows a tabbed attachment viewer modal (like displayLsAttachmentListController).
         * Badge click → this modal opens directly with tabs for each file.
         */
        static async _showAttachmentListModal(attachmentIdList, leadName) {
            const attachmentIds = (attachmentIdList || '').split(',').map(s => s.trim()).filter(Boolean);
            if (attachmentIds.length === 0) return;

            const esc = (s) => this._escapeHtml(String(s ?? ''));
            const _t = (key, fallback) => {
                try { return WinJS.Resources.getString(key).value || fallback; } catch (e) { return fallback; }
            };

            const dialog = document.createElement('dialog');
            dialog.style.cssText = 'border:none;border-radius:12px;padding:0;width:820px;max-width:96vw;height:85vh;box-shadow:0 20px 40px rgba(0,0,0,.35);background:var(--Window,white);display:flex;flex-direction:column;overflow:hidden;';
            dialog.innerHTML = `
                <div style="display:flex;align-items:center;justify-content:space-between;padding:12px 18px;background:var(--ColorAccent,#2563eb);color:#fff;flex-shrink:0;">
                    <div style="display:flex;align-items:center;gap:10px;">
                        <span style="font-size:18px;">📎</span>
                        <div>
                            <div style="font-weight:700;font-size:14px;" id="sf-av-title">${esc(leadName)}</div>
                            <div style="font-size:11px;opacity:.8;" id="sf-av-subtitle">${attachmentIds.length} ${_t('crmExport.attachmentsCount','attachment(s)')}</div>
                        </div>
                    </div>
                    <div style="display:flex;align-items:center;gap:8px;">
                        <button id="sf-av-download" style="display:none;padding:5px 12px;background:rgba(255,255,255,.2);color:#fff;border:1px solid rgba(255,255,255,.4);border-radius:6px;font-size:12px;font-weight:600;cursor:pointer;"><i class="fa-solid fa-download" aria-hidden="true"></i> ${_t('sforce.btnDownload','Download')}</button>
                        <button id="sf-av-close" aria-label="${_t('crmExport.btnClose','Close')}" style="background:none;border:none;color:#fff;font-size:18px;cursor:pointer;padding:2px 8px;line-height:1;"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button>
                    </div>
                </div>
                <div id="sf-av-tabs" style="display:flex;gap:4px;padding:8px 12px;background:var(--ColorTileBackground);border-bottom:1px solid var(--ColorLabel);overflow-x:auto;flex-shrink:0;"></div>
                <div id="sf-av-content" style="flex:1;overflow:auto;display:flex;align-items:center;justify-content:center;padding:16px;background:var(--Window);">
                    <div style="display:flex;align-items:center;gap:10px;color:var(--ColorLabel, #6b7280);font-size:14px;">
                        <div style="width:22px;height:22px;border:3px solid var(--ColorLabel, #e5e7eb);border-top-color:var(--ColorAccent,#2563eb);border-radius:50%;animation:sf-spin .8s linear infinite;"></div>
                        ${_t('sforce.loading','Loading...')}
                    </div>
                </div>`;

            if (document.body.classList.contains('cnv-ui-dark')) {
                dialog.classList.add('cnv-ui-dark');
            }

            document.body.appendChild(dialog);
            dialog.showModal();

            const closeDialog = () => { dialog.close(); dialog.remove(); };
            dialog.querySelector('#sf-av-close').addEventListener('click', closeDialog);
            dialog.addEventListener('click', (e) => { if (e.target === dialog) closeDialog(); });

            const tabsEl = dialog.querySelector('#sf-av-tabs');
            const contentEl = dialog.querySelector('#sf-av-content');
            const downloadBtn = dialog.querySelector('#sf-av-download');
            const subtitleEl = dialog.querySelector('#sf-av-subtitle');

            let currentDownload = null;

            const setActiveTab = (activeTab) => {
                tabsEl.querySelectorAll('.sf-av-tab').forEach(t => {
                    t.style.background = 'var(--ColorTileBackground,#f3f4f6)';
                    t.style.color = 'var(--WindowText,#374151)';
                    t.style.borderColor = 'var(--ColorLabel,#d1d5db)';
                });
                activeTab.style.background = 'var(--ColorAccent,#2563eb)';
                activeTab.style.color = '#fff';
                activeTab.style.borderColor = 'var(--ColorAccent,#2563eb)';
            };

            // Fetch all attachments in parallel — names + body in one go

            const metas = await Promise.all(attachmentIds.map(async (id, i) => {
                try {
                    const endpoint = `LS_AttachmentById?Id=%27${encodeURIComponent(id)}%27&$format=json`;
                    const data = await SalesforceLeadLib._callPortalODataAPI(endpoint);
                    const att = data?.d?.results?.[0] || data?.d || {};
                    return { id, name: att.Name || `Attachment ${i + 1}`, contentType: att.ContentType || '', body: att.Body, bodyLength: att.BodyLength };
                } catch {
                    return { id, name: `Attachment ${i + 1}`, contentType: '', body: null };
                }
            }));

            // Build tabs with real names + icons
            metas.forEach((meta, i) => {
                const shortName = meta.name.length > 22 ? meta.name.substring(0, 20) + '…' : meta.name;
                const label = `${SalesforceLeadLib._getAttachmentIcon(meta.contentType, meta.name)} <span>${esc(shortName)}</span>`;
                const tab = document.createElement('button');
                tab.className = 'sf-av-tab';
                tab.innerHTML = label;
                tab.title = meta.name;
                tab.dataset.idx = i;
                tab.style.cssText = 'padding:5px 12px;border-radius:6px;border:1px solid var(--ColorLabel, #d1d5db);background:var(--ColorTileBackground, #f3f4f6);color:var(--WindowText, #374151);font-size:12px;font-weight:600;cursor:pointer;white-space:nowrap;transition:background .15s;';
                tab.addEventListener('click', () => renderFromMeta(metas[i], tab));
                tabsEl.appendChild(tab);
            });

            // Render from already-fetched meta (no second fetch needed)
            const renderFromMeta = (meta, tab) => {
                setActiveTab(tab);
                subtitleEl.textContent = meta.name;
                downloadBtn.style.display = 'none';
                currentDownload = null;

                if (!meta.body) {
                    contentEl.innerHTML = `<div style="color:var(--ColorLabel, #6b7280);text-align:center;padding:32px;">${_t('sforce.noAttachmentContent','No file content available.')}</div>`;
                    return;
                }

                const base64 = meta.body.replace(/\s+/g, '');
                const fileType = meta.contentType || '';
                const fileName = meta.name;
                const dataUrl = `data:${fileType};base64,${base64}`;

                currentDownload = { dataUrl, fileName };
                downloadBtn.style.display = 'inline-block';
                downloadBtn.onclick = () => {
                    const a = document.createElement('a');
                    a.href = currentDownload.dataUrl;
                    a.download = currentDownload.fileName;
                    document.body.appendChild(a);
                    a.click();
                    document.body.removeChild(a);
                };

                if (fileType === 'image/svg+xml' || fileName.toLowerCase().endsWith('.svg')) {
                    try {
                        const svgString = atob(base64);
                        contentEl.innerHTML = `<div style="width:100%;max-height:100%;overflow:auto;background:#fff;border-radius:8px;padding:12px;box-sizing:border-box;">${svgString}</div>`;
                        const svgEl = contentEl.querySelector('svg');
                        if (svgEl) { svgEl.style.width = '100%'; svgEl.style.height = 'auto'; svgEl.style.maxHeight = '60vh'; }
                        else contentEl.innerHTML = `<object data="${dataUrl}" type="image/svg+xml" style="width:100%;height:60vh;">SVG not supported</object>`;
                    } catch {
                        contentEl.innerHTML = `<object data="${dataUrl}" type="image/svg+xml" style="width:100%;height:60vh;">SVG not supported</object>`;
                    }
                } else if (fileType.startsWith('image/')) {
                    contentEl.innerHTML = `<img src="${dataUrl}" alt="${esc(fileName)}" style="max-width:100%;max-height:65vh;object-fit:contain;" />`;
                } else if (fileType === 'application/pdf') {
                    contentEl.innerHTML = `<iframe src="${dataUrl}#view=Fit" style="width:100%;height:65vh;border:none;" type="application/pdf"></iframe>`;
                } else if (fileType.startsWith('audio/')) {
                    contentEl.innerHTML = `<audio controls style="width:100%;"><source src="${dataUrl}" type="${esc(fileType)}"></audio>`;
                } else if (fileType.startsWith('video/')) {
                    contentEl.innerHTML = `<video controls style="width:100%;max-height:65vh;"><source src="${dataUrl}" type="${esc(fileType)}"></video>`;
                } else {
                    const sizeKb = meta.bodyLength ? `${(meta.bodyLength / 1024).toFixed(1)} KB` : '';
                    contentEl.innerHTML = `<div style="text-align:center;color:#6b7280;padding:32px;"><div style="font-size:48px;margin-bottom:12px;">${SalesforceLeadLib._getAttachmentIcon(fileType, fileName)}</div><div style="font-weight:600;margin-bottom:4px;">${esc(fileName)}</div><div style="font-size:12px;">${esc(fileType)} ${sizeKb}</div><div style="margin-top:8px;font-size:12px;">${_t('sforce.noAttachmentContent','Preview not available — use Download.')}</div></div>`;
                }
            };

            // Render first tab
            const firstTab = tabsEl.querySelector('.sf-av-tab');
            if (firstTab) renderFromMeta(metas[0], firstTab);
        }

        static async renderContactList(rootElement, eventId, options = {}) {
            injectCSS();
            const { pageSize = 100 } = options;
            // Refresh re-renders into the same rootElement: a page loop from the previous render must stop.
            const renderToken = {};
            rootElement._sfContactListRender = renderToken;
            const isCurrentRender = () => rootElement.isConnected && rootElement._sfContactListRender === renderToken;
            // Provider-parameterized, same shape as openFieldMapping's
            // providerConfig — defaults preserve today's exact Salesforce
            // behavior for any caller that doesn't pass these. HubSpot's
            // adapter passes its own values (apiEndpointValue: 'HubSpot',
            // providerLabel: 'HubSpot', its own dataCache, its own crmAdapter).
            const providerConfig = {
                apiEndpointValue: options.apiEndpointValue || 'LeadSuccess_Event_API',
                providerLabel: options.providerLabel || 'Salesforce',
                defaultMappings: options.defaultMappings || STANDARD_SALESFORCE_LEAD_FIELDS,
                dataCache: options.dataCache || null,
                crmAdapter: options.crmAdapter || null,
                // Batch transfer (executeBatchTransfer -> buildContactData/
                // detectUpsertKey/transferOne) defaults to Salesforce's own
                // Lead-object/__c-suffix/ /api/salesforce/leads logic when no
                // transferAdapter is supplied. A provider without real
                // transfer support yet can still set supportsBatchTransfer:
                // false to disable just the button, without hiding the rest
                // of this rich UI (filters/search/sort/connect all still work).
                supportsBatchTransfer: options.supportsBatchTransfer !== false,
                transferAdapter: options.transferAdapter || null,
                // Optional pre-flight duplicate check ("Check Duplicates"
                // button) — only HubSpot has a real batch endpoint for this
                // today (POST /api/hubspot/contacts/batch-check). null means
                // no batch endpoint exists for this provider, so the button
                // simply isn't rendered (see the toolbar HTML below), same
                // pattern as supportsBatchTransfer hiding the transfer button.
                duplicateCheckAdapter: options.duplicateCheckAdapter || null
            };

            // --- Helpers ---
            const esc = (s) => this._escapeHtml(String(s ?? ''));

            const DATE_PATTERNS = ['Date', 'Timestamp', 'Modstamp'];
            const isDateCol = (col) => DATE_PATTERNS.some(p => col.includes(p));

            const formatCell = (col, val) => {
                if (val == null) return '';
                const s = String(val);
                // OData /Date(ms)/ → YYYY-MM-DD
                const m = s.match(/^\/Date\((\d+)\)\/$/);
                if (m) {
                    return new Date(parseInt(m[1])).toISOString().split('T')[0];
                }
                // ISO date strings in date columns → YYYY-MM-DD
                if (isDateCol(col) && s.length >= 10) {
                    const d = new Date(s);
                    if (!isNaN(d)) return d.toISOString().split('T')[0];
                }
                return s;
            };

            const getExportDotClass = (status) => {
                if (!status) return '';
                const s = status.toLowerCase();
                if (s === 'success') return 'dot-success';
                if (s === 'failed') return 'dot-failed';
                if (s === 'duplicate') return 'dot-duplicate';
                return '';
            };

            const getRowClass = (status) => {
                if (!status) return '';
                const s = status.toLowerCase();
                if (s === 'success') return 'sf-cl-row-success';
                if (s === 'failed') return 'sf-cl-row-failed';
                if (s === 'duplicate') return 'sf-cl-row-duplicate';
                return '';
            };

            // --- Session cache (stale-while-revalidate) ---
            // Tab switches destroy/recreate the page, re-fetching everything.
            // If we already have this event's contacts in the session cache,
            // render them instantly and refresh silently in the background.
            // Provider-scoped: HubSpot's own dataCache/apiEndpointValue keep its
            // entries structurally separate from Salesforce's for the same event.
            const dataCache = providerConfig.dataCache || SalesforceLeadLib._dataCache;
            // options.leadId: show just this one lead (the contact page's
            // single-lead export for non-Salesforce CRMs). It goes into an
            // OData URL, so only a GUID-shaped value is accepted.
            const singleLeadId = (typeof options.leadId === 'string' && /^[0-9a-fA-F-]{8,64}$/.test(options.leadId))
                ? options.leadId
                : null;
            // A single-lead caller must never silently get the whole event
            // (with select-all and batch transfer) because its id was malformed.
            if (options.leadId != null && !singleLeadId) {
                throw new Error(`Invalid lead id: ${options.leadId}`);
            }
            const contactsCacheKey = `contacts:${eventId}:${providerConfig.apiEndpointValue}${singleLeadId ? `:lead:${singleLeadId}` : ''}`;
            const forceRefresh = options.forceRefresh === true;
            if (forceRefresh) {
                dataCache.delete(contactsCacheKey);
                dataCache.delete(`fieldmap:${eventId}:${providerConfig.apiEndpointValue}`);
                dataCache.delete(`apifields:${eventId}:${providerConfig.apiEndpointValue}`);
            }
            const cachedContacts = dataCache.get(contactsCacheKey);

            // --- Loading spinner (skipped on a cache hit — content is instant) ---
            if (!cachedContacts) {
                rootElement.innerHTML = `
                    <div style="display:flex;flex-direction:column;align-items:center;justify-content:center;padding:60px 20px;min-height:200px;">
                        <span class="sf-spinner sf-spinner--lg"></span>
                        <p style="margin-top:14px;font-size:14px;color:var(--sf-text-2);font-family:var(--sf-font);">${_t('crmExport.loadingContacts', 'Loading contacts…')}</p>
                    </div>`;
            }

            try {
                // --- Load field mappings ---
                // Provider-parameterized: Salesforce's own singleton instance
                // (this._getInstance()) is Salesforce-backend-bound (OAuth
                // popup/session state, lsapisfbackend.convey.de) and not
                // reusable for another provider — but all this method needs
                // from it is fieldMappingService, so build one directly scoped
                // to whichever provider is active, same as openFieldMapping does.
                if (!this._portalConfig) throw new Error('SalesforceLeadLib not initialized. Call SalesforceLeadLib.init() first.');
                const fieldMappingService = new CrmProviders.FieldMappingService({
                    serverName: this._portalConfig.serverUrl.replace(/^https?:\/\//, ''),
                    apiName: this._portalConfig.apiName,
                    apiEndpointValue: providerConfig.apiEndpointValue,
                    defaultMappings: providerConfig.defaultMappings,
                    dataCache: dataCache,
                    portalConfig: this._portalConfig
                });

                // Reload field config (served from the session cache unless a
                // save invalidated it — see loadFieldMappingsFromAPI)
                await fieldMappingService.loadFieldMappingsFromAPI(eventId);

                // Account+Contact transfer mode is a Salesforce-only, per-event
                // opt-in (toggle in the Field Configurator, persisted on
                // fieldMappingService.transferMode). Only override
                // providerConfig.transferAdapter here — after the field config is
                // loaded, so transferMode reflects what's actually saved — and only
                // when the caller (HubSpot/Dynamics) hasn't already supplied its own
                // transferAdapter, which always wins.
                if (providerConfig.apiEndpointValue === 'LeadSuccess_Event_API' &&
                    fieldMappingService.transferMode === 'account_contact' &&
                    !options.transferAdapter) {
                    providerConfig.transferAdapter = this._createAccountContactTransferAdapter();
                }

                // WinJS's navigator appends the new page fragment before removing
                // the old one, so rootElement can be detached by the time this
                // await resolves (page navigated away while this call was in
                // flight). Bail out rather than painting/caching on its behalf.
                if (!rootElement.isConnected) return;

                // --- Load LS_LeadReport data ---
                // OData only supports __next for first 2 pages; use $skip for full pagination.
                // Load first page only — remaining pages loaded via infinite scroll on scroll.
                // Fixed order so $skip pages neither overlap nor skip rows while new leads arrive.
                const buildEndpoint = (skip) => singleLeadId
                    ? `LS_LeadReportById?id='${singleLeadId}'&$format=json`
                    : `LS_LeadReport?$filter=EventId eq '${eventId}'&$orderby=KontaktViewId&$top=${pageSize}&$skip=${skip}&$format=json`;

                // How many contacts the list loads up front; 0 = all. The server caps a response at 100 rows.
                const LIMIT_STORAGE_KEY = 'crmExport.displayLimit';
                const LIMIT_OPTIONS = [100, 250, 500, 0];
                let displayLimit = parseInt(localStorage.getItem(LIMIT_STORAGE_KEY), 10);
                if (!LIMIT_OPTIONS.includes(displayLimit)) displayLimit = 100;
                const limitCount = () => displayLimit === 0 ? Infinity : displayLimit;
                let loadAborted = false;

                // Sequential pages from startSkip, one request at a time to keep the server load as today.
                // Returns null when the page was left; a cancelled run keeps what it already loaded.
                const fetchPages = async (startSkip, maxCount, onProgress) => {
                    let items = [];
                    let more = true;
                    while (more && items.length < maxCount) {
                        if (loadAborted) break;
                        const data = await this._callPortalODataAPI(buildEndpoint(startSkip + items.length));
                        if (!isCurrentRender()) return null;
                        const page = data?.d?.results || [];
                        items = items.concat(page);
                        more = !singleLeadId && page.length === pageSize;
                        if (onProgress) onProgress(items.length);
                    }
                    if (items.length > maxCount) {
                        items = items.slice(0, maxCount);
                        more = true;
                    }
                    return { items, hasMore: more };
                };

                // Total for the progress percentage; null when the server does not answer $inlinecount.
                // Asked once per render: the count is as slow as a whole page on large events.
                let totalCount;
                const fetchTotalCount = async () => {
                    if (totalCount !== undefined) return totalCount;
                    try {
                        const data = await this._callPortalODataAPI(
                            `LS_LeadReport?$filter=EventId eq '${eventId}'&$top=1&$inlinecount=allpages&$format=json`);
                        const n = parseInt(data?.d?.__count, 10);
                        totalCount = Number.isFinite(n) ? n : null;
                    } catch (e) {
                        totalCount = null;
                    }
                    return totalCount;
                };

                // LS_LeadReport can return the same row twice; each lead must appear once.
                const withoutDuplicates = (existing, incoming) => {
                    const seen = new Set(existing.map(i => i.Id));
                    return incoming.filter(i => !seen.has(i.Id) && seen.add(i.Id));
                };

                let allItems = [];
                let currentSkip = 0;
                let hasMorePages = false;
                const servedFromCache = !!cachedContacts;
                if (cachedContacts) {
                    // Same object references as the previous visit — local batch
                    // status updates stay visible; background refresh follows.
                    allItems = cachedContacts.items;
                    currentSkip = cachedContacts.skip;
                    hasMorePages = cachedContacts.hasMore;
                } else {
                    const firstData = await this._callPortalODataAPI(buildEndpoint(0));
                    if (!rootElement.isConnected) return;
                    const firstPage = firstData?.d?.results || [];
                    allItems = withoutDuplicates([], firstPage);
                    currentSkip = firstPage.length;
                    // More pages exist if we got a full page
                    hasMorePages = !singleLeadId && firstPage.length === pageSize;
                }

                // --- Fake data fallback for events with no contacts ---
                // DISABLED (urgent fix): this was showing 50 fake demo leads to
                // real clients whenever an event genuinely had 0 contacts,
                // with no way to tell demo rows from a real empty result.
                // Kept commented (not deleted) in case a future dev-only
                // gated version of this is wanted — do not silently re-enable
                // without an explicit flag guarding it.
                let isFakeData = false;
                /*
                const _fakeStatusKey = `sf_demo_export_status_${eventId}_${providerConfig.apiEndpointValue}`;
                if (allItems.length === 0 && window.fakeDataGenerator) {
                    isFakeData = true;

                    // Build a reverse map: sfFieldName → odataFieldName from customLabels
                    // e.g. { 'LastName': 'Nachname', 'FirstName': 'Vorname', ... }
                    const customLabels = fieldMappingService?.customLabels || {};
                    const sfToOdata = {};
                    for (const [odataField, sfField] of Object.entries(customLabels)) {
                        sfToOdata[sfField] = odataField;
                    }

                    // SF fields that fakeDataGenerator can produce (State excluded — SF picklist fails with German values)
                    const FAKE_SF_FIELDS = ['LastName', 'FirstName', 'Company', 'Email', 'Phone', 'MobilePhone',
                        'Title', 'Street', 'City', 'PostalCode', 'Country', 'Description'];

                    let savedFakeStatuses = {};
                    try { savedFakeStatuses = JSON.parse(localStorage.getItem(_fakeStatusKey) || '{}'); } catch (e) {}

                    for (let i = 0; i < 50; i++) {
                        const result = window.fakeDataGenerator.fillEmptyFields({}, FAKE_SF_FIELDS);
                        const sfData = result.data;

                        // Build item using OData field names (as keys) so isFieldActive() matches
                        const item = {};
                        for (const sfField of FAKE_SF_FIELDS) {
                            const odataField = sfToOdata[sfField] || sfField; // fallback to SF name if no mapping
                            item[odataField] = sfData[sfField];
                        }

                        item.Id = `00000000-0000-0000-0000-${String(i + 1).padStart(12, '0')}`;
                        const saved = savedFakeStatuses[item.Id] || {};
                        item.LastExportStatus = saved.LastExportStatus || '';
                        item.LastExportTimestamp = saved.LastExportTimestamp || '';
                        item.LastExportMessage = saved.LastExportMessage || '';
                        item.ExportAttempts = saved.ExportAttempts || '';
                        allItems.push(item);
                    }
                    console.log('[CRM Export] No contacts found — showing fake demo data');
                }
                */

                // Seed/update the session cache (never for demo data). Must use
                // the provider-scoped `dataCache` local (HubspotLeadLib._dataCache
                // for HubSpot, etc.) — not SalesforceLeadLib._dataCache directly,
                // or every non-Salesforce provider's writes land in the wrong Map
                // while reads (dataCache.get above) correctly check their own,
                // making this cache a permanent miss for those providers.
                if (!isFakeData) {
                    dataCache.set(contactsCacheKey, {
                        items: allItems, skip: currentSkip, hasMore: hasMorePages, savedAt: Date.now()
                    });
                }

                // --- Determine columns ---
                const EXPORT_STATUS_FIELDS = ['LastExportStatus', 'LastExportTimestamp', 'LastExportMessage', 'ExportAttempts'];
                // 'Id' is intentionally NOT hidden — user may activate it in CRM Settings (e.g. mapped to LS_LeadId__c)
                const HIDDEN_FIELDS = new Set(['__metadata', 'AttachmentIdList', 'EventId']);

                const hasFieldConfig = fieldMappingService?.fieldConfig?.config?.fields?.length > 0;

                const allODataColumns = allItems.length > 0
                    ? Object.keys(allItems[0]).filter(k => !HIDDEN_FIELDS.has(k))
                    : [];

                const exportStatusSet = new Set(EXPORT_STATUS_FIELDS);
                const REQUIRED_FIELDS = ['LastName', 'Company'];
                const requiredSet = new Set(REQUIRED_FIELDS);

                // For fake data: show all generated columns (no field config filtering)
                // For real data: filter by active fields if config exists
                const activeODataColumns = hasFieldConfig
                    ? allODataColumns.filter(col => exportStatusSet.has(col) || requiredSet.has(col) || fieldMappingService.isFieldActive(col))
                    : allODataColumns;

                // An active field must show as a column even if it's absent from the loaded
                // rows — e.g. system fields (CreatedById, …) that the fake-data generator
                // doesn't produce, or a field the first OData row happens not to carry.
                // Append any active configured field that isn't already a column.
                if (hasFieldConfig) {
                    const alreadyColumns = new Set(activeODataColumns);
                    const configFields = fieldMappingService?.fieldConfig?.config?.fields || [];
                    for (const f of configFields) {
                        if (f.active === true && f.fieldName
                            && !alreadyColumns.has(f.fieldName)
                            && !HIDDEN_FIELDS.has(f.fieldName)
                            && !exportStatusSet.has(f.fieldName)) {
                            activeODataColumns.push(f.fieldName);
                            alreadyColumns.add(f.fieldName);
                        }
                    }
                }

                // Active custom fields (not from OData, have fixed values)
                const activeCustomFields = (fieldMappingService?.customFields || [])
                    .filter(cf => cf.active === true && cf.sfFieldName);
                const customFieldColumns = activeCustomFields.map(cf => cf.sfFieldName);
                const customFieldValues = {};
                activeCustomFields.forEach(cf => { customFieldValues[cf.sfFieldName] = cf.value || ''; });

                const displayColumns = [...new Set([...EXPORT_STATUS_FIELDS, ...activeODataColumns, ...customFieldColumns])];

                const getColumnLabel = (col) => fieldMappingService?.customLabels?.[col] || col;

                // Filter inputs: exactly the active configured fields (same set as the
                // table's own columns) minus export-status bookkeeping fields — a filter
                // for a field the user hasn't activated in CRM Settings would filter on
                // data that isn't even shown, which is confusing. 'Id' is left in on
                // purpose (present in activeODataColumns only when the user explicitly
                // activated it, e.g. mapped to LS_LeadId__c for upsert).
                const activeFilterFields = activeODataColumns.filter(f => !exportStatusSet.has(f));

                // --- CRM connection check ---
                // `let` (not const): the connect/disconnect buttons refresh this in place
                // via refreshSfStatusBar() instead of re-rendering the whole list, so the
                // already-loaded contacts and the infinite-scroll state are preserved.
                // Provider-parameterized: uses providerConfig.crmAdapter's checkConnection()
                // when supplied (any registered provider), falling back to Salesforce's own
                // silent check for existing callers that don't pass a crmAdapter.
                let sfStatus = providerConfig.crmAdapter
                    ? await providerConfig.crmAdapter.checkConnection()
                    : await this._checkSfConnectionSilent();

                // --- Build CSS + HTML ---
                const STICKY_COL_LEFT = 52; // left offset: 32px checkbox + 20px dot column
                const colHeaders = displayColumns.map((col, i) => {
                    const label = getColumnLabel(col);
                    if (i === 0) return `<th class="sf-cl-th sf-cl-th-first-data" style="position:sticky;left:${STICKY_COL_LEFT}px;z-index:3;background:var(--sf-table-header-bg);">${esc(label)}</th>`;
                    return `<th class="sf-cl-th">${esc(label)}</th>`;
                }).join('');

                const filterHTML = activeFilterFields.map(col => {
                    const inputType = isDateCol(col) ? 'date' : 'text';
                    return `<div class="sf-cl-fg">
                        <input class="sf-cl-filter-input" id="sf-cl-fi-${esc(col)}" data-col="${esc(col)}"
                            type="${inputType}" placeholder=" " />
                        <label for="sf-cl-fi-${esc(col)}">${esc(getColumnLabel(col))}</label>
                    </div>`;
                }).join('');

                // CRM connection status card (same design as CRM Settings)
                const sfDisplayName = sfStatus.userInfo || `${providerConfig.providerLabel} User`;
                const providerIconClass = _providerIconClass(providerConfig.apiEndpointValue);
                const sfBtnHtml = `
                    <div class="sf-cl-status-wrap">
                        <button id="sf-cl-disconnect-btn" class="sf-cl-btn-disconnect" style="display:${sfStatus.connected ? 'flex' : 'none'};">${_t('sforce.btnDisconnect', 'Disconnect')}</button>
                        <button id="sf-cl-connect-btn" class="sf-cl-btn-connect" style="display:${sfStatus.connected ? 'none' : 'flex'};"><i class="${providerIconClass}" aria-hidden="true"></i> Connect ${esc(providerConfig.providerLabel)}</button>
                    </div>`;

                if (!rootElement.isConnected) return;
                rootElement.innerHTML = `
                    <div class="sf-cl-wrap">
                        <div class="sf-cl-page-header" id="sf-cl-page-header">
                            <div class="sf-cl-page-header__main">
                                <div class="sf-cl-page-header__icon sf-cl-page-header__icon--logo"><i class="${providerIconClass}" aria-hidden="true"></i></div>
                                <div class="sf-cl-page-header__text">
                                    <h1 class="sf-cl-page-header__title">${_t('crmExport.pageTitle', 'CRM Batch Export')}</h1>
                                    <div class="sf-cl-page-header__sub">
                                        <span>${esc(providerConfig.providerLabel)}</span>
                                        <span class="sf-cl-page-header__dot">&middot;</span>
                                        <span id="sf-cl-status-dot" class="sf-cl-status-dot${sfStatus.connected ? ' connected' : ''}"></span>
                                        <span id="sf-cl-status-text" class="sf-cl-status-text${sfStatus.connected ? ' connected' : ''}">${sfStatus.connected ? _t('sforce.statusConnected', 'Connected') : _t('sforce.statusDisconnected', 'Disconnected')}</span>
                                        <span id="sf-cl-user-section" class="sf-cl-user-section${sfStatus.connected ? ' visible' : ''}">
                                            <span class="sf-cl-page-header__dot">|</span>
                                            <span id="sf-cl-user-name" class="sf-cl-user-name">${sfStatus.connected ? esc(sfDisplayName) : ''}</span>
                                        </span>
                                    </div>
                                </div>
                            </div>
                            ${sfBtnHtml}
                        </div>
                        <div class="sf-cl-toolbar">
                            <button class="sf-cl-btn sf-cl-btn-batch" id="sf-cl-batch-btn" disabled><i class="fa-solid fa-play" aria-hidden="true"></i> ${_t('crmExport.startBatchTransfer', 'Start Batch Transfer')} <span class="sf-cl-btn-count" id="sf-cl-batch-count">0</span></button>
                            ${providerConfig.duplicateCheckAdapter ? `<button class="sf-cl-btn sf-cl-btn-dupcheck" id="sf-cl-dupcheck-btn" disabled><i class="fa-solid fa-layer-group" aria-hidden="true"></i> ${_t('crmExport.checkDuplicates', 'Check Duplicates')}</button>` : ''}
                            <button class="sf-cl-btn sf-cl-btn-refresh" id="sf-cl-refresh-btn"><i class="fa-solid fa-rotate" aria-hidden="true"></i> ${_t('crmExport.btnRefresh', 'Refresh')}</button>
                            ${providerConfig.duplicateCheckAdapter ? `
                            <label class="sf-cl-dupcheck-exclude" id="sf-cl-dupcheck-bar" style="display:none;">
                                <input type="checkbox" id="sf-cl-dupcheck-exclude-cb" />
                                <i class="fa-solid fa-circle-xmark sf-cl-dupcheck-exclude__icon" aria-hidden="true"></i>
                                <span id="sf-cl-dupcheck-exclude-label">${_t('crmExport.excludeAlreadySynced', 'Exclude already-in-{0}').replace('{0}', esc(providerConfig.providerLabel))}</span>
                            </label>` : ''}
                            ${activeFilterFields.length > 0 ? `
                            <button class="sf-cl-btn sf-cl-btn-toggle" id="sf-cl-filter-btn" title="${_t('crmExport.toggleFilters', 'Toggle Filters')}">
                                <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                                    <line x1="12" y1="5" x2="12" y2="19"></line>
                                    <line x1="5" y1="12" x2="19" y2="12"></line>
                                </svg>
                            </button>` : ''}
                            <div class="sf-cl-status-filter" id="sf-cl-status-filter">
                                <span class="sf-cl-filter-label">${_t('crmExport.filterCompleteness', 'Completeness:')}</span>
                                <select id="sf-cl-completeness-select" aria-label="${_t('crmExport.filterAllComplete', 'All Leads')}">
                                    <option value="">${_t('crmExport.filterAllComplete', 'All Leads')}</option>
                                    <option value="vollstaendig">${_t('crmExport.filterComplete', 'Complete Leads')}</option>
                                    <option value="unvollstaendig">${_t('crmExport.filterIncomplete', 'Incomplete Leads')}</option>
                                </select>
                            </div>
                            ${singleLeadId ? '' : `
                            <div class="sf-cl-status-filter">
                                <label class="sf-cl-filter-label" for="sf-cl-limit-select">${_t('crmExport.showCount', 'Show:')}</label>
                                <select id="sf-cl-limit-select">
                                    ${LIMIT_OPTIONS.map(n => `<option value="${n}"${n === displayLimit ? ' selected' : ''}>${n === 0 ? _t('crmExport.showAll', 'All') : n}</option>`).join('')}
                                </select>
                            </div>`}
                            <span class="sf-cl-count" id="sf-cl-count">${allItems.length} ${_t('crmExport.contacts', 'contacts')}</span>
                            <span class="sf-cl-load-progress" id="sf-cl-load-progress" style="display:none;" role="status">
                                <span class="sf-progress sf-cl-load-progress__track" id="sf-cl-load-progress-track" role="progressbar" aria-valuemin="0" aria-valuemax="100"><span class="sf-progress__bar" id="sf-cl-load-progress-fill"></span></span>
                                <span class="sf-cl-load-progress__text" id="sf-cl-load-progress-text"></span>
                                <button type="button" class="sf-btn sf-btn--secondary sf-btn--sm" id="sf-cl-load-cancel">${_t('crmExport.cancelLoading', 'Cancel')}</button>
                            </span>
                            ${isFakeData ? `<span class="sf-pill sf-pill--warning sf-pill--xs"><i class="fa-solid fa-flask" aria-hidden="true"></i> ${_t('crmExport.demoData', 'Demo Data')}</span>` : ''}
                        </div>
                        ${(() => {
                            // QA 05.10: these cards used to always paint hardcoded "0"
                            // on first render and only got their real values once
                            // updateStatusPillCounts() ran right after - a brief but
                            // misleading all-zero flash on every load. allItems is
                            // already in hand at this point (this isn't an async gap,
                            // just render-order), so compute the real initial counts
                            // here instead of writing a placeholder. Mirrors
                            // updateStatusPillCounts()'s own counting logic below -
                            // keep both in sync if that logic changes.
                            let initialEmpty = 0, initialSuccess = 0, initialFailed = 0, initialDup = 0;
                            allItems.forEach(item => {
                                const s = (item.LastExportStatus || '').toLowerCase();
                                if (!s) initialEmpty++;
                                else if (s === 'success') initialSuccess++;
                                else if (s === 'failed') initialFailed++;
                                else if (s === 'duplicate') initialDup++;
                            });
                            return `
                        <div class="sf-cl-stat-cards" id="sf-cl-stat-cards" role="group" aria-label="${_t('crmExport.filterStatus', 'Status filter')}">
                            <button type="button" class="sf-cl-stat-card active" data-status="">
                                <div class="sf-cl-stat-card__text">
                                    <div class="sf-cl-stat-card__label">${_t('crmExport.filterAll', 'All')}</div>
                                    <div class="sf-cl-stat-card__sub">${_t('crmExport.cardAllSub', 'Total leads')}</div>
                                </div>
                                <div class="sf-cl-stat-card__value" id="sf-cl-pill-all-count">${allItems.length}</div>
                            </button>
                            <button type="button" class="sf-cl-stat-card card-empty" data-status="__empty">
                                <div class="sf-cl-stat-card__text">
                                    <div class="sf-cl-stat-card__label">${_t('crmExport.filterNotExported', 'Not exported')}</div>
                                    <div class="sf-cl-stat-card__sub">${_t('crmExport.cardNotExportedSub', 'Pending export')}</div>
                                </div>
                                <div class="sf-cl-stat-card__value" id="sf-cl-pill-empty-count">${initialEmpty}</div>
                            </button>
                            <button type="button" class="sf-cl-stat-card card-success" data-status="success">
                                <div class="sf-cl-stat-card__text">
                                    <div class="sf-cl-stat-card__label">${_t('crmExport.filterSuccess', 'Success')}</div>
                                    <div class="sf-cl-stat-card__sub">${_t('crmExport.cardSuccessSub', 'Exported successfully')}</div>
                                </div>
                                <div class="sf-cl-stat-card__value" id="sf-cl-pill-success-count">${initialSuccess}</div>
                            </button>
                            <button type="button" class="sf-cl-stat-card card-failed" data-status="failed">
                                <div class="sf-cl-stat-card__text">
                                    <div class="sf-cl-stat-card__label">${_t('crmExport.filterFailed', 'Failed')}</div>
                                    <div class="sf-cl-stat-card__sub">${_t('crmExport.cardFailedSub', 'Export errors')}</div>
                                </div>
                                <div class="sf-cl-stat-card__value" id="sf-cl-pill-failed-count">${initialFailed}</div>
                            </button>
                            <button type="button" class="sf-cl-stat-card card-dup" data-status="duplicate">
                                <div class="sf-cl-stat-card__text">
                                    <div class="sf-cl-stat-card__label">${_t('crmExport.filterDuplicate', 'Duplicate')}</div>
                                    <div class="sf-cl-stat-card__sub">${_t('crmExport.cardDupSub', 'Rejected as duplicate')}</div>
                                </div>
                                <div class="sf-cl-stat-card__value" id="sf-cl-pill-dup-count">${initialDup}</div>
                            </button>`;
                        })()}
                            ${providerConfig.duplicateCheckAdapter ? `
                            <button type="button" class="sf-cl-stat-card card-alreadyin" id="sf-cl-pill-alreadyin" data-status="__alreadyin" style="display:none;">
                                <div class="sf-cl-stat-card__text">
                                    <div class="sf-cl-stat-card__label">${_t('crmExport.filterAlreadyIn', 'Already in {0}').replace('{0}', esc(providerConfig.providerLabel))}</div>
                                    <div class="sf-cl-stat-card__sub">${_t('crmExport.cardAlreadyInSub', 'Detected by Check Duplicates')}</div>
                                </div>
                                <div class="sf-cl-stat-card__value" id="sf-cl-pill-alreadyin-count">0</div>
                            </button>` : ''}
                            ${providerConfig.duplicateCheckAdapter ? `
                            <button type="button" class="sf-cl-stat-card card-emailconflict" id="sf-cl-pill-emailconflict" data-status="__emailconflict" style="display:none;">
                                <div class="sf-cl-stat-card__text">
                                    <div class="sf-cl-stat-card__label">${_t('crmExport.filterEmailConflict', 'Email conflict')}</div>
                                    <div class="sf-cl-stat-card__sub">${_t('crmExport.cardEmailConflictSub', 'Owned by another contact')}</div>
                                </div>
                                <div class="sf-cl-stat-card__value" id="sf-cl-pill-emailconflict-count">0</div>
                            </button>` : ''}
                        </div>
                        <div class="sf-cl-filter-bar" id="sf-cl-filter-bar">
                            ${filterHTML}
                            <div class="sf-cl-filter-group">
                                <label class="sf-cl-filter-label">${_t('crmExport.filterDateVon', 'Erfassungsdatum Von')}</label>
                                <input type="date" class="sf-cl-filter-input" id="sf-cl-date-von" />
                            </div>
                            <div class="sf-cl-filter-group">
                                <label class="sf-cl-filter-label">${_t('crmExport.filterDateBis', 'Bis')}</label>
                                <input type="date" class="sf-cl-filter-input" id="sf-cl-date-bis" />
                            </div>
                            <div class="sf-cl-filter-actions">
                                <button class="sf-cl-btn-apply" id="sf-cl-apply-btn">${_t('crmExport.btnApplyFilters', 'Apply Filters')}</button>
                                <button class="sf-cl-btn-reset" id="sf-cl-reset-btn" disabled>${_t('crmExport.btnResetFilters', 'Reset Filters')}</button>
                            </div>
                        </div>
                        <div id="sf-cl-filter-hint" class="sf-cl-filter-hint" style="display:none;" role="status">
                            <i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i> <span id="sf-cl-filter-hint-text"></span>
                        </div>
                        <div class="sf-cl-table-wrap">
                            <table class="sf-cl-table" id="sf-cl-table">
                                <thead>
                                    <tr>
                                        <th class="sf-cl-th sf-cl-th-sticky" style="width:32px;left:0;">
                                            <input type="checkbox" id="sf-cl-select-all" title="${_t('crmExport.selectAll', 'Select all')}" />
                                        </th>
                                        <th class="sf-cl-th" style="width:20px;position:sticky;left:32px;z-index:3;background:var(--sf-table-header-bg);"></th>
                                        <th class="sf-cl-th" style="width:96px;text-align:center;">${_t('crmExport.colAction', 'Action')}</th>
                                        <th class="sf-cl-th" style="width:55px;text-align:center;">${_t('crmExport.colAttachments', 'Attach.')}</th>
                                        ${colHeaders}
                                    </tr>
                                </thead>
                                <tbody id="sf-cl-tbody"></tbody>
                            </table>
                            <div id="sf-cl-empty" class="sf-cl-empty" style="display:none;">${_t('crmExport.noContactsFound', 'No contacts found.')}</div>
                        </div>
                    </div>`;

                // --- Fix parent layout: make .contentarea a flex column so we fill remaining height ---
                const contentArea = rootElement.closest('.contentarea');
                if (contentArea) {
                    contentArea.style.display = 'flex';
                    contentArea.style.flexDirection = 'column';
                    contentArea.style.overflow = 'hidden';
                }
                const contentRecord = rootElement.closest('.content-record');
                if (contentRecord) {
                    contentRecord.style.flex = '1';
                    contentRecord.style.minHeight = '0';
                    contentRecord.style.display = 'flex';
                    contentRecord.style.flexDirection = 'column';
                }
                rootElement.style.flex = '1';
                rootElement.style.minHeight = '0';
                rootElement.style.display = 'flex';
                rootElement.style.flexDirection = 'column';

                // --- Render rows ---
                const renderRows = (items) => {
                    const tbody = rootElement.querySelector('#sf-cl-tbody');
                    if (!tbody) return; // rootElement was torn down (e.g. navigated away) mid-render
                    const emptyEl = rootElement.querySelector('#sf-cl-empty');
                    const countEl = rootElement.querySelector('#sf-cl-count');

                    tbody.innerHTML = items.map(item => {
                        const exportStatus = item.LastExportStatus || '';
                        const rowClass = getRowClass(exportStatus);
                        // A "Check Duplicates" result (pre-flight) takes visual priority
                        // over a stale post-transfer export status — it's the more
                        // actionable/current information for a row not yet transferred.
                        const dupCheckResult = dupCheckStatusByLeadId.get(item.Id);
                        let dotClass, dotTitle;
                        if (dupCheckResult === 'synced') {
                            dotClass = 'dot-synced';
                            dotTitle = _t('crmExport.dupCheckSynced', 'Already in {0}').replace('{0}', providerConfig.providerLabel);
                        } else if (dupCheckResult === 'email_conflict') {
                            dotClass = 'dot-email-conflict';
                            dotTitle = _t('crmExport.dupCheckEmailConflict', 'Email already used by a different contact');
                        } else {
                            dotClass = getExportDotClass(exportStatus);
                            dotTitle = exportStatus;
                        }
                        // Initials avatar in front of the first visible column, same
                        // "FI".substring(0,2) pattern already used for user/lead
                        // avatars elsewhere in this file — a quick visual anchor per
                        // row, especially useful once many rows share a last name.
                        const rowDisplayName = this.getLeadDisplayName(item);
                        const rowInitials = rowDisplayName === 'Unknown Lead' ? '?' :
                            rowDisplayName.split(' ').map(n => n[0]).join('').substring(0, 2).toUpperCase();
                        const cells = displayColumns.map((col, i) => {
                            const cellValue = item[col] !== undefined ? item[col] : (customFieldValues[col] || '');
                            if (i === 0) return `<td class="sf-cl-td sf-cl-td-first-data" style="position:sticky;left:${STICKY_COL_LEFT}px;z-index:1;background:inherit;"><span class="sf-avatar" style="margin-right:8px;" aria-hidden="true">${esc(rowInitials)}</span>${esc(formatCell(col, cellValue))}</td>`;
                            return `<td class="sf-cl-td">${esc(formatCell(col, cellValue))}</td>`;
                        }).join('');
                        const attachIds = (item.AttachmentIdList || '').split(',').filter(s => s.trim());
                        const attachCount = attachIds.length;
                        const attachCell = attachCount > 0
                            ? `<td class="sf-cl-td" style="text-align:center;"><button class="sf-cl-attach-badge" data-attach-ids="${esc(item.AttachmentIdList || '')}" data-lead-name="${esc(item.LastName || item.Company || item.Id || '')}" title="${_t('crmExport.viewAttachments', 'View attachments')}" aria-label="${_t('crmExport.viewAttachments', 'View attachments')} (${attachCount})"><i class="fa-solid fa-paperclip" aria-hidden="true"></i> ${attachCount}</button></td>`
                            : `<td class="sf-cl-td" style="text-align:center;color:var(--ColorLabel);">—</td>`;
                        const viewBtn = `<button class="sf-cl-edit-btn sf-cl-view-btn" data-lead-id="${esc(item.Id)}" title="${_t('crmExport.viewLead', 'View details')}" aria-label="${_t('crmExport.viewLead', 'View details')}"><i class="fa-regular fa-eye" aria-hidden="true"></i></button>`;
                        const editBtn = item.KontaktViewId
                            ? `<button class="sf-cl-edit-btn" data-kontakt-view-id="${esc(item.KontaktViewId)}" title="${_t('crmExport.editContact', 'Edit')}" aria-label="${_t('crmExport.editContact', 'Edit')}"><i class="fa-solid fa-pen" aria-hidden="true"></i></button>`
                            : '';
                        const retryBtn = exportStatus.toLowerCase() === 'failed'
                            ? `<button class="sf-cl-edit-btn sf-cl-retry-btn" data-lead-id="${esc(item.Id)}" title="${_t('crmExport.retryTransfer', 'Retry transfer')}" aria-label="${_t('crmExport.retryTransfer', 'Retry transfer')}"><i class="fa-solid fa-rotate-right" aria-hidden="true"></i></button>`
                            : '';
                        const editCell = `<td class="sf-cl-td" style="text-align:center;white-space:nowrap;">${viewBtn}${retryBtn}${editBtn}</td>`;
                        return `<tr class="sf-cl-row ${rowClass}" data-lead-id="${esc(item.Id)}">
                            <td class="sf-cl-td sf-cl-td-sticky"><input type="checkbox" class="sf-cl-row-cb" /></td>
                            <td class="sf-cl-td sf-cl-td-first-data" style="text-align:center;position:sticky;left:32px;z-index:1;background:var(--Window);">
                                ${dotClass ? `<span class="sf-export-badge-dot ${dotClass}" title="${esc(dotTitle)}"></span>` : ''}
                            </td>
                            ${editCell}
                            ${attachCell}
                            ${cells}
                        </tr>`;
                    }).join('');

                    emptyEl.style.display = items.length === 0 ? 'block' : 'none';
                    const totalLabel = hasMorePages ? `${allItems.length}+` : `${allItems.length}`;
                    if (countEl) countEl.textContent = `${items.length} / ${totalLabel} ${_t('crmExport.contacts', 'contacts')}`;

                    // Filtering is in-memory over the already-loaded pages. When a filter is
                    // active and more pages remain unloaded, warn the user that matches in
                    // not-yet-scrolled pages are not shown — otherwise a missing contact looks
                    // like "not found" when it is simply not loaded yet.
                    const hint = rootElement.querySelector('#sf-cl-filter-hint');
                    const hintText = rootElement.querySelector('#sf-cl-filter-hint-text');
                    if (hint && hintText) {
                        if (isAnyFilterActive() && hasMorePages) {
                            hintText.textContent = `${_t('crmExport.filterPartialWarning', 'Filtering only the loaded contacts — scroll down to load and include more.')} (${allItems.length}${hasMorePages ? '+' : ''})`;
                            hint.style.display = 'block';
                        } else {
                            hint.style.display = 'none';
                        }
                    }
                    updateBatchBtn();
                };

                // True when any text/date filter or status/completeness filter is set.
                const isAnyFilterActive = () => {
                    if (activeStatusFilter !== '' || activeCompleteFilter !== '') return true;
                    return [...rootElement.querySelectorAll('.sf-cl-filter-input')].some(i => i.value.trim() !== '');
                };

                // Append new rows to existing tbody (used by infinite scroll)
                const appendRows = (items) => {
                    const tbody = rootElement.querySelector('#sf-cl-tbody');
                    if (!tbody) return; // rootElement was torn down (e.g. navigated away) mid-scroll
                    const countEl = rootElement.querySelector('#sf-cl-count');
                    tbody.insertAdjacentHTML('beforeend', items.map(item => {
                        const exportStatus = item.LastExportStatus || '';
                        const rowClass = getRowClass(exportStatus);
                        const dotClass = getExportDotClass(exportStatus);
                        const rowDisplayName = this.getLeadDisplayName(item);
                        const rowInitials = rowDisplayName === 'Unknown Lead' ? '?' :
                            rowDisplayName.split(' ').map(n => n[0]).join('').substring(0, 2).toUpperCase();
                        const cells = displayColumns.map((col, i) => {
                            const cellValue = item[col] !== undefined ? item[col] : (customFieldValues[col] || '');
                            if (i === 0) return `<td class="sf-cl-td sf-cl-td-first-data" style="position:sticky;left:${STICKY_COL_LEFT}px;z-index:1;background:inherit;"><span class="sf-avatar" style="margin-right:8px;" aria-hidden="true">${esc(rowInitials)}</span>${esc(formatCell(col, cellValue))}</td>`;
                            return `<td class="sf-cl-td">${esc(formatCell(col, cellValue))}</td>`;
                        }).join('');
                        const attachIds = (item.AttachmentIdList || '').split(',').filter(s => s.trim());
                        const attachCount = attachIds.length;
                        const attachCell = attachCount > 0
                            ? `<td class="sf-cl-td" style="text-align:center;"><button class="sf-cl-attach-badge" data-attach-ids="${esc(item.AttachmentIdList || '')}" data-lead-name="${esc(item.LastName || item.Company || item.Id || '')}" title="${_t('crmExport.viewAttachments', 'View attachments')}" aria-label="${_t('crmExport.viewAttachments', 'View attachments')} (${attachCount})"><i class="fa-solid fa-paperclip" aria-hidden="true"></i> ${attachCount}</button></td>`
                            : `<td class="sf-cl-td" style="text-align:center;color:var(--ColorLabel);">—</td>`;
                        const viewBtn = `<button class="sf-cl-edit-btn sf-cl-view-btn" data-lead-id="${esc(item.Id)}" title="${_t('crmExport.viewLead', 'View details')}" aria-label="${_t('crmExport.viewLead', 'View details')}"><i class="fa-regular fa-eye" aria-hidden="true"></i></button>`;
                        const editBtn = item.KontaktViewId
                            ? `<button class="sf-cl-edit-btn" data-kontakt-view-id="${esc(item.KontaktViewId)}" title="${_t('crmExport.editContact', 'Edit')}" aria-label="${_t('crmExport.editContact', 'Edit')}"><i class="fa-solid fa-pen" aria-hidden="true"></i></button>`
                            : '';
                        const retryBtn = exportStatus.toLowerCase() === 'failed'
                            ? `<button class="sf-cl-edit-btn sf-cl-retry-btn" data-lead-id="${esc(item.Id)}" title="${_t('crmExport.retryTransfer', 'Retry transfer')}" aria-label="${_t('crmExport.retryTransfer', 'Retry transfer')}"><i class="fa-solid fa-rotate-right" aria-hidden="true"></i></button>`
                            : '';
                        const editCell = `<td class="sf-cl-td" style="text-align:center;white-space:nowrap;">${viewBtn}${retryBtn}${editBtn}</td>`;
                        return `<tr class="sf-cl-row ${rowClass}" data-lead-id="${esc(item.Id)}">
                            <td class="sf-cl-td sf-cl-td-sticky"><input type="checkbox" class="sf-cl-row-cb" /></td>
                            <td class="sf-cl-td sf-cl-td-first-data" style="text-align:center;position:sticky;left:32px;z-index:1;background:var(--Window);">
                                ${dotClass ? `<span class="sf-export-badge-dot ${dotClass}" title="${esc(exportStatus)}"></span>` : ''}
                            </td>
                            ${editCell}
                            ${attachCell}
                            ${cells}
                        </tr>`;
                    }).join(''));
                    const totalLabel = hasMorePages ? `${allItems.length}+` : `${allItems.length}`;
                    const visibleRows = rootElement.querySelectorAll('#sf-cl-tbody tr').length;
                    if (countEl) countEl.textContent = `${visibleRows} / ${totalLabel} ${_t('crmExport.contacts', 'contacts')}`;
                    updateBatchBtn();
                };

                const updateBatchBtn = () => {
                    const batchBtn = rootElement.querySelector('#sf-cl-batch-btn');
                    if (!batchBtn) return;
                    const checked = rootElement.querySelectorAll('.sf-cl-row-cb:checked');
                    // Disable unless connected AND at least one row is selected AND this
                    // provider actually supports batch transfer yet (see providerConfig.
                    // supportsBatchTransfer — Salesforce's Lead-object/__c-suffix transfer
                    // logic isn't generalized for other providers yet).
                    batchBtn.disabled = !providerConfig.supportsBatchTransfer || !sfStatus.connected || checked.length === 0;
                    batchBtn.title = !providerConfig.supportsBatchTransfer
                        ? `Batch transfer isn't available for ${providerConfig.providerLabel} yet`
                        : (sfStatus.connected ? '' : `Connect to ${providerConfig.providerLabel} first`);
                    const batchCount = rootElement.querySelector('#sf-cl-batch-count');
                    if (batchCount) batchCount.textContent = checked.length;
                    updateDupCheckBtn();
                };

                // Same gating as updateBatchBtn, but keyed on
                // duplicateCheckAdapter instead of supportsBatchTransfer — a
                // provider with no batch-check endpoint never rendered this
                // button in the first place (see the toolbar HTML above), so
                // this is a no-op for Salesforce/Dynamics today.
                const updateDupCheckBtn = () => {
                    const dupBtn = rootElement.querySelector('#sf-cl-dupcheck-btn');
                    if (!dupBtn) return;
                    const checked = rootElement.querySelectorAll('.sf-cl-row-cb:checked');
                    dupBtn.disabled = !sfStatus.connected || checked.length === 0;
                    dupBtn.title = sfStatus.connected ? '' : `Connect to ${providerConfig.providerLabel} first`;
                };

                // Re-check the CRM connection and update ONLY the status bar + batch
                // button. Used by the connect/disconnect buttons so the loaded contacts
                // and the infinite-scroll state (allItems / currentSkip / observer) stay
                // intact — the connection state never affects the contact list itself.
                const refreshSfStatusBar = async () => {
                    sfStatus = providerConfig.crmAdapter
                        ? await providerConfig.crmAdapter.checkConnection()
                        : await this._checkSfConnectionSilent();
                    const dot         = rootElement.querySelector('#sf-cl-status-dot');
                    const statusText  = rootElement.querySelector('#sf-cl-status-text');
                    const userSection = rootElement.querySelector('#sf-cl-user-section');
                    const userName    = rootElement.querySelector('#sf-cl-user-name');
                    const connectBtn  = rootElement.querySelector('#sf-cl-connect-btn');
                    const disconnect  = rootElement.querySelector('#sf-cl-disconnect-btn');

                    const connected = !!sfStatus.connected;
                    const name = sfStatus.userInfo || `${providerConfig.providerLabel} User`;

                    if (dot)        dot.classList.toggle('connected', connected);
                    if (statusText) {
                        statusText.classList.toggle('connected', connected);
                        statusText.textContent = connected
                            ? _t('sforce.statusConnected', 'Connected')
                            : _t('sforce.statusDisconnected', 'Disconnected');
                    }
                    if (userSection) userSection.classList.toggle('visible', connected);
                    if (userName)    userName.textContent = connected ? name : '';
                    if (disconnect)  disconnect.style.display = connected ? 'flex' : 'none';
                    if (connectBtn)  connectBtn.style.display = connected ? 'none' : 'flex';

                    updateBatchBtn();
                };

                let activeStatusFilter = ''; // '' = All, '__empty' = not exported, 'success', 'failed', 'duplicate', '__alreadyin'
                let activeCompleteFilter = ''; // '' = Alle, 'vollstaendig', 'unvollstaendig'
                // Results from "Check Duplicates" (pre-flight, HubSpot only) — kept
                // separate from LastExportStatus (a post-transfer, provider-agnostic
                // column) so the two never conflate. Keyed by lead Id, value is
                // 'synced' | 'email_conflict'. Persists across re-renders/filtering
                // (renderRows reads it) and drives the "Already in {CRM}" pill.
                const dupCheckStatusByLeadId = new Map();

                const extractTimestamp = (odataDate) => {
                    const m = String(odataDate || '').match(/\/Date\((\d+)\)\//);
                    return m ? parseInt(m[1]) : null;
                };

                const updateStatusPillCounts = () => {
                    // '__alreadyin' = synced only (same ls_lead_id already in
                    // the CRM — a re-transfer just updates it, no real risk).
                    // '__emailconflict' is tracked separately since it means
                    // a DIFFERENT contact already owns that email — a real
                    // collision, not just "already sent", and worth
                    // surfacing on its own rather than folding it into the
                    // same count.
                    const counts = { '': allItems.length, '__empty': 0, 'success': 0, 'failed': 0, 'duplicate': 0, '__alreadyin': 0, '__emailconflict': 0 };
                    allItems.forEach(item => {
                        const s = (item.LastExportStatus || '').toLowerCase();
                        if (!s) counts['__empty']++;
                        else if (s === 'success') counts['success']++;
                        else if (s === 'failed') counts['failed']++;
                        else if (s === 'duplicate') counts['duplicate']++;
                        const dupStatus = dupCheckStatusByLeadId.get(item.Id);
                        if (dupStatus === 'synced') counts['__alreadyin']++;
                        else if (dupStatus === 'email_conflict') counts['__emailconflict']++;
                    });
                    const map = { '': '#sf-cl-pill-all-count', '__empty': '#sf-cl-pill-empty-count', 'success': '#sf-cl-pill-success-count', 'failed': '#sf-cl-pill-failed-count', 'duplicate': '#sf-cl-pill-dup-count', '__alreadyin': '#sf-cl-pill-alreadyin-count', '__emailconflict': '#sf-cl-pill-emailconflict-count' };
                    Object.entries(map).forEach(([key, sel]) => {
                        const el = rootElement.querySelector(sel);
                        if (el) el.textContent = counts[key];
                    });
                    const alreadyInPill = rootElement.querySelector('#sf-cl-pill-alreadyin');
                    if (alreadyInPill) alreadyInPill.style.display = counts['__alreadyin'] > 0 ? '' : 'none';
                    const emailConflictPill = rootElement.querySelector('#sf-cl-pill-emailconflict');
                    if (emailConflictPill) emailConflictPill.style.display = counts['__emailconflict'] > 0 ? '' : 'none';
                };

                const updateResetBtn = () => {
                    const resetBtn = rootElement.querySelector('#sf-cl-reset-btn');
                    if (!resetBtn) return;
                    const hasValue = [...rootElement.querySelectorAll('.sf-cl-filter-input')]
                        .some(i => i.value.trim() !== '');
                    const completenessVal = rootElement.querySelector('#sf-cl-completeness-select')?.value || '';
                    resetBtn.disabled = !hasValue && activeStatusFilter === '' && activeCompleteFilter === '' && completenessVal === '';
                };

                renderRows(allItems);
                updateStatusPillCounts();

                // Persists the loaded range so a return visit renders it instantly.
                const saveContactsCache = () => {
                    if (isFakeData) return;
                    dataCache.set(contactsCacheKey, {
                        items: allItems, skip: currentSkip, hasMore: hasMorePages, savedAt: Date.now()
                    });
                };

                // Re-renders the whole list, keeping checked rows and the scroll position.
                const rerenderKeepingState = () => {
                    const checkedIds = new Set([...rootElement.querySelectorAll('.sf-cl-row-cb:checked')]
                        .map(cb => cb.closest('tr')?.dataset.leadId).filter(Boolean));
                    const wrap = rootElement.querySelector('.sf-cl-table-wrap');
                    const scrollTop = wrap ? wrap.scrollTop : 0;

                    if (isAnyFilterActive()) {
                        applyFilters();
                    } else {
                        renderRows(allItems);
                    }
                    updateStatusPillCounts();

                    if (checkedIds.size > 0) {
                        rootElement.querySelectorAll('#sf-cl-tbody tr').forEach(tr => {
                            if (checkedIds.has(tr.dataset.leadId)) {
                                const cb = tr.querySelector('.sf-cl-row-cb');
                                if (cb) cb.checked = true;
                            }
                        });
                        updateBatchBtn();
                    }
                    if (wrap) wrap.scrollTop = scrollTop;
                };

                // Only one page load runs at a time (revalidation, display limit, scroll).
                let isLoadingMore = false;
                const tableWrap = rootElement.querySelector('.sf-cl-table-wrap');

                const loadMoreBtn = document.createElement('div');
                loadMoreBtn.style.cssText = 'padding:10px;text-align:center;';
                loadMoreBtn.innerHTML = `<button class="sf-btn sf-btn--secondary sf-btn--sm">${_t('crmExport.loadMore', 'Load more')}</button>`;
                tableWrap.appendChild(loadMoreBtn);

                const loader = document.createElement('div');
                loader.id = 'sf-cl-load-more';
                loader.style.cssText = 'display:none;padding:12px;text-align:center;';
                loader.innerHTML = `<span class="sf-spinner"></span>`;
                tableWrap.appendChild(loader);

                const sentinel = document.createElement('div');
                sentinel.id = 'sf-cl-sentinel';
                sentinel.style.cssText = 'height:1px;width:100%;';
                tableWrap.appendChild(sentinel);

                const updateLoadMoreUi = () => {
                    loadMoreBtn.style.display = hasMorePages && !isLoadingMore ? 'block' : 'none';
                    loader.style.display = isLoadingMore ? 'block' : 'none';
                };

                const progressEl = rootElement.querySelector('#sf-cl-load-progress');
                const progressTrack = rootElement.querySelector('#sf-cl-load-progress-track');
                const progressFill = rootElement.querySelector('#sf-cl-load-progress-fill');
                const progressText = rootElement.querySelector('#sf-cl-load-progress-text');
                const limitSelect = rootElement.querySelector('#sf-cl-limit-select');
                const cancelBtn = rootElement.querySelector('#sf-cl-load-cancel');
                const showProgress = (loaded, total, cancellable) => {
                    if (!progressEl || loadAborted) return;
                    progressEl.style.display = 'inline-flex';
                    if (cancelBtn) {
                        cancelBtn.style.display = cancellable ? '' : 'none';
                        cancelBtn.disabled = false;
                    }
                    const pct = total ? Math.min(100, Math.round(loaded / total * 100)) : null;
                    if (progressFill) progressFill.style.width = pct === null ? '' : `${pct}%`;
                    if (progressTrack) {
                        progressTrack.classList.toggle('sf-progress--indeterminate', pct === null);
                        if (pct === null) progressTrack.removeAttribute('aria-valuenow');
                        else progressTrack.setAttribute('aria-valuenow', String(pct));
                    }
                    if (progressText) {
                        progressText.textContent = pct === null
                            ? _t('crmExport.loadingCount', '{0} loaded…').replace('{0}', loaded)
                            : _t('crmExport.loadingProgress', '{0} / {1} loaded ({2}%)')
                                .replace('{0}', loaded).replace('{1}', total).replace('{2}', pct);
                    }
                };
                const hideProgress = () => {
                    if (progressEl) progressEl.style.display = 'none';
                };

                // Next block of 100, for the infinite scroll and the "Load more" button.
                const loadNextPage = async () => {
                    if (!hasMorePages || isLoadingMore) return;
                    isLoadingMore = true;
                    loadAborted = false;
                    updateLoadMoreUi();
                    try {
                        const result = await fetchPages(currentSkip, pageSize);
                        if (!result) return;
                        const added = withoutDuplicates(allItems, result.items);
                        allItems = allItems.concat(added);
                        currentSkip += result.items.length;
                        hasMorePages = result.hasMore;
                        saveContactsCache();
                        // A filter must be re-applied over all items, appending raw rows would bypass it.
                        if (isAnyFilterActive()) {
                            applyFilters();
                        } else {
                            appendRows(added);
                        }
                        updateStatusPillCounts();
                    } catch (e) {
                        console.error('[CRM Export] Load more error:', e);
                    } finally {
                        isLoadingMore = false;
                        if (rootElement.isConnected) updateLoadMoreUi();
                    }
                };

                // Loads until the chosen display limit is reached, then renders once.
                const loadUpToLimit = async () => {
                    const target = limitCount();
                    if (singleLeadId || !hasMorePages || allItems.length >= target || isLoadingMore) return;
                    isLoadingMore = true;
                    loadAborted = false;
                    updateLoadMoreUi();
                    if (limitSelect) limitSelect.disabled = true;
                    const alreadyLoaded = allItems.length;
                    showProgress(alreadyLoaded, null, true);
                    try {
                        const total = await fetchTotalCount();
                        if (!isCurrentRender()) return;
                        const shownTotal = total === null ? null : Math.min(total, target);
                        // The last page can overshoot the limit before fetchPages trims it.
                        const progress = (n) => showProgress(
                            shownTotal === null ? alreadyLoaded + n : Math.min(alreadyLoaded + n, shownTotal), shownTotal, true);
                        progress(0);
                        const result = await fetchPages(currentSkip, target - alreadyLoaded, progress);
                        if (!result) return;
                        allItems = allItems.concat(withoutDuplicates(allItems, result.items));
                        currentSkip += result.items.length;
                        hasMorePages = result.hasMore;
                        saveContactsCache();
                        rerenderKeepingState();
                    } catch (e) {
                        console.error('[CRM Export] Loading up to the display limit failed:', e);
                    } finally {
                        isLoadingMore = false;
                        if (rootElement.isConnected) {
                            hideProgress();
                            if (limitSelect) limitSelect.disabled = false;
                            updateLoadMoreUi();
                        }
                    }
                };

                // Background refresh of a cached list: the same range again, in pages of 100.
                const revalidateCachedList = async () => {
                    if (isLoadingMore) return;
                    isLoadingMore = true;
                    loadAborted = false;
                    try {
                        let freshItems, freshHasMore;
                        if (singleLeadId) {
                            const fresh = await this._callPortalODataAPI(buildEndpoint(0));
                            if (!isCurrentRender()) return;
                            freshItems = fresh?.d?.results || [];
                            freshHasMore = false;
                        } else {
                            const count = Math.max(allItems.length, pageSize);
                            // No cancel here: a partial refresh would replace the cached rows with fewer.
                            showProgress(0, count, false);
                            const result = await fetchPages(0, count, (n) => showProgress(Math.min(n, count), count, false));
                            if (!result) return;
                            freshItems = result.items;
                            freshHasMore = result.hasMore;
                        }
                        currentSkip = freshItems.length;
                        hasMorePages = freshHasMore;
                        allItems = withoutDuplicates([], freshItems);
                        // The display limit may have been lowered while the refresh ran.
                        if (allItems.length > limitCount()) {
                            allItems = allItems.slice(0, limitCount());
                            currentSkip = allItems.length;
                            hasMorePages = true;
                        }
                        saveContactsCache();
                        rerenderKeepingState();
                    } catch (e) {
                        console.warn('[CRM Export] Silent refresh failed, keeping cached view:', e);
                    } finally {
                        isLoadingMore = false;
                        if (rootElement.isConnected) {
                            hideProgress();
                            updateLoadMoreUi();
                        }
                    }
                };

                loadMoreBtn.querySelector('button').addEventListener('click', loadNextPage);

                // The request in flight cannot be interrupted, so the loop stops after the current page.
                if (cancelBtn) cancelBtn.addEventListener('click', () => {
                    loadAborted = true;
                    cancelBtn.disabled = true;
                    if (progressText) progressText.textContent = _t('crmExport.stoppingLoad', 'Stopping after the current page…');
                });

                if (limitSelect) {
                    limitSelect.addEventListener('change', () => {
                        displayLimit = parseInt(limitSelect.value, 10) || 0;
                        try { localStorage.setItem(LIMIT_STORAGE_KEY, String(displayLimit)); } catch (e) { /* storage unavailable */ }
                        const target = limitCount();
                        if (allItems.length > target) {
                            allItems = allItems.slice(0, target);
                            currentSkip = allItems.length;
                            hasMorePages = true;
                            saveContactsCache();
                            rerenderKeepingState();
                            updateLoadMoreUi();
                        } else {
                            loadUpToLimit();
                        }
                    });
                }

                const scrollObserver = new IntersectionObserver(async (entries) => {
                    if (!entries[0].isIntersecting) return;
                    // The observer can fire once more after clear() tore rootElement down.
                    if (!rootElement.isConnected) return;
                    await loadNextPage();
                }, { root: tableWrap, threshold: 0.1 });
                scrollObserver.observe(sentinel);
                rootElement._sfScrollObserver = scrollObserver;

                updateLoadMoreUi();
                (async () => {
                    if (servedFromCache) await revalidateCachedList();
                    if (isCurrentRender()) await loadUpToLimit();
                })();

                // --- Filter: apply (local, no re-fetch) ---
                const applyFilters = () => {
                    const filters = [];
                    // Only the text/column inputs carry data-col. The Von/Bis date inputs
                    // also have .sf-cl-filter-input but NO data-col and are handled by the
                    // dedicated date range below — including them here pushed {col: undefined}
                    // which made item[undefined] === undefined reject every row.
                    rootElement.querySelectorAll('.sf-cl-filter-input[data-col]').forEach(input => {
                        const col = input.dataset.col;
                        const val = input.value.trim();
                        if (!val) return;
                        filters.push({ col, val: val.toLowerCase(), isDate: isDateCol(col) });
                    });

                    const filtered = allItems.filter(item => {
                        // Text filters
                        const passText = filters.every(({ col, val, isDate }) => {
                            const cellValue = item[col];
                            if (cellValue == null || cellValue === '') return false;
                            if (isDate) return String(cellValue).includes(val);
                            return String(cellValue).toLowerCase().includes(val);
                        });
                        if (!passText) return false;
                        // Status filter
                        if (activeStatusFilter === '__alreadyin') {
                            if (dupCheckStatusByLeadId.get(item.Id) !== 'synced') return false;
                        } else if (activeStatusFilter === '__emailconflict') {
                            if (dupCheckStatusByLeadId.get(item.Id) !== 'email_conflict') return false;
                        } else if (activeStatusFilter === '__notalreadyin') {
                            if (dupCheckStatusByLeadId.has(item.Id)) return false;
                        } else if (activeStatusFilter !== '') {
                            const s = (item.LastExportStatus || '').toLowerCase();
                            if (activeStatusFilter === '__empty' && s) return false;
                            if (activeStatusFilter !== '__empty' && s !== activeStatusFilter) return false;
                        }
                        // Completeness filter
                        if (activeCompleteFilter === 'vollstaendig') {
                            if (item.IsIncomplete == 1 || item.QuestionnaireEmpty == 1 || item.QuestionnaireIncomplete == 1) return false;
                        } else if (activeCompleteFilter === 'unvollstaendig') {
                            if (!item.IsIncomplete && !item.QuestionnaireEmpty && !item.QuestionnaireIncomplete) return false;
                        }
                        // Date Von/Bis filter on SystemModstamp.
                        // "T00:00:00" forces LOCAL midnight — a bare "YYYY-MM-DD" parses as
                        // UTC midnight, which shifts the range by the timezone offset and
                        // wrongly excludes leads captured in the first/last hours of a day.
                        const vonVal = rootElement.querySelector('#sf-cl-date-von')?.value;
                        const bisVal = rootElement.querySelector('#sf-cl-date-bis')?.value;
                        if (vonVal || bisVal) {
                            const ts = extractTimestamp(item.SystemModstamp);
                            if (vonVal && (!ts || ts < new Date(vonVal + 'T00:00:00').getTime())) return false;
                            if (bisVal && (!ts || ts >= new Date(bisVal + 'T00:00:00').getTime() + 86400000)) return false;
                        }
                        return true;
                    });
                    renderRows(filtered);
                };

                // --- Events ---
                // Select All
                rootElement.querySelector('#sf-cl-select-all').addEventListener('change', (e) => {
                    rootElement.querySelectorAll('.sf-cl-row-cb').forEach(cb => cb.checked = e.target.checked);
                    updateBatchBtn();
                });

                // Row checkboxes
                rootElement.querySelector('#sf-cl-tbody').addEventListener('change', (e) => {
                    if (e.target.classList.contains('sf-cl-row-cb')) {
                        updateBatchBtn();
                        const allCbs = rootElement.querySelectorAll('.sf-cl-row-cb');
                        const checkedCbs = rootElement.querySelectorAll('.sf-cl-row-cb:checked');
                        const selectAll = rootElement.querySelector('#sf-cl-select-all');
                        selectAll.indeterminate = checkedCbs.length > 0 && checkedCbs.length < allCbs.length;
                        selectAll.checked = checkedCbs.length === allCbs.length && allCbs.length > 0;
                    }
                });

                // Show/Hide filters (toggle button with rotate animation)
                const filterBtn = rootElement.querySelector('#sf-cl-filter-btn');
                if (filterBtn) {
                    filterBtn.addEventListener('click', () => {
                        const bar = rootElement.querySelector('#sf-cl-filter-bar');
                        bar.classList.toggle('sf-cl-filter-visible');
                        filterBtn.classList.toggle('active');
                    });
                }

                // Filter inputs → enable Reset button
                const filterBar = rootElement.querySelector('#sf-cl-filter-bar');
                if (filterBar) {
                    filterBar.addEventListener('input', updateResetBtn);
                }

                // Apply button
                const applyBtn = rootElement.querySelector('#sf-cl-apply-btn');
                if (applyBtn) applyBtn.addEventListener('click', applyFilters);

                // Date range: apply immediately when a date is picked (no extra
                // Apply click needed — matches how the status pills behave)
                ['#sf-cl-date-von', '#sf-cl-date-bis'].forEach(sel => {
                    rootElement.querySelector(sel)?.addEventListener('change', () => {
                        applyFilters();
                        updateResetBtn();
                    });
                });

                // Status filter cards (data-status)
                rootElement.querySelector('#sf-cl-stat-cards')?.addEventListener('click', (e) => {
                    const pill = e.target.closest('[data-status]');
                    if (!pill) return;
                    activeStatusFilter = pill.dataset.status;
                    rootElement.querySelectorAll('[data-status]').forEach(p => p.classList.remove('active'));
                    pill.classList.add('active');
                    applyFilters();
                    updateResetBtn();
                });

                // Completeness dropdown
                rootElement.querySelector('#sf-cl-completeness-select')?.addEventListener('change', (e) => {
                    activeCompleteFilter = e.target.value;
                    applyFilters();
                    updateResetBtn();
                });

                // Attachment badge click (delegated)
                rootElement.querySelector('#sf-cl-tbody').addEventListener('click', (e) => {
                    const badge = e.target.closest('.sf-cl-attach-badge');
                    if (!badge) return;
                    SalesforceLeadLib._showAttachmentListModal(badge.dataset.attachIds, badge.dataset.leadName);
                });

                // View / Retry / Edit buttons (delegated, shared .sf-cl-edit-btn
                // styling but distinct sub-classes) — check the more specific
                // classes first since View/Retry also carry .sf-cl-edit-btn for
                // their icon-button appearance.
                rootElement.querySelector('#sf-cl-tbody').addEventListener('click', (e) => {
                    const viewBtn = e.target.closest('.sf-cl-view-btn');
                    if (viewBtn) {
                        const item = allItems.find(i => i.Id === viewBtn.dataset.leadId);
                        if (item) SalesforceLeadLib.showLeadDetailModal(item, displayColumns, formatCell);
                        return;
                    }

                    const retryBtn = e.target.closest('.sf-cl-retry-btn');
                    if (retryBtn) {
                        const item = allItems.find(i => i.Id === retryBtn.dataset.leadId);
                        if (item) retrySingleLead(item, retryBtn);
                        return;
                    }

                    // Edit-contact button — jumps straight to the app's own
                    // Edit Contact page (pages/contact/) for this row's lead,
                    // same navigation the Preview & Validate modal's own
                    // "Edit" link uses.
                    const editBtn = e.target.closest('.sf-cl-edit-btn');
                    if (editBtn) {
                        const kontaktViewId = editBtn.dataset.kontaktViewId;
                        if (kontaktViewId) SalesforceLeadLib._navigateToEditContact(kontaktViewId);
                    }
                });

                // Reset button
                const resetBtn = rootElement.querySelector('#sf-cl-reset-btn');
                if (resetBtn) {
                    resetBtn.addEventListener('click', () => {
                        rootElement.querySelectorAll('.sf-cl-filter-input').forEach(i => i.value = '');
                        activeStatusFilter = '';
                        activeCompleteFilter = '';
                        rootElement.querySelectorAll('[data-status]').forEach(p => p.classList.remove('active'));
                        rootElement.querySelector('[data-status=""]')?.classList.add('active');
                        const completenessSelect = rootElement.querySelector('#sf-cl-completeness-select');
                        if (completenessSelect) completenessSelect.value = '';
                        resetBtn.disabled = true;
                        renderRows(allItems);
                    });
                }

                // Refresh — bypasses the session cache (contacts + field config)
                rootElement.querySelector('#sf-cl-refresh-btn').addEventListener('click', () => {
                    this.renderContactList(rootElement, eventId, { ...options, forceRefresh: true });
                });

                // Connect / Disconnect buttons. Provider-parameterized: goes through
                // providerConfig.crmAdapter when supplied, falling back to Salesforce's
                // own popup/disconnect for existing callers that don't pass a crmAdapter.
                const sfConnectBtn = rootElement.querySelector('#sf-cl-connect-btn');
                const sfDisconnectBtn = rootElement.querySelector('#sf-cl-disconnect-btn');
                if (sfConnectBtn) {
                    sfConnectBtn.addEventListener('click', async () => {
                        if (providerConfig.crmAdapter) {
                            await providerConfig.crmAdapter.connect();
                        } else {
                            await this._sfConnectPopup();
                        }
                        // Refresh only the status bar + batch button — keep the loaded
                        // contacts and scroll position (connection doesn't change the list).
                        // Retry once: right after the OAuth popup closes the backend may not
                        // have finished persisting the session yet, so the first /check can
                        // still report "not connected". (The old full re-render hid this race
                        // because reloading field mappings + contacts took long enough.)
                        await refreshSfStatusBar();
                        if (!sfStatus.connected) {
                            await new Promise(r => setTimeout(r, 600));
                            await refreshSfStatusBar();
                        }
                    });
                }
                if (sfDisconnectBtn) {
                    sfDisconnectBtn.addEventListener('click', async () => {
                        if (providerConfig.crmAdapter) {
                            await providerConfig.crmAdapter.disconnect();
                        } else {
                            await this._sfDisconnect();
                        }
                        await refreshSfStatusBar();
                    });
                }

                // Shared by the batch-transfer and Check Duplicates handlers
                // below — both need "which lead rows are currently checked",
                // resolved back to their full itemData objects.
                const getSelectedItems = () => {
                    const checkedRows = [...rootElement.querySelectorAll('.sf-cl-row-cb:checked')];
                    return checkedRows.map(cb => {
                        const row = cb.closest('tr');
                        return allItems.find(item => item.Id === row.dataset.leadId);
                    }).filter(Boolean);
                };

                // Batch Transfer — not generalized for other providers yet (see
                // providerConfig.supportsBatchTransfer at the top of this method).
                // Shared row-refresh logic for a single transfer result — used
                // by both the batch handler's onLeadComplete and retrySingleLead,
                // so a one-off retry updates its row exactly like a batch run does.
                const applyTransferResultToRow = (result) => {
                    const row = rootElement.querySelector(`tr[data-lead-id="${result.itemData?.Id}"]`);
                    if (!row) return;
                    row.className = `sf-cl-row ${getRowClass(result.status)}`;
                    const dot = row.querySelector('.sf-export-badge-dot');
                    const dotCls = getExportDotClass(result.status);
                    if (dot) {
                        dot.className = `sf-export-badge-dot ${dotCls}`;
                        dot.title = result.status;
                    } else if (dotCls) {
                        const dotCell = row.cells[1];
                        if (dotCell) dotCell.innerHTML = `<span class="sf-export-badge-dot ${dotCls}" title="${esc(result.status)}"></span>`;
                    }
                    const stickyTd = row.querySelector('.sf-cl-td-sticky');
                    if (stickyTd) stickyTd.className = `sf-cl-td sf-cl-td-sticky`;

                    if (result.status !== 'skipped') {
                        const exportValues = {
                            LastExportStatus: result.status === 'success' ? 'Success' : result.status === 'duplicate' ? 'Duplicate' : 'Failed',
                            LastExportTimestamp: new Date().toISOString().split('T')[0],
                            LastExportMessage: result.message || '',
                            ExportAttempts: ''
                        };
                        // Row layout is: checkbox, status dot, editCell
                        // (View/Retry/Edit buttons), attachCell, then
                        // displayColumns - 4 fixed cells before displayColumns
                        // starts, not 3. QA caught this off-by-one: after a
                        // Retry, the updated row's text landed one column to
                        // the left (in the Attach. cell), pushing everything
                        // else out of alignment.
                        displayColumns.forEach((col, colIdx) => {
                            if (exportValues.hasOwnProperty(col)) {
                                const cell = row.cells[colIdx + 4];
                                if (!cell) return;
                                // QA 05.10: colIdx 0 is also the sticky first-data cell
                                // that carries the row's initials avatar (renderRows'
                                // sf-cl-td-first-data). A plain textContent overwrite
                                // here wiped the <span class="sf-avatar"> along with the
                                // old value - update only the text node after it so the
                                // avatar survives a transfer result update.
                                const avatar = cell.querySelector('.sf-avatar');
                                if (avatar) {
                                    cell.textContent = exportValues[col];
                                    cell.insertBefore(avatar, cell.firstChild);
                                } else {
                                    cell.textContent = exportValues[col];
                                }
                            }
                        });
                    }

                    // Re-render the row's own retry button visibility (only
                    // shown while Failed) without a full table re-render.
                    const actionCell = row.querySelector('.sf-cl-retry-btn')?.closest('td') || row.querySelector('.sf-cl-view-btn')?.closest('td');
                    if (actionCell) {
                        const stillFailed = result.status === 'failed';
                        const existingRetry = actionCell.querySelector('.sf-cl-retry-btn');
                        if (stillFailed && !existingRetry) {
                            const retryHtml = `<button class="sf-cl-edit-btn sf-cl-retry-btn" data-lead-id="${esc(result.itemData.Id)}" title="${_t('crmExport.retryTransfer', 'Retry transfer')}" aria-label="${_t('crmExport.retryTransfer', 'Retry transfer')}"><i class="fa-solid fa-rotate-right" aria-hidden="true"></i></button>`;
                            actionCell.querySelector('.sf-cl-view-btn')?.insertAdjacentHTML('afterend', retryHtml);
                        } else if (!stillFailed && existingRetry) {
                            existingRetry.remove();
                        }
                    }

                    if (result.status !== 'skipped' && result.itemData?.Id) {
                        const item = allItems.find(i => i.Id === result.itemData.Id);
                        if (item) {
                            item.LastExportStatus = result.status === 'success' ? 'Success' : result.status === 'duplicate' ? 'Duplicate' : 'Failed';
                            item.LastExportTimestamp = new Date().toISOString().split('T')[0];
                            item.LastExportMessage = result.message || '';
                        }
                    }
                    updateStatusPillCounts();
                };

                // Retry a single Failed lead without going through the full
                // batch-selection flow — reuses executeBatchTransfer with a
                // one-item array so the same transferAdapter / status handling
                // as a real batch applies, just scoped to this one row.
                const retrySingleLead = async (item, btnEl) => {
                    if (!sfStatus.connected || !providerConfig.supportsBatchTransfer) return;
                    const originalHtml = btnEl.innerHTML;
                    btnEl.disabled = true;
                    btnEl.innerHTML = '<span class="sf-spinner" style="width:12px;height:12px;border-width:2px;"></span>';
                    try {
                        const summary = await this.executeBatchTransfer([item], {
                            fieldMappingService,
                            skipExportStatus: isFakeData,
                            transferAdapter: providerConfig.transferAdapter,
                            providerLabel: providerConfig.providerLabel,
                            onLeadComplete: (result) => applyTransferResultToRow(result)
                        });
                        const result = summary.results[0];
                        if (result) {
                            this._showToast(
                                result.status === 'success'
                                    ? _t('crmExport.retrySucceeded', 'Lead transferred successfully.')
                                    : (result.message || _t('crmExport.retryFailed', 'Retry failed.')),
                                result.status === 'success' ? 'success' : 'error'
                            );
                        }
                    } catch (err) {
                        Log.print(Log.l.error, `${namespaceName}.SalesforceLeadLib. Retry failed: ${err && err.message}`);
                        this._showToast(_t('crmExport.retryFailed', 'Retry failed.'), 'error');
                    } finally {
                        btnEl.disabled = false;
                        btnEl.innerHTML = originalHtml;
                    }
                };

                rootElement.querySelector('#sf-cl-batch-btn').addEventListener('click', async () => {
                    if (!providerConfig.supportsBatchTransfer) return;
                    if (!sfStatus.connected) return; // safety net — button is disabled when not connected
                    let selectedItems = getSelectedItems();
                    if (selectedItems.length === 0) return;

                    // Preview & Validate — purely client-side over already-loaded
                    // data (no network calls). Skipped entirely when everything
                    // is already valid, so the common case keeps today's exact
                    // one-confirm flow with no extra click.
                    const validationReport = await this.validateLeadsForTransfer(selectedItems, {
                        fieldMappingService,
                        transferAdapter: providerConfig.transferAdapter
                    });
                    // "Export anyway" forces the full original selection through
                    // untouched, including the required-fields auto-skip inside
                    // executeBatchTransfer below — the user has just been shown
                    // exactly which leads will likely be rejected by the CRM and
                    // is choosing to send them anyway rather than have them
                    // silently skipped.
                    let bypassRequiredFieldsCheck = false;
                    if (validationReport.invalid.length > 0) {
                        const choice = await this.showBatchValidationModal(validationReport, providerConfig.providerLabel);
                        if (!choice) return; // user cancelled
                        if (choice === 'validOnly') {
                            selectedItems = validationReport.valid;
                            if (selectedItems.length === 0) return;
                        } else if (choice === 'all') {
                            bypassRequiredFieldsCheck = true;
                        }
                    }

                    const confirmed = await this.showBatchConfirmModal(
                        `${_t('crmExport.btnTransfer', 'Transfer')} ${selectedItems.length} contact(s) to ${providerConfig.providerLabel}?`,
                        { title: _t('crmExport.startBatchTransfer', 'Start Batch Transfer'), okText: _t('crmExport.btnTransfer', 'Transfer'), okColor: 'var(--ColorAccent)' }
                    );
                    if (!confirmed) return;

                    const { modal: progressModal, updateProgress, updateLeadStatus } = this.showBatchProgressModal(selectedItems.length);

                    const summary = await this.executeBatchTransfer(selectedItems, {
                        fieldMappingService,
                        skipExportStatus: isFakeData,
                        transferAdapter: providerConfig.transferAdapter,
                        providerLabel: providerConfig.providerLabel,
                        bypassRequiredFieldsCheck,
                        onProgress: (current, total, name) => updateProgress(current, total, name),
                        onLeadComplete: (result) => {
                            updateLeadStatus(result);
                            applyTransferResultToRow(result);
                        }
                    });

                    if (progressModal?.parentNode) progressModal.parentNode.removeChild(progressModal);

                    // For fake demo data only (isFakeData guard above): persist export
                    // statuses to localStorage so they survive refresh. Every value here
                    // (LastExportMessage included) originates from fakeDataGenerator.js —
                    // randomly generated phone numbers, employee counts, etc. for the
                    // no-real-contacts test/demo flow, never a real lead's data. Safe to
                    // store as plain text; nothing here is real customer PII.
                    if (isFakeData) {
                        const toSave = {};
                        allItems.forEach(item => {
                            if (item.LastExportStatus) {
                                toSave[item.Id] = {
                                    LastExportStatus: item.LastExportStatus,
                                    LastExportTimestamp: item.LastExportTimestamp,
                                    LastExportMessage: item.LastExportMessage,
                                    ExportAttempts: item.ExportAttempts || ''
                                };
                            }
                        });
                        try { localStorage.setItem(_fakeStatusKey, JSON.stringify(toSave)); } catch (e) {}
                    }

                    const crmIdLabel = providerConfig.apiEndpointValue === 'LeadSuccess_Event_API' ? 'SF' : providerConfig.providerLabel;
                    this.showBatchSummaryModal(summary, () => { /* cells already updated in real-time */ }, crmIdLabel, providerIconClass);

                    rootElement.querySelectorAll('.sf-cl-row-cb').forEach(cb => cb.checked = false);
                    const selectAllAfterBatch = rootElement.querySelector('#sf-cl-select-all');
                    selectAllAfterBatch.checked = false;
                    // QA 05.10: setting .checked via JS doesn't fire 'change', so the
                    // row-checkbox handler that normally recalculates indeterminate
                    // never runs here - it stayed stuck true (from the partial
                    // selection checked before the transfer started) even though
                    // every row is now unchecked.
                    selectAllAfterBatch.indeterminate = false;
                    updateBatchBtn();
                });

                // Check Duplicates (HubSpot only today — see providerConfig.
                // duplicateCheckAdapter). Runs a pre-flight batch lookup on
                // whatever's currently checked, records the result in
                // dupCheckStatusByLeadId (so renderRows/applyFilters/the new
                // "Already in {CRM}" status pill all pick it up), and reveals
                // the "Exclude already-in-{CRM}" checkbox. A toast + re-render
                // (rather than only mutating dots in place) makes the outcome
                // impossible to miss — a handful of small colored dots is easy
                // to overlook after a multi-second async call.
                const dupCheckBtnEl = rootElement.querySelector('#sf-cl-dupcheck-btn');
                if (dupCheckBtnEl && providerConfig.duplicateCheckAdapter) {
                    dupCheckBtnEl.addEventListener('click', async () => {
                        if (!sfStatus.connected) return;
                        const selectedItems = getSelectedItems();
                        if (selectedItems.length === 0) return;

                        const originalText = dupCheckBtnEl.innerHTML;
                        dupCheckBtnEl.disabled = true;
                        dupCheckBtnEl.innerHTML = `<span class="sf-spinner" style="width:14px;height:14px;border-width:2px;"></span> ${_t('crmExport.checking', 'Checking…')}`;

                        const progressModal = this.showDuplicateCheckProgressModal(selectedItems.length, providerConfig.providerLabel);

                        try {
                            const results = await providerConfig.duplicateCheckAdapter.checkDuplicates(selectedItems, fieldMappingService);
                            progressModal.close();

                            let syncedCount = 0;
                            let emailConflictCount = 0;
                            selectedItems.forEach((item) => {
                                const result = results.get(item.Id);
                                if (!result) return;
                                if (result.status === 'synced') {
                                    dupCheckStatusByLeadId.set(item.Id, 'synced');
                                    syncedCount++;
                                } else if (result.status === 'email_conflict') {
                                    dupCheckStatusByLeadId.set(item.Id, 'email_conflict');
                                    emailConflictCount++;
                                } else {
                                    dupCheckStatusByLeadId.delete(item.Id);
                                }
                            });
                            const flaggedCount = syncedCount + emailConflictCount;

                            // Re-render so the dots (and row's dupCheckResult priority
                            // logic in renderRows) reflect the new Map immediately,
                            // preserving whatever filter is currently active. renderRows()
                            // rebuilds every row's HTML from scratch (no `checked` in the
                            // template), which would silently uncheck the very selection
                            // the user just ran Check Duplicates on — capture and restore
                            // it around the re-render, same pattern as the stale-while-
                            // revalidate refresh above.
                            const checkedIdsBeforeRerender = new Set([...rootElement.querySelectorAll('.sf-cl-row-cb:checked')]
                                .map(cb => cb.closest('tr')?.dataset.leadId).filter(Boolean));

                            if (isAnyFilterActive()) { applyFilters(); } else { renderRows(allItems); }
                            updateStatusPillCounts();

                            if (checkedIdsBeforeRerender.size > 0) {
                                rootElement.querySelectorAll('#sf-cl-tbody tr').forEach(tr => {
                                    if (checkedIdsBeforeRerender.has(tr.dataset.leadId)) {
                                        const cb = tr.querySelector('.sf-cl-row-cb');
                                        if (cb) cb.checked = true;
                                    }
                                });
                                updateBatchBtn();
                            }

                            const dupCheckBar = rootElement.querySelector('#sf-cl-dupcheck-bar');
                            const excludeLabel = rootElement.querySelector('#sf-cl-dupcheck-exclude-label');
                            if (dupCheckBar) dupCheckBar.style.display = 'flex';
                            if (excludeLabel) {
                                excludeLabel.textContent = `${_t('crmExport.excludeAlreadySynced', 'Exclude already-in-{0}').replace('{0}', providerConfig.providerLabel)} (${flaggedCount})`;
                            }

                            // Explicit, hard-to-miss feedback on what the check found —
                            // a silent dot update left the user guessing whether the
                            // click did anything at all.
                            if (flaggedCount === 0) {
                                this._showToast(
                                    _t('crmExport.dupCheckNoneFound', 'No duplicates found among the {0} checked lead(s).').replace('{0}', selectedItems.length),
                                    'success');
                            } else {
                                // Recap modal instead of a toast — a handful of
                                // small colored dots (or a one-line toast) is
                                // easy to miss after a multi-second async call,
                                // and doesn't show WHICH leads were flagged or
                                // why without hunting through the table.
                                const clean = [];
                                const flagged = [];
                                selectedItems.forEach((item) => {
                                    const result = results.get(item.Id);
                                    if (result && (result.status === 'synced' || result.status === 'email_conflict')) {
                                        flagged.push({ item, status: result.status, hubspotId: result.hubspotId, url: result.url });
                                    } else {
                                        clean.push(item);
                                    }
                                });
                                const choice = await this.showDuplicateCheckModal({ clean, flagged }, providerConfig.providerLabel);
                                if (choice === 'exclude') {
                                    const excludeCb = rootElement.querySelector('#sf-cl-dupcheck-exclude-cb');
                                    if (excludeCb && !excludeCb.checked) {
                                        excludeCb.checked = true;
                                        excludeCb.dispatchEvent(new Event('change'));
                                    }
                                }
                            }
                        } catch (err) {
                            progressModal.close();
                            Log.print(Log.l.error, `${namespaceName}.SalesforceLeadLib. Check Duplicates failed: ${err && err.message}`);
                            this._showToast(_t('crmExport.dupCheckFailed', 'Check Duplicates failed. Please try again.'), 'error');
                        } finally {
                            dupCheckBtnEl.disabled = false;
                            dupCheckBtnEl.innerHTML = originalText;
                            updateDupCheckBtn();
                        }
                    });
                }

                const dupExcludeCb = rootElement.querySelector('#sf-cl-dupcheck-exclude-cb');
                if (dupExcludeCb) {
                    // One-way deselect: checking it deselects synced/
                    // email_conflict rows; unchecking it does NOT re-select
                    // anything, so a user who'd manually unchecked a row for
                    // an unrelated reason never has it surprise-reselected.
                    // Also filters the table to just what's left to send
                    // (__notalreadyin) so the cleaned-up selection is
                    // immediately visible instead of buried among rows that
                    // were just excluded; unchecking restores whatever
                    // status filter was active before.
                    let statusFilterBeforeExclude = null;
                    dupExcludeCb.addEventListener('change', () => {
                        if (dupExcludeCb.checked) {
                            rootElement.querySelectorAll('.sf-cl-row-cb:checked').forEach((cb) => {
                                const row = cb.closest('tr');
                                const leadId = row && row.dataset.leadId;
                                if (leadId && dupCheckStatusByLeadId.has(leadId)) {
                                    cb.checked = false;
                                }
                            });
                            updateBatchBtn();

                            statusFilterBeforeExclude = activeStatusFilter;
                            activeStatusFilter = '__notalreadyin';
                            rootElement.querySelectorAll('[data-status]').forEach(p => p.classList.remove('active'));
                            applyFilters();
                            updateResetBtn();
                        } else {
                            if (activeStatusFilter === '__notalreadyin') {
                                activeStatusFilter = statusFilterBeforeExclude || '';
                                const restoredPill = activeStatusFilter
                                    ? rootElement.querySelector(`[data-status="${activeStatusFilter}"]`)
                                    : rootElement.querySelector('[data-status=""]');
                                if (restoredPill) restoredPill.classList.add('active');
                                applyFilters();
                                updateResetBtn();
                            }
                            statusFilterBeforeExclude = null;
                        }
                    });
                }

            } catch (err) {
                rootElement.innerHTML = `<div class="sf-cl-empty" style="color:var(--ColorAccent);">${_t('crmExport.errorLoadingContacts', 'Error loading contacts:')} ${this._escapeHtml(err.message)}</div>`;
            }
        }

        /**
         * Silent SF connection check — returns { connected, userInfo } without throwing
         * @private
         */
        static async _checkSfConnectionSilent() {
            try {
                const instance = this._getInstance();
                if (!instance) return { connected: false };
                const backendUrl = instance.config.backendUrl;
                const orgId = localStorage.getItem('orgId') || '';
                const sessionToken = localStorage.getItem('sf_session_token') || '';
                const resp = await fetch(`${backendUrl}/api/salesforce/check`, {
                    headers: {
                        ...(orgId && { 'X-Org-Id': orgId }),
                        ...(sessionToken && { 'X-Session-Token': sessionToken })
                    }
                });
                if (!resp.ok) return { connected: false };
                const json = await resp.json();
                if (json.connected) {
                    return { connected: true, userInfo: json.userInfo?.display_name || json.userInfo?.username || '' };
                }
                return { connected: false };
            } catch {
                return { connected: false };
            }
        }

        /**
         * Disconnect from Salesforce
         * @private
         */
        static async _sfDisconnect() {
            try {
                const instance = this._getInstance();
                if (!instance) return;
                // Send the isolation key + cookies so the backend can resolve and
                // remove THIS user's stored (and disk-persisted) connection.
                const orgId = localStorage.getItem('orgId') || '';
                const sessionToken = localStorage.getItem('sf_session_token') || '';
                await fetch(`${instance.config.backendUrl}/api/logout`, {
                    method: 'POST',
                    credentials: 'include',
                    headers: {
                        ...(orgId && { 'X-Org-Id': orgId }),
                        ...(sessionToken && { 'X-Session-Token': sessionToken })
                    }
                });
            } catch { /* ignore */ }
            ['orgId', 'sf_session_token', 'sf_access_token', 'sf_instance_url', 'sf_refresh_token', 'sf_connection_status', 'sf_user_info', 'sf_connected', 'sf_connected_at'].forEach(k => localStorage.removeItem(k));
        }

        /**
         * Open SF OAuth popup and wait for result
         * @private
         */
        static _sfConnectPopup() {
            return new Promise((resolve) => {
                const instance = this._getInstance();
                if (!instance) return resolve();
                const orgId = localStorage.getItem('orgId') || '';
                const authUrl = `${instance.config.backendUrl.replace('/api', '')}/auth/salesforce?orgId=${encodeURIComponent(orgId)}`;
                // Large enough to avoid the Salesforce page scrolling, centered on the
                // browser window (multi-monitor / RDP aware).
                const pw = 600, ph = 750;
                const dualLeft = window.screenLeft ?? window.screenX ?? 0;
                const dualTop = window.screenTop ?? window.screenY ?? 0;
                const winW = window.outerWidth || screen.width;
                const winH = window.outerHeight || screen.height;
                const pl = Math.round(dualLeft + (winW - pw) / 2);
                const pt = Math.round(dualTop + (winH - ph) / 2);
                const popup = window.open(authUrl, 'sf-auth', `width=${pw},height=${ph},left=${pl},top=${pt},toolbar=no,menubar=no,scrollbars=yes,resizable=yes,status=yes`);
                let handled = false;
                const onMsg = (e) => {
                    if (e.data?.type === 'SALESFORCE_AUTH_SUCCESS' && !handled) {
                        handled = true;
                        window.removeEventListener('message', onMsg);
                        if (e.data.sessionToken) localStorage.setItem('sf_session_token', e.data.sessionToken);
                        if (e.data.orgId) localStorage.setItem('orgId', e.data.orgId);
                        if (popup && !popup.closed) popup.close();
                        resolve();
                    }
                };
                window.addEventListener('message', onMsg);
                const t = setInterval(() => {
                    if (popup?.closed && !handled) {
                        handled = true;
                        clearInterval(t);
                        window.removeEventListener('message', onMsg);
                        resolve();
                    }
                }, 800);
            });
        }

        static showBatchAlertModal(message, { title = 'Notice', okText = 'OK' } = {}) {
            return new Promise((resolve) => {
                const modal = document.createElement('div');
                modal.className = 'sf-modal-overlay';
                modal.style.zIndex = '10003';
                modal.innerHTML = `
                    <div class="sf-modal sf-modal--sm" role="alertdialog" aria-modal="true" aria-labelledby="sf-alert-title">
                        <div class="sf-modal__body" style="padding: 24px;">
                            <h3 class="sf-modal__title" id="sf-alert-title" style="margin-bottom: 12px;">${this._escapeHtml(title)}</h3>
                            <p style="margin: 0; color: var(--sf-text-2);">${this._escapeHtml(message)}</p>
                        </div>
                        <div class="sf-modal__footer">
                            <button id="alert-ok-btn" class="sf-btn sf-btn--primary" style="min-width: 110px;">${this._escapeHtml(okText)}</button>
                        </div>
                    </div>
                `;
                document.body.classList.add('sf-modal-open');
                document.body.appendChild(modal);
                const cleanup = () => {
                    if (modal.parentNode) modal.parentNode.removeChild(modal);
                    document.body.classList.remove('sf-modal-open');
                    resolve();
                };
                modal.querySelector('#alert-ok-btn').addEventListener('click', cleanup);
                modal.querySelector('#alert-ok-btn').focus();
                modal.addEventListener('click', (e) => { if (e.target === modal) cleanup(); });
            });
        }
    }

    // Expose to window
    window.SalesforceLeadLib = SalesforceLeadLib;

    // Also expose helper classes and functions for advanced usage
    window.SalesforceLeadLib.ConnectionPersistenceManager = ConnectionPersistenceManager;
    window.SalesforceLeadLib.LeadEditsManager = LeadEditsManager;
    window.SalesforceLeadLib.FieldMappingService = CrmProviders.FieldMappingService;
    window.SalesforceLeadLib.showModernToast = showModernToast;
    window.SalesforceLeadLib.showErrorModal = showErrorModal;
    window.SalesforceLeadLib.showSuccessModal = showSuccessModal;
    window.SalesforceLeadLib.showConfirmDialog = showConfirmDialog;
    window.SalesforceLeadLib.showAlertDialog = showAlertDialog;

    // Sync connection check — what CrmProviders.resolveActiveCrmProvider()'s
    // fallback tier calls. Mirrors the presence check already used inline
    // throughout this file (localStorage.getItem('sf_session_token')).
    window.SalesforceLeadLib.isConnected = function () {
        return !!localStorage.getItem('sf_session_token');
    };

    // Register with the CRM provider registry (lib/CrmProviders/scripts/
    // crmProviderRegistry.js), so crmExport/crmSettings/crmConnections can
    // call through CrmProviders.getAdapter(...) instead of hardcoding
    // SalesforceLeadLib. Guarded: the registry script must load first, but
    // don't hard-fail this file if load order is ever wrong.
    if (window.CrmProviders && typeof window.CrmProviders.registerAdapter === "function") {
        const salesforceAdapter = {
            id: "salesforce",
            label: "Salesforce",
            apiEndpointValue: "LeadSuccess_Event_API",
            status: "available",
            isConnected: window.SalesforceLeadLib.isConnected,
            checkConnection: function () { return SalesforceLeadLib._checkSfConnectionSilent(); },
            connect: function () { return SalesforceLeadLib._sfConnectPopup(); },
            disconnect: function () { return SalesforceLeadLib._sfDisconnect(); },
            renderContactList: function (rootElement, eventId, options) {
                return SalesforceLeadLib.renderContactList(rootElement, eventId, { ...options, crmAdapter: salesforceAdapter });
            },
            // Passes itself as options.crmAdapter so openFieldMapping's Connect/
            // Disconnect buttons go through this same adapter contract (see
            // _attachFieldConfiguratorListeners) instead of the old Salesforce-
            // only ...InSettings helpers.
            openFieldMapping: function (rootElement, eventId, options) {
                return SalesforceLeadLib.openFieldMapping(rootElement, eventId, { ...options, crmAdapter: salesforceAdapter });
            },
            saveFieldMapping: function (eventId) {
                return SalesforceLeadLib.saveFieldMapping(eventId);
            }
        };
        window.CrmProviders.registerAdapter(salesforceAdapter);
    }

    console.log('SalesforceLeadLib loaded and ready');

})();
