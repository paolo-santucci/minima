// SPDX-License-Identifier: MPL-2.0
//! The two system sheets of the export on iOS: the folder picker and the share sheet.

use crate::obsidian_file::{NoteFileCode, NoteFileError};
use crate::vault_ios::granted_folder;
use block2::RcBlock;
use objc2::rc::Retained;
use objc2::runtime::{Bool, ProtocolObject};
use objc2::{define_class, msg_send, DefinedClass, MainThreadMarker, MainThreadOnly};
use objc2_core_foundation::{CGPoint, CGRect, CGSize};
use objc2_foundation::{NSArray, NSError, NSObject, NSObjectProtocol, NSString, NSURL};
use objc2_ui_kit::{
    UIActivityType, UIActivityViewController, UIAdaptivePresentationControllerDelegate, UIDevice,
    UIDocumentPickerDelegate, UIDocumentPickerViewController, UIPresentationController,
    UIUserInterfaceIdiom, UIViewController, UIWindow,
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
    present(app, move |presenter, mtm| {
        let Some(page) = presenter.view().and_then(|view| view.window()) else {
            return; // never: the page is on the screen when it asks for the sheet
        };
        let Some(layer) = window_over(&page, mtm) else {
            return;
        };
        let sheet = share_sheet(mtm, &content, &file);
        anchor(&sheet, &layer.presenter, mtm);
        close_with(&sheet, layer.window, page);
        layer
            .presenter
            .presentViewController_animated_completion(&sheet, true, None);
    })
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

/// A clear window with a controller to present from.
struct Layer {
    window: Retained<UIWindow>,
    presenter: Retained<UIViewController>,
}

/// A window over the page's for the share sheet. Presented from the page's own controller, which
/// is tao's, the sheet of iOS 26 measures itself for landscape on an upright iPhone and ends as a
/// narrow panel with its content cut off. From a plain controller it does not.
fn window_over(page: &UIWindow, mtm: MainThreadMarker) -> Option<Layer> {
    let window = UIWindow::initWithWindowScene(UIWindow::alloc(mtm), &*page.windowScene()?);
    let presenter = UIViewController::new(mtm);
    window.setRootViewController(Some(&presenter));
    window.makeKeyAndVisible();
    Some(Layer { window, presenter })
}

/// Remove `window` when the sheet closes, shared or not, and give the keyboard back to the page.
/// Until then the sheet's handler is what keeps the window alive.
fn close_with(
    sheet: &UIActivityViewController,
    window: Retained<UIWindow>,
    page: Retained<UIWindow>,
) {
    let closed = RcBlock::new(
        move |_: *mut UIActivityType, _: Bool, _: *mut NSArray, _: *mut NSError| {
            window.setHidden(true);
            page.makeKeyWindow();
        },
    );
    // SAFETY: a live block of the documented signature, which UIKit copies.
    unsafe { sheet.setCompletionWithItemsHandler(RcBlock::as_ptr(&closed)) };
}

/// On iPad the sheet is a popover, which needs a place: the bottom centre of the page.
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
