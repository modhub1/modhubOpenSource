const state = {
    authMode: "login",
    authStage: "email",
    pendingEmail: "",
    pendingUsername: "",
    config: null,
    game: null,
    installed: [],
    mods: [],
    selectedMod: null,
    selectedProfileId: null,
    session: null,
    supabase: null,
    profile: null,
    profiles: new Map(),
    followers: new Map(),
    favoriteIds: new Set(),
    followingIds: new Set(),
    notifications: [],
    unavailableMessage: "",
    followingUnavailable: "",
    notificationsUnavailable: "",
    update: null,
    userVote: null,
    userLiked: false,
    userFavorited: false
};

const pendingHostMessages = new Map();
let hostMessageId = 0;
let toastTimer = null;
let pendingConfirm = null;

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));

window.addEventListener("DOMContentLoaded", () => {
    wireEvents();
    init().catch(error => {
        console.error(error);
        toast(error.message || "ModHub could not start.");
    });
});

async function init() {
    const initPayload = await host("app.ready");
    state.config = initPayload?.config ?? {};
    state.game = initPayload?.game ?? {};

    renderSettings();
    renderGameStatus();
    await initSupabase();
    await loadInstalled();
    await checkForUpdate();
}

function wireEvents() {
    hardenAppChrome();

    if (window.chrome?.webview) {
        window.chrome.webview.addEventListener("message", event => {
            const message = event.data;
            if (message?.id && pendingHostMessages.has(message.id)) {
                const pending = pendingHostMessages.get(message.id);
                pendingHostMessages.delete(message.id);
                message.ok ? pending.resolve(message.payload) : pending.reject(new Error(message.error || "Host call failed."));
                return;
            }

            handleHostEvent(message);
        });
    }

    document.addEventListener("click", event => {
        const copyButton = event.target.closest("[data-copy]");
        if (copyButton) {
            copyText(copyButton.dataset.copy);
            return;
        }

        const openButton = event.target.closest("[data-open-url]");
        if (openButton) {
            openExternal(openButton.dataset.openUrl, openButton.dataset.copyBefore);
            return;
        }

        if (!event.target.closest(".custom-select")) {
            closeCustomSelects();
        }

        if (!event.target.closest(".account-wrap")) {
            hideAccountMenu();
        }
    });
    document.addEventListener("contextmenu", event => event.preventDefault());
    document.addEventListener("keydown", blockBrowserShortcut, true);

    $$(".nav-button").forEach(button => {
        button.addEventListener("click", () => setView(button.dataset.view));
    });
    enhanceSelects();
    window.addEventListener("resize", updateNavIndicator);
    requestAnimationFrame(updateNavIndicator);

    $("[data-window-drag]").addEventListener("pointerdown", event => {
        if (event.button !== 0 || event.target.closest("button,input,select,textarea,a,label")) {
            return;
        }

        host("window.drag").catch(() => {});
    });

    $$("[data-window]").forEach(button => {
        button.addEventListener("click", () => host(`window.${button.dataset.window}`).catch(() => {}));
    });

    $("#authButton").addEventListener("click", event => {
        event.stopPropagation();
        if (state.session) {
            toggleAccountMenu();
        } else {
            showAuth(true);
        }
    });

    $("#accountMenu").addEventListener("click", event => {
        const action = event.target.closest("[data-account-action]")?.dataset.accountAction;
        if (!action) {
            return;
        }

        hideAccountMenu();
        if (action === "profile") {
            openProfile(state.session?.user.id);
        } else if (action === "favorites") {
            setView("favorites");
        } else if (action === "following") {
            setView("following");
        } else if (action === "notifications") {
            setView("notifications");
        } else if (action === "logout") {
            logout();
        } else if (action === "deleteAccount") {
            deleteAccount();
        }
    });

    $("#closeAuthButton").addEventListener("click", () => showAuth(false));
    $("#googleLoginButton").addEventListener("click", signInWithGoogle);
    $("#authForm").addEventListener("submit", event => event.preventDefault());
    $("#confirmCancelButton").addEventListener("click", () => resolveConfirm(false));
    $("#confirmAcceptButton").addEventListener("click", () => resolveConfirm(true));
    $("#updateLaterButton").addEventListener("click", () => showUpdate(false));
    $("#updateNowButton").addEventListener("click", installUpdate);
    $("#confirmModal").addEventListener("click", event => {
        if (event.target === $("#confirmModal")) {
            resolveConfirm(false);
        }
    });
    $("#updateModal").addEventListener("click", event => {
        if (event.target === $("#updateModal")) {
            showUpdate(false);
        }
    });
    $("#confirmModal").addEventListener("keydown", event => {
        if (event.key === "Escape") {
            event.preventDefault();
            resolveConfirm(false);
        } else if (event.key === "Enter") {
            event.preventDefault();
            resolveConfirm(true);
        }
    });

    $("#searchInput").addEventListener("input", renderMods);
    $("#categoryFilter").addEventListener("change", renderMods);
    $("#sortFilter").addEventListener("change", renderMods);
    $("#refreshModsButton").addEventListener("click", () => loadMods(true));
    $("#refreshFavoritesButton").addEventListener("click", () => loadFavorites(true));
    $("#refreshFollowingButton").addEventListener("click", () => loadFollowing(true));
    $("#refreshNotificationsButton").addEventListener("click", () => loadNotifications(true));
    $("#refreshInstalledButton").addEventListener("click", () => loadInstalled(true));
    $("#refreshProfileButton").addEventListener("click", () => openProfile(state.selectedProfileId || state.session?.user.id));
    $("#launchGorillaTagButton").addEventListener("click", launchGorillaTag);
    $("#openPluginsButton").addEventListener("click", () => host("plugins.reveal").catch(showError));

    $("#modGrid").addEventListener("click", event => handleModGridClick(event));
    $("#favoritesGrid").addEventListener("click", event => handleModGridClick(event));
    $("#followingGrid").addEventListener("click", event => handleModGridClick(event));
    $("#followingCreators").addEventListener("click", event => {
        const profileButton = event.target.closest("[data-profile-id]");
        if (profileButton) {
            openProfile(profileButton.dataset.profileId);
        }
    });
    $("#notificationsList").addEventListener("click", event => {
        const profileButton = event.target.closest("[data-profile-id]");
        if (profileButton) {
            openProfile(profileButton.dataset.profileId);
            return;
        }

        const modButton = event.target.closest("[data-mod-id]");
        if (modButton) {
            openMod(modButton.dataset.modId);
        }
    });
    $("#installedGrid").addEventListener("click", event => {
        const profileButton = event.target.closest("[data-profile-id]");
        if (profileButton) {
            openProfile(profileButton.dataset.profileId);
            return;
        }

        const card = event.target.closest("[data-installed-id]");
        if (!card) {
            return;
        }

        const mod = state.mods.find(item => item.id === card.dataset.installedId);
        if (mod) {
            openMod(mod.id);
        }
    });

    $("#detailPanel").addEventListener("click", event => {
        const profileButton = event.target.closest("[data-profile-id]");
        if (profileButton) {
            openProfile(profileButton.dataset.profileId);
            closeDetail();
            return;
        }

        const voteButton = event.target.closest("[data-safety-vote]");
        if (voteButton) {
            submitSafetyVote(Number(voteButton.dataset.safetyVote));
            return;
        }

        const action = event.target.closest("[data-detail-action]")?.dataset.detailAction;
        if (!action) {
            return;
        }

        if (action === "close") {
            closeDetail();
        } else if (action === "download") {
            downloadSelectedMod();
        } else if (action === "like") {
            toggleLike();
        } else if (action === "favorite") {
            toggleFavorite();
        } else if (action === "follow") {
            toggleFollow(state.selectedMod?.owner);
        } else if (action === "delete") {
            deleteSelectedMod();
        }
    });

    $("#detailPanel").addEventListener("submit", event => {
        if (event.target.matches("#commentForm")) {
            event.preventDefault();
            submitComment();
        }
    });

    $("#profileContent").addEventListener("click", event => {
        const followButton = event.target.closest("[data-profile-action='follow']");
        if (followButton) {
            toggleFollow(followButton.dataset.profileId);
            return;
        }

        const profileButton = event.target.closest("[data-profile-id]");
        if (profileButton) {
            openProfile(profileButton.dataset.profileId);
            return;
        }

        const card = event.target.closest("[data-mod-id]");
        if (card) {
            openMod(card.dataset.modId);
        }
    });
    $("#profileContent").addEventListener("submit", event => {
        if (event.target.matches("#profileForm")) {
            event.preventDefault();
            saveProfile();
        }
    });

    $("#uploadForm").addEventListener("submit", uploadMod);
    $("#settingsForm").addEventListener("submit", saveSettings);
    $("#chooseGamePathButton").addEventListener("click", chooseGameFolder);
    $("#installBepInExButton").addEventListener("click", installBepInEx);
    $("#revealPluginsButton").addEventListener("click", () => host("plugins.reveal").catch(showError));
}

