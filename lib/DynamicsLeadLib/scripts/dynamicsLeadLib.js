// dynamicsLeadLib.js - MS Dynamics 365 integration for LeadSuccess Portal
//
// Structural sibling of HubspotLeadLib/SalesforceLeadLib, called
// interchangeably through the CrmProviders registry. Talks to its own
// dynamics-backend (distinct from Salesforce/HubSpot's), sharing one
// LeadSuccess Azure AD App Registration across all clients. What's still
// per-client is the Dynamics 365 org (resourceUrl), so connect() prompts
// for it before opening the OAuth popup, unlike SF/HubSpot's one-click GET.
// No tenant ID is asked: Azure AD's 'common' endpoint auto-detects it.
//
// Does NOT extend SalesforceLeadLib or share its static _dataCache, so
// cache entries for the same eventId under different providers can't collide.

(function () {
    "use strict";

    const DYN_RESOURCE_URL_KEY = "dyn_resource_url";
    const DYN_ORG_ID_KEY = "dyn_org_id";
    const DYN_SESSION_ID_KEY = "dyn_session_id";
    const DYN_USER_INFO_KEY = "dyn_user_info";

    // LSPortal's OData lead columns (PascalCase, e.g. "FirstName") are not
    // Dynamics' logical attribute names (lowercase, e.g. "firstname" —
    // required per DYN_DEFAULT_MAPPINGS in fieldMappingService.js). Unlike
    // HubSpot, a plain .toLowerCase() isn't enough here: several Dynamics
    // Lead attributes don't just lowercase the OData name (Company ->
    // companyname, Phone -> telephone1, Website -> websiteurl, Street/City/
    // PostalCode/Country -> address1_*). This table is the source-OData-key
    // equivalent of DYN_DEFAULT_MAPPINGS (kept in sync with it by hand).
    const ODATA_TO_DYNAMICS_FIELD = {
        FirstName: "firstname",
        LastName: "lastname",
        Company: "companyname",
        Email: "emailaddress1",
        Phone: "telephone1",
        MobilePhone: "mobilephone",
        Title: "jobtitle",
        Website: "websiteurl",
        Street: "address1_line1",
        City: "address1_city",
        PostalCode: "address1_postalcode",
        Country: "address1_country"
    };

    // Dynamics' 'salutation' attribute is a picklist (an integer option
    // value), not free text — sending the OData "Salutation" string value
    // (e.g. "Mr.") as-is 400s ("An invalid value was specified"). Excluded
    // rather than mapped, unlike Salesforce/HubSpot where Salutation is a
    // free-text field this same source data slots into cleanly.
    const DYN_EXCLUDED_FIELDS = new Set(["Salutation"]);

    class DynamicsLeadLib {
        // Duplicate handling card (Mantis 8917). Default option 1 (new Lead per
        // scan), as decided for Dynamics on 19.10; options 2/3 merge into an
        // open Lead with the same e-mail. Only the lead's files are attached.
        static DUPLICATE_HANDLING = {
            defaultMode: 'always_new',
            disabled: {},
            recordKey: 'crmSettings.dupRecordLead',
            notesSupported: false,
            protectedFields: false
        };

        static _portalConfig = null;
        // Distinct from SalesforceLeadLib/HubspotLeadLib's caches — see file header.
        static _dataCache = new Map();

        static init(serverUrl, apiName, user, password) {
            this._portalConfig = {
                serverUrl: serverUrl,
                apiName: apiName,
                user: user,
                password: password,
                baseUrl: `${serverUrl}/${apiName}`
            };
            return true;
        }

        // Dev port 5003, part of the 5001/5002/5003 SF/HubSpot/Dynamics range.
        static _backendUrl() {
            const hostname = window.location.hostname;
            // Anchored suffix match, not substring: includes('convey.de') would
            // also match an attacker-controlled host like "convey.de.evil.com".
            const isProductionDomain = (host, domain) => host === domain || host.endsWith('.' + domain);
            const isProductionHost = isProductionDomain(hostname, 'convey.de') ||
                isProductionDomain(hostname, 'azurewebsites.net') ||
                isProductionDomain(hostname, 'azurestaticapps.net');
            const isLocalhost = hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]';
            const isProduction = isProductionHost && !isLocalhost;
            return isProduction
                ? "https://isapidynamicsbackend-h0hgf9are6e2ambw.westeurope-01.azurewebsites.net"
                : "http://localhost:5003";
        }

        static isConnected() {
            return !!localStorage.getItem(DYN_SESSION_ID_KEY);
        }

        static async checkConnection() {
            try {
                const sessionId = localStorage.getItem(DYN_SESSION_ID_KEY) || "";
                const resp = await fetch(`${this._backendUrl()}/api/dynamics/check`, {
                    headers: {
                        ...(sessionId && { "X-Session-Token": sessionId })
                    },
                    credentials: "include"
                });
                // 503 = Dynamics briefly unreachable, connection still stored.
                if (resp.status === 503) return { connected: false, unavailable: true };
                if (!resp.ok) return { connected: false };
                const json = await resp.json();
                if (json.connected) {
                    return {
                        connected: true,
                        userInfo: (json.userInfo && (json.userInfo.name || json.userInfo.username)) || ""
                    };
                }
                return { connected: false };
            } catch {
                return { connected: false };
            }
        }

        // Only asks for the Organization URL, not a tenant ID: most clients don't
        // know their Azure AD tenant GUID, and dynamics-backend's /api/dynamics/auth
        // defaults to the 'common' endpoint when none is sent.
        static _promptForOrgDetails() {
            return new Promise((resolve, reject) => {
                const overlay = document.createElement("div");
                overlay.className = "sf-modal-overlay dyn-org-prompt-overlay";
                overlay.setAttribute("role", "presentation");
                overlay.innerHTML = `
                    <div class="sf-modal sf-modal--sm" role="alertdialog" aria-modal="true" aria-labelledby="dyn-org-prompt-title">
                        <div class="sf-modal__body" style="padding: 24px;">
                            <h3 class="sf-modal__title" id="dyn-org-prompt-title">Connect to Dynamics 365</h3>
                            <p style="margin: 8px 0 16px; color: var(--sf-text-2); font-size: 13.5px;">Enter your Dynamics 365 organization URL. You'll sign in with your Microsoft account next.</p>
                            <label style="display:block; font-size: 12.5px; font-weight: 600; margin-bottom: 4px; color: var(--sf-text);">Organization URL</label>
                            <input type="text" class="sf-input dyn-org-resource-input" placeholder="https://yourorg.crm4.dynamics.com" style="width:100%;" />
                        </div>
                        <div class="sf-modal__footer">
                            <button class="sf-btn sf-btn--secondary" data-action="dyn-org-cancel">Cancel</button>
                            <button class="sf-btn sf-btn--primary" data-action="dyn-org-continue">Continue</button>
                        </div>
                    </div>`;
                document.body.appendChild(overlay);

                const resourceInput = overlay.querySelector(".dyn-org-resource-input");
                resourceInput.value = localStorage.getItem(DYN_RESOURCE_URL_KEY) || "";

                function cleanup() {
                    overlay.remove();
                }
                overlay.querySelector('[data-action="dyn-org-cancel"]').addEventListener("click", () => {
                    cleanup();
                    reject(new Error("cancelled"));
                });
                overlay.querySelector('[data-action="dyn-org-continue"]').addEventListener("click", () => {
                    const resourceUrl = resourceInput.value.trim().replace(/\/+$/, "");
                    if (!resourceUrl) { return; }
                    cleanup();
                    resolve({ resourceUrl });
                });
            });
        }

        // Unlike SF/HubSpot's single GET /auth/<provider>, this needs a POST first
        // to attach resourceUrl to the server session before it returns the authUrl.
        static async connect() {
            const orgDetails = await this._promptForOrgDetails();
            const orgId = localStorage.getItem(DYN_ORG_ID_KEY) || "default";

            const authResp = await fetch(`${this._backendUrl()}/api/dynamics/auth`, {
                method: "POST",
                credentials: "include",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    resourceUrl: orgDetails.resourceUrl,
                    orgId: orgId
                })
            });
            if (!authResp.ok) {
                const body = await authResp.json().catch(() => ({}));
                throw new Error(body.message || "Failed to start Dynamics 365 sign-in.");
            }
            const authJson = await authResp.json();

            const result = await window.CrmProviders.openOAuthPopup({
                authUrl: authJson.authUrl,
                successMessageType: "DYNAMICS_AUTH_SUCCESS",
                popupName: "dynamics-auth",
                allowedOrigins: [new URL(this._backendUrl(), window.location.href).origin]
            });
            if (!result || result.error) {
                return { success: false, error: (result && result.error) || "cancelled" };
            }
            localStorage.setItem(DYN_RESOURCE_URL_KEY, orgDetails.resourceUrl);
            if (authJson.orgId) localStorage.setItem(DYN_ORG_ID_KEY, authJson.orgId);
            if (result.sessionId) localStorage.setItem(DYN_SESSION_ID_KEY, result.sessionId);
            if (result.userInfo) localStorage.setItem(DYN_USER_INFO_KEY, JSON.stringify(result.userInfo));
            return { success: true, userInfo: result.userInfo };
        }

        static async disconnect() {
            try {
                const sessionId = localStorage.getItem(DYN_SESSION_ID_KEY) || "";
                await fetch(`${this._backendUrl()}/api/dynamics/disconnect`, {
                    method: "POST",
                    credentials: "include",
                    headers: {
                        ...(sessionId && { "X-Session-Token": sessionId })
                    }
                });
            } catch { /* ignore */ }
            [DYN_RESOURCE_URL_KEY, DYN_ORG_ID_KEY, DYN_SESSION_ID_KEY, DYN_USER_INFO_KEY]
                .forEach((k) => localStorage.removeItem(k));
        }

        static clear(rootElement) {
            if (rootElement) {
                rootElement.innerHTML = "";
            }
        }

        // --- Batch transfer (leadTransferAdapter, consumed via SalesforceLeadLib.executeBatchTransfer) ---
        // Same behavior as Salesforce: every scan becomes its own Lead (no
        // e-mail duplicate block), and a re-export of the same LeadSuccess
        // lead updates its Lead, found through the customer's own ID field.

        // The Dynamics field the customer mapped "LS: Id" to in the Field
        // Configurator (a custom field such as cr123_lsleadid, created by the
        // customer, like LS_LeadId__c in Salesforce). Null when not mapped:
        // then every export creates a new Lead.
        static detectUpsertKey(fieldMappingService) {
            const field = fieldMappingService?.customLabels?.['Id']?.trim();
            if (!field || field === 'Id' || field.toLowerCase() === 'leadid') return null;
            return /^[A-Za-z0-9_]+$/.test(field) ? field : null;
        }

        // Dynamics Web API datetime fields require full ISO 8601
        // (YYYY-MM-DDThh:mm:ssZ), not just a date - an OData /Date(ms)/
        // string sent as-is fails validation. Non-date values pass through.
        static _formatValueForDynamics(value) {
            if (typeof value !== 'string') return value;
            const trimmed = value.trim();
            const parsed = window.SalesforceLeadLib?.parseODataDateValue?.(trimmed);
            if (!parsed) return trimmed;
            return parsed.toISOString();
        }

        static buildContactData(itemData, fieldMappingService) {
            const leadData = {};
            const processedData = fieldMappingService?.applyCustomLabels(itemData) ||
                Object.fromEntries(Object.entries(itemData).map(([key, value]) => [key, {
                    value, label: key, active: true
                }]));

            Object.keys(processedData).forEach((sourceField) => {
                if (window.SalesforceLeadLib?.BATCH_EXCLUDED_FIELDS?.has(sourceField)) return;
                if (DYN_EXCLUDED_FIELDS.has(sourceField)) return;
                if (/\s/.test(sourceField)) return;

                const fieldInfo = processedData[sourceField];
                const isActive = typeof fieldInfo === 'object' ? (fieldInfo.active !== false) : true;
                if (!isActive) return;

                const value = typeof fieldInfo === 'object' ? fieldInfo.value : fieldInfo;
                if (!value || (typeof value === 'string' && (value.trim() === '' || value === 'N/A'))) return;

                const dynamicsField = ODATA_TO_DYNAMICS_FIELD[sourceField] || sourceField;

                if (leadData[dynamicsField] === undefined) {
                    leadData[dynamicsField] = DynamicsLeadLib._formatValueForDynamics(value);
                }
            });

            // "Id" is a system field skipped above; stamp the LeadSuccess id on
            // the customer's ID field so a re-export finds this Lead again.
            const upsertKey = DynamicsLeadLib.detectUpsertKey(fieldMappingService);
            if (upsertKey && itemData.Id) {
                leadData[upsertKey] = itemData.Id;
            }

            return leadData;
        }

        // Return shape matches SalesforceLeadLib.transferSingleLead's contract
        // exactly — required by shared result-handling code in executeBatchTransfer.
        static async transferOne(leadData, attachments, upsertKey, sourceItem, fieldMappingService) {
            try {
                const sessionId = localStorage.getItem(DYN_SESSION_ID_KEY) || "";

                const response = await fetch(`${this._backendUrl()}/api/dynamics/leads`, {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        ...(sessionId && { 'X-Session-Token': sessionId })
                    },
                    credentials: 'include',
                    body: JSON.stringify({
                        leadData,
                        attachments: attachments || [],
                        externalIdField: upsertKey || undefined,
                        // Duplicate handling chosen in CRM settings (Mantis 8917); none = always_new.
                        duplicateMode: (fieldMappingService && fieldMappingService.duplicateMode) || undefined
                    })
                });

                if (response.status === 401) {
                    return {
                        success: false,
                        status: 'failed',
                        message: 'Dynamics 365 session expired. Please reconnect and try again.',
                        salesforceId: null,
                        sessionExpired: true
                    };
                }

                const data = await response.json().catch(() => ({}));

                if (!response.ok) {
                    if (response.status === 409) {
                        return {
                            success: false,
                            status: 'duplicate',
                            message: data.message || 'Duplicate lead found',
                            salesforceId: data.dynamicsId || null,
                            duplicateWarning: true,
                            isUpdate: false
                        };
                    }
                    return {
                        success: false,
                        status: 'failed',
                        message: data.message || `HTTP ${response.status}`,
                        salesforceId: null,
                        duplicateWarning: null,
                        isUpdate: false
                    };
                }

                // The Lead exists, so the status stays "success"; files Dynamics
                // refused (e.g. a blocked .svg extension) are named in the message
                // so a partial transfer is not hidden behind "Success" (QA D-B, 19.10).
                const failedFiles = Array.isArray(data.attachments?.failed) ? data.attachments.failed : [];
                const failedNote = failedFiles.length
                    ? `${failedFiles.length} ${failedFiles.length === 1 ? 'file' : 'files'} not transferred: ${failedFiles.join(', ')}`
                    : '';
                // Re-export: files the Lead already has are skipped by the backend;
                // when all of them were, show "Already synced" like HubSpot/Salesforce.
                const total = data.attachments?.total || 0;
                const attachmentsSkipped = total > 0 && (data.attachments?.skipped || 0) === total;
                return {
                    success: true,
                    status: 'success',
                    message: [data.message || 'Lead created', data.changes ? window.SalesforceLeadLib?._describeMergeChanges?.(data.changes) : '', failedNote].filter(Boolean).join(' | '),
                    salesforceId: data.leadId || null,
                    duplicateWarning: null,
                    isUpdate: data.isUpdate || false,
                    attachmentsTransferred: attachmentsSkipped ? 0 : (data.attachments?.transferred || 0) + (data.attachments?.skipped || 0),
                    attachmentsSkipped,
                    // Merged into an existing Lead with the same e-mail (Mantis 8917).
                    merged: data.merged || false
                };
            } catch (error) {
                return {
                    success: false,
                    status: 'failed',
                    message: error.message || 'Unexpected error',
                    salesforceId: null,
                    duplicateWarning: null,
                    isUpdate: false
                };
            }
        }

        // --- Field Configurator ---
        // Delegates to SalesforceLeadLib's generalized openFieldMapping, same as HubspotLeadLib.
        static async openFieldMapping(rootElement, eventId, options = {}) {
            if (!this._portalConfig) { throw new Error("DynamicsLeadLib not initialized. Call init() first."); }
            const dynamicsAdapter = window.CrmProviders && CrmProviders.getAdapter("dynamics");
            return window.SalesforceLeadLib.openFieldMapping(rootElement, eventId, {
                ...options,
                apiEndpointValue: "Dynamics365",
                providerLabel: "MS Dynamics 365",
                defaultMappings: CrmProviders.DYN_DEFAULT_MAPPINGS,
                dataCache: DynamicsLeadLib._dataCache,
                crmAdapter: (dynamicsAdapter && dynamicsAdapter.id === "dynamics") ? dynamicsAdapter : null,
                duplicateHandling: DynamicsLeadLib.DUPLICATE_HANDLING
            });
        }

        static async saveFieldMapping(eventId) {
            return window.SalesforceLeadLib.saveFieldMapping(eventId);
        }

        // --- Contact list ---
        // Delegates to SalesforceLeadLib's generalized renderContactList; batch
        // transfer uses DynamicsLeadLib's own transferAdapter above instead of
        // Salesforce's Lead-object logic.
        static async renderContactList(rootElement, eventId, options = {}) {
            if (!this._portalConfig) { throw new Error("DynamicsLeadLib not initialized. Call init() first."); }
            const dynamicsAdapter = window.CrmProviders && CrmProviders.getAdapter("dynamics");
            return window.SalesforceLeadLib.renderContactList(rootElement, eventId, {
                ...options,
                apiEndpointValue: "Dynamics365",
                providerLabel: "MS Dynamics 365",
                defaultMappings: CrmProviders.DYN_DEFAULT_MAPPINGS,
                dataCache: DynamicsLeadLib._dataCache,
                crmAdapter: (dynamicsAdapter && dynamicsAdapter.id === "dynamics") ? dynamicsAdapter : null,
                supportsBatchTransfer: true,
                transferAdapter: {
                    buildContactData: (itemData, fieldMappingService) => DynamicsLeadLib.buildContactData(itemData, fieldMappingService),
                    detectUpsertKey: (fieldMappingService) => DynamicsLeadLib.detectUpsertKey(fieldMappingService),
                    transferOne: (leadData, attachments, upsertKey, sourceItem, fieldMappingService) => DynamicsLeadLib.transferOne(leadData, attachments, upsertKey, sourceItem, fieldMappingService),
                    // A Dynamics lead only requires lastname (Company is optional,
                    // unlike Salesforce), matching the Required flag in CRM Settings.
                    missingRequiredFields: (itemData) => (itemData.LastName ? [] : ["Last Name"])
                }
            });
        }
    }

    window.DynamicsLeadLib = DynamicsLeadLib;

    if (window.CrmProviders && typeof window.CrmProviders.registerAdapter === "function") {
        window.CrmProviders.registerAdapter({
            id: "dynamics",
            label: "MS Dynamics 365",
            apiEndpointValue: "Dynamics365",
            status: "available",
            isConnected: DynamicsLeadLib.isConnected,
            checkConnection: function () { return DynamicsLeadLib.checkConnection(); },
            connect: function () { return DynamicsLeadLib.connect(); },
            disconnect: function () { return DynamicsLeadLib.disconnect(); },
            renderContactList: function (rootElement, eventId, options) {
                return DynamicsLeadLib.renderContactList(rootElement, eventId, options);
            },
            openFieldMapping: function (rootElement, eventId, options) {
                return DynamicsLeadLib.openFieldMapping(rootElement, eventId, options);
            },
            saveFieldMapping: function (eventId) {
                return DynamicsLeadLib.saveFieldMapping(eventId);
            }
        });
    }

    console.log("DynamicsLeadLib loaded and ready");

})();
