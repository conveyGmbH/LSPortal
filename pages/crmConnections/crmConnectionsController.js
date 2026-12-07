// controller for page: crmConnections
/// <reference path="~/www/lib/WinJS/scripts/base.js" />
/// <reference path="~/www/lib/WinJS/scripts/ui.js" />
/// <reference path="~/www/lib/convey/scripts/appSettings.js" />
/// <reference path="~/www/lib/convey/scripts/dataService.js" />
/// <reference path="~/www/lib/convey/scripts/appbar.js" />
/// <reference path="~/www/lib/convey/scripts/pageController.js" />
/// <reference path="~/www/scripts/generalData.js" />
/// <reference path="~/www/pages/crmConnections/crmConnectionsService.js" />
/// <reference path="~/www/lib/CrmProviders/scripts/crmProviderRegistry.js" />
/// <reference path="~/www/lib/SalesforceLeadLib/scripts/salesforceLeadLib.js" />
/// <reference path="~/www/lib/HubspotLeadLib/scripts/hubspotLeadLib.js" />
/// <reference path="~/www/lib/DynamicsLeadLib/scripts/dynamicsLeadLib.js" />

(function () {
    "use strict";
    var namespaceName = "CrmConnections";

    // The catalog itself — which CRMs are offered, in display order. Entries
    // with no registered adapter must be guarded before calling
    // CrmProviders.getAdapter() for them, since getAdapter() silently falls
    // back to Salesforce for any unregistered id (correct for crmExport/
    // crmSettings, wrong here where an unregistered id genuinely means
    // "not offered yet", not "use Salesforce instead"). Dynamics now has a
    // real adapter (DynamicsLeadLib, registered on script load) backed by
    // dynamics-backend's centralized Azure AD app — same multi-tenant-app
    // model as Salesforce/HubSpot.
    // Pipedrive and the automatic sync have no production backend yet: shown on localhost only.
    var IS_LOCAL_DEV = ["localhost", "127.0.0.1"].indexOf(window.location.hostname) !== -1;

    var CATALOG = [
        { id: "salesforce", label: "Salesforce", icon: "crm-icon-salesforce", iconColor: "#00a1e0", badge: null, descKey: "crmConnections.descSalesforce", description: "Push leads to Leads/Contacts; bidirectional sync.", auth: "OAuth 2.0" },
        { id: "hubspot", label: "HubSpot", icon: "crm-icon-hubspot", iconColor: "#ff7a59", badge: null, descKey: "crmConnections.descHubspot", description: "Contacts, notes & files sync.", auth: "OAuth 2.0" },
        { id: "dynamics", label: "MS Dynamics 365", icon: "crm-icon-dynamics", iconColor: "#0078d4", badge: null, descKey: "crmConnections.descDynamics", description: "Sync with Dynamics Sales & Customer Insights.", auth: "OAuth 2.0" },
        { id: "pipedrive", label: "Pipedrive", icon: "crm-icon-pipedrive", iconColor: "#017737", badge: IS_LOCAL_DEV ? null : "soon", descKey: "crmConnections.descPipedrive", description: "Persons, organizations, notes & files sync.", auth: "OAuth 2.0" }
    ];

    // A cold provider backend (Dynamics measured at ~13 s) must not hold up
    // the other cards: each status check gets its own deadline.
    var STATUS_CHECK_TIMEOUT_MS = 8000;

    // {0}, {1} in a resource string are replaced by the extra arguments.
    function t(key, fallback) {
        var text = fallback;
        try {
            var res = WinJS.Resources.getString(key);
            if (res && !res.empty) { text = res.value; }
        } catch (e) { /* keep fallback */ }
        var args = Array.prototype.slice.call(arguments, 2);
        return text.replace(/\{(\d+)\}/g, function (m, i) { return args[i] != null ? args[i] : m; });
    }

    WinJS.Namespace.define(namespaceName, {

        Controller: WinJS.Class.derive(Application.Controller, function Controller(pageElement, commandList) {

            Log.call(Log.l.trace, namespaceName + ".Controller.");
            Application.Controller.apply(this, [pageElement, {
                    eventId: null,
                    // True only until loadData() settles showInactive/the
                    // catalog — shows a spinner instead of a blank page
                    // between clicking the tab and eventId resolving.
                    showLoading: true,
                    // Same tri-state gate as crmExport/crmSettings: stays false
                    // during initial load so the card doesn't flash before the
                    // eventId is resolved.
                    showInactive: false
                }, commandList
            ]);

            var that = this;
            var loadGeneration = 0;
            var catalogContainer = pageElement.querySelector("#crm-conn-container");
            // Last rendered status per provider, so a successful connect can
            // update its own card right away without waiting on the others.
            var lastStatusById = {};
            var connectInFlight = false;

            // Custom page header (icon + title), same pattern/classes as
            // CRM Export's renderContactList so both screens look like one
            // product. No "System Online" style badge here — there's no
            // real health-check backing one, so it stays honest and just
            // shows the icon + title (the connected-count line below it
            // already carries the real status).
            function pageHeaderHtml() {
                return (
                    '<div class="sf-cl-page-header">' +
                        '<div class="sf-cl-page-header__main">' +
                            '<div class="sf-cl-page-header__icon"><i class="fa-solid fa-plug" aria-hidden="true"></i></div>' +
                            '<div class="sf-cl-page-header__text">' +
                                '<h1 class="sf-cl-page-header__title">' + esc(t("label.crmConnections", "CRM Connections")) + "</h1>" +
                            "</div>" +
                        "</div>" +
                    "</div>"
                );
            }

            // Every registered provider lib needs Portal Admin credentials
            // before checkConnection()/connect() can call its backend — same
            // init() call as crmExport/crmSettingsController, needed here too
            // since this page checks every adapter's connection status on
            // load (see reload() below) without going through those pages.
            if (window.SalesforceLeadLib) {
                var serverUrl = AppData.getBaseURL(AppData.appSettings.odata.onlinePort);
                var apiName = AppData.getOnlinePath();
                var user = AppData.getOnlineLogin();
                var password = AppData.getOnlinePassword();

                SalesforceLeadLib.init(serverUrl, apiName, user, password);
                if (window.HubspotLeadLib) {
                    HubspotLeadLib.init(serverUrl, apiName, user, password);
                }
                if (window.DynamicsLeadLib) {
                    DynamicsLeadLib.init(serverUrl, apiName, user, password);
                }
                if (window.PipedriveLeadLib) {
                    PipedriveLeadLib.init(serverUrl, apiName, user, password);
                }
                if (window.CrmProviders && CrmProviders.LeadReportSource) {
                    CrmProviders.LeadReportSource.init(serverUrl, apiName, user, password);
                }
            }

            // Another page or browser tab connected/disconnected a CRM.
            var unsubscribeConnectionChanged = window.CrmProviders && typeof CrmProviders.onConnectionChanged === "function"
                ? CrmProviders.onConnectionChanged(function () {
                    if (connectInFlight || !that.binding.eventId || !catalogContainer) { return; }
                    reload().catch(function () { /* status stays as last rendered */ });
                })
                : null;

            this.dispose = function () {
                Log.call(Log.l.trace, namespaceName + ".Controller.");
                loadGeneration++;
                if (unsubscribeConnectionChanged) {
                    unsubscribeConnectionChanged();
                    unsubscribeConnectionChanged = null;
                }
                if (disposeAutoSync) {
                    disposeAutoSync();
                    disposeAutoSync = null;
                }
                if (catalogContainer) {
                    catalogContainer.innerHTML = "";
                }
                Log.ret(Log.l.trace);
            };

            var getRecordId = function () {
                var recordId = null;
                Log.call(Log.l.trace, namespaceName + ".Controller.");
                var master = Application.navigator.masterControl;
                if (master && master.controller && master.controller.binding) {
                    recordId = master.controller.binding.eventId;
                }
                Log.ret(Log.l.trace, recordId);
                return recordId;
            };
            this.getRecordId = getRecordId;

            this.eventHandlers = {
                clickBack: function (event) {
                    Log.call(Log.l.trace, namespaceName + ".Controller.");
                    if (WinJS.Navigation.canGoBack === true) {
                        WinJS.Navigation.back(1).done();
                    }
                    Log.ret(Log.l.trace);
                },
                clickOk: function (event) {
                    Log.call(Log.l.trace, namespaceName + ".Controller.");
                    if (WinJS.Navigation.canGoBack === true) {
                        WinJS.Navigation.back(1).done();
                    } else {
                        Application.navigateById("event");
                    }
                    Log.ret(Log.l.trace);
                }
            };

            this.disableHandlers = {
                clickOk: function () {
                    return !that.binding.eventId;
                }
            };

            AppData.setErrorMsg(this.binding);

            function esc(s) {
                var div = document.createElement("div");
                div.textContent = String(s == null ? "" : s);
                return div.innerHTML;
            }

            function badgeHtml(entry) {
                if (entry.badge === "popular") {
                    return '<span class="crm-conn-badge crm-conn-badge--popular">' + esc(t("crmConnections.badgePopular", "Popular")) + "</span>";
                }
                if (entry.badge === "soon") {
                    return '<span class="crm-conn-badge crm-conn-badge--soon">' + esc(t("crmConnections.soon", "Soon")) + "</span>";
                }
                return "";
            }

            // Current filter/search state — survives re-renders triggered by
            // connect/disconnect/switch, reset only on a fresh loadData().
            var filterState = { query: "", tab: "all" };

            function matchesFilter(entry, status) {
                if (filterState.tab === "connected" && !status.connected) { return false; }
                if (filterState.tab === "available" && status.connected) { return false; }
                if (filterState.query) {
                    var q = filterState.query.toLowerCase();
                    if (entry.label.toLowerCase().indexOf(q) === -1) { return false; }
                }
                return true;
            }

            function renderCardsGrid(statusById, activeProviderId) {
                var gridEl = catalogContainer.querySelector(".crm-conn-grid");
                if (!gridEl) { return; }

                var visibleEntries = CATALOG.filter(function (entry) {
                    return matchesFilter(entry, statusById[entry.id] || { connected: false });
                });

                if (visibleEntries.length === 0) {
                    gridEl.innerHTML = '<div class="crm-conn-empty">' + esc(t("crmConnections.noMatch", "No CRM matches your search.")) + "</div>";
                    return;
                }

                gridEl.innerHTML = visibleEntries.map(function (entry) {
                    var status = statusById[entry.id] || { connected: false };
                    var isSoon = entry.badge === "soon";
                    var isActive = entry.id === activeProviderId && status.connected;
                    // A client is licensed for exactly one CRM at a time: once any
                    // provider is active, every other card is locked — connecting
                    // a new one is only possible after deleting the current
                    // connection, never a direct "switch" action.
                    var isLockedByOther = !isSoon && activeProviderId && activeProviderId !== entry.id;

                    var actionHtml;
                    if (isSoon) {
                        actionHtml = '<button class="sf-btn sf-btn--secondary crm-conn-action" disabled title="' + esc(t("crmConnections.comingSoon", "Coming soon")) + '"><i class="fa-solid fa-lock" aria-hidden="true"></i> ' + esc(t("crmConnections.soon", "Soon")) + "</button>";
                    } else if (isActive) {
                        actionHtml =
                            '<button class="sf-btn sf-btn--secondary crm-conn-action crm-conn-action--manage" data-action="manage" data-provider="' + entry.id + '">' + esc(t("crmConnections.manage", "Manage")) + "</button>" +
                            '<button class="sf-btn sf-btn--danger-outline crm-conn-action crm-conn-action--delete" data-action="disconnect" data-provider="' + entry.id + '">' + esc(t("crmConnections.deleteConnection", "Delete connection")) + "</button>";
                    } else if (isLockedByOther) {
                        actionHtml = '<button class="sf-btn sf-btn--secondary crm-conn-action" disabled title="' + esc(t("crmConnections.lockedTitle", "Delete the current connection before connecting a different CRM")) + '"><i class="fa-solid fa-lock" aria-hidden="true"></i> ' + esc(t("crmConnections.locked", "Locked")) + "</button>";
                    } else {
                        actionHtml = '<button class="sf-btn sf-btn--primary crm-conn-action" data-action="connect" data-provider="' + entry.id + '"><i class="fa-solid fa-plus" aria-hidden="true"></i> ' + esc(t("crmConnections.connect", "Connect")) + "</button>";
                    }

                    return (
                        '<div class="crm-conn-card' + (isActive ? " crm-conn-card--active" : "") + (isLockedByOther ? " crm-conn-card--locked" : "") + '" data-provider-card="' + entry.id + '">' +
                            (isActive ? '<span class="crm-conn-badge crm-conn-badge--active">' + esc(t("crmConnections.active", "Active")) + "</span>" : "") +
                            '<div class="crm-conn-card-head">' +
                                '<div class="crm-conn-avatar"><i class="' + entry.icon + '" aria-hidden="true" style="color:' + entry.iconColor + ';"></i></div>' +
                                '<div class="crm-conn-card-title">' +
                                    '<div class="crm-conn-name-row">' +
                                        "<span class=\"crm-conn-name\">" + esc(entry.label) + "</span>" +
                                        badgeHtml(entry) +
                                    "</div>" +
                                    '<div class="crm-conn-auth">' +
                                        (status.connected ? '<span class="crm-conn-status' + (status.connected ? " crm-conn-status--connected" : "") + '"><span class="crm-conn-status-dot"></span>' + esc(t("crmConnections.connected", "Connected")) + " · </span>" : "") +
                                        esc(entry.auth) +
                                    "</div>" +
                                "</div>" +
                            "</div>" +
                            '<p class="crm-conn-desc">' + esc(t(entry.descKey, entry.description)) + "</p>" +
                            (isActive && status.userInfo ? '<div class="crm-conn-meta"><i class="fa-regular fa-user" aria-hidden="true"></i> ' + esc(status.userInfo) + "</div>" : "") +
                            (!isActive ? '<div class="crm-conn-card-footer">' +
                                '<span class="crm-conn-status' + (status.connected ? " crm-conn-status--connected" : "") + '">' +
                                    '<span class="crm-conn-status-dot"></span>' +
                                    esc(status.connected ? t("crmConnections.connected", "Connected")
                                        : status.unavailable ? t("crmConnections.statusUnavailable", "Status unavailable")
                                        : t("crmConnections.notConnected", "Not connected")) +
                                "</span>" +
                            "</div>" : "") +
                            '<div class="crm-conn-actions' + (isActive ? " crm-conn-actions--full" : "") + '">' + actionHtml + "</div>" +
                        "</div>"
                    );
                }).join("");

                attachCatalogListeners(statusById, activeProviderId);
            }

            // Renders the full catalog shell (toolbar, search, filter tabs,
            // grid, delete-confirm modal) from current connection/active
            // state. Called on load and after any connect/disconnect —
            // filterState is preserved across these re-renders.
            function renderCatalog(statusById, activeProviderId) {
                var connectedCount = CATALOG.filter(function (e) {
                    return statusById[e.id] && statusById[e.id].connected;
                }).length;

                catalogContainer.innerHTML =
                    pageHeaderHtml() +
                    '<div class="crm-conn-toolbar">' +
                        '<div class="crm-conn-count">' + esc(t("crmConnections.connectedCount", "{0} of {1} CRMs connected", connectedCount, CATALOG.length)) + "</div>" +
                    "</div>" +
                    '<div class="crm-conn-hint">' +
                        '<i class="fa-solid fa-circle-info" aria-hidden="true"></i>' +
                        "<span>" + esc(t("crmConnections.oneCrmHint", "One active CRM per licence. To connect a different CRM, delete the current connection first.")) + "</span>" +
                    "</div>" +
                    '<div class="crm-conn-filterbar">' +
                        '<div class="crm-conn-search">' +
                            '<i class="fa-solid fa-magnifying-glass" aria-hidden="true"></i>' +
                            '<input type="text" class="crm-conn-search-input" placeholder="' + esc(t("crmConnections.searchPlaceholder", "Search a CRM...")) + '" value="' + esc(filterState.query) + '" aria-label="' + esc(t("crmConnections.searchPlaceholder", "Search a CRM...")) + '" />' +
                        "</div>" +
                        '<select class="crm-conn-filter-select" aria-label="' + esc(t("crmConnections.filterLabel", "Filter CRMs")) + '">' +
                            ["all", "connected", "available"].map(function (tab) {
                                var tabLabel = tab === "all" ? t("crmConnections.filterAll", "All")
                                    : tab === "connected" ? t("crmConnections.connected", "Connected")
                                    : t("crmConnections.filterAvailable", "Available");
                                return '<option value="' + tab + '"' + (filterState.tab === tab ? " selected" : "") + '>' + esc(tabLabel) + "</option>";
                            }).join("") +
                        "</select>" +
                    "</div>" +
                    '<div class="crm-conn-grid"></div>' +
                    '<div class="crm-autosync-slot"></div>' +
                    // Confirmation modal for deleting the active connection —
                    // hidden until a "disconnect" action is clicked.
                    '<div class="sf-modal-overlay crm-conn-delete-overlay" style="display:none;" role="presentation">' +
                        '<div class="sf-modal sf-modal--sm" role="alertdialog" aria-modal="true" aria-labelledby="crm-conn-delete-title">' +
                            '<div class="sf-modal__body" style="padding: 24px;">' +
                                '<h3 class="sf-modal__title" id="crm-conn-delete-title">' + esc(t("crmConnections.deleteTitle", "Delete connection?")) + "</h3>" +
                                '<p class="crm-conn-delete-text" style="margin: 12px 0 0; color: var(--sf-text-2);"></p>' +
                            "</div>" +
                            '<div class="sf-modal__footer">' +
                                '<button class="sf-btn sf-btn--secondary" data-action="delete-cancel">' + esc(t("crmConnections.cancel", "Cancel")) + "</button>" +
                                '<button class="sf-btn sf-btn--danger" data-action="delete-confirm">' + esc(t("crmConnections.deleteConnection", "Delete connection")) + "</button>" +
                            "</div>" +
                        "</div>" +
                    "</div>";

                renderCardsGrid(statusById, activeProviderId);
                renderAutoSync(activeProviderId);

                var searchInput = catalogContainer.querySelector(".crm-conn-search-input");
                searchInput.addEventListener("input", function () {
                    filterState.query = searchInput.value;
                    renderCardsGrid(statusById, activeProviderId);
                });

                var filterSelect = catalogContainer.querySelector(".crm-conn-filter-select");
                if (filterSelect) {
                    filterSelect.addEventListener("change", function () {
                        filterState.tab = filterSelect.value;
                        renderCardsGrid(statusById, activeProviderId);
                    });
                }
            }

            // The automatic sync only exists for Salesforce so far.
            var disposeAutoSync = null;
            function renderAutoSync(activeProviderId) {
                if (disposeAutoSync) { disposeAutoSync(); disposeAutoSync = null; }
                var slot = catalogContainer.querySelector(".crm-autosync-slot");
                if (!IS_LOCAL_DEV || !slot || activeProviderId !== "salesforce" || !that.binding.eventId ||
                    !(CrmConnections.AutoSyncCard && CrmConnections.AutoSyncCard.render)) { return; }
                disposeAutoSync = CrmConnections.AutoSyncCard.render(slot, that.binding.eventId);
            }

            function showDeleteConfirm(providerLabel, onConfirm) {
                var overlay = catalogContainer.querySelector(".crm-conn-delete-overlay");
                var text = overlay.querySelector(".crm-conn-delete-text");
                text.textContent = t("crmConnections.deleteText", "This will delete your {0} connection. Your field mappings are kept and apply again when you reconnect. Continue?", providerLabel);
                overlay.style.display = "flex";

                var cancelBtn = overlay.querySelector('[data-action="delete-cancel"]');
                var confirmBtn = overlay.querySelector('[data-action="delete-confirm"]');

                function cleanup() {
                    overlay.style.display = "none";
                    cancelBtn.removeEventListener("click", onCancel);
                    confirmBtn.removeEventListener("click", onConfirmClick);
                }
                function onCancel() { cleanup(); }
                function onConfirmClick() { cleanup(); onConfirm(); }

                cancelBtn.addEventListener("click", onCancel);
                confirmBtn.addEventListener("click", onConfirmClick);
            }

            function showAlert(title, message) {
                if (window.SalesforceLeadLib && typeof SalesforceLeadLib.showBatchAlertModal === "function") {
                    SalesforceLeadLib.showBatchAlertModal(message || "", { title: title });
                } else {
                    Log.print(Log.l.error, namespaceName + ".Controller. " + title + ": " + message);
                }
            }

            function connectFailureMessage(label, error) {
                if (error === "popup_blocked") {
                    return t("crmConnections.popupBlocked", "Your browser blocked the {0} sign-in window. Allow pop-ups for this site, then click Connect again.", label);
                }
                if (!error || error === "cancelled") {
                    return t("crmConnections.popupClosed", "The {0} sign-in window was closed before the connection was authorized. Click Connect to try again.", label);
                }
                return t("crmConnections.signInFailed", "{0} sign-in failed: {1}. Click Connect to try again.", label, error);
            }

            // connect() payloads carry the account as an object; checkConnection()
            // already returns a display string.
            function accountLabel(userInfo) {
                if (!userInfo) { return ""; }
                if (typeof userInfo === "string") { return userInfo; }
                return userInfo.display_name || userInfo.email || userInfo.user || userInfo.username || userInfo.name || "";
            }

            function attachCatalogListeners(statusById, activeProviderId) {
                catalogContainer.querySelectorAll(".crm-conn-action[data-action]").forEach(function (btn) {
                    btn.addEventListener("click", function () {
                        var action = btn.getAttribute("data-action");
                        var providerId = btn.getAttribute("data-provider");
                        var adapter = window.CrmProviders && CrmProviders.getAdapter(providerId);
                        if (!adapter || adapter.id !== providerId) {
                            // getAdapter() fell back to Salesforce for an
                            // unregistered id — nothing to do for that entry.
                            return;
                        }

                        if (action === "connect") {
                            var connectEntry = CATALOG.filter(function (e) { return e.id === providerId; })[0];
                            var connectLabel = connectEntry ? connectEntry.label : providerId;
                            var cancelConnect = null;
                            var userCancelled = false;
                            var cancelBtn = null;
                            var resetButton = function () {
                                btn.disabled = false;
                                btn.innerHTML = '<i class="fa-solid fa-plus" aria-hidden="true"></i> ' + esc(t("crmConnections.connect", "Connect"));
                                if (cancelBtn && cancelBtn.parentNode) { cancelBtn.parentNode.removeChild(cancelBtn); }
                                cancelBtn = null;
                            };
                            btn.disabled = true;
                            btn.textContent = t("crmConnections.connecting", "Connecting…");
                            connectInFlight = true;
                            // Adapters that don't take options (Salesforce, Dynamics) ignore them.
                            var connectOptions = {
                                onCancelable: function (cancel) { cancelConnect = cancel; },
                                // The popup looks closed but the provider may still be
                                // finishing (see openOAuthPopup's pollResult): keep
                                // waiting visibly, with a way out.
                                onWaiting: function () {
                                    btn.textContent = t("crmConnections.waiting", "Waiting for {0} authorization…", connectLabel);
                                    if (cancelBtn || !btn.parentNode) { return; }
                                    cancelBtn = document.createElement("button");
                                    cancelBtn.type = "button";
                                    cancelBtn.className = "sf-btn sf-btn--secondary crm-conn-action";
                                    cancelBtn.textContent = t("crmConnections.cancel", "Cancel");
                                    cancelBtn.addEventListener("click", function () {
                                        userCancelled = true;
                                        if (cancelConnect) { cancelConnect(); }
                                    });
                                    btn.parentNode.appendChild(cancelBtn);
                                }
                            };
                            Promise.resolve(adapter.connect(connectOptions)).then(function (result) {
                                // Popup closed without a message: the OAuth may still
                                // have succeeded (the message can be lost, e.g. when the
                                // provider's pages cut window.opener) and the backend
                                // can resolve the connection from the stored orgId. Ask
                                // the backend before calling it a cancel.
                                if (result && result.success === false && result.error === "cancelled" &&
                                    typeof adapter.checkConnection === "function") {
                                    return Promise.resolve(adapter.checkConnection()).then(function (status) {
                                        return status && status.connected
                                            ? { success: true, userInfo: status.userInfo }
                                            : result;
                                    }, function () { return result; });
                                }
                                return result;
                            }).then(function (result) {
                                // HubSpot/Dynamics report { success:false } on cancel,
                                // blocked popup or OAuth error. Salesforce resolves
                                // undefined either way, so it keeps its previous path.
                                if (result && result.success === false) {
                                    resetButton();
                                    if (!userCancelled) {
                                        showAlert(connectLabel, connectFailureMessage(connectLabel, result.error));
                                    }
                                    return;
                                }
                                CrmProviders.setActiveProvider(providerId);
                                if (CrmProviders.notifyConnectionChanged) {
                                    CrmProviders.notifyConnectionChanged(providerId);
                                }
                                if (result && result.success === true) {
                                    // Show the new connection immediately; the full
                                    // reload below only confirms it.
                                    var optimistic = {};
                                    CATALOG.forEach(function (e) {
                                        optimistic[e.id] = lastStatusById[e.id] || { id: e.id, connected: false, userInfo: "" };
                                    });
                                    optimistic[providerId] = { id: providerId, connected: true, userInfo: accountLabel(result.userInfo) };
                                    renderCatalog(optimistic, providerId);
                                }
                                return reload();
                            }).catch(function (err) {
                                Log.print(Log.l.error, namespaceName + ".Controller. connect error: " + (err && err.message));
                                resetButton();
                                showAlert(t("crmConnections.notAvailable", "Not available"), err && err.message);
                            }).then(function () {
                                connectInFlight = false;
                            });
                        } else if (action === "disconnect") {
                            var entry = CATALOG.filter(function (e) { return e.id === providerId; })[0];
                            showDeleteConfirm(entry ? entry.label : providerId, function () {
                                connectInFlight = true;
                                Promise.resolve(adapter.disconnect()).then(function () {
                                    if (CrmProviders.notifyConnectionChanged) {
                                        CrmProviders.notifyConnectionChanged(providerId);
                                    }
                                    return reload();
                                }).catch(function (err) {
                                    Log.print(Log.l.error, namespaceName + ".Controller. disconnect error: " + (err && err.message));
                                }).then(function () {
                                    connectInFlight = false;
                                });
                            });
                        } else if (action === "manage") {
                            // Manage = jump to CRM Settings' Field Configurator
                            // for the active provider.
                            Application.navigateById("crmSettings");
                        }
                    });
                });
            }

            // Shown in catalogContainer while reload()'s connection checks are
            // in flight, so switching events doesn't flash an empty
            // container between showLoading clearing and the real cards
            // rendering (they overlap: connect() re-check calls also refresh
            // rather than replace this, only the initial loadData() path
            // shows it since renderCatalog's own innerHTML replaces it).
            function renderCatalogSkeleton() {
                catalogContainer.innerHTML =
                    pageHeaderHtml() +
                    '<div class="crm-conn-toolbar">' +
                        '<div class="sf-skeleton" style="height: 20px; width: 180px;"></div>' +
                    "</div>" +
                    '<div class="crm-conn-filterbar">' +
                        '<div class="sf-skeleton" style="height: 38px; flex: 1; max-width: 320px;"></div>' +
                        '<div class="sf-skeleton" style="height: 38px; width: 220px; border-radius: var(--sf-radius-pill);"></div>' +
                    "</div>" +
                    '<div class="crm-conn-grid" aria-busy="true" aria-label="' + esc(t("crmConnections.loading", "Loading CRM connections")) + '">' +
                        CATALOG.map(function () {
                            return (
                                '<div class="crm-conn-card">' +
                                    '<div class="crm-conn-card-head">' +
                                        '<div class="sf-skeleton" style="width: 40px; height: 40px; border-radius: var(--sf-radius-sm);"></div>' +
                                        '<div style="flex: 1;">' +
                                            '<div class="sf-skeleton" style="height: 16px; max-width: 120px; margin-bottom: 8px;"></div>' +
                                            '<div class="sf-skeleton" style="height: 12px; max-width: 80px;"></div>' +
                                        "</div>" +
                                    "</div>" +
                                    '<div class="sf-skeleton" style="height: 13px; margin: 12px 0 4px;"></div>' +
                                    '<div class="sf-skeleton" style="height: 13px; max-width: 70%; margin-bottom: 16px;"></div>' +
                                    '<div class="crm-conn-card-footer">' +
                                        '<div class="sf-skeleton" style="height: 24px; width: 90px; border-radius: var(--sf-radius-pill);"></div>' +
                                        '<div class="sf-skeleton" style="height: 34px; width: 90px;"></div>' +
                                    "</div>" +
                                "</div>"
                            );
                        }).join("") +
                    "</div>";
            }

            // Checks every registered CATALOG entry's connection status in
            // parallel and re-renders. "soon" entries are never checked (no
            // adapter registered for them). Every adapter method here
            // (connect/disconnect/checkConnection) returns a native Promise
            // (they're plain async functions) — no WinJS.Promise bridging
            // needed except at loadData()'s own outer chain.
            function reload() {
                var checks = CATALOG.map(function (entry) {
                    var adapter = window.CrmProviders && CrmProviders.getAdapter(entry.id);
                    if (entry.badge === "soon" || !adapter || adapter.id !== entry.id || typeof adapter.checkConnection !== "function") {
                        return Promise.resolve({ id: entry.id, connected: false });
                    }
                    var timedOut = new Promise(function (resolve) {
                        setTimeout(function () {
                            resolve({ id: entry.id, connected: false, userInfo: "", unavailable: true });
                        }, STATUS_CHECK_TIMEOUT_MS);
                    });
                    var check = Promise.resolve(adapter.checkConnection()).then(function (result) {
                        return { id: entry.id, connected: !!(result && result.connected), userInfo: (result && result.userInfo) || "", unavailable: !!(result && result.unavailable) };
                    }).catch(function () {
                        return { id: entry.id, connected: false, userInfo: "" };
                    });
                    return Promise.race([check, timedOut]);
                });

                var myGeneration = loadGeneration;
                return Promise.all(checks).then(function (results) {
                    // Page disposed or event switched while checks were running.
                    if (myGeneration !== loadGeneration || !catalogContainer) { return; }
                    var statusById = {};
                    results.forEach(function (r) { statusById[r.id] = r; });
                    lastStatusById = statusById;
                    var activeProviderId = window.CrmProviders ? CrmProviders.resolveActiveCrmProvider() : "salesforce";
                    // Only treat the resolved provider as "active" if it's
                    // actually connected — resolveActiveCrmProvider() can return
                    // "salesforce" as a bare default with nothing connected yet.
                    if (!(statusById[activeProviderId] && statusById[activeProviderId].connected)) {
                        activeProviderId = null;
                    }
                    renderCatalog(statusById, activeProviderId);
                });
            }

            var loadData = function () {
                Log.call(Log.l.trace, namespaceName + ".Controller.");

                var myGeneration = ++loadGeneration;
                function isCurrent() { return myGeneration === loadGeneration; }

                // Fresh load (event switch) — don't carry a stale search/filter
                // from whatever event was previously viewed.
                filterState.query = "";
                filterState.tab = "all";

                if (catalogContainer) {
                    catalogContainer.innerHTML = "";
                }
                // Re-show the spinner for this fresh load (a prior load may
                // have already flipped this to false) — cleared again once
                // showInactive/the catalog below settles.
                that.binding.showLoading = true;

                var ret = new WinJS.Promise.as().then(function () {
                    var recordId = getRecordId();
                    var memoized = window.CrmProviders && CrmProviders.resolveEventId(recordId);
                    if (recordId && memoized) {
                        that.binding.eventId = memoized;
                        return WinJS.Promise.as();
                    }
                    return AppData.call("FCT_GetUniqueRecordID", {
                        pRelationName: "Veranstaltung",
                        pRecordID: recordId
                    }, function (json) {
                        if (!isCurrent()) { return; }
                        that.binding.eventId =
                            (json && json.d && json.d.results && json.d.results.FCT_GetUniqueRecordID);
                        if (window.CrmProviders) {
                            CrmProviders.rememberEventId(recordId, that.binding.eventId);
                        }
                    }, function (errorResponse) {
                        if (!isCurrent()) { return; }
                        AppData.setErrorMsg(that.binding, errorResponse);
                        that.binding.eventId = null;
                    });
                }).then(function () {
                    if (!isCurrent()) { return; }
                    // eventId is resolved (or definitively failed to resolve) —
                    // the branch below is about to fire, so the loading
                    // spinner is no longer needed.
                    that.binding.showLoading = false;
                    if (that.binding.eventId) {
                        that.binding.showInactive = false;
                        renderCatalogSkeleton();
                        return reload().catch(function (err) {
                            if (!isCurrent()) { return; }
                            Log.print(Log.l.error, namespaceName + ".Controller. reload error: " + (err && err.message));
                        });
                    } else {
                        that.binding.showInactive = true;
                        Log.print(Log.l.info, namespaceName + ".Controller. No eventId available for CRM connections");
                    }
                }).then(function () {
                    if (!isCurrent()) { return; }
                    AppBar.triggerDisableHandlers();
                });
                Log.ret(Log.l.trace);
                return ret;
            };
            this.loadData = loadData;

            that.processAll().then(function () {
                Log.print(Log.l.trace, "Binding wireup page complete");
                return that.loadData();
            }).then(function () {
                AppBar.notifyModified = true;
            });
            Log.ret(Log.l.trace);
        })
    });
})();
