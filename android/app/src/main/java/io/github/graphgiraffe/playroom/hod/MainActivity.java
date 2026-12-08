package io.github.graphgiraffe.playroom.hod;

import android.app.Activity;
import android.app.UiModeManager;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.KeyEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowInsets;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;

public final class MainActivity extends Activity {
    private static final String HOST = "graphgiraffe.github.io";
    private static final String PATH = "/playroom-hod-test/";
    private static final String START_URL = "https://" + HOST + PATH;
    private static final int OPEN_FILES = 1;
    private FrameLayout content;
    private WebView web;
    private ApkUpdater updater;
    private boolean television;
    private boolean backPending;
    private ValueCallback<Uri[]> fileSelection;
    private View fullScreenView;
    private WebChromeClient.CustomViewCallback fullScreenCallback;

    @Override
    public void onCreate(Bundle state) {
        super.onCreate(state);
        UiModeManager mode = getSystemService(UiModeManager.class);
        television = (mode != null && mode.getCurrentModeType() == Configuration.UI_MODE_TYPE_TELEVISION)
            || getPackageManager().hasSystemFeature(PackageManager.FEATURE_LEANBACK);
        updater = new ApkUpdater(this);
        content = new FrameLayout(this);
        content.setBackgroundColor(getColor(R.color.night_canvas));
        web = new WebView(this);
        web.setBackgroundColor(getColor(R.color.night_canvas));
        web.setFocusableInTouchMode(true);
        WebSettings settings = web.getSettings();
        settings.setUserAgentString(settings.getUserAgentString() + " PlayRoomHODAndroid/" + getString(R.string.apk_version)
            + (television ? " PlayRoomHODTV/1" : ""));
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setMediaPlaybackRequiresUserGesture(false);

        web.setDownloadListener((address, agent, disposition, mime, length) ->
            updater.offer(Uri.parse(address)));
        web.setWebViewClient(new WebViewClient() {
            @Override
            public void onPageFinished(WebView view, String address) {
                if (!insideApp(Uri.parse(address))) return;
                // An offline copy may predate the Android container marker.
                view.evaluateJavascript("(function(){if(window.PlayroomPWA?.androidWebView||"
                    + "document.getElementById('hod-android-install-compat'))return;"
                    + "const style=document.createElement('style');style.id='hod-android-install-compat';"
                    + "style.textContent='[data-install-open],[data-install-hint]{display:none!important}';"
                    + "document.head.append(style);})();", null);
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                if (!request.isForMainFrame()) return false;
                Uri target = request.getUrl();
                if (request.hasGesture() && updater.offer(target)) return true;
                if (insideApp(target) && request.hasGesture()
                        && "1".equals(target.getQueryParameter("open-in-browser"))) {
                    openExternal(Uri.parse(START_URL));
                    return true;
                }
                if (insideApp(target)) return false;
                if (request.hasGesture() && "https".equals(target.getScheme())) {
                    openExternal(target);
                }
                return true;
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback,
                    FileChooserParams parameters) {
                if (fileSelection != null) fileSelection.onReceiveValue(null);
                fileSelection = callback;
                try {
                    startActivityForResult(parameters.createIntent(), OPEN_FILES);
                } catch (ActivityNotFoundException error) {
                    fileSelection = null;
                    callback.onReceiveValue(null);
                }
                return true;
            }

            @Override
            public void onShowCustomView(View view, CustomViewCallback callback) {
                if (fullScreenView != null) {
                    callback.onCustomViewHidden();
                    return;
                }
                fullScreenView = view;
                fullScreenCallback = callback;
                web.setVisibility(View.GONE);
                content.addView(view, matchParent());
                if (Build.VERSION.SDK_INT >= 30 && getWindow().getInsetsController() != null) {
                    getWindow().getInsetsController().hide(WindowInsets.Type.systemBars());
                }
            }

            @Override
            public void onHideCustomView() {
                closeFullScreen();
            }
        });
        if (Build.VERSION.SDK_INT >= 30) {
            if (television) getWindow().setDecorFitsSystemWindows(false);
            content.setOnApplyWindowInsetsListener(new View.OnApplyWindowInsetsListener() {
                @Override
                public WindowInsets onApplyWindowInsets(View view, WindowInsets insets) {
                    android.graphics.Insets area = insets.getInsets(
                        WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
                    int bottom = television
                        ? Math.max(area.bottom, insets.getInsets(WindowInsets.Type.ime()).bottom)
                        : area.bottom;
                    view.setPadding(area.left, area.top, area.right, bottom);
                    return television
                        ? new WindowInsets.Builder(insets)
                            .setInsets(WindowInsets.Type.ime(), android.graphics.Insets.NONE).build()
                        : insets;
                }
            });
        }
        content.addView(web, matchParent());
        setContentView(content);
        web.requestFocus();
        Uri requested = getIntent().getData();
        String initialUrl = requested != null && insideApp(requested) ? requested.toString() : START_URL;
        if (state == null || web.restoreState(state) == null) web.loadUrl(initialUrl);
    }

    static boolean insideApp(Uri uri) {
        String path = uri.getPath();
        return "https".equals(uri.getScheme()) && HOST.equalsIgnoreCase(uri.getHost())
            && (uri.getPort() == -1 || uri.getPort() == 443)
            && path != null && (path.startsWith(PATH) || path.equals("/playroom-hod-test"));
    }

    private static FrameLayout.LayoutParams matchParent() {
        return new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.MATCH_PARENT);
    }

