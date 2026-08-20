package io.foxbiz.shellular.lab;

import android.app.Activity;
import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import android.view.Gravity;
import android.view.View;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import android.widget.FrameLayout;
import android.widget.ImageButton;
import android.widget.Toast;

import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

import org.json.JSONArray;
import org.json.JSONObject;

import io.foxbiz.shellular.Callback;
import io.foxbiz.shellular.Service;
import io.foxbiz.shellular.browser.BrowserDialog;
import io.foxbiz.shellular.browser.BrowserTheme;
import io.foxbiz.shellular.browser.BrowserView;
import io.foxbiz.shellular.browser.IconFont;

/**
 * Isolated browser entry point for face-swap experiments.
 *
 * Reuses BrowserDialog/BrowserView as-is and floats its own button over the
 * window via Dialog.addContentView, so nothing in the shared browser package
 * has to know this exists.
 *
 * The button carries both modes:
 *
 *   tap         swap the images currently on screen, once
 *   double tap  toggle auto mode — button turns red, and images swap
 *               themselves as they scroll in
 *   long press  clear the swapped flags so the page can be swapped again
 *
 * In one-shot mode Java drives (evaluateJavascript -> collect -> swap). In
 * auto mode the page drives, pushing batches through the __labBridge
 * JavaScript interface, and Java answers with __labSwap calls.
 */
public class LabService extends Service {

    private static final String TAG = "LabService";

    /** Clears BrowserView's bottom toolbar. */
    private static final int FAB_MARGIN_BOTTOM_DP = 96;
    private static final int FAB_MARGIN_END_DP = 20;
    private static final int FAB_SIZE_DP = 56;
    private static final int FAB_SETTINGS_SIZE_DP = 40;

    private static final int DOUBLE_TAP_MS = 300;

    /** How often the page is asked whether a video is on screen. */
    private static final int VIDEO_POLL_MS = 2000;

    /**
     * A full page load wipes the injected observers, and onPageStarted lives
     * in BrowserView which this deliberately does not fork. Re-running the
     * (idempotent) installer on a timer costs nothing and survives navigation.
     */
    private static final int KEEP_ALIVE_MS = 1500;

    private static final int COLOR_AUTO = Color.parseColor("#E53935");

    private final Handler mainHandler = new Handler(Looper.getMainLooper());

    /** One worker: the PC serialises swaps anyway, so overlap buys nothing. */
    private final ExecutorService io = Executors.newSingleThreadExecutor();

    private BrowserDialog dialog;
    private ImageButton fab;
    private ImageButton reelFab;
    private GradientDrawable fabBackground;
    private BrowserTheme browserTheme;
    private int accentColor;

    /**
     * One box does all of it — photos, frames and video renders share the
     * models and the chosen face, so they share a port too.
     */
    private String serverUrl;
    private boolean busy;
    private boolean autoMode;
    private Runnable pendingSingleTap;

    public LabService(Context context, WebView webView) {
        super(context, webView);
    }

    /**
     * Open the lab browser.
     * args[0] = url (String, optional)
     * args[1] = theme (JSONObject)
     * args[2] = server base url (String, e.g. "http://192.168.0.124:8090")
     */
    @SuppressWarnings("unused")
    public void open(JSONArray args, Callback callback) {
        final String url = args.isNull(0) ? null : args.optString(0, null);
        final JSONObject themeJson = args.optJSONObject(1);
        final String server = args.isNull(2) ? null : args.optString(2, null);

        mainHandler.post(() -> {
            try {
                dismiss();
                serverUrl = server;

                BrowserTheme theme = new BrowserTheme(themeJson);
                browserTheme = theme;
                dialog = new BrowserDialog((Activity) context, theme, false, null);

                // Before the first load: the interface has to be in place when
                // the page's scripts run, and it survives later navigations.
                BrowserView bv = dialog.getBrowserView();
                if (bv != null && bv.webView != null) {
                    bv.webView.addJavascriptInterface(new LabBridge(), "__labBridge");
                }

                dialog.setUrl(url == null || url.isEmpty() ? "shellular://home" : url);
                dialog.showAnimated(null);

                addFab(theme);
                callback.success("lab-opened");
            } catch (Exception e) {
                Log.e(TAG, "open failed", e);
                callback.error(e.toString());
            }
        });
    }

