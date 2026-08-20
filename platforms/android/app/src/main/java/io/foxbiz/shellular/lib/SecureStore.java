package io.foxbiz.shellular.lib;

import android.content.Context;
import android.content.SharedPreferences;
import android.util.Log;
import android.webkit.WebView;

import androidx.security.crypto.EncryptedSharedPreferences;
import androidx.security.crypto.MasterKeys;

import org.json.JSONArray;

import io.foxbiz.shellular.Callback;
import io.foxbiz.shellular.Service;

public class SecureStore extends Service {
    private static final String TAG = "SecureStore";
    private static final String STORE_NAME = "shellular_secure_store";
    private static final String FALLBACK_STORE_NAME = "shellular_secure_store_fallback";
    private final SharedPreferences prefs;

    public SecureStore(Context context, WebView webView) {
        super(context, webView);
        prefs = openPreferences(context.getApplicationContext());
    }

    private static SharedPreferences openPreferences(Context context) {
        try {
            return createEncryptedPreferences(context, STORE_NAME);
        } catch (Exception first) {
            Log.w(TAG, "Secure store init failed, clearing and retrying", first);
            try {
                context.deleteSharedPreferences(STORE_NAME);
                return createEncryptedPreferences(context, STORE_NAME);
            } catch (Exception second) {
                Log.w(
                        TAG,
                        "Secure store retry failed, using unencrypted fallback",
                        second);
                return context.getSharedPreferences(
                        FALLBACK_STORE_NAME, Context.MODE_PRIVATE);
            }
        }
    }

    private static SharedPreferences createEncryptedPreferences(
            Context context, String name) throws Exception {
        String masterKeyAlias = MasterKeys.getOrCreate(MasterKeys.AES256_GCM_SPEC);
        return EncryptedSharedPreferences.create(
                name,
                masterKeyAlias,
                context,
                EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
                EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM);
    }

    @SuppressWarnings("unused")
    public void get(JSONArray args, Callback callback) {
        String key = args.optString(0, "");
        callback.success(prefs.getString(key, null));
    }

    @SuppressWarnings("unused")
    public void set(JSONArray args, Callback callback) {
        String key = args.optString(0, "");
        String value = args.optString(1, "");
        prefs.edit().putString(key, value).apply();
        callback.success();
    }

    @SuppressWarnings("unused")
    public void remove(JSONArray args, Callback callback) {
        String key = args.optString(0, "");
        prefs.edit().remove(key).apply();
        callback.success();
    }
}
