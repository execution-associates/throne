// The app's commands get permissions of their own (allow-<command>), so a
// capability names which page may call which: the bundled connect page calls
// servers, connect and forget; a throne server's page only desktop-info,
// switch-server, notify, notify-permission and open-notification-settings
// (lib.rs, `grant`); and the bundled page for machines behind a site, in its own
// window, the link's (capabilities/linked.json).
fn main() {
    // The app's own page for machines behind a site (packages/ui/src/linked) is built apart, by
    // `bun run build:linked`. A check runs without it; an app is not released without it.
    println!("cargo:rerun-if-changed=../connect");
    assert!(
        std::env::var("PROFILE").as_deref() != Ok("release")
            || std::path::Path::new("../connect/linked/index.html").exists(),
        "desktop/connect/linked is not built: run `bun run build:linked`"
    );
    // tauri.conf.json takes the version from here, which tauri_build does not
    // watch: a cached build would keep the last release's version, and an app
    // that thinks it is old installs the same update at every launch.
    println!("cargo:rerun-if-changed=../../package.json");
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "servers",
            "connect",
            "forget",
            "desktop_info",
            "switch_server",
            "notify",
            "notify_permission",
            "open_notification_settings",
            "open_linked",
            "link_state",
            "link_sign_in",
            "link_signed_in",
            "link_sign_out",
            "link_pair",
            "link_pair_answer",
            "link_pair_end",
            "link_seen",
            "link_forget",
            "link_hold_updates",
            "link_open",
            "link_send",
            "link_shut",
        ]),
    ))
    .expect("tauri build");
}
