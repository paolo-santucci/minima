// SPDX-License-Identifier: MPL-2.0
//! The two system sheets of the export on iOS: the folder picker and the share sheet.

use crate::obsidian_file::{NoteFileCode, NoteFileError};
use crate::vault_ios::granted_folder;
use objc2::rc::Retained;
use objc2::runtime::ProtocolObject;
use objc2::{define_class, msg_send, DefinedClass, MainThreadMarker, MainThreadOnly};
use objc2_core_foundation::{CGPoint, CGRect, CGSize};
use objc2_foundation::{NSArray, NSObject, NSObjectProtocol, NSString, NSURL};
use objc2_ui_kit::{
    UIActivityViewController, UIAdaptivePresentationControllerDelegate, UIDevice,
    UIDocumentPickerDelegate, UIDocumentPickerViewController, UIPopoverArrowDirection,
    UIPresentationController, UIUserInterfaceIdiom, UIViewController,
};
use objc2_uniform_type_identifiers::UTTypeFolder;
use std::cell::{Cell, RefCell};
use std::path::Path;
use tauri::async_runtime::{channel, Sender};
use tauri::{AppHandle, Manager};

/// The grant of the chosen folder, `None` when cancelled.
type Picked = Result<Option<String>, NoteFileError>;

fn failure(code: NoteFileCode) -> NoteFileError {
    NoteFileError::new(code)
}

define_class!(
    /// Turns the picker's callbacks into one answer.
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[name = "MinimaFolderPickerDelegate"]
    #[ivars = Cell<Option<Sender<Picked>>>]
    struct FolderPickerDelegate;

    unsafe impl NSObjectProtocol for FolderPickerDelegate {}

    unsafe impl UIDocumentPickerDelegate for FolderPickerDelegate {
        #[unsafe(method(documentPicker:didPickDocumentsAtURLs:))]
        fn picked(&self, _picker: &UIDocumentPickerViewController, urls: &NSArray<NSURL>) {
            self.answer(urls.firstObject().map(|url| granted_folder(&url)).transpose());
        }

        #[unsafe(method(documentPickerWasCancelled:))]
        fn cancelled(&self, _picker: &UIDocumentPickerViewController) {
            self.answer(Ok(None));
        }
    }

    unsafe impl UIAdaptivePresentationControllerDelegate for FolderPickerDelegate {
        /// The sheet was swiped away, which not every version reports as a cancel.
        #[unsafe(method(presentationControllerDidDismiss:))]
        fn dismissed(&self, _controller: &UIPresentationController) {
            self.answer(Ok(None));
        }
    }
);

impl FolderPickerDelegate {
    fn new(mtm: MainThreadMarker, answer: Sender<Picked>) -> Retained<Self> {
        let this = Self::alloc(mtm).set_ivars(Cell::new(Some(answer)));
        // SAFETY: `init` of NSObject, the superclass, on a fresh allocation.
        unsafe { msg_send![super(this), init] }
    }

    fn answer(&self, picked: Picked) {
        if let Some(sender) = self.ivars().take() {
            let _ = sender.try_send(picked); // nobody waits when the page was reloaded
        }
    }
}

thread_local! {
    /// The picker holds its delegate weakly; this keeps it until the next pick.
    static DELEGATE: RefCell<Option<Retained<FolderPickerDelegate>>> = const { RefCell::new(None) };
}

/// Let the user choose a folder, starting at `start` when it is given.
pub(crate) async fn pick_folder(app: &AppHandle, start: Option<Retained<NSURL>>) -> Picked {
    let (sender, mut receiver) = channel(1);
    present(app, move |presenter, mtm| {
        // SAFETY: a constant of the UniformTypeIdentifiers framework.
        let folders = NSArray::from_slice(&[unsafe { UTTypeFolder }]);
        let picker = UIDocumentPickerViewController::initForOpeningContentTypes(
            UIDocumentPickerViewController::alloc(mtm),
            &folders,
        );
        let delegate = FolderPickerDelegate::new(mtm, sender);
        picker.setDirectoryURL(start.as_deref());
        picker.setDelegate(Some(ProtocolObject::from_ref(&*delegate)));
        if let Some(controller) = picker.presentationController() {
            // SAFETY: a weak property, and the delegate has the protocol's thread kind.
            unsafe { controller.setDelegate(Some(ProtocolObject::from_ref(&*delegate))) };
        }
        DELEGATE.set(Some(delegate));
        presenter.presentViewController_animated_completion(&picker, true, None);
    })?;
    receiver.recv().await.unwrap_or(Ok(None))
}

