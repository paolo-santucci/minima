/* SPDX-License-Identifier: MPL-2.0 */
package io.github.paolosantucci.minima

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.Intent
import android.net.Uri
import android.os.ParcelFileDescriptor
import android.provider.DocumentsContract
import android.provider.DocumentsContract.Document
import android.util.Base64
import androidx.activity.result.ActivityResult
import androidx.core.content.FileProvider
import app.tauri.annotation.ActivityCallback
import app.tauri.annotation.Command
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileNotFoundException
import java.io.IOException
import java.util.concurrent.Executors
import org.json.JSONArray
import org.json.JSONObject

private const val TREE_ACCESS =
  Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION

/** Text over this goes only as the file: an Intent has to fit a 1 MB binder transaction. */
private const val MAX_SHARED_TEXT = 100_000

private val ENTRY_COLUMNS =
  arrayOf(Document.COLUMN_DOCUMENT_ID, Document.COLUMN_DISPLAY_NAME, Document.COLUMN_MIME_TYPE)

/**
 * What only Android code can do for the export: the document tree of the Obsidian vault and
 * the share sheet. Every rule is on the Rust side (`vault_documents.rs`, `note_share.rs`),
 * the only caller: no capability lets the page reach this plugin.
 *
 * A failure is a code and never a message, which could name a file of the user.
 */
@TauriPlugin
class ExportPlugin(private val activity: Activity) : Plugin(activity) {
  private val files = Executors.newSingleThreadExecutor()
  private val resolver get() = activity.contentResolver

  /** Choose a folder, starting at `start` when given. Access outlives the app when `keep`. */
  @Command
  fun pickFolder(invoke: Invoke) {
    val intent = Intent(Intent.ACTION_OPEN_DOCUMENT_TREE).addFlags(
      TREE_ACCESS or Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION
    )
    val args = invoke.getArgs()
    args.optJSONObject("start")?.let {
      intent.putExtra(DocumentsContract.EXTRA_INITIAL_URI, it.document(it.getString("root")))
    }
    try {
      startActivityForResult(invoke, intent, "folderPicked")
    } catch (_: ActivityNotFoundException) {
      invoke.fail("unavailable")
    }
  }

  @ActivityCallback
  fun folderPicked(invoke: Invoke, result: ActivityResult) {
    val tree = result.data?.data
    if (result.resultCode != Activity.RESULT_OK || tree == null) return invoke.resolve()
    inBackground(invoke) {
      if (invoke.getArgs().getBoolean("keep")) {
        resolver.takePersistableUriPermission(tree, TREE_ACCESS)
      }
      val root = DocumentsContract.getTreeDocumentId(tree)
      val name = described(DocumentsContract.buildDocumentUriUsingTree(tree, root))?.optString("name")
      JSObject().put("tree", tree.toString()).put("root", root).put("name", name ?: "")
    }
  }

  /** Give back the access to every folder but this one. */
  @Command
  fun releaseOthers(invoke: Invoke) = inBackground(invoke) {
    val kept = Uri.parse(invoke.getArgs().getString("tree"))
    resolver.persistedUriPermissions.map { it.uri }.filter { it != kept }.forEach {
      resolver.releasePersistableUriPermission(it, TREE_ACCESS)
    }
    null
  }

  @Command
  fun entry(invoke: Invoke) = inBackground(invoke) {
    val args = invoke.getArgs()
    described(args.document(args.getString("id")))
  }

  @Command
  fun list(invoke: Invoke) = inBackground(invoke) {
    val args = invoke.getArgs()
    val children = DocumentsContract.buildChildDocumentsUriUsingTree(
      Uri.parse(args.getString("tree")), args.getString("id")
    )
    JSObject().put("entries", JSONArray(entries(children) ?: throw IOException()))
  }

  /** The first `limit` bytes of each document, `null` for one that cannot be read. */
  @Command
  fun read(invoke: Invoke) = inBackground(invoke) {
    val args = invoke.getArgs()
    val ids = args.getJSONArray("ids")
    val limit = args.getInt("limit")
    val contents = JSONArray()
    for (index in 0 until ids.length()) {
      val bytes = try {
        start(args.document(ids.getString(index)), limit)
      } catch (_: IOException) {
        null
      } catch (_: IllegalArgumentException) {
        null
      }
      contents.put(bytes?.let { Base64.encodeToString(it, Base64.NO_WRAP) } ?: JSONObject.NULL)
    }
    JSObject().put("contents", contents)
  }

