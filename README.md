<p align="center"><img src="icon.svg" width="96" alt="Custom Shortcuts icon"></p>

# Custom Shortcuts for DSM

Add your own shortcuts to the **DSM main menu**: your router, a self-hosted app, a dashboard, anything with a web address. A window in DSM lets administrators add, edit and remove shortcuts and give each one an icon. **Uninstalling the package removes every shortcut it created.**

- **Manage them in DSM.** Open *Custom Shortcuts* from the main menu: add a title, address, icon and an optional comment (upload any image, or use a colored letter tile). No files to edit, no rebuilding.
- **Icons are resized in your browser**, so the package needs no image tools.
- **Export / Import** your shortcuts (icons included) as a documented, versioned JSON file ([format and schema](docs/file-format.md)). Share a subset, leave your host name out so one file works anywhere, preview an import before it runs, and add, update or replace.
- **Fill in the form for you.** *Fetch from address* suggests a title, description and icon from the page; *From reverse proxy* turns your DSM reverse proxy rules into shortcuts.
- **Hide without deleting**, one at a time or all at once, and an optional global off switch.
- **Optional status.** A red dot on shortcuts whose address does not answer, and optionally hiding them automatically.
- **Optional desktop icons** for everyone's DSM desktop, a `*` marker in the title, and DSM's own one-time "new app" highlight after an update.
- **Clean uninstall.** Choose to keep your data, or to erase it (shown in red).
- **Administrators only.** Every request is checked against DSM itself: the session and sync token must belong to an administrator.
- **Nothing new exposed.** The service listens on a unix socket and DSM's own web server proxies it, like the [WeTTY](https://github.com/mattcarvercom/wetty-spk) package.
- **One package for every CPU** that Synology's Node.js v22 package supports (DSM 7.2 and later).

## Requirements

DSM 7.2 or later and Synology's **Node.js v22** package (22.13 or newer), installed automatically as a dependency when Package Center can find it; otherwise install it first.

## Install

Download the `.spk` from [Releases](https://github.com/mattcarvercom/custom-shortcuts-spk/releases), then Package Center > Manual Install. The package must be **running**: a stopped package hides its menu entries.

## How it works

- `recipe/spk/custom-shortcuts/src/server.js` is a dependency-free Node service (built-in `node:sqlite`). It stores the shortcuts in a SQLite database and, on every change, writes DSM's app config (`app/config`, one `url` entry per shortcut) and the icon files. DSM reads that config on the next page load.
- `src/web/` is the management page. `src/app/custom-shortcuts.js` shows it in a DSM window (an iframe, same-origin through DSM's nginx).
- `src/etc/*.mustache` is rendered by DSM into its own HTTPS server (`web-config` / `app-portal`): `/custom-shortcuts` is proxied to the service's unix socket.
- The service verifies the caller by asking DSM (`SYNO.Core.Desktop.Initdata`) with the browser's session cookie and sync token; a cookie alone (CSRF) or a non-administrator is rejected before anything is read or written.

Because the shortcuts are entries of this one package, removing the package removes them all. The list itself is kept in `/volume1/@appdata/custom-shortcuts` and comes back if you reinstall; delete that folder to remove it for good.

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
npm i --no-save playwright && node test/e2e.js   # drives the real page in Chromium
```

## License

MIT (see `LICENSE`).
