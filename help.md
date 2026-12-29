---
layout: page
ref: help
title: Manual
description: "How to use minima: books, reading, highlights and notes, Obsidian, synchronization and e-ink screens."
permalink: /help/
---

minima shows you the book and the time left in the chapter. Everything else waits until you call it, so this page is here for the first days, and for the things you'll need twice a year.

It covers minima on Linux, Android, iPhone and iPad. minima is still in development, so your version may differ a little from what you read here. The app speaks English or Italian, following the language of your device.

* Contents
{:toc .contents}

## Add your books {#books}

Tap the book with a plus {% include icon.html name="import" %} at the top of the library and choose one or more EPUB files. minima adds them and tells you how many are new. It keeps its own copy of each file, so you can move or delete the original.

If you choose a file that's already in the library, nothing changes. If one can't be added, a message gives its name and the reason. The usual ones are DRM protection, which minima doesn't open, and size: a book can be up to 50 MB.

## The library {#library}

Tap a cover to open the book where you left it. Above the covers, **Continue reading** goes straight back to the last book you had open on this device.

The marks on the covers say how far you are:

- a bar under the cover shows how much you've read
- a check means the book is finished
- a cloud means the book isn't on this device yet; tap it to download and open it, and tap again to stop the download

### Order and series {#order}

**View** {% include icon.html name="view" %} groups the books by author, publication year or title, and sorts them inside each group. Two or more books of the same series become a single card. Tap it to see them in series order.

### What you can do with a book {#book-actions}

Press and hold a cover, or right-click it, to open its menu. You'll find only what applies to that book.