function hardenAppChrome() {
    window.alert = message => toast(String(message || "Notice"));
    window.confirm = message => {
        toast(String(message || "Action blocked."));
        return false;
    };
    window.prompt = () => null;
    window.print = () => toast("Printing is disabled in ModHub.");
}

function blockBrowserShortcut(event) {
    const key = event.key.toLowerCase();
    const ctrlOrMeta = event.ctrlKey || event.metaKey;
    const blockedCtrlKeys = new Set(["f", "p", "s", "o", "r", "l", "u", "h", "j", "g", "+", "-", "=", "0"]);
    const isDevToolsShortcut =
        key === "f12"
        || (ctrlOrMeta && event.shiftKey && ["i", "j", "c"].includes(key));
    const isBrowserShortcut =
        (ctrlOrMeta && blockedCtrlKeys.has(key))
        || (event.altKey && ["arrowleft", "arrowright"].includes(key));

    if (!isDevToolsShortcut && !isBrowserShortcut) {
        return;
    }

    event.preventDefault();
    event.stopPropagation();

    if (!event.repeat) {
        toast("That shortcut is disabled in ModHub.");
    }
}

function handleModGridClick(event) {
    const profileButton = event.target.closest("[data-profile-id]");
    if (profileButton) {
        openProfile(profileButton.dataset.profileId);
        return;
    }

    const card = event.target.closest("[data-mod-id]");
    if (card) {
        openMod(card.dataset.modId);
    }
}

function host(type, payload = {}) {
    if (!window.chrome?.webview) {
        return Promise.resolve(mockHost(type));
    }

    const id = `host-${++hostMessageId}`;
    return new Promise((resolve, reject) => {
        pendingHostMessages.set(id, { resolve, reject });
        window.chrome.webview.postMessage({ id, type, payload });
    });
}

function mockHost(type) {
    if (type === "app.ready") {
        return { config: { version: "2.0.1" }, game: { gameFound: false, hasBepInEx: false, pluginsPath: "", loaderFolderName: "BepInEx" } };
    }

    if (type === "app.updateCheck") {
        return { currentVersion: "2.0.1", latestVersion: "2.0.1", outdated: false, available: true };
    }

    if (type === "app.updateInstall") {
        return { restarting: true };
    }

    if (type === "mods.getInstalled") {
        return [];
    }

    return {};
}

function handleHostEvent(message) {
    if (!message?.type) {
        return;
    }

    if (message.type === "host:error") {
        toast(message.payload?.message || "Something went wrong.");
    }

    if (message.type === "host:notice" || message.type === "bepinex:progress") {
        toast(message.payload?.message || "");
    }

    if (message.type === "bepinex:installed") {
        state.game = message.payload;
        renderGameStatus();
    }

    if (message.type === "mods:installed") {
        loadInstalled();
    }

    if (message.type === "auth:callback") {
        finishAuthFromCallback(message.payload);
    }
}

async function checkForUpdate() {
    try {
        state.update = await host("app.updateCheck");
        if (state.update?.outdated) {
            showUpdate(true);
        }
    } catch (error) {
        console.warn(error);
    }
}

function showUpdate(show) {
    $("#updateModal").classList.toggle("hidden", !show);
    $("#updateModal").setAttribute("aria-hidden", show ? "false" : "true");

    if (!show || !state.update) {
        return;
    }

    $("#updateMessage").textContent = `You have ModHub ${state.update.currentVersion}. Version ${state.update.latestVersion} is ready.`;
    $("#updateStatus").textContent = "Update now to install it and restart ModHub.";
    $("#updateNowButton").disabled = false;
    $("#updateLaterButton").disabled = false;
}

async function installUpdate() {
    $("#updateNowButton").disabled = true;
    $("#updateLaterButton").disabled = true;
    $("#updateStatus").textContent = "Downloading update...";

    try {
        await host("app.updateInstall");
        $("#updateStatus").textContent = "Installing update. ModHub will restart.";
    } catch (error) {
        $("#updateNowButton").disabled = false;
        $("#updateLaterButton").disabled = false;
        $("#updateStatus").textContent = error?.message || "Update failed.";
        showError(error);
    }
}

async function initSupabase() {
    renderConnectionStatus("Checking Supabase...");

    if (!state.config?.hasSupabaseConfig) {
        state.supabase = null;
        state.session = null;
        renderConnectionStatus("Supabase is not configured.");
        renderUser();
        renderMods();
        return;
    }

    if (!window.supabase?.createClient) {
        state.unavailableMessage = await getUnavailableMessage();
        renderConnectionStatus(state.unavailableMessage);
        renderMods();
        return;
    }

    state.supabase = window.supabase.createClient(state.config.supabaseUrl, state.config.supabaseAnonKey, {
        auth: {
            persistSession: true,
            autoRefreshToken: true,
            detectSessionInUrl: false,
            flowType: "implicit"
        }
    });

    const { data } = await state.supabase.auth.getSession();
    state.session = data.session;
    await afterAuthChanged();

    state.supabase.auth.onAuthStateChange(async (_event, session) => {
        state.session = session;
        await afterAuthChanged();
    });

    await loadMods();
}

async function afterAuthChanged() {
    if (state.session) {
        await ensureProfileFromGoogle();
        await loadFavorites();
        await loadFollowing();
        await loadNotifications();
    } else {
        state.profile = null;
        state.favoriteIds = new Set();
        state.followingIds = new Set();
        state.notifications = [];
        renderFavorites();
        renderFollowing();
        renderNotifications();
        renderNotificationBadge();
    }

    renderUser();
}

async function loadMods(showToast = false) {
    if (!state.supabase) {
        state.mods = [];
        renderMods();
        renderFavorites();
        renderFollowing();
        renderNotifications();
        return;
    }

    renderConnectionStatus("Loading mods...");
    const { data, error } = await state.supabase
        .from("mods")
        .select("id,owner,name,version,category,description,file_name,file_path,download_url,image_url,tags,downloads,likes_count,safety_score,safety_votes_count,created_at,mod_images(image_url,storage_path,sort_order)")
        .order("created_at", { ascending: false });

    if (error) {
        state.unavailableMessage = await getUnavailableMessage();
        renderConnectionStatus(state.unavailableMessage);
        state.mods = [];
        renderMods();
        renderFavorites();
        renderInstalled();
        showError(error);
        return;
    }

    const ownerIds = [...new Set((data ?? []).map(mod => mod.owner).filter(Boolean))];
    await loadProfiles(ownerIds);

    state.mods = (data ?? []).map(normalizeMod);
    state.unavailableMessage = "";
    renderConnectionStatus(`${state.mods.length} mods`);
    renderMods();
    renderFavorites();
    renderFollowing();
    renderNotifications();
    renderInstalled();

    if (state.selectedProfileId) {
        renderProfileView(state.selectedProfileId);
    }

    if (showToast) {
        toast("Mods refreshed.");
    }
}

async function loadFavorites(showToast = false) {
    if (!state.supabase || !state.session) {
        state.favoriteIds = new Set();
        renderFavorites();
        return;
    }

    const { data, error } = await state.supabase
        .from("mod_favorites")
        .select("mod_id")
        .eq("user_id", state.session.user.id);

    if (error) {
        showError(error);
        return;
    }

    state.favoriteIds = new Set((data ?? []).map(item => item.mod_id));
    renderFavorites();

    if (showToast) {
        toast("Favorites refreshed.");
    }
}

async function loadFollowing(showToast = false) {
    if (!state.supabase || !state.session) {
        state.followingIds = new Set();
        state.followingUnavailable = "";
        renderFollowing();
        return;
    }

    const { data, error } = await state.supabase
        .from("follows")
        .select("following_id")
        .eq("follower_id", state.session.user.id);

    if (error) {
        state.followingIds = new Set();
        state.followingUnavailable = "Run the latest Supabase schema to enable following.";
        renderFollowing();
        showOptionalFeatureError(error, showToast);
        return;
    }

    const ids = (data ?? []).map(item => item.following_id).filter(Boolean);
    state.followingIds = new Set(ids);
    state.followingUnavailable = "";
    await loadProfiles(ids);
    renderFollowing();

    if (state.selectedProfileId) {
        renderProfileView(state.selectedProfileId);
    }

    if (showToast) {
        toast("Following refreshed.");
    }
}

async function loadNotifications(showToast = false) {
    if (!state.supabase || !state.session) {
        state.notifications = [];
        state.notificationsUnavailable = "";
        renderNotifications();
        renderNotificationBadge();
        return;
    }

    const { data, error } = await state.supabase
        .from("notifications")
        .select("id,recipient_id,actor_id,type,mod_id,created_at,read_at")
        .eq("recipient_id", state.session.user.id)
        .order("created_at", { ascending: false })
        .limit(50);

    if (error) {
        state.notifications = [];
        state.notificationsUnavailable = "Run the latest Supabase schema to enable notifications.";
        renderNotifications();
        renderNotificationBadge();
        showOptionalFeatureError(error, showToast);
        return;
    }

    state.notifications = data ?? [];
    state.notificationsUnavailable = "";
    await loadProfiles(state.notifications.map(item => item.actor_id));
    renderNotifications();
    renderNotificationBadge();

    if (showToast) {
        toast("Notifications refreshed.");
    }
}

