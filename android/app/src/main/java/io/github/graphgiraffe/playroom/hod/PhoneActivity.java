package io.github.graphgiraffe.playroom.hod;

import android.app.Activity;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import android.view.Gravity;
import android.widget.FrameLayout;
import android.widget.ImageView;
import androidx.browser.customtabs.CustomTabColorSchemeParams;
import androidx.browser.customtabs.CustomTabsCallback;
import androidx.browser.customtabs.CustomTabsIntent;
import androidx.browser.trusted.LaunchHandlerClientMode;
import androidx.browser.trusted.TrustedWebActivityIntentBuilder;
import com.google.androidbrowserhelper.trusted.TwaLauncher;
import com.google.androidbrowserhelper.trusted.splashscreens.PwaWrapperSplashScreenStrategy;

public final class PhoneActivity extends Activity {
    private static final String TAG = "HodLaunch";
    private static final String PENDING = "launchPending";
    private static final String LAST_VERSION = "lastApkVersion";
    private static final String QUALITY_FAILURE = "quality_enforcement.crash";

    private final Handler main = new Handler(Looper.getMainLooper());
    private final Runnable timeout = () -> openFallback("The browser did not finish launching");
    private SharedPreferences launchState;
    private TwaLauncher launcher;
    private PwaWrapperSplashScreenStrategy splash;
    private Uri target;
    private boolean waiting;
    private boolean browserReady;
    private boolean behindBrowser;
    private boolean firstLaunchOfVersion;

    @Override
    protected void onCreate(Bundle savedState) {
        super.onCreate(savedState);
        launchState = getSharedPreferences("browserLaunch", MODE_PRIVATE);
        String version = getString(R.string.apk_version);
        firstLaunchOfVersion = !version.equals(launchState.getString(LAST_VERSION, ""));
        if (firstLaunchOfVersion) {
            // An update can terminate the old launcher while it still owns the pending flag.
            launchState.edit().putString(LAST_VERSION, version).remove(PENDING).commit();
        }
        Uri requested = getIntent().getData();
        target = isAppEntry(requested) ? requested : Uri.parse(getString(R.string.start_url));
        showSplash();
        waiting = true;
        // A process lost during launch should try the local WebView once.
        if (launchState.getBoolean(PENDING, false)) {
            main.post(() -> openFallback("The preceding browser launch was interrupted"));
        } else {
            main.post(this::launchBrowser);
        }
    }

    private static boolean isAppEntry(Uri uri) {
        return uri != null && MainActivity.insideApp(uri) && "/playroom-hod-test/".equals(uri.getPath());
    }

    private void showSplash() {
        FrameLayout page = new FrameLayout(this);
        page.setBackgroundColor(getColor(R.color.night_canvas));
        ImageView mark = new ImageView(this);
        mark.setImageResource(R.drawable.twa_splash);
        mark.setScaleType(ImageView.ScaleType.CENTER);
        int size = Math.round(172 * getResources().getDisplayMetrics().density);
        page.addView(mark, new FrameLayout.LayoutParams(size, size, Gravity.CENTER));
        setContentView(page);
    }

    private void launchBrowser() {
        if (isFinishing() || isDestroyed()) return;
        launchState.edit().putBoolean(PENDING, true).commit();
        main.postDelayed(timeout, 10000);
        try {
            launcher = new TwaLauncher(this);
            splash = new PwaWrapperSplashScreenStrategy(this, R.drawable.twa_splash,
                getColor(R.color.night_canvas), ImageView.ScaleType.CENTER, null, 160,
                getPackageName() + ".splash", true);
            launcher.launch(
                new TrustedWebActivityIntentBuilder(target.buildUpon()
                    .appendQueryParameter("hod-apk", getString(R.string.apk_version)).build())
                    // A surviving browser task must read the updated APK version from its new URL.
                    .setLaunchHandlerClientMode(firstLaunchOfVersion
                        ? LaunchHandlerClientMode.NAVIGATE_EXISTING : LaunchHandlerClientMode.AUTO)
                    .setColorScheme(CustomTabsIntent.COLOR_SCHEME_SYSTEM)
                    .setDefaultColorSchemeParams(browserColors(getColor(R.color.phone_canvas)))
                    .setColorSchemeParams(CustomTabsIntent.COLOR_SCHEME_LIGHT, browserColors(getColor(R.color.paper)))
                    .setColorSchemeParams(CustomTabsIntent.COLOR_SCHEME_DARK, browserColors(getColor(R.color.night_canvas))),
                new CustomTabsCallback() {
                    @Override
                    public void onNavigationEvent(int event, Bundle extras) {
                        // Chrome can abort a navigation while handing off or starting a download.
                        if (event == NAVIGATION_FINISHED) main.post(PhoneActivity.this::browserOpened);
                    }

                    @Override
                    public Bundle extraCallbackWithResult(String name, Bundle extras) {
                        if (QUALITY_FAILURE.equals(name)) {
                            main.post(() -> openFallback("The browser rejected the trusted session"));
                        }
                        return Bundle.EMPTY;
                    }
                },
                splash, () -> {},
                (context, builder, provider, completion) ->
                    main.post(() -> openFallback("No browser supports the trusted session"))
            );
        } catch (RuntimeException | LinkageError error) {
            Log.w(TAG, "Browser startup threw an exception", error);
            openFallback("Browser startup failed");
        }
    }

    private static CustomTabColorSchemeParams browserColors(int canvas) {
        return new CustomTabColorSchemeParams.Builder()
            .setToolbarColor(canvas)
            .setNavigationBarColor(canvas)
            .setNavigationBarDividerColor(canvas)
            .build();
    }

    private void browserOpened() {
        if (!waiting || isFinishing() || isDestroyed()) return;
        browserReady = true;
        completeLaunch();
        finishAfterHandoff();
    }

    private void completeLaunch() {
        waiting = false;
        main.removeCallbacks(timeout);
        launchState.edit().putBoolean(PENDING, false).commit();
    }

    private void openFallback(String reason) {
        if (!waiting || isFinishing() || isDestroyed()) return;
        completeLaunch();
        Log.w(TAG, reason);
        if (!behindBrowser) startActivity(new Intent(this, MainActivity.class).setData(target));
        finish();
    }

    @Override
    public void onEnterAnimationComplete() {
        super.onEnterAnimationComplete();
        if (splash != null) splash.onActivityEnterAnimationComplete();
    }

    @Override
    protected void onStop() {
        super.onStop();
        behindBrowser = true;
        finishAfterHandoff();
    }

    @Override
    protected void onResume() {
        super.onResume();
        behindBrowser = false;
    }

    private void finishAfterHandoff() {
        if (browserReady && behindBrowser && !isFinishing()) finish();
    }

    @Override
    protected void onDestroy() {
        main.removeCallbacks(timeout);
        if (isFinishing() && waiting) completeLaunch();
        if (splash != null) splash.destroy();
        try {
            if (launcher != null) launcher.destroy();
        } catch (RuntimeException error) {
            Log.w(TAG, "Browser cleanup failed", error);
        }
        super.onDestroy();
    }
}
