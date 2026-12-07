# Changelog

## 1.3.0-1

- **Import > From Docker containers** lists the containers in Container Manager, one row per published port. Where a DSM reverse proxy rule leads to the port, that address is offered first (a container can have several), then this NAS and the port. The page's title, comment and icon are read from the container's own port on the NAS, so it works when the published address cannot be reached from the NAS. Select all imports every web container at once.
- Containers that already have a shortcut (remembered by container name, or because a shortcut opens one of their addresses) are hidden, with a toggle and a count; ports that are almost never web pages (SSH, databases, mail) and containers without a port are hidden unless you ask.
- The file format is now schema 3: an optional `container` on a shortcut. Files from schema 1 and 2 still import. The window, the DSM texts and all nine languages cover the new dialog.

## 1.2.0-1

- The management window now follows the language of the signed-in DSM user: English, Chinese (Simplified), French, German, Italian, Japanese, Portuguese (Brazil), Russian and Spanish. Other DSM languages show English. This covers the window, its messages, the validation errors, the "can't open" page and the close and restart prompts. The translations are machine-made starting points; corrections are welcome as pull requests.
- A test checks that every language has every text with the same placeholders, and that the page uses no text that does not exist.
- Fixed: "Add all to desktop" with nothing to add said "Nothing to add.." (two periods).

## 1.1.1-1

- Package Center now shows the description in all eight DSM languages. The translated descriptions were in the recipe but never reached the package (a semicolon in them cut the build's INFO generation short); they are fixed and the build checks for them.

## 1.1.0-1

- The service socket is no longer world-accessible: it is owned by the package user and group `http` (DSM's nginx, which the package user now joins) with mode 660, so other local users cannot connect to it around DSM and nginx. The API still needs a DSM administrator session.
- A missing or too-old Node.js now stops the service from starting (it used to start a throwaway process and report the package as running), and Package Center enforces Node.js 22.13.0 or newer.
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