async function markNotificationsRead() {
    if (!state.supabase || !state.session) {
        return;
    }

    const unreadIds = state.notifications
        .filter(item => !item.read_at)
        .map(item => item.id);

    if (unreadIds.length === 0) {
        return;
    }

    const readAt = new Date().toISOString();
    const { error } = await state.supabase
        .from("notifications")
        .update({ read_at: readAt })
        .eq("recipient_id", state.session.user.id)
        .in("id", unreadIds);

    if (error) {
        console.warn(error);
        return;
    }

    state.notifications = state.notifications.map(item => unreadIds.includes(item.id)
        ? { ...item, read_at: readAt }
        : item);
    renderNotifications();
    renderNotificationBadge();
}

async function loadInstalled(showToast = false) {
    try {
        state.installed = await host("mods.getInstalled");
        renderInstalled();
        if (showToast) {
            toast("Installed mods refreshed.");
        }
    } catch (error) {
        showError(error);
    }
}

async function loadProfiles(ids) {
    const uniqueIds = [...new Set(ids.filter(Boolean))];
    if (!state.supabase || uniqueIds.length === 0) {
        return;
    }

    const { data, error } = await state.supabase
        .from("profiles")
        .select("id,username,display_name,avatar_url,bio,created_at,updated_at")
        .in("id", uniqueIds);

    if (error) {
        console.warn(error);
        return;
    }

    for (const profile of data ?? []) {
        state.profiles.set(profile.id, profile);
    }

    await loadFollowerCounts(uniqueIds);
}

async function loadFollowerCounts(ids) {
    const uniqueIds = [...new Set(ids.filter(Boolean))];
    if (!state.supabase || uniqueIds.length === 0) {
        return;
    }

    const { data, error } = await state.supabase
        .from("follows")
        .select("following_id")
        .in("following_id", uniqueIds);

    if (error) {
        return;
    }

    const counts = new Map(uniqueIds.map(id => [id, 0]));
    for (const follow of data ?? []) {
        counts.set(follow.following_id, (counts.get(follow.following_id) ?? 0) + 1);
    }

    for (const [id, count] of counts) {
        state.followers.set(id, count);
    }
}

async function ensureCurrentProfile(preferred = {}) {
    if (!state.supabase || !state.session) {
        return null;
    }

    const user = state.session.user;
    const fallbackName = user.email?.split("@")[0] || "New user";
    const username = normalizeUsername(preferred.username || user.user_metadata?.username || "");
    const displayName = preferred.displayName || user.user_metadata?.display_name || username || fallbackName;

    let { data, error } = await state.supabase
        .from("profiles")
        .select("id,username,display_name,avatar_url,bio,created_at,updated_at")
        .eq("id", user.id)
        .maybeSingle();

    if (error) {
        console.warn(error);
    }

    if (!data) {
        const insertPayload = {
            id: user.id,
            display_name: displayName
        };

        if (username) {
            insertPayload.username = username;
        }

        const inserted = await state.supabase
            .from("profiles")
            .insert(insertPayload)
            .select()
            .single();

        if (inserted.error) {
            console.warn(inserted.error);
        } else {
            data = inserted.data;
        }
    } else if (username && !data.username) {
        const updated = await state.supabase
            .from("profiles")
            .update({ username })
            .eq("id", user.id)
            .select()
            .single();

        if (!updated.error) {
            data = updated.data;
        }
    }

    state.profile = data || {
        id: user.id,
        username,
        display_name: displayName,
        avatar_url: "",
        bio: ""
    };
    state.profiles.set(user.id, state.profile);
    await loadFollowerCounts([user.id]);
    renderUser();
    return state.profile;
}

function normalizeMod(mod) {
    const images = (mod.mod_images ?? [])
        .slice()
        .sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0))
        .map(item => item.image_url)
        .filter(Boolean);

    if (mod.image_url && !images.includes(mod.image_url)) {
        images.unshift(mod.image_url);
    }

    return {
        ...mod,
        images,
        tags: normalizeTags(mod.tags ?? []),
        profile: state.profiles.get(mod.owner) || null,
        downloads: mod.downloads ?? 0,
        likes_count: mod.likes_count ?? 0,
        safety_score: Number(mod.safety_score ?? 0),
        safety_votes_count: mod.safety_votes_count ?? 0
    };
}

function setView(view) {
    if (view === "profile" && !state.session) {
        showAuth(true);
        return;
    }

    if (view === "profile") {
        openProfile(state.session.user.id);
        return;
    }

    activateView(view);

    if (view === "installed") {
        loadInstalled();
    } else if (view === "favorites") {
        renderFavorites();
    } else if (view === "following") {
        renderFollowing();
    } else if (view === "notifications") {
        renderNotifications();
        loadNotifications().then(markNotificationsRead).catch(showError);
    }
}

function activateView(view) {
    $$(".nav-button").forEach(button => button.classList.toggle("active", button.dataset.view === view));
    $$(".view").forEach(panel => panel.classList.remove("active"));
    $(`#${view}View`).classList.add("active");
    requestAnimationFrame(updateNavIndicator);
}

function updateNavIndicator() {
    const nav = $(".nav-icons");
    const active = $(".nav-button.active");
    if (!nav || !active) {
        return;
    }

    nav.style.setProperty("--nav-x", `${active.offsetLeft - 6}px`);
}

function enhanceSelects() {
    $$(".select-wrap select").forEach(select => {
        if (select.dataset.enhanced === "true") {
            return;
        }

        select.dataset.enhanced = "true";
        select.classList.add("native-select");

        const wrapper = select.closest(".select-wrap");
        wrapper.classList.add("custom-select");

        const button = document.createElement("button");
        button.type = "button";
        button.className = "custom-select-button";
        button.setAttribute("aria-haspopup", "listbox");
        button.setAttribute("aria-expanded", "false");

        const label = document.createElement("span");
        const icon = document.createElement("i");
        icon.className = "fa-solid fa-chevron-down";
        button.append(label, icon);

        const menu = document.createElement("div");
        menu.className = "custom-select-menu hidden";
        menu.setAttribute("role", "listbox");

        const sync = () => {
            label.textContent = select.options[select.selectedIndex]?.textContent || "Select";
            $$("[data-select-value]", menu).forEach(item => {
                const isSelected = item.dataset.selectValue === select.value;
                item.classList.toggle("selected", isSelected);
                item.setAttribute("aria-selected", isSelected ? "true" : "false");
            });
        };

        Array.from(select.options).forEach(option => {
            const item = document.createElement("button");
            item.type = "button";
            item.className = "custom-select-option";
            item.dataset.selectValue = option.value;
            item.setAttribute("role", "option");
            item.innerHTML = `<span>${escapeHtml(option.textContent)}</span>`;
            item.addEventListener("click", event => {
                event.stopPropagation();
                select.value = option.value;
                select.dispatchEvent(new Event("change", { bubbles: true }));
                closeCustomSelects();
                sync();
            });
            menu.append(item);
        });

        button.addEventListener("click", event => {
            event.stopPropagation();
            const isOpen = !menu.classList.contains("hidden");
            closeCustomSelects();
            menu.classList.toggle("hidden", isOpen);
            button.setAttribute("aria-expanded", isOpen ? "false" : "true");
        });

        select.addEventListener("change", sync);
        wrapper.append(button, menu);
        sync();
    });
}

function closeCustomSelects() {
    $$(".custom-select-menu").forEach(menu => menu.classList.add("hidden"));
    $$(".custom-select-button").forEach(button => button.setAttribute("aria-expanded", "false"));
}

function renderMods() {
    const grid = $("#modGrid");
    const query = $("#searchInput").value.trim().toLowerCase();
    const category = $("#categoryFilter").value;
    const sort = $("#sortFilter").value;

    const mods = state.mods.filter(mod => hasModMedia(mod)).filter(mod => {
        const profile = mod.profile || state.profiles.get(mod.owner);
        const searchable = [
            mod.name,
            mod.description,
            mod.category,
            ...(mod.tags ?? []),
            profile?.username,
            profile?.display_name
        ].join(" ").toLowerCase();

        const matchesQuery = !query || searchable.includes(query);
        const matchesCategory = !category || mod.category === category;
        return matchesQuery && matchesCategory;
    }).sort((a, b) => compareMods(a, b, sort));

    if (!state.supabase) {
        grid.innerHTML = emptyState("Supabase is not configured.");
        return;
    }

    if (state.unavailableMessage) {
        grid.innerHTML = emptyState(state.unavailableMessage);
        return;
    }

    if (mods.length === 0) {
        grid.innerHTML = emptyState("No mods found.");
        return;
    }

    grid.innerHTML = mods.map(renderModCard).join("");
}

