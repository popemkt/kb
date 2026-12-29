package app.kb.capture

import app.kb.capture.update.Feed
import app.kb.capture.update.HttpFeed
import app.kb.capture.update.Published
import app.kb.capture.update.Updates
import java.io.ByteArrayOutputStream
import java.io.Closeable
import java.io.File
import java.io.IOException
import java.io.OutputStream
import java.net.InetAddress
import java.net.ServerSocket
import java.security.MessageDigest
import kotlin.concurrent.thread
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

/** The app's updates on a real directory: what is fetched, what is refused, and what waits across a restart. */
class UpdatesTest {
    private val dir = File(tempDir(), "updates")
    private val feed = FakeFeed()

    private fun started(installed: Int) = Updates(dir, installed, feed)

    @Test
    fun `a newer build is fetched once, and waits across a restart`() {
        feed.publish(5)
        val updates = started(4)
        assertNull(updates.waiting.value)
        val waiting = updates.check()!!
        assertEquals("0.0.5", waiting.version)
        assertArrayEquals(feed.bytes, waiting.apk.readBytes())
        assertEquals(waiting, updates.waiting.value)

        val again = started(4)
        assertEquals(waiting, again.waiting.value)
        again.check()
        assertEquals(1, feed.fetched)
    }

    @Test
    fun `installing it leaves nothing waiting and nothing on disk`() {
        feed.publish(5)
        started(4).check()
        assertNull(started(5).waiting.value)
        assertEquals(emptyList<String>(), dir.list()!!.toList())
    }

    @Test
    fun `the same build, or an older one, is not an update`() {
        for (build in listOf(5, 4)) {
            feed.publish(build)
            assertNull(started(5).check())
        }
        assertEquals(0, feed.fetched)
    }

    @Test
    fun `a newer build takes the place of one that waits`() {
        feed.publish(5)
        val updates = started(4)
        updates.check()
        feed.publish(6)
        assertEquals(6, updates.check()!!.build)
        assertEquals(1, dir.list()!!.size)
    }

    @Test
    fun `a file that is not what the feed names is refused, and the one that waits stays`() {
        feed.publish(5)
        val updates = started(4)
        updates.check()
        feed.publish(6, sha256 = "0".repeat(64))
        assertThrows(IOException::class.java) { updates.check() }
        assertEquals(5, updates.waiting.value!!.build)
        assertEquals(listOf("5-0.0.5.apk"), dir.list()!!.toList())
    }

    @Test
    fun `an app nobody published follows no feed`() {
        val updates = Updates(dir, 2, feed = null)
        assertFalse(updates.follows)
        assertNull(updates.check())
        assertFalse(dir.exists())
    }

    @Test
    fun `the feed names a file beside itself, through a redirect, and says when it does not answer`() {
        val pages =
            mapOf(
                "/apps/android.json" to page("""{"version":"0.0.9","build":9,"file":"kb.apk","sha256":"ab","inputs":"android-1"}"""),
                "/apps/kb.apk" to "HTTP/1.1 302 Found\r\nLocation: /elsewhere/kb.apk\r\nContent-Length: 0\r\n\r\n",
                "/elsewhere/kb.apk" to page("the apk"),
                "/page.json" to page("<html>"),
            )
        FakeWeb(pages).use { web ->
            val feed = HttpFeed("${web.origin}/apps/android.json")
            assertEquals(Published("0.0.9", 9, "kb.apk", "ab"), feed.newest())
            assertEquals("the apk", ByteArrayOutputStream().also { feed.fetch("kb.apk", it) }.toString())
            assertTrue(assertThrows(IOException::class.java) { HttpFeed("${web.origin}/none.json").newest() }.message!!.contains("HTTP 404"))
            assertThrows(IOException::class.java) { HttpFeed("${web.origin}/page.json").newest() }
        }
    }

    private fun page(body: String) = "HTTP/1.1 200 OK\r\nContent-Length: ${body.length}\r\n\r\n$body"
}

/** A web server that answers each path in [pages] with the response written there, and any other with 404. */
class FakeWeb(private val pages: Map<String, String>) : Closeable {
    private val socket = ServerSocket(0, 0, InetAddress.getByName("127.0.0.1"))
    val origin = "http://127.0.0.1:${socket.localPort}"

    init {
        thread(isDaemon = true) {
            while (!socket.isClosed) {
                val client = runCatching { socket.accept() }.getOrNull() ?: break
                client.use {
                    val request = it.getInputStream().bufferedReader()
                    val path = request.readLine().orEmpty().split(" ").getOrElse(1) { "" }
                    while (!request.readLine().isNullOrEmpty()) Unit
                    val answer = pages[path] ?: "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\r\n"
                    it.getOutputStream().write(answer.replaceFirst("\r\n", "\r\nConnection: close\r\n").toByteArray())
                }
            }
        }
    }

    override fun close() = socket.close()
}

/** A feed of one build, whose bytes name it. */
class FakeFeed : Feed {
    var bytes = ByteArray(0)
    var fetched = 0
    private lateinit var newest: Published

    fun publish(build: Int, sha256: String? = null) {
        bytes = "apk $build".toByteArray()
        val digest = MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }
        newest = Published("0.0.$build", build, "kb.apk", sha256 ?: digest)
    }

    override fun newest() = newest

    override fun fetch(file: String, to: OutputStream) {
        fetched++
        to.write(bytes)
    }
}
