package io.github.graphgiraffe.playroom.hod;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.provider.Settings;
import android.widget.Toast;
import androidx.core.content.FileProvider;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.concurrent.Callable;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import javax.net.ssl.HttpsURLConnection;
import org.json.JSONObject;

/** Opens the Android installer for a newer, signed HOD package chosen by the user. */
final class ApkUpdater {
    static final int ALLOW_INSTALL = 7;
    private static final long MAX_BYTES = 16L * 1024 * 1024;
    private final Activity activity;
    private final Runnable onDone;
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private boolean pending;
    private File awaitingPermission;

    ApkUpdater(Activity activity) {
        this(activity, () -> {});
    }

    ApkUpdater(Activity activity, Runnable onDone) {
        this.activity = activity;
        this.onDone = onDone;
    }

    boolean offer(Uri uri) {
        String path = uri.getPath();
        if (!MainActivity.insideApp(uri) || path == null
                || !path.matches("/playroom-hod-test/downloads/HOD-Android-[0-9]+\\.[0-9]+\\.[0-9]+\\.apk")) {
            return false;
        }
        if (!pending && !(activity instanceof ApkInstallActivity)) show("Скачиваем обновление ХОД…");
        start(() -> uri);
        return true;
    }

    Uri packageUrl(String version) {
        return Uri.parse(activity.getString(R.string.start_url)).buildUpon()
                .appendPath("downloads").appendPath("HOD-Android-" + version + ".apk").build();
    }

    void offerLatest() {
        start(() -> {
            Uri metadata = Uri.parse(activity.getString(R.string.start_url)).buildUpon()
                    .appendPath("downloads").appendPath("android-release.json").build();
            HttpsURLConnection connection = connect(metadata);
            try {
                if (connection.getResponseCode() != 200) throw new IOException("APK release response");
                try (InputStream input = connection.getInputStream(); ByteArrayOutputStream output = new ByteArrayOutputStream()) {
                    byte[] buffer = new byte[2048];
                    for (int size; (size = input.read(buffer)) != -1;) {
                        if (output.size() + size > 16384) throw new IOException("APK release size");
                        output.write(buffer, 0, size);
                    }
                    JSONObject release = new JSONObject(new String(output.toByteArray(), StandardCharsets.UTF_8));
                    String version = release.getString("version");
                    if (!version.matches("[0-9]{1,6}\\.[0-9]{1,6}\\.[0-9]{1,6}")
                            || !("downloads/HOD-Android-" + version + ".apk").equals(release.getString("path"))) {
                        throw new IOException("APK release metadata");
                    }
                    return newerVersion(version, activity.getString(R.string.apk_version)) ? packageUrl(version) : null;
                }
            } finally {
                connection.disconnect();
            }
        });
    }

    private static boolean newerVersion(String offered, String installed) {
        String[] next = offered.split("\\."), current = installed.split("\\.");
        for (int i = 0; i < 3; i++) {
            int comparison = Integer.compare(Integer.parseInt(next[i]), Integer.parseInt(current[i]));
            if (comparison != 0) return comparison > 0;
        }
        return false;
    }

    private void start(Callable<Uri> resolve) {
        if (pending) return;
        pending = true;
        worker.execute(() -> {
            File apk = null;
            try {
                Uri uri = resolve.call();
                if (uri == null) {
                    activity.runOnUiThread(() -> finishWithMessage("Установлена актуальная версия ХОД."));
                    return;
                }
                apk = download(uri);
                verify(apk);
                File ready = apk;
                activity.runOnUiThread(() -> {
                    pending = false;
                    if (!activity.isDestroyed() && !activity.isFinishing()) install(ready);
                    else ready.delete();
                });
            } catch (Exception error) {
                if (apk != null) apk.delete();
                activity.runOnUiThread(() -> finishWithMessage("Не удалось загрузить обновление ХОД."));
            }
        });
    }

    private void finishWithMessage(String message) {
        pending = false;
        if (!activity.isDestroyed() && !activity.isFinishing()) {
            show(message);
            onDone.run();
        }
    }

    private static HttpsURLConnection connect(Uri uri) throws IOException {
        HttpsURLConnection connection = (HttpsURLConnection) new URL(uri.toString()).openConnection();
        connection.setConnectTimeout(15000);
        connection.setReadTimeout(30000);
        connection.setInstanceFollowRedirects(false);
        connection.setUseCaches(false);
        return connection;
    }

    private File download(Uri uri) throws IOException {
        File directory = new File(activity.getCacheDir(), "apk-updates");
        if (!directory.isDirectory() && !directory.mkdirs()) throw new IOException("APK directory");
        File apk = File.createTempFile("hod-", ".apk", directory);
        HttpsURLConnection connection = connect(uri);
        try {
            if (connection.getResponseCode() != 200) throw new IOException("APK response");
            try (InputStream input = connection.getInputStream(); FileOutputStream output = new FileOutputStream(apk)) {
                byte[] buffer = new byte[8192];
                long bytes = 0;
                for (int size; (size = input.read(buffer)) >= 0;) {
                    bytes += size;
                    if (bytes > MAX_BYTES || Thread.currentThread().isInterrupted()) throw new IOException("APK download");
                    output.write(buffer, 0, size);
                }
            }
            return apk;
        } catch (IOException error) {
            apk.delete();
            throw error;
        } finally {
            connection.disconnect();
        }
    }

    @SuppressWarnings("deprecation")
    private void verify(File apk) throws IOException, PackageManager.NameNotFoundException {
        PackageManager packages = activity.getPackageManager();
        PackageInfo installed = packages.getPackageInfo(activity.getPackageName(), PackageManager.GET_SIGNATURES);
        PackageInfo candidate = packages.getPackageArchiveInfo(apk.getPath(), PackageManager.GET_SIGNATURES);
        if (candidate == null || !installed.packageName.equals(candidate.packageName)
                || candidate.versionCode <= installed.versionCode || installed.signatures == null
                || !Arrays.equals(installed.signatures, candidate.signatures)) {
            throw new IOException("APK identity");
        }
    }

    private void install(File apk) {
        try {
            if (!activity.getPackageManager().canRequestPackageInstalls()) {
                awaitingPermission = apk;
                Intent settings = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                    Uri.parse("package:" + activity.getPackageName()));
                activity.startActivityForResult(settings, ALLOW_INSTALL);
                return;
            }
            Uri file = FileProvider.getUriForFile(activity, activity.getPackageName() + ".splash", apk);
            activity.startActivity(new Intent(Intent.ACTION_VIEW).setDataAndType(file,
                "application/vnd.android.package-archive").addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION));
            onDone.run();
        } catch (ActivityNotFoundException | SecurityException error) {
            awaitingPermission = null;
            apk.delete();
            show("Не удалось открыть установщик Android.");
            onDone.run();
        }
    }

    void afterPermission() {
        File apk = awaitingPermission;
        awaitingPermission = null;
        if (apk == null) return;
        if (activity.getPackageManager().canRequestPackageInstalls()) install(apk);
        else {
            apk.delete();
            onDone.run();
        }
    }

    void close() {
        worker.shutdownNow();
        if (awaitingPermission != null) awaitingPermission.delete();
    }

    private void show(String message) {
        Toast.makeText(activity, message, Toast.LENGTH_SHORT).show();
    }
}