function compareMods(a, b, sort) {
    if (sort === "rating") {
        return (Number(b.safety_score) - Number(a.safety_score))
            || ((b.safety_votes_count ?? 0) - (a.safety_votes_count ?? 0))
            || newestFirst(a, b);
    }

    if (sort === "downloads") {
        return ((b.downloads ?? 0) - (a.downloads ?? 0)) || newestFirst(a, b);
    }

    if (sort === "likes") {
        return ((b.likes_count ?? 0) - (a.likes_count ?? 0)) || newestFirst(a, b);
    }

    return newestFirst(a, b);
}

function newestFirst(a, b) {
    return new Date(b.created_at || 0).getTime() - new Date(a.created_at || 0).getTime();
}

function renderFavorites() {
    const grid = $("#favoritesGrid");
    const status = $("#favoritesStatus");

    if (!state.session) {
        status.textContent = "Login to save and view favorites.";
        grid.innerHTML = emptyState("Login to view your favorites.");
        return;
    }

    const favorites = state.mods.filter(mod => state.favoriteIds.has(mod.id) && hasModMedia(mod));
    status.textContent = `${favorites.length} favorite${favorites.length === 1 ? "" : "s"}`;
    grid.innerHTML = favorites.length
        ? favorites.map(renderModCard).join("")
        : emptyState("No favorites yet.");
}

function renderFollowing() {
    const creators = $("#followingCreators");
    const grid = $("#followingGrid");
    const status = $("#followingStatus");

    if (!state.session) {
        status.textContent = "Login to follow creators.";
        creators.innerHTML = "";
        grid.innerHTML = emptyState("Login to view followed creators.");
        return;
    }

    if (state.followingUnavailable) {
        status.textContent = "Following is not enabled yet.";
        creators.innerHTML = "";
        grid.innerHTML = emptyState(state.followingUnavailable);
        return;
    }

    const followingIds = [...state.followingIds];
    const followedProfiles = followingIds
        .map(id => state.profiles.get(id) || defaultProfile(id))
        .sort((a, b) => profileName(a).localeCompare(profileName(b)));
    const posts = state.mods
        .filter(mod => state.followingIds.has(mod.owner) && hasModMedia(mod))
        .sort(newestFirst);

    status.textContent = `${followedProfiles.length} creator${followedProfiles.length === 1 ? "" : "s"} followed`;
    creators.innerHTML = followedProfiles.length
        ? followedProfiles.map(profile => `
            <button class="creator-pill" data-profile-id="${escapeAttr(profile.id)}" type="button">
                ${avatarHtml(profile, "mini")}
                <span>
                    <strong>${escapeHtml(profileName(profile))}</strong>
                    <span class="muted">${profile.username ? `@${escapeHtml(profile.username)}` : "Creator"} - ${followerText(profile.id)}</span>
                </span>
            </button>
        `).join("")
        : "";
    grid.innerHTML = posts.length
        ? posts.map(renderModCard).join("")
        : emptyState(followedProfiles.length ? "No posts from followed creators yet." : "Follow a creator to build your feed.");
}

function renderNotifications() {
    const list = $("#notificationsList");
    const status = $("#notificationsStatus");

    if (!state.session) {
        status.textContent = "Login to view notifications.";
        list.innerHTML = emptyState("Login to view your notifications.");
        return;
    }

    if (state.notificationsUnavailable) {
        status.textContent = "Notifications are not enabled yet.";
        list.innerHTML = emptyState(state.notificationsUnavailable);
        return;
    }

    const unreadCount = state.notifications.filter(item => !item.read_at).length;
    status.textContent = unreadCount
        ? `${unreadCount} unread notification${unreadCount === 1 ? "" : "s"}`
        : `${state.notifications.length} notification${state.notifications.length === 1 ? "" : "s"}`;
    list.innerHTML = state.notifications.length
        ? state.notifications.map(renderNotification).join("")
        : emptyState("No notifications yet.");
}

function renderNotification(notification) {
    const actor = state.profiles.get(notification.actor_id) || defaultProfile(notification.actor_id);
    const mod = state.mods.find(item => item.id === notification.mod_id);
    const hasMod = Boolean(mod);
    const icon = notificationIcon(notification.type);

    return `
        <article class="notification-item ${notification.read_at ? "" : "unread"}">
            ${avatarHtml(actor, "mini")}
            <div class="notification-main">
                <strong>${escapeHtml(profileName(actor))}</strong>
                <span>${escapeHtml(notificationText(notification, mod))}</span>
                <span class="muted">${formatDate(notification.created_at)}</span>
            </div>
            <div class="notification-action">
                <button class="icon-button" data-${hasMod ? "mod" : "profile"}-id="${escapeAttr(hasMod ? mod.id : actor.id)}" type="button" title="${hasMod ? "Open mod" : "Open profile"}" aria-label="${hasMod ? "Open mod" : "Open profile"}">
                    <i class="fa-solid ${icon}"></i>
                </button>
            </div>
        </article>
    `;
}

function notificationText(notification, mod) {
    const modName = mod?.name || "a mod";

    if (notification.type === "follow") {
        return "started following you.";
    }

    if (notification.type === "comment") {
        return `commented on ${modName}.`;
    }

    if (notification.type === "like") {
        return `liked ${modName}.`;
    }

    if (notification.type === "upload") {
        return `uploaded ${modName}.`;
    }

    return "has new activity.";
}

function notificationIcon(type) {
    if (type === "follow") {
        return "fa-user-plus";
    }

    if (type === "comment") {
        return "fa-comment";
    }

    if (type === "like") {
        return "fa-heart";
    }

    if (type === "upload") {
        return "fa-cloud-arrow-up";
    }

    return "fa-bell";
}

function renderNotificationBadge() {
    const dot = $("#notificationDot");
    if (!dot) {
        return;
    }

    const unreadCount = state.session
        ? state.notifications.filter(item => !item.read_at).length
        : 0;
    dot.classList.toggle("hidden", unreadCount === 0);
}

function renderModCard(mod) {
    const image = getModImage(mod);
    const profile = mod.profile || state.profiles.get(mod.owner);
    const favorite = state.favoriteIds.has(mod.id);

    return `
        <button class="mod-card" data-mod-id="${escapeAttr(mod.id)}" type="button">
            ${image
                ? `<img class="mod-thumb" src="${escapeAttr(image)}" alt="">`
                : `<div class="mod-thumb placeholder-thumb"><i class="fa-solid fa-vr-cardboard"></i></div>`}
            <span class="mod-card-body">
                <span class="mod-card-title">
                    <h3>${escapeHtml(mod.name)}</h3>
                    <span class="badge">${escapeHtml(mod.version || "1.0")}</span>
                </span>
                <span class="post-id">Post ${escapeHtml(shortPostId(mod.id))}</span>
                <span class="creator-line">
                    ${avatarHtml(profile, "mini")}
                    <span>by </span>
                    <span class="creator-link" data-profile-id="${escapeAttr(mod.owner)}">${escapeHtml(profileName(profile))}</span>
                    <span>${followerText(mod.owner)}</span>
                </span>
                <span class="mod-description">${escapeHtml(mod.description || "No description.")}</span>
                ${renderTags(mod.tags)}
                <span class="stat-row">
                    <span class="stat"><i class="fa-solid fa-download"></i>${formatNumber(mod.downloads)}</span>
                    <span class="stat"><i class="fa-solid fa-heart"></i>${formatNumber(mod.likes_count)}</span>
                    <span class="stat"><i class="fa-solid fa-shield-heart"></i>${formatSafety(mod)}</span>
                    ${favorite ? `<span class="stat"><i class="fa-solid fa-bookmark"></i>Saved</span>` : ""}
                </span>
            </span>
        </button>
    `;
}

function renderInstalled() {
    const grid = $("#installedGrid");
    const status = $("#installedStatus");

    status.textContent = `${state.installed.length} installed`;

    if (state.installed.length === 0) {
        grid.innerHTML = emptyState("No installed plugins found.");
        return;
    }

    const visibleInstalled = state.installed
        .map(item => ({ item, match: findMatchingMod(item) }))
        .filter(entry => entry.match && hasModMedia(entry.match));

    status.textContent = `${visibleInstalled.length} installed`;

    if (visibleInstalled.length === 0) {
        grid.innerHTML = emptyState("No installed mods found i think.");
        return;
    }

    grid.innerHTML = visibleInstalled.map(({ item, match }) => {
        const image = item.imageUrl || getModImage(match);
        const id = match?.id || item.id || "";
        const profile = match?.profile || state.profiles.get(match?.owner);
        return `
            <button class="mod-card" data-installed-id="${escapeAttr(id)}" type="button">
                ${image
                    ? `<img class="installed-thumb" src="${escapeAttr(image)}" alt="">`
                    : `<div class="installed-thumb placeholder-thumb"><i class="fa-solid fa-puzzle-piece"></i></div>`}
                <span class="mod-card-body">
                    <span class="mod-card-title">
                        <h3>${escapeHtml(item.name || match?.name || "Installed mod")}</h3>
                        <span class="badge">${escapeHtml(item.version || match?.version || "local")}</span>
                    </span>
                    ${match ? `
                        <span class="creator-line">
                            ${avatarHtml(profile, "mini")}
                            <span>by </span>
                            <span class="creator-link" data-profile-id="${escapeAttr(match.owner)}">${escapeHtml(profileName(profile))}</span>
                            <span>${followerText(match.owner)}</span>
                        </span>
                    ` : ""}
                    <span class="mod-description">${escapeHtml(item.description || match?.description || item.fileName || "Local plugin")}</span>
                    <span class="stat-row">
                        <span class="stat"><i class="fa-solid fa-file"></i>${escapeHtml(item.fileName || "plugin")}</span>
                        <span class="stat"><i class="fa-solid ${item.exists ? "fa-circle-check" : "fa-triangle-exclamation"}"></i>${item.exists ? "Found" : "Missing"}</span>
                    </span>
                </span>
            </button>
        `;
    }).join("");
}

