// This file is what DSM loads in every session (the hidden Agent app starts it when the desktop loads) and when the app is opened.
// DSM builds its UI configuration (and so the main menu) once and keeps it until a package stops or starts, so after the
// management page saves a change it asks this desktop code, through postMessage, to restart this package: stop, then start.
// It lives here and not in the page because DSM may close the window while the package is stopped and the page would
// vanish halfway through; this code stays loaded and always finishes the start (and reopens the window).
(function () {
    var PKG = "custom-shortcuts", busy = false;
    window.CustomShortcutsNotice = false;   // the reopened window reads this once to say the menu was refreshed

    function call(method) {
        return fetch("/webapi/entry.cgi", {
            method: "POST", credentials: "same-origin",
            headers: {"X-SYNO-TOKEN": _S("SynoToken"), "Content-Type": "application/x-www-form-urlencoded"},
            body: new URLSearchParams({api: "SYNO.Core.Package.Control", method: method, version: "1", id: PKG})
        }).then(function (r) { return r.json(); }).then(function (j) {
            if (!j || j.success !== true) { throw new Error(method + " failed"); }
        });
    }
    function wait(ms) { return new Promise(function (ok) { setTimeout(ok, ms); }); }
    function start(attempt) {
        return call("start").catch(function (e) {
            if (attempt >= 3) { throw e; }
            return wait(2000).then(function () { return start(attempt + 1); });
        });
    }
    function backUp(deadline) {
        return fetch("/" + PKG + "/api/me", {credentials: "same-origin", headers: {"X-SYNO-TOKEN": _S("SynoToken")}})
            .then(function (r) { if (!r.ok) { throw new Error("not yet"); } })
            .catch(function (e) {
                if (Date.now() > deadline) { throw e; }
                return wait(1000).then(function () { return backUp(deadline); });
            });
    }
    function fromOurPage(source) {
        var frames = document.getElementsByTagName("iframe");
        for (var i = 0; i < frames.length; i++) {
            if (frames[i].contentWindow === source && (frames[i].getAttribute("src") || "").indexOf("/" + PKG + "/") === 0) { return true; }
        }
        return false;
    }

    // stop, start, wait until the package answers again; reopen the window afterwards when asked to
    function restartPackage(reopen) {
        if (busy) { return Promise.resolve(true); }   // a restart is already under way and picks up everything saved so far
        busy = true;
        return call("stop").then(function () { return start(1); }).then(function () { return backUp(Date.now() + 60000); })
            .then(function () {
                busy = false; window.CustomShortcutsPending = 0; window.CustomShortcutsNotice = true;
                if (window.CustomShortcutsAgent) { window.CustomShortcutsAgent.afterRestart(); }
                if (reopen && SYNO.SDS.AppLaunch) { SYNO.SDS.AppLaunch("SYNO.SDS.CustomShortcuts.Application"); }   // reopen if DSM closed it
                return true;
            })
            .catch(function () {
                busy = false;
                Ext.MessageBox.alert("Custom Shortcuts", "The package could not be restarted automatically. Start Custom Shortcuts in Package Center, then reload this page.");
                return false;
            });
    }
    window.CustomShortcutsRestart = restartPackage;
    window.CustomShortcutsPending = 0;   // how many saved changes are not in the menu yet, as last reported by the page

    window.addEventListener("message", function (ev) {
        if (ev.origin !== window.location.origin || !ev.data || !fromOurPage(ev.source)) { return; }
        if (ev.data.type === PKG + ":pending") { window.CustomShortcutsPending = Number(ev.data.pending) || 0; window.CustomShortcutsFresh = Array.isArray(ev.data.fresh) ? ev.data.fresh : []; return; }
        if (ev.data.type !== PKG + ":apply") { return; }
        var source = ev.source;
        restartPackage(true).then(function (ok) { try { source.postMessage({type: PKG + ":applied", ok: ok}, window.location.origin); } catch (e) { /* page is gone */ } });
    });
})();