    // ─── Floating button ──────────────────────────────────────────

    private void addFab(BrowserTheme theme) {
        accentColor = theme.get("activeColor");
        int size = dp(FAB_SIZE_DP);

        fabBackground = new GradientDrawable();
        fabBackground.setShape(GradientDrawable.OVAL);
        fabBackground.setColor(accentColor);

        fab = new ImageButton(context);
        fab.setBackground(fabBackground);
        fab.setElevation(dp(6));
        fab.setContentDescription("Face swap: tap once, double tap for auto");

        Bitmap icon = IconFont.get(context, "user", dp(24), theme.get("primary"));
        if (icon != null) fab.setImageBitmap(icon);

        fab.setOnClickListener(v -> onTap());
        fab.setOnLongClickListener(v -> {
            resetPage();
            return true;
        });

        FrameLayout.LayoutParams lp = new FrameLayout.LayoutParams(size, size);
        lp.gravity = Gravity.BOTTOM | Gravity.END;
        lp.bottomMargin = dp(FAB_MARGIN_BOTTOM_DP);
        lp.rightMargin = dp(FAB_MARGIN_END_DP);

        dialog.addContentView(fab, lp);
        addReelFab(theme, size);
    }

    /**
     * Sits above the swap button and only appears while a video is on screen,
     * since the render side has nothing to say about a page of photos.
     */
    private void addReelFab(BrowserTheme theme, int size) {
        GradientDrawable bg = new GradientDrawable();
        bg.setShape(GradientDrawable.OVAL);
        bg.setColor(theme.get("primaryText"));

        reelFab = new ImageButton(context);
        reelFab.setBackground(bg);
        reelFab.setElevation(dp(6));
        reelFab.setContentDescription("Open reel swap");
        reelFab.setVisibility(View.GONE);

        Bitmap icon = IconFont.get(context, "film", dp(24), theme.get("primary"));
        if (icon != null) reelFab.setImageBitmap(icon);

        reelFab.setOnClickListener(v -> openReelPopup());

        FrameLayout.LayoutParams lp = new FrameLayout.LayoutParams(size, size);
        lp.gravity = Gravity.BOTTOM | Gravity.END;
        lp.bottomMargin = dp(FAB_MARGIN_BOTTOM_DP + FAB_SIZE_DP + 16);
        lp.rightMargin = dp(FAB_MARGIN_END_DP);

        dialog.addContentView(reelFab, lp);
        addSettingsFab(theme);
        mainHandler.postDelayed(videoPoll, VIDEO_POLL_MS);
    }

    /** Smaller and always present: which face to swap in is a setting, not an action. */
    private void addSettingsFab(BrowserTheme theme) {
        GradientDrawable bg = new GradientDrawable();
        bg.setShape(GradientDrawable.OVAL);
        bg.setColor(theme.get("primary"));
        bg.setStroke(dp(1), theme.get("primaryText"));

        ImageButton gear = new ImageButton(context);
        gear.setBackground(bg);
        gear.setElevation(dp(4));
        gear.setContentDescription("Photo swap settings");

        Bitmap icon = IconFont.get(context, "settings", dp(18), theme.get("primaryText"));
        if (icon != null) gear.setImageBitmap(icon);

        gear.setOnClickListener(v -> openSheet("Photo swap", serverUrl, "/photo"));

        int size = dp(FAB_SETTINGS_SIZE_DP);
        FrameLayout.LayoutParams lp = new FrameLayout.LayoutParams(size, size);
        lp.gravity = Gravity.BOTTOM | Gravity.END;
        lp.bottomMargin = dp(FAB_MARGIN_BOTTOM_DP + (FAB_SIZE_DP + 16) * 2);
        lp.rightMargin = dp(FAB_MARGIN_END_DP + (FAB_SIZE_DP - FAB_SETTINGS_SIZE_DP) / 2);

        dialog.addContentView(gear, lp);
    }

