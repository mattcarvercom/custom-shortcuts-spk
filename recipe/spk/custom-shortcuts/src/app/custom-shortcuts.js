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
        this.callParent([Ext.apply({
            width: 920, height: 740, minWidth: 560, minHeight: 380,
            layout: "fit",
            items: [{
                xtype: "box",
                autoEl: {tag: "iframe", src: "/custom-shortcuts/#t=" + encodeURIComponent(token), frameborder: "0",
                         style: "width:100%;height:100%;border:0"}
            }]
        }, cfg)]);
    }
});
