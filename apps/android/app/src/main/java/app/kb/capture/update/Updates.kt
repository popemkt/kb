package app.kb.capture.update

import app.kb.capture.capture.PayloadWriter
import java.io.File
import java.io.IOException
import java.io.OutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.security.DigestOutputStream
import java.security.MessageDigest
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.serialization.Serializable

/** What the feed says is published (`bin/app-release publish`). [file] is beside the feed. */
@Serializable
data class Published(val version: String, val build: Int, val file: String, val sha256: String)

/** Where the app's newest build is published. Every failure is an [IOException]. */
interface Feed {
    fun newest(): Published

    fun fetch(file: String, to: OutputStream)
}

/** [Feed] at a fixed address, over `HttpURLConnection`, which follows the release host's redirects. */
class HttpFeed(private val address: String, private val timeoutMs: Int = 30_000) : Feed {
    override fun newest(): Published {
        val text = get(address) { it.readBytes().decodeToString() }
        return try {
            PayloadWriter.json.decodeFromString(Published.serializer(), text)
        } catch (e: IllegalArgumentException) {
            throw IOException("kb's updates answered, and named no build", e)
        }
    }

    override fun fetch(file: String, to: OutputStream) = get(URL(URL(address), file).toString()) { it.copyTo(to); Unit }

    private fun <T> get(url: String, read: (java.io.InputStream) -> T): T {
        val conn = URL(url).openConnection() as HttpURLConnection
        return try {
            conn.connectTimeout = timeoutMs
            conn.readTimeout = timeoutMs
            conn.useCaches = false
            if (conn.responseCode != 200) throw IOException("kb's updates answered HTTP ${conn.responseCode}")
            conn.inputStream.use(read)
        } finally {
            conn.disconnect()
        }
    }
}

/** A newer build, whole on this phone, that only has to be installed. */
data class Waiting(val build: Int, val version: String, val apk: File)

/**
 * The app's own updates. Main's newest build is published at a fixed address
 * ([Feed]); [check] fetches a newer one than [installed] into [dir], and
 * [waiting] is that one until it is installed. A file there is named by its
 * build and version, and has that name only once it is whole and is what the
 * feed named, so what waits is read from the disk and nothing else is kept.
 *
 * It installs nothing: `ApkInstaller` asks Android to, which itself refuses
 * an APK that this app's own key did not sign. An app nobody published has no
 * [feed], and never has an update.
 */
class Updates(private val dir: File, private val installed: Int, private val feed: Feed?) {
    private val found = MutableStateFlow(onDisk())

    /** The newer build that waits, if one does. */
    val waiting: StateFlow<Waiting?> = found

    /** Whether this app has a feed to follow. */
    val follows: Boolean get() = feed != null

    /** Asks the feed, fetches a newer build when it has one, and answers what waits. */
    @Synchronized
    fun check(): Waiting? {
        val feed = feed ?: return null
        val newest = feed.newest()
        if (newest.build > (onDisk()?.build ?: installed)) fetch(feed, newest)
        return onDisk().also { found.value = it }
    }

    private fun fetch(feed: Feed, newest: Published) {
        if (!dir.isDirectory && !dir.mkdirs()) throw IOException("could not create $dir")
        val partial = File(dir, "partial")
        val digest = MessageDigest.getInstance("SHA-256")
        DigestOutputStream(partial.outputStream(), digest).use { feed.fetch(newest.file, it) }
        if (digest.digest().joinToString("") { "%02x".format(it) } != newest.sha256) {
            partial.delete()
            throw IOException("kb's update did not arrive as it was published; try again later")
        }
        if (!partial.renameTo(File(dir, "${newest.build}-${newest.version}$APK"))) throw IOException("could not keep kb's update")
    }

    /** The newest build in [dir] above [installed]; anything else there is dropped. */
    private fun onDisk(): Waiting? {
        val files = dir.listFiles().orEmpty()
        val newest = files.mapNotNull(::waitingIn).filter { it.build > installed }.maxByOrNull { it.build }
        files.filter { it != newest?.apk }.forEach { it.delete() }
        return newest
    }

    private fun waitingIn(file: File): Waiting? {
        val (build, version) = NAME.matchEntire(file.name)?.destructured ?: return null
        return Waiting(build.toIntOrNull() ?: return null, version, file)
    }

    private companion object {
        const val APK = ".apk"
        val NAME = Regex("""(\d+)-(.+)\.apk""")
    }
}