  @Command
  fun create(invoke: Invoke) = inBackground(invoke) {
    val args = invoke.getArgs()
    val type = if (args.getBoolean("folder")) Document.MIME_TYPE_DIR else args.getString("type")
    val created = DocumentsContract.createDocument(
      resolver, args.document(args.getString("parent")), type, args.getString("name")
    )
    created?.let { described(it) } ?: throw IOException()
  }

  /** Replace the content of a document in place. */
  @Command
  fun write(invoke: Invoke) = inBackground(invoke) {
    val args = invoke.getArgs()
    val bytes = Base64.decode(args.getString("content"), Base64.NO_WRAP)
    val document = resolver.openFileDescriptor(args.document(args.getString("id")), "wt")
      ?: throw IOException()
    ParcelFileDescriptor.AutoCloseOutputStream(document).use { stream ->
      stream.write(bytes)
      try {
        stream.fd.sync()
      } catch (_: IOException) {
        // The provider gave a pipe, which has nothing to sync.
      }
    }
    null
  }

  @Command
  fun delete(invoke: Invoke) = inBackground(invoke) {
    val args = invoke.getArgs()
    DocumentsContract.deleteDocument(resolver, args.document(args.getString("id")))
    null
  }

  /** Open the share sheet with a note as text and as a file. The sheet reports no outcome. */
  @Command
  fun share(invoke: Invoke) = inBackground(invoke) {
    val args = invoke.getArgs()
    val text = args.getString("content")
    val folder = File(activity.cacheDir, "shared")
    folder.deleteRecursively() // the note shared before this one
    if (!folder.mkdirs()) throw IOException()
    val file = File(folder, args.getString("filename"))
    file.writeText(text)
    val uri = FileProvider.getUriForFile(activity, "${activity.packageName}.fileprovider", file)
    val intent = Intent(Intent.ACTION_SEND)
      .setType("text/plain")
      .putExtra(Intent.EXTRA_STREAM, uri)
      .putExtra(Intent.EXTRA_TITLE, file.name)
      .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    // The read permission of the chosen app comes from here.
    intent.clipData = ClipData.newUri(resolver, file.name, uri)
    if (text.length <= MAX_SHARED_TEXT) intent.putExtra(Intent.EXTRA_TEXT, text)
    activity.startActivity(Intent.createChooser(intent, null))
    null
  }

  /** Commands arrive on the main thread, where a slow provider would freeze the app. */
  private fun inBackground(invoke: Invoke, work: () -> JSObject?) {
    files.execute {
      try {
        val answer = work()
        if (answer == null) invoke.resolve() else invoke.resolve(answer)
      } catch (_: SecurityException) {
        invoke.fail("denied")
      } catch (_: ActivityNotFoundException) {
        invoke.fail("unavailable")
      } catch (_: Exception) {
        invoke.fail("io")
      }
    }
  }

  private fun Invoke.fail(code: String) = reject(null, code)

  /** The document `id` of the tree in these arguments. */
  private fun JSONObject.document(id: String): Uri =
    DocumentsContract.buildDocumentUriUsingTree(Uri.parse(getString("tree")), id)

  /** `null` when there is no such document; a provider may say so in any of these ways. */
  private fun described(document: Uri): JSObject? = try {
    entries(document)?.firstOrNull()
  } catch (_: IllegalArgumentException) {
    null
  } catch (_: FileNotFoundException) {
    null
  }

  private fun entries(uri: Uri): List<JSObject>? =
    resolver.query(uri, ENTRY_COLUMNS, null, null, null)?.use { cursor ->
      val entries = mutableListOf<JSObject>()
      while (cursor.moveToNext()) {
        entries += JSObject()
          .put("id", cursor.getString(0))
          .put("name", cursor.getString(1) ?: "")
          .put("folder", cursor.getString(2) == Document.MIME_TYPE_DIR)
      }
      entries
    }

  private fun start(document: Uri, limit: Int): ByteArray? =
    resolver.openInputStream(document)?.use { stream ->
      val bytes = ByteArrayOutputStream()
      val buffer = ByteArray(16 * 1024)
      while (bytes.size() < limit) {
        val count = stream.read(buffer, 0, minOf(buffer.size, limit - bytes.size()))
        if (count < 0) break
        bytes.write(buffer, 0, count)
      }
      bytes.toByteArray()
    }
}
