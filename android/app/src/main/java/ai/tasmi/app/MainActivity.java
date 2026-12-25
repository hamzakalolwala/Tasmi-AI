package ai.tasmi.app;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Bundle;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import androidx.webkit.WebViewAssetLoader;

import org.json.JSONObject;

import java.util.Locale;

/** The Tasmi page (bundled in the app) in a WebView, with Android's speech recognition and text-to-speech. */
public class MainActivity extends Activity {
    private static final String HOME = "https://appassets.androidplatform.net/assets/index.html";
    private static final int MIC = 1;

    private WebView web;
    private Listener listener;
    private Verifier verifier;
    private boolean live;                               // the page wants the Quran model's windows
    private final android.os.Handler ui = new android.os.Handler(android.os.Looper.getMainLooper());
    private long liveStarted;
    private final Runnable liveTick = this::liveWindow;

    private void scheduleLive() { ui.removeCallbacks(liveTick); ui.postDelayed(liveTick, 1000); }

    private long liveStartedAt;
    // the Mac (or any computer) running server/tasmi_server.py: bigger model, its own GPU
    private volatile String serverUrl = "", serverToken = "";
    private volatile long serverDownUntil;
    private volatile int serverMisses;                  // failures in a row: wait 3, 6, 12, 20 s before trying again
    // the server keeps the last 8 s of this session: after the first call only the new audio is sent (1 s, not 8)
    private volatile String session = ""; private volatile long sentUpTo = -1;
    private final java.util.concurrent.ExecutorService net = java.util.concurrent.Executors.newSingleThreadExecutor(r -> new Thread(r, "tasmi-server"));
    private final java.util.concurrent.atomic.AtomicBoolean netBusy = new java.util.concurrent.atomic.AtomicBoolean();

    /** POST the audio to the server; null when it can't be reached (then the phone's own model is used) */
    private JSONObject askServer(float[] audio, boolean append) {
        java.net.HttpURLConnection c = null;
        try {
            byte[] pcm = new byte[audio.length * 2];
            for (int i = 0; i < audio.length; i++) {
                int v = Math.max(-32768, Math.min(32767, Math.round(audio[i] * 32767f)));
                pcm[2 * i] = (byte) v; pcm[2 * i + 1] = (byte) (v >> 8);
            }
            c = (java.net.HttpURLConnection) new java.net.URL(serverUrl.replaceAll("/+$", "") + "/transcribe").openConnection();
            c.setConnectTimeout(1500); c.setReadTimeout(6000);   // a slow check now and then still counts
            c.setRequestMethod("POST"); c.setDoOutput(true);
            c.setRequestProperty("Content-Type", "application/octet-stream");
            c.setRequestProperty("X-Tasmi-Token", serverToken);
            c.setRequestProperty("X-Tasmi-Session", session);
            if (append) c.setRequestProperty("X-Tasmi-Append", "1");
            c.setFixedLengthStreamingMode(pcm.length);
            try (java.io.OutputStream o = c.getOutputStream()) { o.write(pcm); }
            int code = c.getResponseCode();
            java.io.InputStream in = code < 400 ? c.getInputStream() : c.getErrorStream();
            String body = new String(readAll(in), java.nio.charset.StandardCharsets.UTF_8);
            JSONObject r = new JSONObject(body);
            if (code == 409) { r.put("resend", true); return r; }       // it doesn't know this session: send the whole window
            if (code != 200) { r.put("error", "server: " + r.optString("error", "HTTP " + code)); }
            return r;
        } catch (Exception e) {
            return null;
        } finally { if (c != null) c.disconnect(); }
    }

    private static byte[] readAll(java.io.InputStream in) throws java.io.IOException {
        if (in == null) return new byte[0];
        java.io.ByteArrayOutputStream b = new java.io.ByteArrayOutputStream(); byte[] buf = new byte[4096];
        for (int n; (n = in.read(buf)) > 0; ) b.write(buf, 0, n);
        return b.toByteArray();
    }