/// Open the share sheet with a note as text and as the file `filename`.
pub(crate) async fn share(
    app: &AppHandle,
    filename: String,
    content: String,
) -> Result<(), NoteFileError> {
    let folder = std::env::temp_dir().join("shared");
    let _ = std::fs::remove_dir_all(&folder); // the note shared before this one, if any
    let file = folder.join(filename);
    std::fs::create_dir_all(&folder)
        .and_then(|()| std::fs::write(&file, &content))
        .map_err(|error| NoteFileError::from_io(&error))?;
    probe::run(app, content, file)
}

/// TEMPORARY, reverted before review: presents the sheet in a different way at each call and
/// writes what UIKit made of it over the page, to find what makes it narrow.
mod probe {
    use super::*;
    use objc2::runtime::AnyObject;
    use objc2::{class, msg_send};
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::time::Duration;

    static CALL: AtomicUsize = AtomicUsize::new(0);

    fn size(object: &AnyObject) -> String {
        let bounds: CGRect = unsafe { msg_send![object, bounds] };
        format!("{:.0}x{:.0}", bounds.size.width, bounds.size.height)
    }

    fn class_of(object: Option<&AnyObject>) -> String {
        object.map_or("nil".into(), |o| {
            o.class().name().to_string_lossy().into_owned()
        })
    }

    pub(super) fn run(
        app: &AppHandle,
        content: String,
        file: PathBuf,
    ) -> Result<(), NoteFileError> {
        let variant = CALL.fetch_add(1, Ordering::SeqCst);
        present(app, move |presenter, mtm| {
            let sheet = share_sheet(mtm, &content, &file);
            let view = presenter.view().expect("a view");
            let bounds = view.bounds().size;
            match variant {
                1 => unsafe {
                    let wanted = CGSize::new(bounds.width - 16.0, bounds.height * 0.55);
                    let () = msg_send![&*sheet, setPreferredContentSize: wanted];
                },
                2 => unsafe {
                    let () = msg_send![&*sheet, setModalPresentationStyle: 1isize];
                },
                3 => unsafe {
                    // From a controller and a window that are not tao's.
                    let window: Retained<AnyObject> = msg_send![&*view, window];
                    let scene: Retained<AnyObject> = msg_send![&*window, windowScene];
                    let fresh: *mut AnyObject = msg_send![class!(UIWindow), alloc];
                    let fresh: *mut AnyObject = msg_send![fresh, initWithWindowScene: &*scene];
                    let plain = UIViewController::new(mtm);
                    let () = msg_send![fresh, setRootViewController: &*plain];
                    let () = msg_send![fresh, makeKeyAndVisible];
                    plain.presentViewController_animated_completion(&sheet, true, None);
                    return; // the window is leaked on purpose
                },
                4 => {
                    if let Some(popover) = sheet.popoverPresentationController() {
                        popover.setSourceView(Some(&view));
                        popover.setSourceRect(view.bounds());
                        popover.setPermittedArrowDirections(UIPopoverArrowDirection::empty());
                    }
                }
                5 => unsafe {
                    let () = msg_send![presenter, setSupportedInterfaceOrientations: 2usize];
                },
                _ => {}
            }
            presenter.presentViewController_animated_completion(&sheet, true, None);
        })?;
        let app = app.clone();
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_secs(3));
            let _ = report(&app, variant);
        });
        Ok(())
    }

    fn report(app: &AppHandle, variant: usize) -> Result<(), NoteFileError> {
        let page = app.clone();
        present(app, move |shown, _| unsafe {
            let shown: &AnyObject = shown;
            let view: Retained<AnyObject> = msg_send![shown, view];
            let content: CGSize = msg_send![shown, preferredContentSize];
            let style: isize = msg_send![shown, modalPresentationStyle];
            let controller: Option<Retained<AnyObject>> = msg_send![shown, presentationController];
            let traits: Retained<AnyObject> = msg_send![shown, traitCollection];
            let horizontal: isize = msg_send![&*traits, horizontalSizeClass];
            let vertical: isize = msg_send![&*traits, verticalSizeClass];
            let idiom: isize = msg_send![&*traits, userInterfaceIdiom];
            let parent: Option<Retained<AnyObject>> = msg_send![shown, presentingViewController];
            let mask: usize = parent
                .as_ref()
                .map_or(0, |p| msg_send![&**p, supportedInterfaceOrientations]);
            let window: Option<Retained<AnyObject>> = msg_send![&*view, window];
            let scene: Option<Retained<AnyObject>> =
                window.as_ref().and_then(|w| msg_send![&**w, windowScene]);
            let orientation: isize = scene
                .as_ref()
                .map_or(-1, |s| msg_send![&**s, interfaceOrientation]);
            let screen: Retained<AnyObject> = msg_send![class!(UIScreen), mainScreen];
            let text = format!(
                "V{variant} {} view {} pref {:.0}x{:.0} style {style} pc {} h{horizontal} v{vertical} idiom {idiom} by {} mask {mask} win {} orient {orientation} screen {}",
                class_of(Some(shown)), size(&view), content.width, content.height,
                class_of(controller.as_deref()), class_of(parent.as_deref()),
                window.as_deref().map_or("nil".into(), size), size(&screen),
            );
            if let Some(webview) = page.get_webview_window("main") {
                let _ = webview.eval(format!(
                    "(()=>{{let d=document.getElementById('probe')||document.body.appendChild(document.createElement('div'));d.id='probe';d.style='position:fixed;top:230px;left:4px;right:4px;z-index:99999;background:#ff0;color:#000;font:13px/1.35 monospace;overflow-wrap:anywhere';d.textContent={text:?};}})()"
                ));
            }
        })
    }
}