async function openMod(id) {
    const mod = state.mods.find(item => item.id === id);
    if (!mod) {
        return;
    }

    state.selectedMod = mod;
    state.userLiked = false;
    state.userVote = null;
    state.userFavorited = state.favoriteIds.has(id);
    renderDetail(mod, { comments: [] });
    $("#detailPanel").setAttribute("aria-hidden", "false");

    if (!state.supabase) {
        return;
    }

    const [commentsResult, likeResult, voteResult] = await Promise.all([
        state.supabase
            .from("comments")
            .select("id,body,created_at,user_id")
            .eq("mod_id", id)
            .order("created_at", { ascending: false })
            .limit(50),
        state.session
            ? state.supabase.from("mod_likes").select("mod_id").eq("mod_id", id).eq("user_id", state.session.user.id).maybeSingle()
            : Promise.resolve({ data: null }),
        state.session
            ? state.supabase.from("safety_votes").select("score").eq("mod_id", id).eq("user_id", state.session.user.id).maybeSingle()
            : Promise.resolve({ data: null })
    ]);

    if (commentsResult.error) {
        showError(commentsResult.error);
    }

    const comments = commentsResult.data ?? [];
    await loadProfiles([mod.owner, ...comments.map(comment => comment.user_id)]);
    state.userLiked = Boolean(likeResult?.data);
    state.userVote = voteResult?.data?.score ?? null;
    state.userFavorited = state.favoriteIds.has(id);

    renderDetail(mod, {
        comments: comments.map(comment => ({
            ...comment,
            profile: state.profiles.get(comment.user_id) || null
        }))
    });
}

function renderDetail(mod, detail) {
    const images = mod.images.length ? mod.images : [null];
    const comments = detail.comments ?? [];
    const profile = mod.profile || state.profiles.get(mod.owner);
    const isOwner = state.session?.user.id === mod.owner;
    const followsOwner = state.followingIds.has(mod.owner);

    $("#detailContent").innerHTML = `
        <div class="detail-head">
            <div class="detail-title-block">
                <h2>${escapeHtml(mod.name)}</h2>
                <p class="muted">${escapeHtml(mod.category || "Other")} - ${escapeHtml(mod.version || "1.0")}</p>
                <span class="stat-row">
                    <span class="stat post-id"><i class="fa-solid fa-fingerprint"></i>${escapeHtml(mod.id)}</span>
                    <button class="copy-link" type="button" data-copy="${escapeAttr(mod.id)}">
                        <i class="fa-solid fa-copy"></i>
                        <span>Copy ID</span>
                    </button>
                </span>
                <span class="creator-line">
                    ${avatarHtml(profile, "mini")}
                    <span>Posted by </span>
                    <button data-profile-id="${escapeAttr(mod.owner)}" type="button">${escapeHtml(profileName(profile))}</button>
                    <span>${followerText(mod.owner)}</span>
                </span>
            </div>
            <button class="icon-button" data-detail-action="close" type="button" title="Close" aria-label="Close">
                <i class="fa-solid fa-xmark"></i>
            </button>
        </div>
        <div class="detail-body">
            <div class="image-strip">
                ${images.map(image => image
                    ? `<img src="${escapeAttr(image)}" alt="">`
                    : `<div class="placeholder-thumb"><i class="fa-solid fa-vr-cardboard"></i></div>`).join("")}
            </div>

            <div class="stat-row">
                <span class="stat"><i class="fa-solid fa-download"></i>${formatNumber(mod.downloads)} downloads</span>
                <span class="stat"><i class="fa-solid fa-heart"></i>${formatNumber(mod.likes_count)} likes</span>
                <span class="stat"><i class="fa-solid fa-shield-heart"></i>${formatSafety(mod)}</span>
                <span class="stat"><i class="fa-solid fa-calendar"></i>${formatDate(mod.created_at)}</span>
            </div>

            ${renderTags(mod.tags)}

            <div class="info-panel">
                <h3>Description</h3>
                <p class="mod-description full">${linkifyText(mod.description || "No description.")}</p>
            </div>

            <div class="detail-actions">
                <button class="primary-button" data-detail-action="download" type="button">
                    <i class="fa-solid fa-download"></i>
                    <span>Download</span>
                </button>
                <button class="pill-button" data-detail-action="favorite" type="button">
                    <i class="fa-${state.userFavorited ? "solid" : "regular"} fa-bookmark"></i>
                    <span>${state.userFavorited ? "Saved" : "Favorite"}</span>
                </button>
                <button class="pill-button" data-detail-action="like" type="button">
                    <i class="fa-${state.userLiked ? "solid" : "regular"} fa-heart"></i>
                    <span>${state.userLiked ? "Liked" : "Like"}</span>
                </button>
                ${!isOwner ? `
                    <button class="pill-button" data-detail-action="follow" type="button">
                        <i class="fa-solid ${followsOwner ? "fa-user-check" : "fa-user-plus"}"></i>
                        <span>${followsOwner ? "Following" : "Follow"}</span>
                    </button>
                ` : ""}
                ${isOwner ? `
                    <button class="danger-button" data-detail-action="delete" type="button">
                        <i class="fa-solid fa-trash"></i>
                        <span>Delete post</span>
                    </button>
                ` : ""}
            </div>

            <section class="info-panel">
                <h3>Safety Score</h3>
                <p class="muted">${formatSafety(mod)} from ${formatNumber(mod.safety_votes_count)} users</p>
                <div class="safety-buttons" aria-label="Safety rating">
                    ${[1, 2, 3, 4, 5].map(score => `
                        <button class="icon-button ${state.userVote >= score ? "active" : ""}" data-safety-vote="${score}" type="button" title="${score}/5" aria-label="${score}/5">
                            <i class="fa-solid fa-star"></i>
                        </button>
                    `).join("")}
                </div>
            </section>

            <section class="comments">
                <h3>Comments</h3>
                ${state.session ? `
                    <form id="commentForm" class="comment-form">
                        <textarea id="commentBody" rows="3" maxlength="600" placeholder="Add a comment" required></textarea>
                        <button class="pill-button" type="submit">
                            <i class="fa-solid fa-paper-plane"></i>
                            <span>Post</span>
                        </button>
                    </form>
                ` : `<p class="muted">Login to comment, like, favorite, or rate safety.</p>`}
                ${comments.length
                    ? comments.map(comment => `
                        <article class="comment">
                            <span class="creator-line">
                                ${avatarHtml(comment.profile, "mini")}
                                <button data-profile-id="${escapeAttr(comment.user_id)}" type="button">${escapeHtml(profileName(comment.profile))}</button>
                                <span>${formatDate(comment.created_at)}</span>
                            </span>
                            <p>${escapeHtml(comment.body)}</p>
                        </article>
                    `).join("")
                    : `<p class="muted">No comments yet.</p>`}
            </section>
        </div>
    `;
}

function closeDetail() {
    $("#detailPanel").setAttribute("aria-hidden", "true");
    state.selectedMod = null;
}

async function downloadSelectedMod() {
    const mod = state.selectedMod;
    if (!mod) {
        return;
    }

    try {
        const downloadUrl = mod.download_url || getPublicStorageUrl("mod-files", mod.file_path);
        await host("mods.download", {
            id: mod.id,
            name: mod.name,
            version: mod.version,
            fileName: mod.file_name || `${mod.name}.dll`,
            downloadUrl,
            imageUrl: getModImage(mod),
            description: mod.description
        });

        if (state.supabase) {
            await state.supabase.rpc("increment_mod_downloads", { target_mod_id: mod.id });
            await loadMods();
            const refreshed = state.mods.find(item => item.id === mod.id);
            if (refreshed) {
                state.selectedMod = refreshed;
                await openMod(refreshed.id);
            }
        }

        await loadInstalled();
        toast(`Mod installed to ${state.game?.loaderFolderName || "BepInEx"}/plugins.`);
    } catch (error) {
        showError(error);
    }
}

async function toggleLike() {
    if (!requireSession()) {
        return;
    }

    const mod = state.selectedMod;
    if (!mod) {
        return;
    }

    const payload = { mod_id: mod.id, user_id: state.session.user.id };
    const result = state.userLiked
        ? await state.supabase.from("mod_likes").delete().match(payload)
        : await state.supabase.from("mod_likes").upsert(payload, { onConflict: "mod_id,user_id" });

    if (result.error) {
        showError(result.error);
        return;
    }

    await loadMods();
    await openMod(mod.id);
}