    /** what the Quran model hears in the last 8 s — back to back: the next one starts as soon as this one is done (at most
     *  once a second). On a phone one takes ~1–1.6 s; waiting for a fixed tick lost up to a second each time. */
    private void liveWindow() {
        ui.removeCallbacks(liveTick);
        if (!live || !listener.listening()) return;
        boolean useServer = !serverUrl.isEmpty() && android.os.SystemClock.elapsedRealtime() > serverDownUntil;
        if (useServer) {
            if (netBusy.get()) { ui.postDelayed(liveTick, 150); return; }
            long at = listener.audioPosition();
            // only what is new since the last call (the mic restarted, or nothing sent yet: the whole window)
            final boolean append = at >= 0 && sentUpTo >= 0 && sentUpTo <= at && at - sentUpTo < Mic.RATE * 6;
            float[] audio = append ? listener.audioSince(sentUpTo) : listener.recentAudio(8000);
            if (audio == null || (!append && audio.length <= Mic.RATE / 2) || (append && audio.length < Mic.RATE / 4)) { ui.postDelayed(liveTick, 150); return; }
            netBusy.set(true);
            liveStartedAt = android.os.SystemClock.elapsedRealtime();
            final long started = liveStartedAt, upTo = at;
            net.execute(() -> {
                JSONObject r = askServer(audio, append);
                if (r != null && r.optBoolean("resend")) r = askServer(listener.recentAudio(8000) == null ? audio : listener.recentAudio(8000), false);
                sentUpTo = r != null && !r.has("error") ? upTo : -1;
                final boolean fullS = r != null && r.optBoolean("full");
                long took = android.os.SystemClock.elapsedRealtime() - started;
                try {
                    if (r == null || r.has("error")) {
                        // can't reach it: the phone's own model meanwhile, then try again soon (one slow check
                        // on the Mac used to cost 15 s and more of the weaker phone model)
                        serverMisses++;
                        serverDownUntil = android.os.SystemClock.elapsedRealtime() + Math.min(20_000, 3_000L << Math.min(3, serverMisses - 1));
                        JSONObject o = new JSONObject(); o.put("type", "server"); o.put("ok", false);
                        o.put("error", r == null ? "no answer from " + serverUrl : r.optString("error")); sendJson(o);
                    } else {
                        serverMisses = 0;
                        JSONObject o = new JSONObject();
                        o.put("type", "window"); o.put("text", r.optString("text")); o.put("ms", took); o.put("full", fullS);
                        if (r.has("ph") && !r.isNull("ph")) o.put("ph", r.optString("ph"));
                        if (r.has("lp") && !r.isNull("lp")) o.put("lp", r.optString("lp"));   // per-frame scores (GOP)
                        if (r.has("hv") && !r.isNull("hv")) o.put("hv", r.optJSONArray("hv"));   // thick / thin Allah
                        o.put("via", "server"); o.put("serverMs", r.optInt("ms")); o.put("model", r.optString("model"));
                        o.put("sec", r.optDouble("sec")); o.put("sent", audio.length / (double) Mic.RATE);
                        sendJson(o);
                    }
                } catch (Exception ignored) { }
                netBusy.set(false);
                long wait = 30;   // the Mac server: back to back (a check takes ~0.3 s there)
                ui.postDelayed(liveTick, wait);
            });
            return;
        }
        float[] audio = verifier.ready() ? listener.recentAudio(8000) : null;
        if (audio == null || audio.length <= Mic.RATE / 2) { ui.postDelayed(liveTick, 250); return; }   // busy or no audio yet
        liveStartedAt = android.os.SystemClock.elapsedRealtime();
        final boolean full = audio.length >= Mic.RATE * 8 * 98 / 100;   // the window is cut at its start
        boolean asked = verifier.transcribe(audio, (text, took, error) -> {
            try {
                JSONObject o = new JSONObject();
                o.put("type", "window"); o.put("text", text); o.put("ms", took); o.put("full", full);
                o.put("sec", audio.length / (double) Mic.RATE);
                if (error != null) o.put("error", error);
                sendJson(o);
            } catch (Exception ignored) { }
            // the next window: right away, but not sooner than 1 s after this one started
            long wait = Math.max(30, 1000 - (android.os.SystemClock.elapsedRealtime() - liveStartedAt));
            ui.postDelayed(liveTick, wait);
        });
        if (!asked) ui.postDelayed(liveTick, 250);
    }
    private TextToSpeech tts;
    private boolean ttsReady, ttsArabic, resumed, startWhenResumed, micRefused;
    private String pendingLang;
    private boolean refusedNote;   // the page may have missed the refusal while the permission dialog hid it

    @SuppressLint({"SetJavaScriptEnabled", "AddJavascriptInterface"})
    @Override protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        web = new WebView(this);
        setContentView(web);