// ---- background agent ------------------------------------------------------------------------------------------------
// DSM starts the hidden app SYNO.SDS.CustomShortcuts.Agent (see the app config) in every user's session when the desktop
// loads, so this code runs for everyone, not only for administrators who open the manager window. It does three small
// things, each only if the administrator turned the matching setting on, and each fails quietly if DSM's internal pieces
// are not there (they are DSM internals, not a documented API):
//   - red dots: DSM's main menu already draws a dot on an icon when an app has something to flag. The shortcuts whose
//     address does not answer are flagged through that same mechanism.
//   - desktop icons: shortcuts the person can see are added to their desktop once; ones this code added are removed again
//     when the shortcut is hidden or deleted or the setting is turned off. Icons the person put there are never touched.
//   - the "new app" highlight: right after the menu was rebuilt, DSM's own one-time marker is set on what is new.
(function () {
    var PKG = "custom-shortcuts", PREFIX = "SYNO.SDS.CustomShortcuts.S", MAIN = "SYNO.SDS.CustomShortcuts.Application";
    var agent = window.CustomShortcutsAgent = {monitor: false, down: [], registered: false, started: false};

    function get(path) {
        return fetch("/" + PKG + "/api/" + path, {credentials: "same-origin", headers: {"X-SYNO-TOKEN": _S("SynoToken")}})
            .then(function (r) { if (!r.ok) { throw new Error(String(r.status)); } return r.json(); });
    }
    function appId(id) { return PREFIX + id; }
    function quiet(fn) { try { fn(); } catch (e) { /* DSM internals changed: do nothing */ } }

    // red dots ----------------------------------------------------------------------------------------------------
    function refreshStatus() {
        return get("status").then(function (s) { agent.monitor = !!s.monitor; agent.down = s.down || []; })
            .catch(function () { agent.monitor = false; agent.down = []; });
    }
    function badges() {   // DSM calls this on its own 10 second poll; the answer maps app ids to {unread, time}
        var out = {}, now = Math.floor(Date.now() / 1000);
        if (agent.monitor) { agent.down.forEach(function (id) { out[appId(id)] = {unread: 1, time: now}; }); }
        return out;
    }
    function registerBadges() {
        quiet(function () {
            if (agent.registered || !SYNO.SDS.StatusNotifier) { return; }
            // DSM's poll needs one API call per source; this cheap read-only call is only a carrier, its answer is ignored
            SYNO.SDS.StatusNotifier.fireEvent("registerappnotify", MAIN, {api: "SYNO.Core.Desktop.Timeout", version: 1, method: "get"}, badges, window);
            agent.registered = true;
        });
    }

    // desktop icons -----------------------------------------------------------------------------------------------
    function reconcileDesktop(attempt) {
        var D = SYNO.SDS.Desktop;
        if (!D || typeof D.addLaunchItem !== "function" || typeof D.removeLaunchItem !== "function" || !Array.isArray(D.iconItems)) {
            if ((attempt || 0) < 10) { setTimeout(function () { reconcileDesktop((attempt || 0) + 1); }, 1500); }
            return;
        }
        get("desktop").then(function (r) {
            quiet(function () {
                var U = SYNO.SDS.UserSettings, placed = (U.getProperty(MAIN, "placed") || []).map(Number), want = r.enabled ? r.ids.map(Number) : [];
                var onDesk = function (cls) { return D.iconItems.filter(function (i) { return i.className === cls; }); };
                var next = [];
                placed.forEach(function (id) {   // ones this code put there that should no longer be
                    if (want.indexOf(id) < 0) { onDesk(appId(id)).forEach(function (i) { D.removeLaunchItem(i.id, {saveState: true}); }); } else { next.push(id); }
                });
                want.forEach(function (id) {     // new ones: added once, and only if the person does not have it already
                    if (next.indexOf(id) < 0 && !onDesk(appId(id)).length) {
                        D.addLaunchItem({className: appId(id), itemType: "desktop"}, -1, {saveState: true}); next.push(id);
                    }
                });
                if (next.slice().sort().join() !== placed.slice().sort().join()) { U.setProperty(MAIN, "placed", next); }
            });
        }).catch(function () { /* package stopped or not signed in: nothing to do */ });
    }

    // the one-time "new app" highlight ------------------------------------------------------------------------------
    function highlight(ids) {
        quiet(function () {
            var U = SYNO.SDS.UserSettings;
            if (!ids || !ids.length || !U || !SYNO.SDS.AppUtil || typeof SYNO.SDS.AppUtil.isNewApp !== "function") { return; }
            var list = (U.getProperty("Desktop", "new_app_list") || []).slice();
            ids.forEach(function (id) { if (list.indexOf(appId(id)) < 0) { list.push(appId(id)); } });
            U.setProperty("Desktop", "new_app_list", list);
        });
    }

    agent.start = function () {
        if (agent.started) { return; }
        agent.started = true;
        refreshStatus().then(registerBadges);
        setInterval(refreshStatus, 60000);
        reconcileDesktop(0);
    };
    // the package was restarted so DSM rebuilt its menu: DSM may have dropped our registration, and what is new gets highlighted
    agent.afterRestart = function () {
        agent.registered = false; refreshStatus().then(registerBadges);
        highlight(window.CustomShortcutsFresh); window.CustomShortcutsFresh = [];
    };
})();

