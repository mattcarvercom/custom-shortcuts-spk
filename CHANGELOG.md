# Changelog

## 1.3.1-1

- **Import > From Docker containers** is now a wide table with one row per container (it used to list a container once per port). Columns: icon and title, address, ports (NAS port → container port). The address is a reverse proxy rule that leads to one of its ports; without one, this NAS and a port that answers with a web page. The other choices are in the address list as plain addresses, and the header box selects every row. The button shows how many are ticked.
- When the dialog opens, each published port that no reverse proxy rule leads to is tested for a web page (loopback, headers only, 2.5 seconds). Services that answer with data or nothing (APIs, MCP servers, SSH, sync ports) are muted and hidden unless you ask. Redirects and sign-in challenges count as web servers.
- Every web row is read as soon as the list is up (8 at a time, short time limits) for its page's title, comment and icon, which show in the table. A container image's own icon or logo label is tried first. The dialog keeps its size while the rows arrive. The "Read each address" switch is gone: reading is always on.
- A port number is no longer added to saved titles.
- The buttons for selected shortcuts are Show, Hide, Send to desktop, Delete (with a confirmation) and Export. Delete is new.
- Delete for several shortcuts is one request that takes one pass over DSM's privilege rules, instead of one pass per shortcut (25 deletions took about 20 seconds). While it runs, a translucent cover with a spinner says what is happening.
- With no shortcuts, the select-all box, the filter and the selection bar are hidden, and the start screen lists ways to begin (Import > From Docker containers, From DSM reverse proxy, From a file, Add shortcut) with the button names in bold.
- Reading a page through a container's own port now sends the address you use as the Host name, so servers that only answer to their own name (such as Paperless, which gave "Bad Request (400)") return their real page. A page that still answers with an error status no longer suggests a title or comment.
- The Docker table's ports are ordered (the port the shortcut will use, other web ports, then the rest), and a struck-through port explains itself on hover.
- The empty list is a centered start screen with four buttons (From Docker containers, From DSM reverse proxy, From a file, Add shortcut), each with one line of help. The Delete all button in Settings is gone: select all, then Delete (with its confirmation) does the same.
- All nine languages cover the new texts.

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