    /** Cheap enough at 2s: one querySelectorAll over the page's videos. */
    private final Runnable videoPoll = new Runnable() {
        @Override
        public void run() {
            WebView wv = webView();
            if (wv == null || reelFab == null) return;
            wv.evaluateJavascript(LabScript.HAS_VIDEO, value -> {
                if (reelFab != null) {
                    reelFab.setVisibility("true".equals(value) ? View.VISIBLE : View.GONE);
                }
            });
            mainHandler.postDelayed(this, VIDEO_POLL_MS);
        }
    };

    /**
     * Hands the page's own URL to the server and shows its UI. Everything
     * after this — face choice, progress, preview, playback — is the server's.
     */
    private void openReelPopup() {
        WebView wv = webView();
        if (wv == null) return;
        final String pageUrl = wv.getUrl();
        // /open reuses or starts the job and redirects straight to /watch, so
        // the tap lands on this video rather than on the paste form.
        final String path = (pageUrl != null && !pageUrl.isEmpty())
                ? "/open?url=" + Uri.encode(pageUrl)
                : "/";

        // yt-dlp on the dev machine has no session, and most videos now need
        // one. Lend it this browser's cookies first, then open the sheet --
        // ordered, because /open starts the download immediately.
        String cookie = pageUrl == null ? null
                : CookieManager.getInstance().getCookie(pageUrl);
        String host = pageUrl == null ? null : Uri.parse(pageUrl).getHost();

        if (cookie == null || cookie.isEmpty() || host == null
                || serverUrl == null || serverUrl.isEmpty()) {
            openSheet("Reel swap", serverUrl, path);
            return;
        }

        final String c = cookie, h = host;
        io.execute(() -> {
            try {
                LabSwapClient.sendCookies(serverUrl, h, c);
            } catch (Exception e) {
                // Public videos still download without them.
                Log.w(TAG, "could not send cookies", e);
            }
            mainHandler.post(() -> openSheet("Reel swap", serverUrl, path));
        });
    }

    private void openSheet(String heading, String base, String path) {
        if (base == null || base.isEmpty()) {
            toast("No server configured");
            return;
        }
        String target = (base.endsWith("/")
                ? base.substring(0, base.length() - 1) : base) + path;
        try {
            new LabSheet((Activity) context, browserTheme, heading, target).show();
        } catch (Exception e) {
            Log.e(TAG, "sheet failed: " + target, e);
            toast("Could not open " + heading);
        }
    }

    /** First tap waits out the double-tap window before acting on its own. */
    private void onTap() {
        if (pendingSingleTap != null) {
            mainHandler.removeCallbacks(pendingSingleTap);
            pendingSingleTap = null;
            setAutoMode(!autoMode);
            return;
        }
        pendingSingleTap = () -> {
            pendingSingleTap = null;
            onSwapOnce();
        };
        mainHandler.postDelayed(pendingSingleTap, DOUBLE_TAP_MS);
    }

    private void setBusy(boolean value) {
        busy = value;
        if (fab != null) fab.setAlpha(value ? 0.45f : 1f);
    }

    private void updateFabColor() {
        if (fabBackground != null) {
            fabBackground.setColor(autoMode ? COLOR_AUTO : accentColor);
        }
    }

    // ─── Auto mode ────────────────────────────────────────────────

