SPK_NAME = custom-shortcuts
SPK_VERS = 1.0.0
SPK_REV = 1
SPK_ICON = src/custom-shortcuts.png

# Plain JavaScript on Synology's Node.js package: one package for every CPU
override ARCH = noarch

REQUIRED_MIN_DSM = 7.2
SPK_DEPENDS = "Node.js_v22"

MAINTAINER = @mattcarvercom
MAINTAINER_URL = https://github.com/mattcarvercom
DISPLAY_NAME = Custom Shortcuts
DESCRIPTION = Add your own shortcuts to the DSM main menu. A management window lets administrators add, edit and remove shortcuts and give each one an icon. Uninstalling the package removes all of them.
DESCRIPTION_CHS = 在 DSM 主菜单中添加您自己的快捷方式。管理员可在管理窗口中添加、编辑和删除快捷方式，并为每个快捷方式设置图标。卸载此套件会移除所有快捷方式。
DESCRIPTION_FRE = Ajoutez vos propres raccourcis au menu principal de DSM. Une fenêtre de gestion permet aux administrateurs d ajouter, modifier et supprimer des raccourcis et de donner une icône à chacun. La désinstallation du paquet les supprime tous.
DESCRIPTION_GER = Fügen Sie dem DSM-Hauptmenü eigene Verknüpfungen hinzu. In einem Verwaltungsfenster können Administratoren Verknüpfungen hinzufügen, bearbeiten und entfernen und jeder ein Symbol zuweisen. Beim Deinstallieren des Pakets werden alle entfernt.
DESCRIPTION_ITA = Aggiungi i tuoi collegamenti al menu principale di DSM. Una finestra di gestione consente agli amministratori di aggiungere, modificare e rimuovere collegamenti e di assegnare un icona a ciascuno. Disinstallando il pacchetto vengono rimossi tutti.
DESCRIPTION_JPN = DSM のメインメニューに独自のショートカットを追加します。管理ウィンドウで、管理者はショートカットの追加・編集・削除や、アイコンの設定ができます。パッケージをアンインストールすると、すべてのショートカットが削除されます。
DESCRIPTION_PTB = Adicione seus próprios atalhos ao menu principal do DSM. Uma janela de gerenciamento permite que os administradores adicionem, editem e removam atalhos e definam um ícone para cada um. Desinstalar o pacote remove todos eles.
DESCRIPTION_RUS = Добавляйте собственные ярлыки в главное меню DSM. В окне управления администраторы могут добавлять, изменять и удалять ярлыки и задавать для каждого значок. При удалении пакета все ярлыки удаляются.
DESCRIPTION_SPN = Añada sus propios accesos directos al menú principal de DSM. Una ventana de gestión permite a los administradores añadir, editar y eliminar accesos directos y asignar un icono a cada uno. Al desinstalar el paquete se eliminan todos.
HOMEPAGE = https://github.com/mattcarvercom/custom-shortcuts-spk
LICENSE = MIT
CHANGELOG = "Initial release."

STARTABLE = yes
SERVICE_USER = auto
SERVICE_SETUP = src/service-setup.sh

# Windowed DSM application (no service port: nginx proxies /custom-shortcuts to a unix socket)
DSM_UI_DIR = app
DSM_APP_NAME = SYNO.SDS.CustomShortcuts.Application
DSM_UI_CONFIG = src/app/config
CONF_DIR = src/conf

PRE_COPY_TARGET = custom_shortcuts_pre_copy
POST_STRIP_TARGET = custom_shortcuts_extra_install

include ../../mk/spksrc.spk.mk

# No sources to build: DSM 7 needs a non-empty target folder
.PHONY: custom_shortcuts_pre_copy
custom_shortcuts_pre_copy:
	mkdir -p $(STAGING_INSTALL_PREFIX)
	echo "Custom Shortcuts" > $(STAGING_INSTALL_PREFIX)/README

# DSM renders etc/ into its own HTTPS nginx server (web-config / app-portal in conf/resource)
.PHONY: custom_shortcuts_extra_install
custom_shortcuts_extra_install:
	install -m 755 -d $(STAGING_DIR)/etc
	install -m 644 src/etc/custom-shortcuts.json $(STAGING_DIR)/etc/custom-shortcuts.json
	install -m 644 src/etc/custom-shortcuts.mustache $(STAGING_DIR)/etc/custom-shortcuts.mustache
	install -m 755 -d $(STAGING_DIR)/app/texts/enu
	install -m 644 src/app/custom-shortcuts.js $(STAGING_DIR)/app/custom-shortcuts.js
	install -m 644 src/app/texts/enu/strings $(STAGING_DIR)/app/texts/enu/strings
	install -m 755 -d $(STAGING_DIR)/share/custom-shortcuts/web
	install -m 644 src/server.js src/net.js $(STAGING_DIR)/share/custom-shortcuts/
	install -m 644 src/app/config $(STAGING_DIR)/share/custom-shortcuts/base-config.json
	install -m 644 src/web/index.html src/web/app.js src/web/validate.js src/web/style.css $(STAGING_DIR)/share/custom-shortcuts/web/
