package io.github.graphgiraffe.playroom.hod;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.view.Gravity;
import android.widget.FrameLayout;
import android.widget.TextView;

public final class ApkInstallActivity extends Activity {
    private static final String UPDATE_PATH = "/playroom-hod-test/android-update";
    private static final String CHECK_LATEST = "io.github.graphgiraffe.playroom.hod.CHECK_APK_UPDATE";
    private ApkUpdater updater;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        Uri request = getIntent().getData();
        boolean latest = CHECK_LATEST.equals(getIntent().getAction()) && request == null;
        boolean versioned = Intent.ACTION_VIEW.equals(getIntent().getAction()) && request != null
                && UPDATE_PATH.equals(request.getPath()) && (MainActivity.insideApp(request)
                || ("hod-update".equals(request.getScheme()) && "graphgiraffe.github.io".equals(request.getAuthority())));
        String version = versioned ? request.getQueryParameter("version") : null;
        if (!latest && (version == null || !version.matches("[0-9]+\\.[0-9]+\\.[0-9]+"))) {
            finish();
            return;
        }

        TextView status = new TextView(this);
        status.setText(latest ? "Проверяем обновление ХОД…" : "Скачиваем обновление ХОД…");
        status.setTextColor(getColor(R.color.phone_ink));
        status.setGravity(Gravity.CENTER);
        FrameLayout content = new FrameLayout(this);
        content.setBackgroundColor(getColor(R.color.phone_canvas));
        content.addView(status, new FrameLayout.LayoutParams(
            FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.WRAP_CONTENT, Gravity.CENTER));
        setContentView(content);

        updater = new ApkUpdater(this, this::finish);
        if (latest) updater.offerLatest();
        else if (!updater.offer(updater.packageUrl(version))) finish();
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == ApkUpdater.ALLOW_INSTALL && updater != null) updater.afterPermission();
    }

    @Override
    protected void onDestroy() {
        if (updater != null) updater.close();
        super.onDestroy();
    }
}