| Item | What it does |
| --- | --- |
| **Export…** | Sends highlights, notes and the book map out of minima. See [Export and Obsidian](#export). |
| **Edit details…** | Corrects title, authors, year, series and number. |
| **Mark as finished** | Adds the check, or removes it if it's there. Your place in the book doesn't move. |
| **Merge with the other copy** | Joins two copies of the same book. |
| **Remove downloaded copy** | Frees space on this device. Highlights and notes stay, and the book downloads again when you open it. |
| **Clear highlights and notes** | Deletes them for this book, on all your devices. It can't be undone. |
| **Remove from library** | Takes the book off the shelf on all your devices. You can bring it back. |

**Edit details…** doesn't touch the EPUB file: the new details live in minima, and reach your other devices when you synchronize. If a book has several authors, put `&` between the names.

**Merge with the other copy** appears when two books have the same title and authors, for example because you imported two editions of the file. The copy you opened the menu from is the one that stays, with the highlights and notes of both. If a highlight has no matching passage in that copy, minima says so and changes nothing.

To bring back a book you removed, open **Settings** {% include icon.html name="settings" %}, then **Synchronization**, then **Books in the cloud** (**Removed books** if you don't synchronize), and tap **Restore**.

## Read {#read}

Tap the right edge of the page to go forward and the left edge to go back, or swipe. For books written right to left, the sides swap.

Tap the middle to call the controls. At the top you'll find the way back to the library {% include icon.html name="library" %}, the title and the sync cloud. Below are your position in the book and three buttons: **Contents**, **Highlights** and **Appearance**. Tap the page again and they go away.

### The line at the foot of the page {#status-line}

It says how much time is left in the chapter. Tap it to see the pages left instead, and tap again to go back.

The estimate starts from an average speed and learns yours, book by book, as you turn pages with a tap or a key. Long pauses and jumps don't count.

### At the end of the book {#finished}

Go forward once more from the last page and minima marks the book as finished. If you read by scrolling, use a tap or a key for that last step.

## Appearance {#appearance}

Open the controls and tap **Appearance**. The page changes while you choose, so you can judge it on your own text.

- **Paper** is for the day and **Night** for dark rooms. **Follow system** switches between them with your device.
- **Text** has the font, the alignment and the size. **Serif** is Literata, **Sans** is Atkinson Hyperlegible, and **Original** keeps the font of the book.
- **Spacing** sets the space between lines and paragraphs, and the margins.
- **Page** chooses between turning pages and scrolling, and what the line at the foot says. Here you can also add the chapter title, the time and, where the device allows it, the battery level.
- **Page turning** sets the tap zones and, on Android, the volume keys.

**Reset appearance** puts everything back as it was at the start.

With **Scroll**, each chapter is one long page. When you reach its end, scroll once more to go on to the next.

### Tap zones {#tap-zones}

**Forward anywhere** is handy when you hold the device with one hand: almost the whole page goes forward, and the controls come from the strip at the top.

{% include tap-zones.html %}

## Highlights and notes {#highlights}

Select a passage and a small bar appears beside it:

- **Highlight** {% include icon.html name="highlight" %} marks the passage
- **Add note** {% include icon.html name="note" %} marks it and opens a note, which saves itself while you write
- **Export quote** {% include icon.html name="export-quote" %} marks it and sends that passage out of minima, as a [single quote](#quotes)

Tap a highlight to get the bar back, with **Edit note** and **Remove** {% include icon.html name="trash" %}. If you remove one by mistake, **Undo** stays on screen for a few seconds.

If you highlight a passage that overlaps another, or touches it, minima merges them into one highlight and keeps both notes.

### A passage that goes on to the next page {#across-pages}

Drag the end of the selection to the last word of the page and hold it there for about a second. The page turns and the selection goes on. For each further page, move away from the edge and come back. It works backwards too, from the first word. A selection can't leave its chapter.

### Contents and highlights together {#map}

**Contents** and **Highlights** open the same map of the book. It lists the chapters with your highlights under each one, and shows where you are. Choose **Everything**, **Chapters** or **Highlights** at the top.

Tap a chapter or a highlight to go there. Press and hold a highlight to edit its note or delete it.

## Export and Obsidian {#export}

You can start an export from two places: the arrow {% include icon.html name="export" %} at the top of the map of the book, or **Export…** in the menu of a cover.

You don't need Obsidian. On a computer, **Export Markdown…** saves a note wherever you like. On a phone or tablet, **Share note…** sends it to another app.

### Connect your vault {#vault}

If you do use Obsidian, open **Settings** and choose your **Vault folder**. You only do it once per device. Below it you'll find three menus, **Book note**, **Book map** and **Quotes**, where you can say which folder of the vault each export goes to. As you type, minima suggests the folders you already have.

On Android the vault has to be inside a folder: the system doesn't let you choose the top of the storage, nor `Download` itself. On iPhone and iPad, if the vault is in iCloud Drive, keep it downloaded. minima can't see a note that's only online, and could make a second one.

### The book note {#book-note}

**Save to vault** makes one note per book, with your highlights and notes in chapter order. Export again and minima updates that same note, even if you've renamed it or moved it to another folder inside the notes folder.

Write whatever you want in the note, outside the part that begins with `minima-begin` and ends with `minima-end`. That part is rewritten at every export. If you've edited it by hand, minima stops and leaves the note alone: move your text out of it and export again.

### The book map in Obsidian {#canvas}

**Export map** makes an Obsidian canvas with the book in the centre, the chapters around it and your highlights beside them. Before the first one, choose a **Canvas folder** in **Settings**, under **Book map**.

Move the cards, colour them, add your own: the next export keeps your changes and adds what's new. If you want to start again from a clean layout, delete the canvas and export it once more.

### Single quotes {#quotes}

**Export quote** turns one passage into a small note with its author and book. On a computer it goes to the **Quotes folder** in your vault, or minima asks where to save it if you have no vault. On a phone or tablet you choose the app to send it to. minima never updates a quote afterwards, so it's yours to change.

### Change how notes are written {#templates}

Each export has templates, in its own menu in **Settings**. They're plain text with placeholders in double braces, such as `{% raw %}{{title}}{% endraw %}` or `{% raw %}{{author}}{% endraw %}`, which minima fills in. The full list is under the fields. If something goes wrong, **Reset to default** puts the original templates back.

A change to the note template applies to new notes. A change to the **Highlight template** also reaches the notes you already have, the next time you export them.

This highlight template writes each passage as an Obsidian callout, with your note inside it:

{% raw %}
```markdown
> [!quote] {{chapter}}
> {{highlight}}
{{#note}}
> > [!note] Note
> > {{note}}
{{/note}}
```
{% endraw %}

The lines between `{% raw %}{{#note}}{% endraw %}` and `{% raw %}{{/note}}{% endraw %}` are left out when a highlight has no note. Keep each of the two alone on its line.

### Go back to the book from a note {#links}

Add `{% raw %}{{minima_link}}{% endraw %}` to the highlight or quote template, and each passage gets a link that opens minima right there:

{% raw %}
```markdown
> {{highlight}}
> [Open in minima]({{minima_link}})
```
{% endraw %}

The link works on any device that has the book and the same synchronized highlights.

## Synchronization {#sync}

Synchronization is optional, and it's off until you turn it on. It uses a space of your own, Dropbox or a WebDAV folder such as one on Nextcloud, so there's no minima account. You can use one service at a time.

What travels is your books with their details and covers, your highlights and notes, and your place in each book. Your settings stay on each device. The [privacy policy]({{ '/privacy/' | relative_url }}) says exactly what is sent.

### Turn it on {#sync-setup}

Open **Settings**, then **Synchronization**, and choose a service.

- **Dropbox**: tap **Connect**, sign in in the browser that opens, and come back to minima. minima can see only its own folder, inside `Apps`.
- **WebDAV**: write the address of the folder, which must start with `https://`, then your user name and password, or a token. Use a folder that you keep only for minima.

Do the same on your other devices, with the same service.

Leave the files in that folder alone, and don't add books there by hand: minima won't see them. Import them in the app instead.

### Synchronize {#sync-now}

Tap the cloud {% include icon.html name="sync" %} in the library or above the page. minima doesn't synchronize by itself: it does it when you tap, and you can keep reading meanwhile. A check in the cloud means it's done, two arrows mean it's working, and an exclamation mark means it needs you.

The line under the name minima says the same in words. Tap it for the details.

A good habit is to synchronize when you finish on one device and before you start on another. If you've read further elsewhere, minima asks where to continue when you open the book.

### When minima asks you to choose {#sync-choices}

If you change the same highlight or the details of the same book on two devices before synchronizing, minima keeps both versions and waits. The line under the name says so, for example **One choice waiting**. Tap it, compare the versions and pick one.

### Free space in the cloud {#cloud}

Removing a book from the library doesn't delete its file from the cloud, so you can still restore it. To delete it for good, open **Settings**, **Synchronization**, **Books in the cloud**, and tap **Delete forever** beside the removed book.

On the same page, **Start over from this device** rebuilds the cloud with only the books you have here. It's meant for when something is badly wrong. Update minima on all your devices first, and read what it says you'll lose before you confirm.

### Stop synchronizing {#sync-stop}

In **Synchronization**, tap the service you use and then **Disconnect**. Your books and notes stay on the device, and nothing is deleted from the cloud.

## E-ink screens {#eink}

If you read on an e-paper device, open **Settings** and turn on **E-ink mode**. minima then uses pure black and white, drops the animations and always turns pages instead of scrolling. **Night** becomes white on black. On Android, the volume keys turn the pages from the start; you can change that in **Appearance**, under **Page turning**.

You have to turn it on yourself, because devices don't tell apps what kind of screen they have.

## Keyboard {#keyboard}

| Key | What it does |
| --- | --- |
| <kbd>→</kbd> <kbd>Page Down</kbd> <kbd>Space</kbd> | Next page |
| <kbd>←</kbd> <kbd>Page Up</kbd> <kbd>Shift</kbd> + <kbd>Space</kbd> | Previous page |
| <kbd>↓</kbd> <kbd>↑</kbd> | Move the text by a few lines, with **Scroll** |
| <kbd>Enter</kbd> | Show or hide the controls |
| <kbd>Esc</kbd> | Close what's open, or show the controls |
| <kbd>H</kbd> | Highlight the selected passage |
| <kbd>N</kbd> | Write a note on the selected passage or highlight |
| <kbd>E</kbd> | Export the selected passage or highlight as a quote |
| <kbd>Shift</kbd> + <kbd>F10</kbd> | In the library, open the menu of the selected book |

For books written right to left, the arrows swap.

## If something doesn't work {#problems}

### A book won't import {#problem-import}

It's probably protected by DRM, as many books from online stores are, or it isn't an EPUB. PDF and Kindle files don't open in minima.

### A book has a cloud and won't download {#problem-download}

Check your connection first. If minima says the book can't be downloaded yet, its file hasn't reached the cloud: open minima on the device that has the book and synchronize there.

### My highlights aren't on the other device {#problem-highlights}

Tap the cloud on the device where you made them, wait for the check, then tap it on the other one. If you imported the book separately on each device, the two files may differ, and minima treats them as two books. Synchronize both, then use **Merge with the other copy**.

### minima asks me to sign in again {#problem-sign-in}

This happens when you change your password or withdraw minima's access. Open **Settings**, **Synchronization**, and choose **Sign in again**. Your books and notes are still on the device.

### The export says two notes claim this book {#problem-two-notes}

There are two notes for the same book in your vault, perhaps because you duplicated one. Keep the one you want, delete the other or move it out of the notes folder, and export again.

### Something else {#contact}

Write to [{{ site.email }}](mailto:{{ site.email }}). It helps to know what you were doing, what happened, what you expected, and which device you use.
