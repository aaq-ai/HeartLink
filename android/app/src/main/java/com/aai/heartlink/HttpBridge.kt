package com.aai.heartlink

import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.util.zip.GZIPInputStream

/**
 * 原生 HTTP 代发。
 *
 * 存在的唯一理由：网页在 https://aaq-ai.github.io 下，直接 fetch music.163.com 会被 CORS 拦，
 * 而网易云 weapi 的加密只在 JS 侧做（crypto.subtle + BigInt），Native 只负责把这串密文 POST 出去。
 * 因此这里不做任何加解密，只转发请求、原样回传响应体。
 *
 * 安全：只放行白名单域名，网页无法借这个桥访问任意地址。
 */
object HttpBridge {

    data class Result(val body: String?, val status: Int, val error: String?)

    private const val UA =
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"

    private val ALLOWED_HOSTS = listOf("music.163.com", "interface.music.163.com", "api.qrserver.com")

    fun request(method: String, url: String, headersJson: String, body: String?): Result {
        return try {
            val u = URL(url)
            val host = u.host ?: ""
            val allowed = ALLOWED_HOSTS.any { host == it || host.endsWith(".$it") }
            if (!allowed) return Result(null, 0, "host not allowed: $host")

            val conn = (u.openConnection() as HttpURLConnection).apply {
                requestMethod = method.uppercase()
                connectTimeout = 12000
                readTimeout = 20000
                instanceFollowRedirects = true
                setRequestProperty("User-Agent", UA)
                setRequestProperty("Referer", "https://music.163.com/")
                setRequestProperty("Accept", "*/*")
                setRequestProperty("Accept-Language", "zh-CN,zh;q=0.9")
                setRequestProperty("Accept-Encoding", "gzip, deflate")
            }

            try {
                val h = JSONObject(headersJson.ifBlank { "{}" })
                h.keys().forEach { k ->
                    val v = h.optString(k)
                    if (v.isNotBlank()) conn.setRequestProperty(k, v)
                }
            } catch (_: Exception) {
            }

            if (body != null && method.uppercase() != "GET") {
                conn.doOutput = true
                if (conn.getRequestProperty("Content-Type") == null) {
                    conn.setRequestProperty("Content-Type", "application/x-www-form-urlencoded")
                }
                conn.outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }
            }

            val status = conn.responseCode
            val stream = if (status in 200..299) conn.inputStream else (conn.errorStream ?: conn.inputStream)
            val raw = stream.use { s ->
                val input = if (conn.contentEncoding?.contains("gzip", true) == true) GZIPInputStream(s) else s
                val out = ByteArrayOutputStream()
                input.copyTo(out)
                out.toByteArray()
            }
            Result(String(raw, Charsets.UTF_8), status, null)
        } catch (e: Exception) {
            Result(null, 0, e.message ?: e.javaClass.simpleName)
        }
    }
}