async function toggleFavorite() {
    if (!requireSession()) {
        return;
    }

    const mod = state.selectedMod;
    if (!mod) {
        return;
    }

    const payload = { mod_id: mod.id, user_id: state.session.user.id };
    const result = state.favoriteIds.has(mod.id)
        ? await state.supabase.from("mod_favorites").delete().match(payload)
        : await state.supabase.from("mod_favorites").upsert(payload, { onConflict: "mod_id,user_id" });

    if (result.error) {
        showError(result.error);
        return;
    }

    await loadFavorites();
    await openMod(mod.id);
}

async function toggleFollow(profileId) {
    if (!requireSession()) {
        return;
    }

    if (!profileId) {
        return;
    }

    if (profileId === state.session.user.id) {
        toast("You cannot follow yourself.");
        return;
    }

    const isFollowing = state.followingIds.has(profileId);
    const payload = {
        follower_id: state.session.user.id,
        following_id: profileId
    };
    const result = isFollowing
        ? await state.supabase.from("follows").delete().match(payload)
        : await state.supabase.from("follows").upsert(payload, { onConflict: "follower_id,following_id" });

    if (result.error) {
        showError(result.error);
        return;
    }

    await loadFollowing();
    await loadFollowerCounts([profileId]);

    if (state.selectedProfileId === profileId) {
        renderProfileView(profileId);
    }

    if (state.selectedMod?.owner === profileId) {
        await openMod(state.selectedMod.id);
    }

    toast(isFollowing ? "Unfollowed." : "Following.");
}

async function submitSafetyVote(score) {
    if (!requireSession()) {
        return;
    }

    const mod = state.selectedMod;
    if (!mod) {
        return;
    }

    const { error } = await state.supabase
        .from("safety_votes")
        .upsert({ mod_id: mod.id, user_id: state.session.user.id, score }, { onConflict: "mod_id,user_id" });

    if (error) {
        showError(error);
        return;
    }

    state.userVote = score;
    await loadMods();
    await openMod(mod.id);
}

async function submitComment() {
    if (!requireSession()) {
        return;
    }

    const body = $("#commentBody").value.trim();
    if (!body || !state.selectedMod) {
        return;
    }

    const { error } = await state.supabase.from("comments").insert({
        mod_id: state.selectedMod.id,
        user_id: state.session.user.id,
        body
    });

    if (error) {
        showError(error);
        return;
    }

    await openMod(state.selectedMod.id);
}

async function deleteSelectedMod() {
    if (!requireSession() || !state.selectedMod) {
        return;
    }

    const mod = state.selectedMod;
    if (mod.owner !== state.session.user.id) {
        toast("Only the creator can delete this post.");
        return;
    }

    const confirmed = await confirmInApp({
        title: "Delete post",
        message: `Delete "${mod.name}"? This removes the post, comments, likes, favorites, and safety votes.`,
        confirmText: "Delete post",
        danger: true
    });

    if (!confirmed) {
        return;
    }

    try {
        if (mod.file_path) {
            await state.supabase.storage.from("mod-files").remove([mod.file_path]);
        }

        const imagePaths = (mod.mod_images ?? []).map(image => image.storage_path).filter(Boolean);
        if (imagePaths.length) {
            await state.supabase.storage.from("mod-images").remove(imagePaths);
        }

        const { error } = await state.supabase.from("mods").delete().eq("id", mod.id);
        if (error) {
            throw error;
        }

        closeDetail();
        await loadMods();
        toast("Post deleted.");
    } catch (error) {
        showError(error);
    }
}

async function uploadMod(event) {
    event.preventDefault();

    if (!requireSession()) {
        return;
    }

    await ensureCurrentProfile();

    const submitButton = $("#uploadSubmitButton");
    const status = $("#uploadStatus");
    const modFile = $("#uploadFile").files[0];
    const imageFiles = Array.from($("#uploadImages").files);
    const rawTags = String($("#uploadTags").value ?? "")
        .split(",")
        .map(tag => tag.trim())
        .filter(Boolean);
    const tags = parseTags($("#uploadTags").value);

    if (!modFile) {
        toast("Choose a .dll or .zip mod file.");
        return;
    }

    if (imageFiles.length === 0) {
        toast("Upload at least one image or GIF so the post has an icon.");
        return;
    }

    if (imageFiles.length > 10) {
        toast("Upload up to ten images or GIFs.");
        return;
    }

    if (rawTags.length > 5) {
        toast("Use up to five tags.");
        return;
    }

    submitButton.disabled = true;
    status.textContent = "Uploading...";

    try {
        const userId = state.session.user.id;
        const modId = crypto.randomUUID();
        const filePath = `${userId}/${modId}/${safeStorageName(modFile.name)}`;

        let result = await state.supabase.storage
            .from("mod-files")
            .upload(filePath, modFile, { contentType: modFile.type || "application/octet-stream" });

        if (result.error) {
            throw result.error;
        }

        const downloadUrl = getPublicStorageUrl("mod-files", filePath);
        const modInsert = await state.supabase
            .from("mods")
            .insert({
                id: modId,
                owner: userId,
                name: $("#uploadName").value.trim(),
                version: $("#uploadVersion").value.trim(),
                category: $("#uploadCategory").value,
                description: $("#uploadDescription").value.trim(),
                file_name: modFile.name,
                file_path: filePath,
                download_url: downloadUrl,
                tags
            })
            .select()
            .single();

        if (modInsert.error) {
            throw modInsert.error;
        }

        const imageRows = [];
        for (let index = 0; index < imageFiles.length; index++) {
            const imageFile = imageFiles[index];
            const imagePath = `${userId}/${modId}/images/${index}-${safeStorageName(imageFile.name)}`;
            result = await state.supabase.storage
                .from("mod-images")
                .upload(imagePath, imageFile, { contentType: imageFile.type || "image/gif" });

            if (result.error) {
                throw result.error;
            }

            imageRows.push({
                mod_id: modId,
                storage_path: imagePath,
                image_url: getPublicStorageUrl("mod-images", imagePath),
                sort_order: index
            });
        }

        if (imageRows.length) {
            const imageResult = await state.supabase.from("mod_images").insert(imageRows);
            if (imageResult.error) {
                throw imageResult.error;
            }

            await state.supabase.from("mods").update({ image_url: imageRows[0].image_url }).eq("id", modId);
        }

        $("#uploadForm").reset();
        status.textContent = "";
        toast("Mod uploaded.");
        await loadMods();
        setView("discover");
    } catch (error) {
        status.textContent = "";
        showError(error);
    } finally {
        submitButton.disabled = false;
    }
}

async function openProfile(userId) {
    if (!userId) {
        showAuth(true);
        return;
    }

    state.selectedProfileId = userId;
    await loadProfiles([userId]);
    activateView("profile");
    renderProfileView(userId);
}

function renderProfileView(userId) {
    const profile = state.profiles.get(userId) || defaultProfile(userId);
    const isOwnProfile = state.session?.user.id === userId;
    const isFollowing = state.followingIds.has(userId);
    const posts = state.mods.filter(mod => mod.owner === userId && hasModMedia(mod));
    const followers = state.followers.get(userId) ?? 0;

    $("#profileTitle").textContent = isOwnProfile ? "Your Profile" : profileName(profile);
    $("#profileSubtitle").textContent = `${posts.length} post${posts.length === 1 ? "" : "s"} - ${followerText(userId)}`;

    $("#profileContent").innerHTML = `
        <div class="profile-card">
            ${avatarHtml(profile, "large")}
            <div class="profile-meta">
                <h2>${escapeHtml(profileName(profile))}</h2>
                <p class="muted">${profile.username ? `@${escapeHtml(profile.username)}` : "No username yet"}</p>
                <p>${escapeHtml(profile.bio || "No bio yet.")}</p>
                <div class="stat-row">
                    <span class="stat"><i class="fa-solid fa-cloud-arrow-up"></i>${formatNumber(posts.length)} posts</span>
                    <span class="stat"><i class="fa-solid fa-users"></i>${formatNumber(followers)} followers</span>
                    <span class="stat"><i class="fa-solid fa-calendar"></i>${formatDate(profile.created_at)}</span>
                </div>
                ${!isOwnProfile ? `
                    <div class="profile-actions">
                        <button class="pill-button" data-profile-action="follow" data-profile-id="${escapeAttr(userId)}" type="button">
                            <i class="fa-solid ${isFollowing ? "fa-user-check" : "fa-user-plus"}"></i>
                            <span>${isFollowing ? "Following" : "Follow"}</span>
                        </button>
                    </div>
                ` : ""}
            </div>
        </div>

        ${isOwnProfile ? renderProfileForm(profile) : ""}

        <section>
            <div class="section-header">
                <div>
                    <h2>Posts</h2>
                    <p class="muted">${isOwnProfile ? "Mods you have uploaded." : "Mods from this creator."}</p>
                </div>
            </div>
            <div class="mod-grid">
                ${posts.length ? posts.map(renderModCard).join("") : emptyState("No posts yet.")}
            </div>
        </section>
    `;
}