Ext.define("SYNO.SDS.CustomShortcuts.Agent", {
    extend: "SYNO.SDS.AppInstance",
    initInstance: function () {
        this.addInstance(new Ext.Component({appInstance: this}));   // no window: DSM only needs an instance to keep alive
        if (window.CustomShortcutsAgent) { window.CustomShortcutsAgent.start(); }
    }
});

Ext.define("SYNO.SDS.CustomShortcuts.Application", {
    extend: "SYNO.SDS.AppInstance",
    appWindowName: "SYNO.SDS.CustomShortcuts.MainWindow"
});

Ext.define("SYNO.SDS.CustomShortcuts.MainWindow", {
    extend: "SYNO.SDS.AppWindow",

    constructor: function (cfg) {
        this.appInstance = cfg.appInstance;   // DSM reads icon/app info from it during construction

        // The page talks to the package's own API, which asks DSM whether the caller is an administrator. DSM's
        // sync token travels in the URL fragment (never sent to a server, removed from the address bar by the page).
        var token = _S("SynoToken") || "";
        var applied = window.CustomShortcutsNotice === true; window.CustomShortcutsNotice = false;
        this.callParent([Ext.apply({
            width: 920, height: 740, minWidth: 560, minHeight: 380,
            layout: "fit",
            items: [{
                xtype: "box",
                autoEl: {tag: "iframe", src: "/custom-shortcuts/#t=" + encodeURIComponent(token) + (applied ? "&n=applied" : ""), frameborder: "0",
                         style: "width:100%;height:100%;border:0"}
            }]
        }, cfg)]);

        // leaving with saved changes the menu does not show yet: offer to update it first
        this.on("beforeclose", function () {
            var n = window.CustomShortcutsPending || 0, win = this;
            if (!n || this.csLeaving) { return true; }
            Ext.MessageBox.show({
                title: "Custom Shortcuts",
                msg: n + (n === 1 ? " change is" : " changes are") + " saved but not in the DSM menu yet. Update the menu now? DSM closes this window while it updates.",
                buttons: Ext.MessageBox.YESNOCANCEL,
                icon: Ext.MessageBox.QUESTION,
                fn: function (btn) {
                    if (btn === "cancel") { return; }
                    win.csLeaving = true;
                    if (btn === "yes") { window.CustomShortcutsRestart(false); } else { win.close(); }
                }
            });
            return false;
        }, this);
    }
});
