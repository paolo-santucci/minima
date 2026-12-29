// SPDX-License-Identifier: MPL-2.0
//! An email to minima, opened in the email app of the device (UX-020).
//!
//! minima sends nothing: the reader sees the whole email and sends it, or does
//! not. It holds the version of the app, the system and the model of the
//! device, and nothing about the library. The page gives only the words that
//! depend on the language; the address and the facts are decided here.

use serde::Deserialize;
use tauri::{AppHandle, Runtime};
use tauri_plugin_opener::OpenerExt;

/// `src/lib/feedback.ts` shows the same address.
const ADDRESS: &str = "apps@paolosantucci.com";

/// Longest text the page may give, in bytes. An email link has to stay short.
const MAX_TEXT_BYTES: usize = 500;

#[derive(Debug, Deserialize)]
pub(crate) struct FeedbackText {
    subject: String,
    /// Stands over the facts and says what they are for.
    note: String,
}

/// What the email says about the app and the device. A fact the system does not give is left out.
#[derive(Debug, Default)]
struct Facts {
    version: String,
    /// The number of the build in the stores, where builds share one version.
    build: Option<String>,
    system: Option<String>,
    device: Option<String>,
}

/// Open the email.
///
/// # Errors
///
/// A code: `invalid` for a text that is too long, `unavailable` when nothing on the device
/// opens an email. Only Android always knows: iOS does not say, and Linux starts the opener
/// of the desktop and does not learn how it ended.
#[tauri::command]
pub(crate) async fn open_feedback_email<R: Runtime>(
    app: AppHandle<R>,
    text: FeedbackText,
) -> Result<(), &'static str> {
    if text.subject.len() > MAX_TEXT_BYTES || text.note.len() > MAX_TEXT_BYTES {
        return Err("invalid");
    }
    let facts = Facts {
        version: app.package_info().version.to_string(),
        build: platform::build(app.config()),
        system: platform::system(),
        device: platform::device(),
    };
    app.opener()
        .open_url(email_link(&text, &facts), None::<&str>)
        .map_err(|_| "unavailable")
}

/// The `mailto:` link of RFC 6068, whose body begins with room to write.
fn email_link(text: &FeedbackText, facts: &Facts) -> String {
    let build = facts.build.as_ref().map(|build| format!(" ({build})"));
    let version = format!("minima {}{}", facts.version, build.unwrap_or_default());
    let lines = [
        Some("\r\n\r\n\r\n--"),
        Some(text.note.as_str()),
        Some(version.as_str()),
        facts.system.as_deref(),
        facts.device.as_deref(),
    ];
    let body = lines.into_iter().flatten().collect::<Vec<_>>().join("\r\n");
    format!(
        "mailto:{ADDRESS}?subject={}&body={}",
        percent_encode(&text.subject),
        percent_encode(&body)
    )
}

/// Everything but the unreserved characters of RFC 3986 is encoded, spaces included:
/// a `+` in a `mailto:` link is a plus sign.
fn percent_encode(text: &str) -> String {
    let mut encoded = String::with_capacity(text.len() * 3);
    for byte in text.bytes() {
        if byte.is_ascii_alphanumeric() || b"-._~".contains(&byte) {
            encoded.push(char::from(byte));
        } else {
            encoded.push_str(&format!("%{byte:02X}"));
        }
    }
    encoded
}