function renderProfileForm(profile) {
    return `
        <form id="profileForm" class="profile-form">
            <div class="form-grid">
                <label>
                    <span>Username</span>
                    <input id="profileUsername" maxlength="24" value="${escapeAttr(profile.username || "")}" placeholder="letters, numbers, underscore">
                </label>
                <label>
                    <span>Display name</span>
                    <input id="profileDisplayName" maxlength="48" value="${escapeAttr(profile.display_name || "")}">
                </label>
            </div>
            <label>
                <span>Bio</span>
                <textarea id="profileBio" rows="4" maxlength="300">${escapeHtml(profile.bio || "")}</textarea>
            </label>
            <label>
                <span>Profile picture or GIF</span>
                <input id="profileAvatar" class="file-input" type="file" accept="image/*,.gif">
            </label>
            <div class="profile-actions">
                <button class="primary-button" type="submit">
                    <i class="fa-solid fa-floppy-disk"></i>
                    <span>Save profile</span>
                </button>
            </div>
        </form>
    `;
}

async function saveProfile() {
    if (!requireSession()) {
        return;
    }

    const username = normalizeUsername($("#profileUsername").value);
    const displayName = $("#profileDisplayName").value.trim() || username || state.session.user.email?.split("@")[0] || "New user";
    const bio = $("#profileBio").value.trim();
    const avatarFile = $("#profileAvatar").files[0];

    if ($("#profileUsername").value.trim() && !username) {
        toast("Username must be 3-24 characters: letters, numbers, underscore.");
        return;
    }

    try {
        let avatarUrl = state.profile?.avatar_url || "";
        if (avatarFile) {
            const avatarPath = `${state.session.user.id}/avatar-${Date.now()}-${safeStorageName(avatarFile.name)}`;
            const upload = await state.supabase.storage
                .from("avatars")
                .upload(avatarPath, avatarFile, { contentType: avatarFile.type || "image/gif" });

            if (upload.error) {
                throw upload.error;
            }

            avatarUrl = getPublicStorageUrl("avatars", avatarPath);
        }

        const payload = {
            id: state.session.user.id,
            username: username || null,
            display_name: displayName,
            bio,
            avatar_url: avatarUrl
        };

        const { data, error } = await state.supabase
            .from("profiles")
            .upsert(payload, { onConflict: "id" })
            .select()
            .single();

        if (error) {
            throw error;
        }

        state.profile = data;
        state.profiles.set(data.id, data);
        renderUser();
        renderProfileView(data.id);
        await loadMods();
        toast("Profile saved.");
    } catch (error) {
        showError(error);
    }
}

async function saveSettings(event) {
    event.preventDefault();

    try {
        state.config = await host("config.save", {
            gorillaTagPath: $("#gamePathInput").value.trim()
        });
        renderSettings();
        toast("Game folder saved.");
    } catch (error) {
        showError(error);
    }
}

async function chooseGameFolder() {
    try {
        state.game = await host("game.chooseFolder");
        state.config = await host("config.get");
        renderSettings();
        renderGameStatus();
        await loadInstalled();
    } catch (error) {
        showError(error);
    }
}

async function launchGorillaTag() {
    try {
        await host("game.launch");
        toast("Launching Gorilla Tag...");
    } catch (error) {
        showError(error);
    }
}

async function installBepInEx() {
    try {
        if (state.game?.hasBepInEx) {
            toast(`${state.game?.loaderFolderName || "BepInEx"} is ready.`);
            return;
        }

        const gamePath = $("#gamePathInput").value.trim() || "your Gorilla Tag folder";
        const confirmed = await confirmInApp({
            title: "Install BepInEx",
            message: `Install BepInEx 5 x64 into ${gamePath}? This downloads BepInEx and creates a plugins folder.`,
            confirmText: "Install",
            danger: false
        });

        if (!confirmed) {
            return;
        }

        $("#installBepInExButton").disabled = true;
        state.game = await host("bepinex.install");
        renderGameStatus();
        toast(`${state.game?.loaderFolderName || "BepInEx"} is ready.`);
    } catch (error) {
        showError(error);
    } finally {
        $("#installBepInExButton").disabled = false;
    }
}

function renderSettings() {
    $("#gamePathInput").value = state.config?.gorillaTagPath ?? "";
    $("#settingsStatus").textContent = "Choose your Gorilla Tag folder and manage the local loader.";
}

function renderGameStatus() {
    const loaderName = state.game?.loaderFolderName || "BepInEx";
    $("#gameFoundText").textContent = state.game?.gameFound ? "Found" : "Missing";
    $("#bepInExText").textContent = state.game?.hasBepInEx ? loaderName : "Missing";
    $("#pluginsPathText").textContent = state.game?.pluginsPath || "Unknown";
    $("#gamePathInput").value = state.game?.gamePath || state.config?.gorillaTagPath || "";
}

function renderConnectionStatus(message) {
    $("#connectionStatus").textContent = message;
}

function showAuth(show) {
    $("#authModal").classList.toggle("hidden", !show);
    $("#authModal").setAttribute("aria-hidden", show ? "false" : "true");
    if (show) {
        resetAuthForm();
        $("#googleLoginButton").focus();
    }
}

function resetAuthForm() {
    state.authStage = "google";
    state.pendingEmail = "";
    state.pendingUsername = "";
    $("#authStatus").textContent = "";
    $("#googleLoginButton").disabled = false;
}

function confirmInApp({ title, message, confirmText = "Confirm", danger = false }) {
    if (pendingConfirm) {
        resolveConfirm(false);
    }

    return new Promise(resolve => {
        pendingConfirm = resolve;
        $("#confirmTitle").textContent = title || "Confirm action";
        $("#confirmMessage").textContent = message || "";
        const acceptButton = $("#confirmAcceptButton");
        acceptButton.textContent = confirmText;
        acceptButton.className = danger ? "danger-button" : "primary-button";
        $("#confirmModal").classList.remove("hidden");
        $("#confirmModal").setAttribute("aria-hidden", "false");
        $("#confirmCancelButton").focus();
    });
}

function resolveConfirm(value) {
    const resolve = pendingConfirm;
    pendingConfirm = null;
    $("#confirmModal").classList.add("hidden");
    $("#confirmModal").setAttribute("aria-hidden", "true");

    if (resolve) {
        resolve(value);
    }
}

async function signInWithGoogle() {
    if (!state.supabase) {
        toast("Supabase is not configured.");
        return;
    }

    if (!state.config?.authCallbackAvailable || !state.config?.authCallbackUrl) {
        toast("Login callback could not start. Close apps using localhost ports 3000 or 3080-3090, then reopen ModHub.");
        return;
    }

    $("#googleLoginButton").disabled = true;
    $("#authStatus").textContent = "Opening Google...";

    try {
        const { data, error } = await state.supabase.auth.signInWithOAuth({
            provider: "google",
            options: {
                redirectTo: state.config.authCallbackUrl,
                skipBrowserRedirect: true,
                queryParams: {
                    access_type: "offline",
                    prompt: "select_account"
                }
            }
        });

        if (error) {
            throw error;
        }

        if (!data?.url) {
            throw new Error("Google login URL was not returned.");
        }

        await host("external.open", { url: data.url });
        $("#authStatus").textContent = "Finish in your browser.";
    } catch (error) {
        $("#googleLoginButton").disabled = false;
        $("#authStatus").textContent = getAuthErrorMessage(error, "Google login could not start.");
    }
}

async function ensureProfileFromGoogle() {
    const user = state.session?.user;
    if (!user) {
        return;
    }

    const metadata = user.user_metadata || {};
    const emailName = String(user.email || "").split("@")[0];
    const username = normalizeUsername(metadata.preferred_username || metadata.name || metadata.full_name || emailName);
    const displayName = metadata.full_name || metadata.name || username || emailName;
    const avatarUrl = metadata.avatar_url || metadata.picture || "";

    await ensureCurrentProfile({ username });

    const updates = {};
    if (!state.profile?.display_name && displayName) {
        updates.display_name = displayName;
    }

    if (!state.profile?.avatar_url && avatarUrl) {
        updates.avatar_url = avatarUrl;
    }

    if (!Object.keys(updates).length) {
        return;
    }

    const { data, error } = await state.supabase
        .from("profiles")
        .update(updates)
        .eq("id", user.id)
        .select()
        .single();

    if (!error && data) {
        state.profile = data;
        state.profiles.set(data.id, data);
    }
}

