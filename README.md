<p align="center"><img src="icon.svg" width="96" alt="Custom Shortcuts icon"></p>

# Custom Shortcuts for DSM

> **Install from the package source:** [mattcarvercom.github.io/packages](https://mattcarvercom.github.io/packages/) has the setup steps and every package, with update notices in Package Center.

Add your own shortcuts to the **DSM main menu**: your router, a self-hosted app, a dashboard, anything with a web address. A window in DSM lets administrators add, edit and remove shortcuts and give each one an icon. **Uninstalling the package removes every shortcut it created.**

- **Manage them in DSM.** Open *Custom Shortcuts* from the main menu: add a title, address, icon and an optional comment (upload any image, or use a colored letter tile). No files to edit, no rebuilding.
- **Icons are resized in your browser**, so the package needs no image tools.
- **Export / Import** your shortcuts (icons included) as a documented, versioned JSON file ([format and schema](docs/file-format.md)). Tick the ones you want (or all) and export them, with or without your host name. Share a subset, leave your host name out so one file works anywhere, preview an import before it runs, and add, update or replace.
- **Fill in the form for you.** *Fetch from address* suggests a title, description and icon from the page; *Import > From DSM reverse proxy* turns your reverse proxy rules into shortcuts, and *Import > From Docker containers* shows your Container Manager containers in a table, one row each, with its icon, title, address and published ports. The address is the DSM reverse proxy rule that leads to one of its ports; without one it is this NAS and a port that answers with a web page (the other choices are in the address list). Services that answer with data instead of a page (APIs, MCP servers, SSH, sync ports) and containers without a port are set aside, and containers that already have a shortcut are hidden until you ask for them. Pages are read when the list opens, a few at a time, for the icon, title and comment.
- **Hide without deleting** by ticking rows and pressing Hide or Show, and an optional global off switch.
- **Optional `*` marker** in menu titles, a global off switch (both in Settings), and DSM's own one-time "new app" highlight after you update the menu.
- **Clean uninstall.** DSM asks whether to keep your data or erase it.
- **Administrators only.** Every request is checked against DSM itself: the session and sync token must belong to an administrator.
- **Nothing new exposed.** The service listens on a unix socket and DSM's own web server proxies it, like the [WeTTY](https://github.com/mattcarvercom/wetty-spk) package.
- **One package for every CPU** that Synology's Node.js v22 package supports (DSM 7.2 and later).

## Requirements

DSM 7.2 or later and Synology's **Node.js v22** package (22.13 or newer), installed automatically as a dependency when Package Center can find it; otherwise install it first.

## Install

### From Package Center (recommended)

Add the package source once and DSM offers new versions as updates:

1. In DSM open **Package Center > Settings > Package Sources** and choose **Add**.
2. Name it anything and enter `https://mattcarvercom.github.io/packages/index.json`. It must be the `index.json` address.
3. In the same Settings window, **Trust level** must allow publishers other than Synology.
4. Open **Community**, find **Custom Shortcuts** and choose **Install**. DSM warns that the package is not from Synology; that is expected for every package that is not.

The source also carries the other DSM packages from this account. How it works: [mattcarvercom/packages](https://github.com/mattcarvercom/packages).

### Manual install

Download the `.spk` from [Releases](https://github.com/mattcarvercom/custom-shortcuts-spk/releases), then Package Center > Manual Install. The package must be **running**: a stopped package hides its menu entries.

**If you use an Access Control Profile for DSM:** open Control Panel > Login Portal > Applications, select **Custom Shortcuts**, click Edit, and under *Access Control Profile* choose the same profile you use for DSM. A new application has none, so DSM answers `/custom-shortcuts/` with "Sorry, the page you are looking for is not found" until you set it. Opening Custom Shortcuts inside DSM shows these steps with an *Open it for me* button that takes you to Login Portal > Applications. Without an Access Control Profile there is nothing to do. A package cannot set this for you on install: DSM keeps it as an administrator's choice.

## How it works

- `recipe/spk/custom-shortcuts/src/server.js` is a dependency-free Node service (built-in `node:sqlite`). It stores the shortcuts in a SQLite database and, on every change, writes DSM's app config (`app/config`, one `url` entry per shortcut) and the icon files. DSM reads that config on the next page load.
- `src/web/` is the management page. `src/app/custom-shortcuts.js` shows it in a DSM window (an iframe, same-origin through DSM's nginx).
- `src/etc/*.mustache` is rendered by DSM into its own HTTPS server (`web-config` / `app-portal`): `/custom-shortcuts` is proxied to the service's unix socket.
- The service verifies the caller by asking DSM (`SYNO.Core.Desktop.Initdata`) with the browser's session cookie and sync token; a cookie alone (CSRF) or a non-administrator is rejected before anything is read or written.

Because the shortcuts are entries of this one package, removing the package removes them all. The list itself is kept in `/volume1/@appdata/custom-shortcuts` and comes back if you reinstall; delete that folder to remove it for good.

## Languages

The management window, its messages and the "can't open" page follow the language of the signed-in DSM user: English, Chinese (Simplified), French, German, Italian, Japanese, Portuguese (Brazil), Russian and Spanish. DSM languages that are not translated show English. The same eight appear in the Package Center description.

The window's texts are one file per language in `src/web/lang/` (`enu.js` is the source of truth); DSM's own texts (the close and restart prompts) are in `src/app/texts/<language>/strings`, and the "can't open" page's in `src/app/unavailable-text.js`. The translations are machine-made starting points. To correct one, change the text in the language's file and open a pull request; `node --test test/i18n.test.js` checks that every language has every text with the same `{placeholders}`. To add a language, copy `enu.js`, register its three-letter DSM code in `src/server.js`, `src/web/index.html`, `src/web/i18n.js`, the Makefile and the test.

## Build

The package is a [SynoCommunity spksrc](https://github.com/SynoCommunity/spksrc) recipe (`recipe/spk/custom-shortcuts`), so these SPKs are the ones SynoCommunity builds. CI does exactly this; by hand you need Docker:

```sh
git clone https://github.com/SynoCommunity/spksrc && cd spksrc
git checkout <SPKSRC_REF from .github/workflows/build.yml>
cp -r ../custom-shortcuts-spk/recipe/spk/custom-shortcuts spk/
docker run --rm -v "$PWD:/spksrc" -w /spksrc/spk/custom-shortcuts ghcr.io/synocommunity/spksrc:latest make arch-noarch-7.2
# -> packages/custom-shortcuts_noarch-dsm72_<version>.spk
```

## Test

```sh
node --test test/server.test.js        # API, DSM session checks, file modes (Node 22.13+; uses a mock DSM)
node --test test/i18n.test.js          # every language has every text, with the same placeholders
npm i --no-save playwright && node test/e2e.js   # drives the real page in Chromium
```

## License

MIT (see `LICENSE`).