/// A fact as the system gives it, on one line; `None` when there is nothing in it.
fn fact(raw: &str) -> Option<String> {
    let line = raw
        .split(|c: char| c.is_whitespace() || c.is_control())
        .filter(|word| !word.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    (!line.is_empty()).then_some(line)
}

#[cfg(desktop)]
mod platform {
    use super::fact;
    use std::fs::read_to_string;

    /// The packages for Linux are told apart by their version alone.
    pub(super) fn build(_: &tauri::Config) -> Option<String> {
        None
    }

    /// Inside a Flatpak `/etc/os-release` is the runtime; the system is under `/run/host`.
    pub(super) fn system() -> Option<String> {
        ["/run/host/os-release", "/etc/os-release"]
            .iter()
            .find_map(|path| read_to_string(path).ok())
            .and_then(|text| super::pretty_name(&text))
    }

    pub(super) fn device() -> Option<String> {
        fact(&read_to_string("/sys/class/dmi/id/product_name").ok()?)
    }
}

/// The name of a Linux system in its `os-release` file.
#[cfg(desktop)]
fn pretty_name(os_release: &str) -> Option<String> {
    let value = os_release
        .lines()
        .find_map(|line| line.strip_prefix("PRETTY_NAME="))?;
    fact(value.trim_matches(['"', '\'']))
}

#[cfg(target_os = "android")]
mod platform {
    use super::fact;
    use std::ffi::{CStr, CString};

    /// `versionCode`, which the release workflow sets.
    pub(super) fn build(config: &tauri::Config) -> Option<String> {
        config
            .bundle
            .android
            .version_code
            .map(|code| code.to_string())
    }

    pub(super) fn system() -> Option<String> {
        Some(format!("Android {}", property("ro.build.version.release")?))
    }

    pub(super) fn device() -> Option<String> {
        super::device_name(
            property("ro.product.manufacturer"),
            property("ro.product.model")?,
        )
    }

    /// One of the values behind `android.os.Build`.
    fn property(name: &str) -> Option<String> {
        let name = CString::new(name).ok()?;
        let mut value = [0u8; libc::PROP_VALUE_MAX as usize];
        // SAFETY: `name` ends in NUL and `value` has the PROP_VALUE_MAX bytes
        // the function may write, its final NUL included.
        unsafe { libc::__system_property_get(name.as_ptr(), value.as_mut_ptr().cast()) };
        fact(CStr::from_bytes_until_nul(&value).ok()?.to_str().ok()?)
    }
}

/// Maker and model, once each: some makers put their own name in the model.
#[cfg(any(target_os = "android", test))]
fn device_name(maker: Option<String>, model: String) -> Option<String> {
    match maker {
        Some(maker) if !model.to_lowercase().starts_with(&maker.to_lowercase()) => {
            Some(format!("{maker} {model}"))
        }
        _ => Some(model),
    }
}

#[cfg(target_os = "ios")]
mod platform {
    use super::fact;
    use std::ffi::{CStr, CString};

    /// `CFBundleVersion`, which the release workflow sets.
    pub(super) fn build(config: &tauri::Config) -> Option<String> {
        config.bundle.ios.bundle_version.clone()
    }

    pub(super) fn system() -> Option<String> {
        Some(format!("iOS {}", value("kern.osproductversion")?))
    }

    /// The identifier of the model, such as `iPhone17,1`: iOS does not give its name.
    pub(super) fn device() -> Option<String> {
        value("hw.machine")
    }

    fn value(name: &str) -> Option<String> {
        let name = CString::new(name).ok()?;
        let mut value = [0u8; 64];
        let mut length = value.len();
        // SAFETY: `name` ends in NUL, `length` is the size of `value`, which the
        // function may fill up to there, and no new value is given.
        let status = unsafe {
            libc::sysctlbyname(
                name.as_ptr(),
                value.as_mut_ptr().cast(),
                &mut length,
                std::ptr::null_mut(),
                0,
            )
        };
        if status != 0 {
            return None;
        }
        fact(CStr::from_bytes_until_nul(&value).ok()?.to_str().ok()?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn text() -> FeedbackText {
        FeedbackText {
            subject: "Feedback su minima".into(),
            note: "Perché? A+B & C".into(),
        }
    }

    #[test]
    fn the_email_goes_to_minima_with_the_facts_under_room_to_write() {
        let facts = Facts {
            version: "0.1.0".into(),
            build: Some("41".into()),
            system: Some("Android 15".into()),
            device: Some("Google Pixel 8".into()),
        };
        assert_eq!(
            email_link(&text(), &facts),
            "mailto:apps@paolosantucci.com?subject=Feedback%20su%20minima\
             &body=%0D%0A%0D%0A%0D%0A--%0D%0APerch%C3%A9%3F%20A%2BB%20%26%20C\
             %0D%0Aminima%200.1.0%20%2841%29%0D%0AAndroid%2015%0D%0AGoogle%20Pixel%208"
        );
    }

    #[test]
    fn a_fact_the_system_does_not_give_leaves_no_line() {
        let facts = Facts {
            version: "0.1.0".into(),
            ..Facts::default()
        };
        assert!(email_link(&text(), &facts).ends_with("%0D%0Aminima%200.1.0"));
    }

    #[test]
    fn a_fact_is_one_line_with_something_in_it() {
        assert_eq!(fact(" ThinkPad\n X1\0"), Some("ThinkPad X1".into()));
        assert_eq!(fact(" \n"), None);
    }

    #[test]
    fn the_name_of_a_linux_system_is_read_without_its_quotes() {
        let file = "NAME=Fedora\nPRETTY_NAME=\"Fedora Linux 43 (Silverblue)\"\n";
        assert_eq!(
            pretty_name(file),
            Some("Fedora Linux 43 (Silverblue)".into())
        );
        assert_eq!(pretty_name("NAME=Fedora\n"), None);
    }

    #[test]
    fn the_maker_is_not_said_twice() {
        let name = |maker: &str, model: &str| device_name(Some(maker.into()), model.into());
        assert_eq!(name("Google", "Pixel 8"), Some("Google Pixel 8".into()));
        assert_eq!(name("xiaomi", "Xiaomi 14"), Some("Xiaomi 14".into()));
        assert_eq!(device_name(None, "Pixel 8".into()), Some("Pixel 8".into()));
    }

    #[test]
    fn the_page_shows_the_address_the_email_goes_to() {
        let page = include_str!("../../src/lib/feedback.ts");
        assert!(page.contains(&format!("FEEDBACK_ADDRESS = '{ADDRESS}'")));
    }

    #[test]
    fn a_text_that_is_too_long_opens_nothing() {
        let app = tauri::test::mock_app();
        let long = FeedbackText {
            subject: "a".repeat(MAX_TEXT_BYTES + 1),
            note: String::new(),
        };
        let result =
            tauri::async_runtime::block_on(open_feedback_email(app.handle().clone(), long));
        assert_eq!(result, Err("invalid"));
    }
}