fn share_sheet(
    mtm: MainThreadMarker,
    content: &str,
    file: &Path,
) -> Retained<UIActivityViewController> {
    let text = NSString::from_str(content);
    let url = NSURL::fileURLWithPath(&NSString::from_str(&file.to_string_lossy()));
    let items = NSArray::from_retained_slice(&[
        text.into_super().into_super(),
        url.into_super().into_super(),
    ]);
    // SAFETY: a string and a file URL are activity items UIKit documents.
    unsafe {
        UIActivityViewController::initWithActivityItems_applicationActivities(
            UIActivityViewController::alloc(mtm),
            &items,
            None,
        )
    }
}

/// On iPad the sheet is a popover, which needs a place: above the bottom centre of the page.
/// An iPhone gets none: since iOS 26 a source makes a narrow popover of the sheet there too.
fn anchor(sheet: &UIActivityViewController, presenter: &UIViewController, mtm: MainThreadMarker) {
    if UIDevice::currentDevice(mtm).userInterfaceIdiom() != UIUserInterfaceIdiom::Pad {
        return;
    }
    let (Some(popover), Some(view)) = (sheet.popoverPresentationController(), presenter.view())
    else {
        return;
    };
    let size = view.bounds().size;
    popover.setSourceView(Some(&view));
    popover.setSourceRect(CGRect::new(
        CGPoint::new(size.width / 2.0, size.height),
        CGSize::new(1.0, 1.0),
    ));
    popover.setPermittedArrowDirections(UIPopoverArrowDirection::Down);
}

/// Run `show` on the main thread with the controller a sheet can be presented from.
fn present(
    app: &AppHandle,
    show: impl FnOnce(&UIViewController, MainThreadMarker) + Send + 'static,
) -> Result<(), NoteFileError> {
    app.get_webview_window("main")
        .ok_or(failure(NoteFileCode::Unavailable))?
        .with_webview(move |webview| {
            let Some(mtm) = MainThreadMarker::new() else {
                return; // never: Tauri runs this on the main thread
            };
            let controller = webview.view_controller().cast::<UIViewController>();
            // SAFETY: the live controller of the web view's window, or null.
            let Some(mut controller) = (unsafe { Retained::retain(controller) }) else {
                return;
            };
            while let Some(presented) = controller.presentedViewController() {
                controller = presented;
            }
            show(&controller, mtm);
        })
        .map_err(|_| failure(NoteFileCode::Unavailable))
}
