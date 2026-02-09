import Meta from 'gi://Meta';
import St from 'gi://St';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import { Extension } from 'resource:///org/gnome/shell/extensions/extension.js';

// Animation timings (from GNOME Shell sources)
const DESTROY_WINDOW_ANIMATION_TIME = 150*2;
const DIALOG_DESTROY_WINDOW_ANIMATION_TIME = 100*2;

class Foresight {
    constructor(workspaceManager) {
        this._signals = {};
        this._activatedByExtension = false;
        this._workspaceManager = workspaceManager;
        this._currentWorkspace = this._workspaceManager.get_active_workspace();
        this._timeout = null;
        this._mutterSettings = Gio.Settings.new('org.gnome.mutter');

        this._connectSignals();
    }

    /* -------------------- signal management -------------------- */

    _connectSignals() {
        this._connectWorkspaceSignals();

        this._signals['workspace-switched'] =
            this._workspaceManager.connect(
                'workspace-switched',
                () => this._workspaceSwitched()
            );

        this._signals['overview-hidden'] =
            Main.overview.connect(
                'hidden',
                () => this._overviewHidden()
            );
    }

    _disconnectSignals() {
        this._disconnectWorkspaceSignals();

        if (this._signals['workspace-switched'])
            this._workspaceManager.disconnect(this._signals['workspace-switched']);

        if (this._signals['overview-hidden'])
            Main.overview.disconnect(this._signals['overview-hidden']);

        this._signals = {};
    }

    _connectWorkspaceSignals() {
        this._signals['window-removed'] =
            this._currentWorkspace.connect(
                'window-removed',
                (workspace, window) => this._windowRemoved(workspace, window)
            );
    }

    _disconnectWorkspaceSignals() {
        if (this._signals['window-removed']) {
            this._currentWorkspace.disconnect(this._signals['window-removed']);
            delete this._signals['window-removed'];
        }
    }

    /* -------------------- helpers -------------------- */

    _windowAccepted(window) {
        const acceptedTypes = [
            Meta.WindowType.NORMAL,
            Meta.WindowType.DIALOG,
            Meta.WindowType.MODAL_DIALOG,
        ];

        if (window.is_hidden())
            return false;

        if (!acceptedTypes.includes(window.get_window_type()))
            return false;

        if (
            !window.is_on_primary_monitor() &&
            this._mutterSettings.get_boolean('workspaces-only-on-primary')
        )
            return false;

        return true;
    }

    _getWindowCloseAnimationTime(window) {
        if (!St.Settings.get().enable_animations)
            return 0;

        return window.get_window_type() === Meta.WindowType.NORMAL
            ? DESTROY_WINDOW_ANIMATION_TIME
            : DIALOG_DESTROY_WINDOW_ANIMATION_TIME;
    }

    _matchLibreOfficeVersion(str) {
        return /^LibreOffice \d+\.\d+$/.test(str);
    }

    _isTemporaryWindow(window) {
        if (
            this._matchLibreOfficeVersion(window.title) &&
            window.get_wm_class() === 'soffice' &&
            (
                window.get_sandboxed_app_id() === 'org.libreoffice.LibreOffice' ||
                window.get_sandboxed_app_id() === null
            )
        )
            return true;

        const temporaryWindows = [
            { title: 'Progress Information', wmClass: 'DBeaver', appId: 'io.dbeaver.DBeaver.Community' },
            { title: 'DBeaver', wmClass: 'java', appId: 'io.dbeaver.DBeaver.Community' },
            { title: 'Steam', wmClass: null, appId: 'com.valvesoftware.Steam' },
            { title: 'Sign in to Steam', wmClass: 'steam', appId: 'com.valvesoftware.Steam' },
            { title: 'Launching...', wmClass: 'steam', appId: 'com.valvesoftware.Steam' },
            { title: 'Discord Updater', wmClass: 'discord', appId: 'com.discordapp.Discord' },
        ];

        return temporaryWindows.some(t =>
            window.get_title() === t.title &&
            window.get_wm_class() === t.wmClass &&
            (
                window.get_sandboxed_app_id() === t.appId ||
                window.get_sandboxed_app_id() === null
            )
        );
    }

    /* -------------------- core logic -------------------- */

    _windowRemoved(workspace, window) {
        if (workspace !== this._currentWorkspace)
            return;

        if (!this._windowAccepted(window))
            return;

        if (this._isTemporaryWindow(window))
            return;

        if (this._timeout) {
            GLib.Source.remove(this._timeout);
            this._timeout = null;
        }

        const delay = this._getWindowCloseAnimationTime(window);

        this._timeout = GLib.timeout_add(
            GLib.PRIORITY_DEFAULT,
            delay,
            () => {
                if (!this._workspaceManager || !this._currentWorkspace)
                    return GLib.SOURCE_REMOVE;

                // GNOME 49: never touch overview during transitions
                if (!Main.overview || Main.overview.visible)
                    return GLib.SOURCE_REMOVE;

                if (Main.overview._animationInProgress)
                    return GLib.SOURCE_REMOVE;

                this._showActivities();
                return GLib.SOURCE_REMOVE;
            }
        );
    }

    _workspaceSwitched() {
        if (!this._workspaceManager)
            return;

        // GNOME 49: ignore switches during overview animation
        if (Main.overview?._animationInProgress)
            return;

        if (this._timeout) {
            GLib.Source.remove(this._timeout);
            this._timeout = null;
        }

        this._disconnectWorkspaceSignals();
        this._currentWorkspace = this._workspaceManager.get_active_workspace();
        this._connectWorkspaceSignals();

        // IMPORTANT: defer logic until workspace state is settled
        GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            if (!this._workspaceManager || !this._currentWorkspace)
                return GLib.SOURCE_REMOVE;

            if (!Main.overview || Main.overview.visible)
                return GLib.SOURCE_REMOVE;

            if (Main.overview._animationInProgress)
                return GLib.SOURCE_REMOVE;

            const hasWindows =
                this._currentWorkspace
                    .list_windows()
                    .some(w => this._windowAccepted(w));

            if (!hasWindows)
                this._showActivities();
            else if (!Main.overview.dash.showAppsButton.checked)
                this._hideActivities();

            return GLib.SOURCE_REMOVE;
        });
    }

    _showActivities() {
        if (!this._workspaceManager || !this._currentWorkspace)
            return;

        if (!Main.overview || Main.overview.visible)
            return;

        if (Main.overview._animationInProgress)
            return;

        if (
            this._currentWorkspace
                .list_windows()
                .filter(w => this._windowAccepted(w)).length === 0
        ) {
            Main.overview.show();
            this._activatedByExtension = true;
        }
    }

    _hideActivities() {
        if (this._activatedByExtension)
            Main.overview.hide();
    }

    _overviewHidden() {
        this._activatedByExtension = false;
    }

    destroy() {
        if (this._timeout) {
            GLib.Source.remove(this._timeout);
            this._timeout = null;
        }

        this._disconnectSignals();

        this._workspaceManager = null;
        this._currentWorkspace = null;
        this._mutterSettings = null;
    }
}

/* -------------------- extension wrapper -------------------- */

export default class ShowApplicationViewWhenWorkspaceEmptyExtension extends Extension {
    enable() {
        this._foresight = new Foresight(global.workspace_manager);
    }

    disable() {
        if (this._foresight) {
            this._foresight.destroy();
            this._foresight = null;
        }
    }
}

