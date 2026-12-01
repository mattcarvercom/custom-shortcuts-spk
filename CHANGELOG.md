# Changelog

## 1.1.0-1

- **Add all to desktop** puts every shortcut in the DSM menu on your DSM desktop in one click (and **To desktop** does it for the selected ones). It skips the ones already there and confirms the desktop was saved.
- The API now refuses a field it does not know (for example `icon` instead of `icons`) with a clear message instead of silently ignoring it.

## 1.0.0-1

First release.

- Manage DSM main-menu shortcuts from a window in DSM: add, edit, delete, icons (uploaded image or letter tile), export and import.
- **Fetch from address** suggests a title, description and icon from the page (a slow or missing icon never costs the title), and **Import from DSM reverse proxy** brings in the portals you already have.
- A friendly help page when DSM cannot reach the package (an Access Control Profile blocking it, or the package stopped), with the steps to fix it.
- Uninstalling the package removes all its shortcuts.
- Administrator-only API, verified against DSM's session and sync token.
- One noarch package for DSM 7.2 and later on Synology's Node.js v22.
