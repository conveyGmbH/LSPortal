// "Automatic sync" card on CRM Connections: one plan per event that sends new
// leads to Salesforce on a schedule (crm-backend /api/auto-sync/*).
/// <reference path="~/www/lib/SalesforceLeadLib/scripts/salesforceLeadLib.js" />

(function () {
    "use strict";

    var INTERVALS = [15, 30, 60, 120, 240, 1440, 10080];
    var DEV_INTERVALS = [5];
    var RUNS_SHOWN = 10;

    function t(key, fallback) {
        var text = fallback;
        try {
            var res = WinJS.Resources.getString(key);
            if (res && !res.empty) { text = res.value; }
        } catch (e) { /* keep fallback */ }
        var args = Array.prototype.slice.call(arguments, 2);
        return text.replace(/\{(\d+)\}/g, function (m, i) { return args[i] != null ? args[i] : m; });
    }

    function esc(s) {
        var div = document.createElement("div");
        div.textContent = String(s == null ? "" : s);
        return div.innerHTML;
    }

    function intervalLabel(minutes) {
        if (minutes === 10080) { return t("crmAutoSync.weekly", "Every week"); }
        if (minutes === 1440) { return t("crmAutoSync.daily", "Every day"); }
        if (minutes >= 60) { return minutes === 60 ? t("crmAutoSync.hourly", "Every hour") : t("crmAutoSync.everyHours", "Every {0} hours", minutes / 60); }
        return t("crmAutoSync.everyMinutes", "Every {0} minutes", minutes);
    }

    function formatTime(iso) {
        if (!iso) { return "–"; }
        var d = new Date(iso);
        return d.toLocaleDateString() + " " + d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    }

    // Same backend and identity headers as the manual Salesforce transfer.
    function request(method, path, body) {
        var lib = window.SalesforceLeadLib && SalesforceLeadLib._getInstance();
        if (!lib) { return Promise.reject(new Error("Salesforce library not initialized")); }
        var orgId = localStorage.getItem("orgId") || "";
        var token = localStorage.getItem("sf_session_token") || "";
        var headers = { "Accept": "application/json" };
        if (body !== undefined) { headers["Content-Type"] = "application/json"; }
        if (orgId) { headers["X-Org-Id"] = orgId; }
        if (token) { headers["X-Session-Token"] = token; }
        return fetch(lib.config.backendUrl + "/api/auto-sync" + path, {
            method: method,
            headers: headers,
            credentials: "include",
            body: body !== undefined ? JSON.stringify(body) : undefined
        }).then(function (res) {
            if (res.status === 204) { return null; }
            return res.json().catch(function () { return {}; }).then(function (data) {
                if (!res.ok) {
                    var err = new Error((data && data.message) || ("HTTP " + res.status));
                    err.status = res.status;
                    throw err;
                }
                return data;
            });
        });
    }

    function runSummaryHtml(run) {
        if (run.error || run.aborted) {
            return '<span class="crm-autosync-chip crm-autosync-chip--error">' + esc(run.error || run.aborted) + "</span>";
        }
        if (!run.due) {
            return '<span class="crm-autosync-chip">' + esc(t("crmAutoSync.noNewLeads", "No new leads")) + "</span>";
        }
        var chips = [];
        if (run.success) { chips.push('<span class="crm-autosync-chip crm-autosync-chip--ok">' + esc(t("crmAutoSync.sent", "{0} sent", run.success)) + "</span>"); }
        if (run.duplicate) { chips.push('<span class="crm-autosync-chip crm-autosync-chip--warn">' + esc(t("crmAutoSync.duplicates", "{0} duplicates", run.duplicate)) + "</span>"); }
        if (run.failed) { chips.push('<span class="crm-autosync-chip crm-autosync-chip--error">' + esc(t("crmAutoSync.failed", "{0} failed", run.failed)) + "</span>"); }
        if (run.skipped) { chips.push('<span class="crm-autosync-chip crm-autosync-chip--warn">' + esc(t("crmAutoSync.skipped", "{0} skipped", run.skipped)) + "</span>"); }
        return chips.join("");
    }

    function runProblemsHtml(run) {
        var problems = (run.results || []).filter(function (r) { return r.status === "Failed" || r.status === "Skipped"; });
        if (!problems.length) { return ""; }
        return '<ul class="crm-autosync-problems">' + problems.map(function (r) {
            return "<li><strong>" + esc(r.name) + "</strong>: " + esc(r.message) + "</li>";
        }).join("") + "</ul>";
    }

    function runsHtml(runs) {
        if (!runs.length) {
            return '<p class="crm-autosync-empty">' + esc(t("crmAutoSync.noRuns", "No run yet.")) + "</p>";
        }
        return '<ul class="crm-autosync-runs">' + runs.slice(0, RUNS_SHOWN).map(function (run) {
            var trigger = run.trigger === "manual" ? t("crmAutoSync.triggerManual", "Manual") : t("crmAutoSync.triggerSchedule", "Automatic");
            return (
                '<li class="crm-autosync-run">' +
                    '<div class="crm-autosync-run-head">' +
                        '<span class="crm-autosync-run-time">' + esc(formatTime(run.startedAt)) + "</span>" +
                        '<span class="crm-autosync-run-trigger">' + esc(trigger) + "</span>" +
                        '<span class="crm-autosync-run-chips">' + runSummaryHtml(run) + "</span>" +
                    "</div>" +
                    runProblemsHtml(run) +
                "</li>"
            );
        }).join("") + "</ul>";
    }

    // Renders the card into container for eventId. Returns a dispose function.
    function render(container, eventId) {
        var disposed = false;
        var plan = null;
        var busy = false;
        var intervals = (window.SalesforceLeadLib && !SalesforceLeadLib._detectEnvironment() ? DEV_INTERVALS : []).concat(INTERVALS);

        container.innerHTML =
            '<div class="crm-autosync">' +
                '<div class="crm-autosync-head">' +
                    '<div class="crm-autosync-title"><i class="fa-solid fa-rotate" aria-hidden="true"></i> ' + esc(t("crmAutoSync.title", "Automatic sync")) + "</div>" +
                    '<label class="crm-autosync-switch">' +
                        '<input type="checkbox" class="crm-autosync-enabled" disabled />' +
                        '<span class="crm-autosync-switch-track" aria-hidden="true"></span>' +
                        '<span class="crm-autosync-switch-label">' + esc(t("crmAutoSync.enabled", "Enabled")) + "</span>" +
                    "</label>" +
                "</div>" +
                '<p class="crm-autosync-desc">' + esc(t("crmAutoSync.description", "New leads of this event are sent to Salesforce automatically, 15 minutes after the scan at the earliest, with the field mapping from CRM Settings.")) + "</p>" +
                '<div class="crm-autosync-controls">' +
                    '<select class="crm-autosync-interval" disabled aria-label="' + esc(t("crmAutoSync.frequency", "Frequency")) + '"></select>' +
                    '<button class="sf-btn sf-btn--secondary crm-autosync-run-now" disabled><i class="fa-solid fa-paper-plane" aria-hidden="true"></i> ' + esc(t("crmAutoSync.runNow", "Send now")) + "</button>" +
                    '<span class="crm-autosync-message" role="status"></span>' +
                "</div>" +
                '<div class="crm-autosync-schedule"></div>' +
                '<div class="crm-autosync-journal-title">' + esc(t("crmAutoSync.journal", "Recent runs")) + "</div>" +
                '<div class="crm-autosync-journal"><span class="sf-spinner"></span></div>' +
            "</div>";

        var enabledEl = container.querySelector(".crm-autosync-enabled");
        var intervalEl = container.querySelector(".crm-autosync-interval");
        var runNowEl = container.querySelector(".crm-autosync-run-now");
        var messageEl = container.querySelector(".crm-autosync-message");
        var scheduleEl = container.querySelector(".crm-autosync-schedule");
        var journalEl = container.querySelector(".crm-autosync-journal");
        var switchLabelEl = container.querySelector(".crm-autosync-switch-label");

        function setMessage(text, isError) {
            messageEl.textContent = text || "";
            messageEl.className = "crm-autosync-message" + (isError ? " crm-autosync-message--error" : "");
        }

        function setBusy(value) {
            busy = value;
            enabledEl.disabled = value;
            intervalEl.disabled = value;
            runNowEl.disabled = value;
        }

        function renderForm() {
            var current = plan ? plan.intervalMinutes : 60;
            var options = intervals.indexOf(current) === -1 ? intervals.concat([current]).sort(function (a, b) { return a - b; }) : intervals;
            intervalEl.innerHTML = options.map(function (m) {
                return '<option value="' + m + '"' + (m === current ? " selected" : "") + ">" + esc(intervalLabel(m)) + "</option>";
            }).join("");
            enabledEl.checked = !!(plan && plan.enabled);
            switchLabelEl.textContent = enabledEl.checked ? t("crmAutoSync.enabled", "Enabled") : t("crmAutoSync.disabled", "Disabled");
            scheduleEl.innerHTML = plan && plan.enabled
                ? esc(t("crmAutoSync.lastRun", "Last run: {0}", formatTime(plan.lastRunAt))) + " · " + esc(t("crmAutoSync.nextRun", "Next run: {0}", formatTime(plan.nextRunAt)))
                : plan && plan.pausedReason
                    ? esc(t("crmAutoSync.paused", "Paused because the Salesforce connection was lost. Reconnect if needed, then switch the sync on again."))
                    : esc(t("crmAutoSync.off", "Automatic sync is off for this event."));
        }

        function loadRuns() {
            if (!plan) {
                journalEl.innerHTML = runsHtml([]);
                return Promise.resolve();
            }
            return request("GET", "/plans/" + plan.id + "/runs?limit=" + RUNS_SHOWN).then(function (runs) {
                if (!disposed) { journalEl.innerHTML = runsHtml(runs || []); }
            });
        }

        function load() {
            return request("GET", "/plans?eventId=" + encodeURIComponent(eventId)).then(function (plans) {
                if (disposed) { return; }
                plan = (plans && plans[0]) || null;
                renderForm();
                setBusy(false);
                return loadRuns();
            }).catch(function (err) {
                if (disposed) { return; }
                journalEl.innerHTML = "";
                setMessage(err.status === 401
                    ? t("crmAutoSync.notConnected", "Connect Salesforce to set up the automatic sync.")
                    : t("crmAutoSync.loadFailed", "Automatic sync unavailable: {0}", err.message), true);
            });
        }

        function save() {
            setBusy(true);
            setMessage(t("crmAutoSync.saving", "Saving…"));
            return request("PUT", "/plans", {
                eventId: eventId,
                enabled: enabledEl.checked,
                intervalMinutes: Number(intervalEl.value)
            }).then(function (saved) {
                if (disposed) { return; }
                plan = saved;
                renderForm();
                setMessage(t("crmAutoSync.saved", "Saved"));
                return loadRuns();
            }).catch(function (err) {
                if (disposed) { return; }
                renderForm();
                setMessage(t("crmAutoSync.saveFailed", "Could not save: {0}", err.message), true);
            }).then(function () {
                if (!disposed) { setBusy(false); }
            });
        }

        enabledEl.addEventListener("change", save);
        intervalEl.addEventListener("change", save);

        runNowEl.addEventListener("click", function () {
            if (busy) { return; }
            // "Send now" works without a schedule: keep the plan as it is, or create it switched off.
            var ensure = plan ? Promise.resolve(plan) : request("PUT", "/plans", { eventId: eventId, enabled: false, intervalMinutes: Number(intervalEl.value) });
            setBusy(true);
            setMessage(t("crmAutoSync.running", "Sending…"));
            ensure.then(function (p) {
                plan = p;
                return request("POST", "/plans/" + p.id + "/run");
            }).then(function (run) {
                if (disposed) { return; }
                setMessage(run.error || run.aborted
                    ? t("crmAutoSync.runFailed", "Run stopped: {0}", run.error || run.aborted)
                    : t("crmAutoSync.runDone", "{0} of {1} new leads sent", run.success + run.duplicate, run.due), !!(run.error || run.aborted || run.failed));
                return load();
            }).catch(function (err) {
                if (disposed) { return; }
                setMessage(err.status === 409
                    ? t("crmAutoSync.alreadyRunning", "A sync for this event is already running.")
                    : t("crmAutoSync.runFailed", "Run stopped: {0}", err.message), true);
                setBusy(false);
            });
        });

        load();
        return function dispose() {
            disposed = true;
            container.innerHTML = "";
        };
    }

    WinJS.Namespace.define("CrmConnections.AutoSyncCard", { render: render });
})();