async function finishAuthFromCallback(payload) {
    if (!state.supabase) {
        toast("Supabase is not ready yet.");
        return;
    }

    const accessToken = payload?.access_token;
    const refreshToken = payload?.refresh_token;
    if (!accessToken || !refreshToken) {
        toast("Google did not return a valid login token.");
        return;
    }

    showAuth(true);
    $("#googleLoginButton").disabled = true;
    $("#authStatus").textContent = "Finishing login...";

    try {
        const { data, error } = await state.supabase.auth.setSession({
            access_token: accessToken,
            refresh_token: refreshToken
        });

        if (error) {
            throw error;
        }

        state.session = data.session;
        await ensureProfileFromGoogle();
        await loadFavorites();
        await loadFollowing();
        await loadNotifications();
        await loadMods();
        renderUser();
        showAuth(false);
        toast("Logged in.");
    } catch (error) {
        $("#googleLoginButton").disabled = false;
        $("#authStatus").textContent = getAuthErrorMessage(error, "Google login could not finish.");
    }
}

async function logout() {
    if (!state.supabase) {
        return;
    }

    await state.supabase.auth.signOut();
    state.session = null;
    state.profile = null;
    state.favoriteIds = new Set();
    state.followingIds = new Set();
    state.notifications = [];
    renderUser();
    renderFavorites();
    renderFollowing();
    renderNotifications();
    renderNotificationBadge();
    toast("Logged out.");
}

async function deleteAccount() {
    if (!requireSession()) {
        return;
    }

    const confirmed = await confirmInApp({
        title: "Delete account",
        message: "Delete your account permanently? Your profile and uploaded posts will be removed.",
        confirmText: "Delete account",
        danger: true
    });

    if (!confirmed) {
        return;
    }

    try {
        const { error } = await state.supabase.rpc("delete_current_user");
        if (error) {
            throw error;
        }

        try {
            await state.supabase.auth.signOut();
        } catch {
        }

        state.session = null;
        state.profile = null;
        state.favoriteIds = new Set();
        state.followingIds = new Set();
        state.notifications = [];
        await loadMods();
        renderUser();
        renderFollowing();
        renderNotifications();
        renderNotificationBadge();
        setView("discover");
        toast("Account deleted.");
    } catch (error) {
        showError(error);
    }
}

function renderUser() {
    const button = $("#authButton");
    if (state.session) {
        const profile = state.profile || state.profiles.get(state.session.user.id);
        button.innerHTML = `${avatarHtml(profile, "mini")}<span>${escapeHtml(profileName(profile, state.session.user.email))}</span>`;
    } else {
        button.innerHTML = `<span class="avatar mini"><i class="fa-solid fa-user"></i></span><span>Login</span>`;
        hideAccountMenu();
    }
}

function toggleAccountMenu() {
    $("#accountMenu").classList.toggle("hidden");
}

function hideAccountMenu() {
    $("#accountMenu").classList.add("hidden");
}

function requireSession() {
    if (state.session) {
        return true;
    }

    showAuth(true);
    return false;
}

function getPublicStorageUrl(bucket, path) {
    if (!state.supabase || !path) {
        return "";
    }

    return state.supabase.storage.from(bucket).getPublicUrl(path).data.publicUrl;
}

function getModImage(mod) {
    if (!mod) {
        return "";
    }

    return mod.images?.[0] || mod.image_url || "";
}

function hasModMedia(mod) {
    return Boolean(getModImage(mod));
}

function findMatchingMod(installed) {
    return state.mods.find(mod => {
        const byId = installed.id && mod.id === installed.id;
        const byFile = installed.fileName && mod.file_name && installed.fileName.toLowerCase() === mod.file_name.toLowerCase();
        const byName = installed.name && mod.name && installed.name.toLowerCase() === mod.name.toLowerCase();
        return byId || byFile || byName;
    });
}

function parseTags(value) {
    return normalizeTags(String(value ?? "")
        .split(",")
        .map(tag => tag.trim()));
}

function normalizeTags(value) {
    const source = Array.isArray(value) ? value : [];
    const seen = new Set();
    const tags = [];

    for (const item of source) {
        const tag = String(item ?? "")
            .trim()
            .replace(/^#/, "")
            .replace(/[^a-zA-Z0-9_-]/g, "-")
            .replace(/-+/g, "-")
            .replace(/^[-_]+|[-_]+$/g, "")
            .slice(0, 24);

        const key = tag.toLowerCase();
        if (!tag || seen.has(key)) {
            continue;
        }

        seen.add(key);
        tags.push(tag);
        if (tags.length === 5) {
            break;
        }
    }

    return tags;
}

function renderTags(tags) {
    const normalized = normalizeTags(tags);
    if (!normalized.length) {
        return "";
    }

    return `<span class="tag-row">${normalized.map(tag => `<span class="tag">#${escapeHtml(tag)}</span>`).join("")}</span>`;
}

function shortPostId(id) {
    const value = String(id ?? "");
    return value.length > 12 ? `${value.slice(0, 8)}...${value.slice(-4)}` : value;
}

function linkifyText(value) {
    const text = String(value ?? "");
    const urlRegex = /\bhttps?:\/\/[^\s<>"']+/gi;
    let output = "";
    let lastIndex = 0;
    let match;

    while ((match = urlRegex.exec(text)) !== null) {
        output += escapeHtml(text.slice(lastIndex, match.index));
        const url = match[0];
        output += `<a href="${escapeAttr(url)}" target="_blank" rel="noreferrer">${escapeHtml(url)}</a>`;
        lastIndex = match.index + url.length;
    }

    output += escapeHtml(text.slice(lastIndex));
    return output;
}

async function copyText(value) {
    const text = String(value ?? "");
    if (!text) {
        return;
    }

    try {
        await navigator.clipboard.writeText(text);
    } catch {
        const input = document.createElement("textarea");
        input.value = text;
        input.style.position = "fixed";
        input.style.opacity = "0";
        document.body.appendChild(input);
        input.select();
        document.execCommand("copy");
        input.remove();
    }

    toast("Copied.");
}

async function openExternal(url, copyBefore = "") {
    if (copyBefore) {
        await copyText(copyBefore);
    }

    try {
        await host("external.open", { url });
    } catch (error) {
        showError(error);
    }
}

function normalizeUsername(value) {
    const username = String(value ?? "").trim().replace(/^@/, "");
    return /^[a-zA-Z0-9_]{3,24}$/.test(username) ? username : "";
}

function avatarHtml(profile, size = "") {
    const className = `avatar ${size}`.trim();
    if (profile?.avatar_url) {
        return `<span class="${className}"><img src="${escapeAttr(profile.avatar_url)}" alt=""></span>`;
    }

    return `<span class="${className}"><i class="fa-solid fa-user"></i></span>`;
}

function profileName(profile, fallback = "Unknown creator") {
    return profile?.display_name || profile?.username || fallback || "Unknown creator";
}

function followerText(id) {
    const count = state.followers.get(id) ?? 0;
    return `${formatNumber(count)} follower${count === 1 ? "" : "s"}`;
}

function defaultProfile(id) {
    return {
        id,
        username: "",
        display_name: "Unknown creator",
        avatar_url: "",
        bio: "",
        created_at: ""
    };
}

function formatSafety(mod) {
    const score = Number(mod?.safety_score ?? 0);
    return score > 0 ? `${score.toFixed(1)}/5` : "Unrated";
}

function formatNumber(value) {
    return new Intl.NumberFormat().format(Number(value ?? 0));
}

function formatDate(value) {
    if (!value) {
        return "New";
    }

    const date = new Date(value);
    if (Number.isNaN(date.getTime())) {
        return "New";
    }

    return new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" }).format(date);
}

function safeStorageName(name) {
    return name.replace(/[^a-z0-9._-]/gi, "-").replace(/-+/g, "-");
}

function emptyState(text) {
    return `<p class="empty-state">${escapeHtml(text)}</p>`;
}

async function getUnavailableMessage() {
    return await hasInternetConnection()
        ? "ModHub is down temporarily."
        : "No internet connection.";
}

async function hasInternetConnection() {
    if (!navigator.onLine) {
        return false;
    }

    try {
        await fetch("https://www.gstatic.com/generate_204", {
            method: "GET",
            mode: "no-cors",
            cache: "no-store"
        });
        return true;
    } catch {
        return false;
    }
}

function toast(message) {
    if (!message) {
        return;
    }

    const element = $("#toast");
    clearTimeout(toastTimer);
    element.textContent = message;
    element.classList.add("visible");
    toastTimer = setTimeout(() => element.classList.remove("visible"), 3600);
}

function getAuthErrorMessage(error, fallback) {
    const status = Number(error?.status ?? 0);
    const message = String(error?.message || "").trim();
    const looksEmpty = !message || message === "{}" || message === "[]" || message.toLowerCase() === "error";

    if (status >= 500 || message.includes("500") || looksEmpty) {
        return "Email failed in Supabase. Check SMTP: smtp.resend.com, port 465, username resend, password is your Resend API key, sender is onboarding@resend.dev or your verified domain.";
    }

    return message || fallback;
}

function showError(error) {
    console.error(error);
    toast(error?.message || String(error));
}

function showOptionalFeatureError(error, showToast) {
    console.warn(error);
    if (showToast) {
        toast(error?.message || String(error));
    }
}

function escapeHtml(value) {
    return String(value ?? "")
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;")
        .replaceAll('"', "&quot;")
        .replaceAll("'", "&#039;");
}

function escapeAttr(value) {
    return escapeHtml(value);
}