    private void setAutoMode(boolean on) {
        autoMode = on;
        updateFabColor();

        WebView wv = webView();
        if (wv == null) return;

        if (on) {
            wv.evaluateJavascript(LabScript.AUTO_ON, null);
            mainHandler.postDelayed(keepAlive, KEEP_ALIVE_MS);
            toast("Auto swap ON");
        } else {
            mainHandler.removeCallbacks(keepAlive);
            wv.evaluateJavascript(LabScript.AUTO_OFF, null);
            toast("Auto swap OFF");
        }
    }

    private final Runnable keepAlive = new Runnable() {
        @Override
        public void run() {
            if (!autoMode) return;
            WebView wv = webView();
            if (wv != null) wv.evaluateJavascript(LabScript.AUTO_ON, null);
            mainHandler.postDelayed(this, KEEP_ALIVE_MS);
        }
    };

    /**
     * Exposed to every page the lab browser visits, so it stays deliberately
     * narrow: one method, taking JSON, doing nothing a page could not already
     * do by asking the user to tap the button.
     */
    private class LabBridge {
        @JavascriptInterface
        public void requestSwap(String json) {
            if (!autoMode) return;
            final JSONArray items;
            try {
                items = new JSONArray(json);
            } catch (Exception e) {
                Log.w(TAG, "bad auto batch", e);
                mainHandler.post(LabService.this::releaseAutoQueue);
                return;
            }
            if (items.length() == 0) {
                mainHandler.post(LabService.this::releaseAutoQueue);
                return;
            }
            // Arrives on a WebView JS thread; hop to main for getUrl().
            mainHandler.post(() -> {
                WebView wv = webView();
                swapAuto(items, wv == null ? null : wv.getUrl());
            });
        }
    }

    private void swapAuto(JSONArray items, String pageUrl) {
        io.execute(() -> {
            JSONObject results = null;
            try {
                results = LabSwapClient.swap(serverUrl, items, pageUrl);
            } catch (Exception e) {
                Log.w(TAG, "auto swap failed", e);
            }
            final JSONObject applied = results;
            mainHandler.post(() -> {
                apply(applied);
                releaseAutoQueue();
            });
        });
    }

    private void releaseAutoQueue() {
        WebView wv = webView();
        if (wv != null) wv.evaluateJavascript(LabScript.AUTO_DONE, null);
    }

    // ─── One-shot mode ────────────────────────────────────────────

    /**
     * A visible video wins over images — on a reel page the images are
     * avatars and thumbnails, which is never what the tap meant.
     */
    private void onSwapOnce() {
        if (busy) return;

        WebView wv = webView();
        if (wv == null) return;

        if (serverUrl == null || serverUrl.isEmpty()) {
            toast("No swap server configured");
            return;
        }

        setBusy(true);
        final String pageUrl = wv.getUrl();

        wv.evaluateJavascript(LabScript.CAPTURE_VIDEO, value -> {
            JSONObject capture = parseObject(value);

            if (capture != null && capture.optBoolean("ok")) {
                swapFrame(capture.optString("frame", null));
                return;
            }

            String err = capture == null ? null : capture.optString("err", null);
            if (err != null && !"novideo".equals(err)) {
                // A video is there but unreadable: say so rather than silently
                // swapping the avatars instead.
                toast("Frame capture failed: " + err);
                setBusy(false);
                return;
            }
            swapImages(pageUrl);
        });
    }

    private void swapImages(String pageUrl) {
        WebView wv = webView();
        if (wv == null) {
            setBusy(false);
            return;
        }
        // Runs on the UI thread; the returned value is JSON-encoded by WebView.
        wv.evaluateJavascript(LabScript.COLLECT, value -> {
            JSONArray items = parseItems(value);
            if (items.length() == 0) {
                toast("No swappable images in view");
                setBusy(false);
                return;
            }
            swapOnce(items, pageUrl);
        });
    }

