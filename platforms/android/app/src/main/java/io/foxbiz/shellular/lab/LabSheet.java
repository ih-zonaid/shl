package io.foxbiz.shellular.lab;

import android.app.Activity;
import android.app.Dialog;
import android.graphics.Bitmap;
import android.graphics.drawable.GradientDrawable;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.webkit.JavascriptInterface;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.ImageButton;
import android.widget.LinearLayout;
import android.widget.TextView;

import io.foxbiz.shellular.browser.BrowserTheme;
import io.foxbiz.shellular.browser.IconFont;

/**
 * A sheet holding one of the server's own web pages — the job list and
 * player, or the photo-swap face picker.
 *
 * Deliberately just a WebView: the servers already render everything, and
 * they are where the state actually lives. Native copies of those screens
 * would only be a second place for them to drift out of date.
 */
class LabSheet extends Dialog {

    private final WebView web;

    LabSheet(Activity activity, BrowserTheme theme, String heading, String url) {
        super(activity, android.R.style.Theme_Black_NoTitleBar);
        requestWindowFeature(Window.FEATURE_NO_TITLE);

        float density = activity.getResources().getDisplayMetrics().density;
        int pad = Math.round(12 * density);
        int iconSize = Math.round(22 * density);
        float radius = 16 * density;

        LinearLayout root = new LinearLayout(activity);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(theme.get("primary"));

        LinearLayout bar = new LinearLayout(activity);
        bar.setOrientation(LinearLayout.HORIZONTAL);
        bar.setGravity(Gravity.CENTER_VERTICAL);
        bar.setPadding(pad, pad, pad, pad);

        TextView title = new TextView(activity);
        title.setText(heading);
        title.setTextColor(theme.get("primaryText"));
        title.setTextSize(16);
        title.setLayoutParams(new LinearLayout.LayoutParams(
                0, ViewGroup.LayoutParams.WRAP_CONTENT, 1));
        bar.addView(title);

        // A circle behind the glyph: a bare icon on a dark sheet reads as
        // decoration, and this is the only way back to the video.
        GradientDrawable closeBg = new GradientDrawable();
        closeBg.setShape(GradientDrawable.OVAL);
        closeBg.setColor(theme.get("popupBackground", theme.get("primaryText")));
        closeBg.setAlpha(38);

        int closeSize = Math.round(40 * density);
        ImageButton close = new ImageButton(activity);
        close.setBackground(closeBg);
        Bitmap icon = IconFont.get(activity, "close", iconSize, theme.get("primaryText"));
        if (icon != null) close.setImageBitmap(icon);
        close.setContentDescription("Close");
        close.setOnClickListener(v -> dismiss());
        bar.addView(close, new LinearLayout.LayoutParams(closeSize, closeSize));

        root.addView(bar, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT));

        web = new WebView(activity);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        // The server is plain http on the LAN; the manifest's network security
        // config already permits cleartext.
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
        s.setMediaPlaybackRequiresUserGesture(false);
        web.setBackgroundColor(theme.get("primary"));
        // Keep every navigation inside the sheet — the server's pages link to
        // /watch, /cancel and back to /, and none of those want a new window.
        web.setWebViewClient(new WebViewClient());
        // Lets the watch page's own X close the sheet. It falls back to
        // history.back() when this is absent, so the page still works in a
        // normal browser.
        web.addJavascriptInterface(new Closer(), "__labReel");
        web.loadUrl(url);

        root.addView(web, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, 0, 1));

        GradientDrawable bg = new GradientDrawable();
        bg.setColor(theme.get("primary"));
        bg.setCornerRadii(new float[]{radius, radius, radius, radius, 0, 0, 0, 0});
        root.setBackground(bg);

        // The strip above the sheet is a real view rather than window padding,
        // so tapping the video showing through it dismisses — the second way
        // back, next to the X and the back button.
        View scrim = new View(activity);
        scrim.setOnClickListener(v -> dismiss());

        LinearLayout outer = new LinearLayout(activity);
        outer.setOrientation(LinearLayout.VERTICAL);
        outer.addView(scrim, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, Math.round(64 * density)));
        outer.addView(root, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, 0, 1));

        setContentView(outer);

        Window window = getWindow();
        if (window != null) {
            window.setLayout(ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.MATCH_PARENT);
            window.setBackgroundDrawableResource(android.R.color.transparent);
            window.setDimAmount(0.45f);
        }
    }

    /** Only reachable from the reel server's own pages. */
    private class Closer {
        @JavascriptInterface
        public void close() {
            web.post(LabSheet.this::dismiss);
        }
    }

    @Override
    public void onBackPressed() {
        if (web.canGoBack()) {
            web.goBack();
            return;
        }
        super.onBackPressed();
    }

    @Override
    public void dismiss() {
        web.loadUrl("about:blank");
        web.destroy();
        super.dismiss();
    }
}