        final WebViewAssetLoader loader = new WebViewAssetLoader.Builder()
                .addPathHandler("/assets/", new WebViewAssetLoader.AssetsPathHandler(this)).build();
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setAllowFileAccess(false);
        s.setTextZoom(100);
        web.setWebViewClient(new WebViewClient() {
            @Override public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest r) {
                return loader.shouldInterceptRequest(r.getUrl());
            }
            @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
                Uri u = r.getUrl();
                if ("appassets.androidplatform.net".equals(u.getHost())) return false;
                try { startActivity(new Intent(Intent.ACTION_VIEW, u)); } catch (Exception ignored) { }
                return true;
            }
        });

        verifier = new Verifier(this);
        listener = new Listener(this, new Listener.Events() {
            @Override public void partial(String t) { send("partial", "text", t); }
            @Override public void fin(String t) { send("final", "text", t); }
            @Override public void mode(String mode, String why) {
                runOnUiThread(() -> {
                    try {
                        org.json.JSONObject o = new org.json.JSONObject();
                        o.put("type", "mode"); o.put("mode", mode); o.put("why", why);
                        web.evaluateJavascript("window.__tasmiNative && window.__tasmiNative.onEvent(" + o + ")", null);
                    } catch (Exception ignored) { }
                });
            }
            @Override public void gap() { send("gap", null, null); }
            @Override public void ended(String error) {
                keepScreenOn(false);
                if (error == null) send("end", null, null); else send("error", "error", error);
            }
        });
        tts = new TextToSpeech(this, status -> {
            if (status != TextToSpeech.SUCCESS) return;
            int r = tts.setLanguage(new Locale("ar", "SA"));
            if (r < 0) r = tts.setLanguage(new Locale("ar"));
            ttsArabic = r >= 0;
            ttsReady = true;
            tts.setOnUtteranceProgressListener(new UtteranceProgressListener() {
                @Override public void onStart(String id) { }
                @Override public void onDone(String id) { send("ttsDone", "id", id); }
                @Override public void onError(String id) { send("ttsError", "id", id); }
                @Override public void onStop(String id, boolean interrupted) { send("ttsError", "id", id); }
            });
            send("voices", null, null);
        });

        web.addJavascriptInterface(new Bridge(), "TasmiNative");
        if (saved != null) web.restoreState(saved); else web.loadUrl(HOME);
    }

    /** called from the page (on a background thread: everything is posted to the main thread) */
    final class Bridge {
        @JavascriptInterface public void startListening(String lang) { runOnUiThread(() -> startListen(lang)); }
        @JavascriptInterface public void stopListening() { runOnUiThread(() -> { startWhenResumed = false; listener.stop(); keepScreenOn(false); }); }
        @JavascriptInterface public boolean speak(String text, double rate, String id) {
            if (tts == null || !ttsArabic) return false;
            // after the microphone was released (and the sound un-muted): calls from the page run in order
            runOnUiThread(() -> {
                tts.setSpeechRate((float) Math.max(0.3, Math.min(2.0, rate)));
                if (tts.speak(text, TextToSpeech.QUEUE_FLUSH, null, id) != TextToSpeech.SUCCESS) send("ttsError", "id", id);
            });
            return true;
        }
        @JavascriptInterface public void stopSpeaking() { if (tts != null) tts.stop(); }
        @JavascriptInterface public boolean hasArabicVoice() { return ttsArabic; }
        @JavascriptInterface public boolean ttsReady() { return ttsReady; }
        /** the Quran model: can it check the last seconds now (model loaded, and the app is recording the mic itself) */
        /** the Quran model as the main listener: on = every 1 s it says what it heard in the last 8 s ("window" events) */
        @JavascriptInterface public void setLive(boolean on) { runOnUiThread(() -> { live = on; if (on) scheduleLive(); }); }
        /** the Mac server: "" to use the phone's own model */
        @JavascriptInterface public void setServer(String url, String token) {
            // (a phone keyboard may write "Http://")
            serverUrl = url == null ? "" : url.trim().replaceFirst("(?i)^https?://", url.trim().toLowerCase().startsWith("https") ? "https://" : "http://");
            serverToken = token == null ? "" : token.trim(); serverDownUntil = 0; serverMisses = 0;
            session = Long.toHexString(new java.util.Random().nextLong()); sentUpTo = -1;
        }
        /** is the server there? answered with a "server" event */
        @JavascriptInterface public void testServer() {
            final String url = serverUrl;
            net.execute(() -> {
                JSONObject o = new JSONObject();
                java.net.HttpURLConnection c = null;
                try {
                    o.put("type", "server");
                    long t0 = android.os.SystemClock.elapsedRealtime();
                    c = (java.net.HttpURLConnection) new java.net.URL(url.replaceAll("/+$", "") + "/health").openConnection();
                    c.setConnectTimeout(2000); c.setReadTimeout(3000);
                    JSONObject h = new JSONObject(new String(readAll(c.getInputStream()), java.nio.charset.StandardCharsets.UTF_8));
                    o.put("ok", h.optBoolean("ok")); o.put("model", h.optString("model")); o.put("device", h.optString("device"));
                    o.put("ms", android.os.SystemClock.elapsedRealtime() - t0); o.put("test", true);
                    serverDownUntil = 0;
                } catch (Exception e) {
                    try { o.put("ok", false); o.put("error", "can't reach " + url + " (" + e.getClass().getSimpleName() + ")"); o.put("test", true); } catch (Exception ignored) { }
                } finally { if (c != null) c.disconnect(); }
                sendJson(o);
            });
        }
        @JavascriptInterface public boolean canVerify() { return verifier.ready() && listener.recentAudio(100) != null; }
        @JavascriptInterface public String modelState() { return verifier.state(); }
        /** what the Quran model heard in the last `ms` of audio: answered with a "verified" event carrying this id */
        @JavascriptInterface public boolean verify(String id, int ms) {
            float[] audio = listener.recentAudio(Math.max(2000, Math.min(15000, ms)));
            if (audio == null || !verifier.ready()) return false;
            return verifier.transcribe(audio, (text, took, error) -> {
                try {
                    JSONObject o = new JSONObject();
                    o.put("type", "verified"); o.put("id", id); o.put("text", text); o.put("ms", took);
                    if (error != null) o.put("error", error);
                    sendJson(o);
                } catch (Exception ignored) { }
            });
        }
        @JavascriptInterface public boolean copy(String text) {
            try {
                ClipboardManager cm = (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
                cm.setPrimaryClip(ClipData.newPlainText("Tasmi log", text));
                return true;
            } catch (Exception e) { return false; }
        }
    }

    private void startListen(String lang) {
        if (!Listener.available(this)) { send("error", "error", "language-not-supported"); return; }
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            // refused for good ("don't ask again"): don't keep asking, the page explains where to allow it
            if (micRefused && !shouldShowRequestPermissionRationale(Manifest.permission.RECORD_AUDIO)) { send("error", "error", "not-allowed"); return; }
            pendingLang = lang;
            requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, MIC);
            return;
        }
        if (!resumed) { startWhenResumed = true; pendingLang = lang; return; }
        keepScreenOn(true);
        listener.start(lang);
        verifier.prepare();                              // load the Quran model in the background (once)
        if (live) scheduleLive();
    }

    @Override public void onRequestPermissionsResult(int code, String[] perms, int[] res) {
        if (code != MIC) return;
        if (res.length > 0 && res[0] == PackageManager.PERMISSION_GRANTED) { micRefused = false; startListen(pendingLang); }
        else { micRefused = true; refusedNote = true; send("error", "error", "not-allowed"); }
    }

    private void keepScreenOn(boolean on) {
        if (on) getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        else getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
    }

    /** an event to native.js */
    private void sendJson(JSONObject o) {
        runOnUiThread(() -> web.evaluateJavascript("window.__tasmiNative && window.__tasmiNative.onEvent(" + o + ")", null));
    }

    private void send(String type, String key, String value) {
        runOnUiThread(() -> {
            try {
                JSONObject o = new JSONObject();
                o.put("type", type);
                if (key != null) o.put(key, value);
                web.evaluateJavascript("window.__tasmiNative && window.__tasmiNative.onEvent(" + o + ")", null);
            } catch (Exception ignored) { }
        });
    }

    @Override protected void onResume() {
        super.onResume();
        resumed = true;
        web.onResume();
        if (refusedNote) { refusedNote = false; send("refused", null, null); }
        if (startWhenResumed) { startWhenResumed = false; startListen(pendingLang); }
    }

    @Override protected void onPause() {
        // the app is hidden or the screen went off: stop the microphone and give the sound back.
        // The page sees the session end; it starts listening again when it is visible.
        resumed = false;
        if (listener.listening()) { listener.stop(); keepScreenOn(false); send("end", null, null); }
        if (tts != null) tts.stop();
        web.onPause();
        super.onPause();
    }

    @Override protected void onSaveInstanceState(Bundle out) { super.onSaveInstanceState(out); web.saveState(out); }

    @Override public void onBackPressed() {
        if (web.canGoBack()) web.goBack(); else super.onBackPressed();
    }

    @Override protected void onDestroy() {
        listener.stop();
        verifier.close();
        if (tts != null) { tts.stop(); tts.shutdown(); }
        web.destroy();
        super.onDestroy();
    }
}
