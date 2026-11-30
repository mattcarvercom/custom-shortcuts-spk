# Custom Shortcuts service. The backend listens on a unix socket in the package var directory (DSM's nginx proxies
# /custom-shortcuts to it, see etc/custom-shortcuts.mustache), keeps the list in SQLite and writes DSM's app config.

CS_HOME="${SYNOPKG_PKGDEST}/share/custom-shortcuts"
NODE_BIN="/var/packages/Node.js_v22/target/usr/local/bin/node"
MIN_NODE="22.13.0"          # built-in node:sqlite
CS_SOCK="${SYNOPKG_PKGVAR}/custom-shortcuts.sock"

# Node.js must be v22 and at least MIN_NODE
node_ok () {
    v=$("${NODE_BIN}" --version 2>/dev/null | sed 's/^v//')
    [ -n "${v}" ] || return 1
    [ "$(printf '%s\n%s\n' "${MIN_NODE}" "${v}" | sort -V | head -n 1)" = "${MIN_NODE}" ] && [ "${v%%.*}" -eq 22 ]
}

SERVICE_COMMAND="${NODE_BIN} --disable-warning=ExperimentalWarning ${CS_HOME}/server.js --socket ${CS_SOCK} --db ${SYNOPKG_PKGVAR}/shortcuts.db --ui-dir ${SYNOPKG_PKGDEST}/app --base-config ${CS_HOME}/base-config.json --web ${CS_HOME}/web"
SVC_CWD="${CS_HOME}"
SVC_BACKGROUND=y
SVC_WRITE_PID=y

service_prestart () {
    rm -f "${CS_SOCK}"
    if ! node_ok; then
        echo "Node.js v22 >= ${MIN_NODE} is required (install or update the Node.js v22 package in Package Center)"
        SERVICE_COMMAND="/bin/false"
        return 1
    fi
    # DSM only shows a shortcut when a privilege rule allows it. If the data was kept across a reinstall the rules are
    # gone, so put them back (only differences are sent; a failure must never stop the service from starting)
    "${NODE_BIN}" "${CS_HOME}/rules.js" sync "${SYNOPKG_PKGVAR}/rules.json" || true
    # nginx workers run as another user: let them reach the socket (every /api call still needs a DSM administrator)
    umask 000
}

# Uninstalling removes the menu entries; remove the privilege rules DSM holds for them too, so nothing is left behind.
# (Whether the saved shortcuts are kept or erased is the user's choice in the uninstall wizard.)
service_preuninst () {
    "${NODE_BIN}" "${CS_HOME}/rules.js" clear || true
}
