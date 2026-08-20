package io.foxbiz.shellular.lab;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;

import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Talks to reel_server.py on the dev machine — the same box that renders
 * whole videos also answers /swap, /swapdata and /cookies.
 *
 * Only URLs go over the wire on the way out — the PC downloads the images
 * itself. Coming back are data URIs, which is the one direction the bytes have
 * to travel because the page needs them inline.
 */
final class LabSwapClient {

    private LabSwapClient() {}

    private static final int CONNECT_TIMEOUT_MS = 5000;

    /** Generous: the first request after boot queues behind ~10s of model load. */
    private static final int READ_TIMEOUT_MS = 120000;

    /**
     * POST {items, referer} to /swap.
     *
     * @return the "results" object, mapping image id -> data URI. Ids the
     *         server could not swap are simply absent.
     */
    static JSONObject swap(String serverUrl, JSONArray items, String pageUrl)
            throws Exception {
        JSONObject payload = new JSONObject();
        payload.put("items", items);
        if (pageUrl != null) payload.put("referer", pageUrl);
        return post(serverUrl, "/swap", payload).optJSONObject("results");
    }

    /**
     * POST one already-captured frame to /swapdata.
     *
     * The video path has no URL to hand over — the pixels only exist in the
     * page — so this is the one call that ships image bytes upstream.
     *
     * @return the swapped frame as a data URI, or null if no face was found.
     */
    static String swapData(String serverUrl, String dataUri) throws Exception {
        JSONObject payload = new JSONObject();
        payload.put("image", dataUri);
        String result = post(serverUrl, "/swapdata", payload).optString("result", null);
        return result == null || result.isEmpty() ? null : result;
    }

    /**
     * Hand the server the browsing session's cookies.
     *
     * Sites gate most content behind a login now, and yt-dlp running on the
     * dev machine has no session of its own. The lab browser does, so it
     * lends it rather than asking for a second account somewhere.
     *
     * POSTed rather than put in the URL: cookie headers run to a couple of
     * kilobytes and have no business in a request line or an access log.
     */
    static void sendCookies(String serverUrl, String host, String cookie)
            throws Exception {
        String form = "host=" + URLEncoder.encode(host, "UTF-8")
                + "&cookie=" + URLEncoder.encode(cookie, "UTF-8");
        post(serverUrl, "/cookies", form.getBytes(StandardCharsets.UTF_8),
             "application/x-www-form-urlencoded");
    }

    private static JSONObject post(String serverUrl, String path, JSONObject payload)
            throws Exception {
        return post(serverUrl, path,
                    payload.toString().getBytes(StandardCharsets.UTF_8),
                    "application/json");
    }

    private static JSONObject post(String serverUrl, String path, byte[] body,
                                   String contentType) throws Exception {
        HttpURLConnection conn =
                (HttpURLConnection) new URL(trim(serverUrl) + path).openConnection();
        try {
            conn.setRequestMethod("POST");
            conn.setDoOutput(true);
            conn.setConnectTimeout(CONNECT_TIMEOUT_MS);
            conn.setReadTimeout(READ_TIMEOUT_MS);
            conn.setRequestProperty("Content-Type", contentType);
            conn.setFixedLengthStreamingMode(body.length);

            try (OutputStream out = conn.getOutputStream()) {
                out.write(body);
            }

            int status = conn.getResponseCode();
            InputStream in = status >= 400 ? conn.getErrorStream() : conn.getInputStream();
            String text = read(in);

            if (status >= 400) {
                throw new IllegalStateException("HTTP " + status + ": " + brief(text));
            }
            return new JSONObject(text);
        } finally {
            conn.disconnect();
        }
    }

    private static String read(InputStream in) throws Exception {
        if (in == null) return "";
        ByteArrayOutputStream buf = new ByteArrayOutputStream();
        byte[] tmp = new byte[8192];
        int n;
        while ((n = in.read(tmp)) != -1) buf.write(tmp, 0, n);
        in.close();
        return buf.toString("UTF-8");
    }

    private static String trim(String url) {
        return url.endsWith("/") ? url.substring(0, url.length() - 1) : url;
    }

    private static String brief(String s) {
        if (s == null) return "";
        return s.length() > 200 ? s.substring(0, 200) : s;
    }
}
