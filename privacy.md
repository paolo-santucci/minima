---
layout: page
ref: privacy
title: Privacy policy
description: "What minima does with your data: it stays on your device, unless you turn on synchronization with your own storage."
permalink: /privacy/
---

This policy covers minima, the ebook reader for Android, iOS, iPadOS and Linux, and this website. minima is made by Paolo Santucci, who is the data controller. For any question, write to [{{ site.email }}](mailto:{{ site.email }}).

Last updated: 29 December 2026
{: .updated}

## In short

- I don't collect any data through minima. There's no minima account and no minima server, and the app has no telemetry, no ads and no trackers.
- Your books, highlights and notes stay on your device.
- If you turn on synchronization, minima sends your library to the Dropbox account or WebDAV folder that you chose, and nowhere else.

## What stays on your device

minima keeps in its own storage on your device:

- the EPUB files you import, with their titles, authors, covers and other details
- your highlights and notes
- your place in each book, when you last read it, which books you finished, and your estimated reading speed, used to work out the time left in the chapter
- your settings

I can't see any of this. minima works without a network connection and without an account.

If you've turned on your device's own backup, such as iCloud or Google backup, the system may include the app's data in it. That backup is run by Apple or Google, and you control it in your device's settings.

## If you turn on synchronization

Synchronization is off until you connect a Dropbox account or a WebDAV folder and approve what will be sent. After that it runs only when you ask for it. minima then sends to that storage:

- the details of the books in your library, such as title and author
- your highlights and notes
- for each device, your place in each book, when you last read it and your reading speed, together with a random code that tells your devices apart
- which books you've finished or removed
- the EPUB files themselves, and small images of their covers

minima sends this from your device straight to your storage over an encrypted connection (HTTPS). It doesn't pass through me. minima doesn't add encryption of its own to the files, so your storage provider, and anyone you share that folder with, may be able to read them.

As with any internet service, your provider also receives technical data such as your IP address. How it handles your data is described in its own policy: for Dropbox, the [Dropbox privacy policy](https://www.dropbox.com/privacy); for WebDAV, the policy of whoever runs the server.

### Your sign-in details

With Dropbox you sign in on Dropbox's own page, in your browser. minima never sees your Dropbox password: it receives an access key. That key, or the user name and password or token of your WebDAV folder, is kept in your system's secure storage: Keychain on iOS and iPadOS, storage protected by the Keystore on Android, and the system keyring on Linux. It's used only to reach the storage you chose.

## When you export or share

If you export highlights, notes or a book map, minima writes the files to the folder you pick. If you share a note or a quote, it goes to the app you choose. From then on, that folder or app decides what happens to it. If the folder is itself synchronized, by iCloud Drive for example, the exported files go there too.

minima can open only the files and folders you choose. It doesn't ask for your location, contacts, camera or microphone.

## How long data is kept, and how to delete it

Data stays on your device until you delete it.

- **Clear highlights and notes**, in a book's menu, deletes them for that book.
- **Remove from library** hides a book so that you can restore it later. Its data stays on the device.
- **On a phone or tablet**, uninstalling minima deletes everything the app kept there.
- **On Linux**, uninstalling the app may leave its data folder, which you can delete yourself.

If you used synchronization, there's a copy in your storage too:

- **Disconnect**, in Settings, deletes the sign-in details from your device. It doesn't delete what was already sent. For Dropbox, you can also withdraw minima's access from the connected apps in your Dropbox account.
- Removing a book or a highlight in minima doesn't erase it from your storage. The book file stays there, and the synchronization file can keep earlier versions of your highlights and notes.
- To erase everything, delete the files minima put in your storage: in Dropbox they're in the app's folder inside `Apps`, and with WebDAV in the folder you chose. Do this after disconnecting your devices, or the next synchronization can send the data again.

I don't hold a copy of your data, so I can't delete it or recover it for you.

## If you write to me

If you send me an email, I receive your address and what you write. I use them only to answer you and fix the problem, and I delete them when they're no longer needed, or earlier if you ask.

The feedback button on this site and the emails to apply as a tester open in your own email app: nothing reaches me until you send them, and you can read and change everything first. If you apply as a tester, I also use your address to send you the invitation.

## If you test a beta

The betas for phones and tablets go through Apple's TestFlight and Google Play, which handle your data under their own policies.

- **TestFlight** shows me technical data about your device and your use of the beta, such as its model, system version, sessions and crashes, and the feedback you send from there. If you were invited by email I also see your name and address; if you joined from the public link, you're anonymous to me.
- **On Android**, you join a Google Group. I can see the address and name you join with, and I use them only to run the test. You can leave the group at any time.

## App stores

If you get minima from the App Store or Google Play, Apple or Google handle your data under their own policies. They may show me statistics about downloads, and crash reports if you agreed to share them with developers. minima itself sends no such reports.

If you download the Linux version from GitHub, GitHub handles your data under its own [privacy statement](https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement).

## This website

This website uses no cookies and no analytics. If you choose an appearance for it, the choice is saved in your browser and isn't sent to anyone. The site is hosted by GitHub Pages, which records visitors' IP addresses for security: see the [GitHub privacy statement](https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement).

## Children

minima isn't aimed at children in particular, and it collects no data from anyone, whatever their age.

## Your rights

Laws such as the GDPR give you the right to see, correct, delete or receive the data someone holds about you, to object to its use, and to complain to your data protection authority. The only data of yours I may hold is the email you've sent me: write to [{{ site.email }}](mailto:{{ site.email }}) and I'll take care of it.

## Changes

If minima starts handling data differently, I'll update this page and its date. Earlier versions stay visible in the [public history of this site]({{ site.repository_url }}/commits/minima-website/privacy.md).
