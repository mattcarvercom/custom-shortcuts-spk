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

    window.addEventListener("message", function (ev) {
        if (ev.origin !== window.location.origin || !ev.data || ev.data.type !== PKG + ":apply" || !fromOurPage(ev.source)) { return; }
        var source = ev.source, reply = function (ok) { try { source.postMessage({type: PKG + ":applied", ok: ok}, window.location.origin); } catch (e) { /* page is gone */ } };
        if (busy) { reply(true); return; }   // a restart is already under way and picks up everything saved so far
        busy = true;
        call("stop").then(function () { return start(1); }).then(function () { return backUp(Date.now() + 60000); })
            .then(function () {
                busy = false; window.CustomShortcutsNotice = true; reply(true);
                if (SYNO.SDS.AppLaunch) { SYNO.SDS.AppLaunch("SYNO.SDS.CustomShortcuts.Application"); }   // reopen if DSM closed it
            })
            .catch(function () {
                busy = false; reply(false);
                Ext.MessageBox.alert("Custom Shortcuts", "The package could not be restarted automatically. Start Custom Shortcuts in Package Center, then reload this page.");
            });
    });
})();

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
    }
});