    private void swapFrame(String frame) {
        if (frame == null || frame.isEmpty()) {
            toast("Empty frame");
            setBusy(false);
            return;
        }
        toast("Swapping frame…");

        io.execute(() -> {
            try {
                String swapped = LabSwapClient.swapData(serverUrl, frame);
                mainHandler.post(() -> {
                    if (swapped == null) {
                        toast("No face found in this frame");
                    } else {
                        WebView wv = webView();
                        if (wv != null) {
                            wv.evaluateJavascript(LabScript.showVideo(swapped), null);
                        }
                        toast("Frame swapped");
                    }
                    setBusy(false);
                });
            } catch (Exception e) {
                Log.w(TAG, "frame swap failed", e);
                mainHandler.post(() -> {
                    toast("Swap failed: " + e.getMessage());
                    setBusy(false);
                });
            }
        });
    }

    private void swapOnce(JSONArray items, String pageUrl) {
        final int requested = items.length();
        toast("Swapping " + requested + "…");

        io.execute(() -> {
            try {
                JSONObject results = LabSwapClient.swap(serverUrl, items, pageUrl);
                mainHandler.post(() -> {
                    int applied = apply(results);
                    toast(applied == 0
                            ? "No faces found in " + requested + " image(s)"
                            : "Swapped " + applied + " of " + requested);
                    setBusy(false);
                });
            } catch (Exception e) {
                Log.w(TAG, "swap request failed", e);
                mainHandler.post(() -> {
                    toast("Swap failed: " + e.getMessage());
                    setBusy(false);
                });
            }
        });
    }

    // ─── Shared ───────────────────────────────────────────────────

    /** Puts each returned data URI back into its element. */
    private int apply(JSONObject results) {
        WebView wv = webView();
        if (wv == null || results == null) return 0;

        int applied = 0;
        java.util.Iterator<String> keys = results.keys();
        while (keys.hasNext()) {
            String id = keys.next();
            String dataUri = results.optString(id, null);
            if (dataUri == null || dataUri.isEmpty()) continue;
            wv.evaluateJavascript(LabScript.apply(id, dataUri), null);
            applied++;
        }
        return applied;
    }

    private void resetPage() {
        WebView wv = webView();
        if (wv == null) return;
        wv.evaluateJavascript(LabScript.RESET, null);
        toast("Reset — images can be swapped again");
    }

    private JSONObject parseObject(String value) {
        if (value == null || value.isEmpty() || "null".equals(value)) return null;
        try {
            return new JSONObject(value);
        } catch (Exception e) {
            Log.w(TAG, "could not parse capture result", e);
            return null;
        }
    }

    /** WebView's JSON encoding of the collector's return value. */
    private JSONArray parseItems(String value) {
        if (value == null || value.isEmpty() || "null".equals(value)) {
            return new JSONArray();
        }
        try {
            return new JSONArray(value);
        } catch (Exception e) {
            Log.w(TAG, "could not parse collected images: " + value, e);
            return new JSONArray();
        }
    }

    // ─── Plumbing ─────────────────────────────────────────────────

    private WebView webView() {
        if (dialog == null || !dialog.isShowing()) return null;
        BrowserView bv = dialog.getBrowserView();
        return bv == null ? null : bv.webView;
    }

    private void toast(String message) {
        Toast.makeText(context, message, Toast.LENGTH_SHORT).show();
    }

    private int dp(int value) {
        return Math.round(value * context.getResources().getDisplayMetrics().density);
    }

    private void dismiss() {
        mainHandler.removeCallbacks(keepAlive);
        mainHandler.removeCallbacks(videoPoll);
        if (pendingSingleTap != null) {
            mainHandler.removeCallbacks(pendingSingleTap);
            pendingSingleTap = null;
        }
        if (dialog != null && dialog.isShowing()) dialog.dismiss();
        dialog = null;
        fab = null;
        reelFab = null;
        fabBackground = null;
        busy = false;
        autoMode = false;
    }

    @Override
    public void destroy() {
        io.shutdownNow();
        dismiss();
    }
}