    private void openExternal(Uri url) {
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, url));
        } catch (ActivityNotFoundException ignored) {
            // Some TVs do not provide a separate browser.
        }
    }

    private void closeFullScreen() {
        if (fullScreenView == null) return;
        content.removeView(fullScreenView);
        fullScreenView = null;
        web.setVisibility(View.VISIBLE);
        if (Build.VERSION.SDK_INT >= 30 && getWindow().getInsetsController() != null) {
            getWindow().getInsetsController().show(WindowInsets.Type.systemBars());
        }
        fullScreenCallback.onCustomViewHidden();
        fullScreenCallback = null;
    }

    @Override
    protected void onSaveInstanceState(Bundle state) {
        if (web != null) web.saveState(state);
        super.onSaveInstanceState(state);
    }

    @Override
    protected void onActivityResult(int code, int result, Intent data) {
        super.onActivityResult(code, result, data);
        if (code == ApkUpdater.ALLOW_INSTALL) updater.afterPermission();
        if (code == OPEN_FILES && fileSelection != null) {
            ValueCallback<Uri[]> callback = fileSelection;
            fileSelection = null;
            callback.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(result, data));
        }
    }

    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
        if (television && web != null && web.hasFocus() && fullScreenView == null
                && event.getKeyCode() == KeyEvent.KEYCODE_DPAD_CENTER) {
            // A real Enter key keeps Chromium's normal user activation for
            // links, form controls and system picker actions.
            event = new KeyEvent(event.getDownTime(), event.getEventTime(), event.getAction(),
                KeyEvent.KEYCODE_ENTER, event.getRepeatCount(), event.getMetaState(),
                event.getDeviceId(), event.getScanCode(), event.getFlags(), event.getSource());
        }
        return super.dispatchKeyEvent(event);
    }

    @Override
    public void onBackPressed() {
        if (fullScreenView != null) {
            closeFullScreen();
        } else if (television && web != null && web.getUrl() != null
                && insideApp(Uri.parse(web.getUrl()))) {
            if (backPending) return;
            backPending = true;
            web.evaluateJavascript("window.PlayroomTV?.back() === true", result -> {
                backPending = false;
                if (!isFinishing() && !isDestroyed() && !"true".equals(result)) browserBack();
            });
        } else {
            browserBack();
        }
    }

    private void browserBack() {
        if (web != null && web.canGoBack()) web.goBack();
        else super.onBackPressed();
    }

    @Override
    protected void onDestroy() {
        updater.close();
        closeFullScreen();
        if (fileSelection != null) fileSelection.onReceiveValue(null);
        if (web != null) {
            content.removeView(web);
            web.destroy();
        }
        super.onDestroy();
    }
}
