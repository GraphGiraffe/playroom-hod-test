package io.github.graphgiraffe.playroom.hod;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.graphics.Typeface;
import android.net.Uri;
import android.os.Bundle;
import android.view.Gravity;
import android.view.ViewGroup;
import android.widget.Button;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

/** Native credits accessible from the Android launcher without loading the PWA. */
public final class AboutActivity extends Activity {
    @Override
    protected void onCreate(Bundle savedState) {
        super.onCreate(savedState);
        ScrollView scroll = new ScrollView(this);
        scroll.setFillViewport(true);
        scroll.setBackgroundColor(getColor(R.color.phone_canvas));
        LinearLayout content = new LinearLayout(this);
        content.setOrientation(LinearLayout.VERTICAL);
        content.setGravity(Gravity.CENTER_HORIZONTAL);
        content.setPadding(dp(24), dp(32), dp(24), dp(24));
        scroll.addView(content);

        ImageView logo = new ImageView(this);
        logo.setImageResource(R.mipmap.launcher_legacy);
        logo.setImportantForAccessibility(ImageView.IMPORTANT_FOR_ACCESSIBILITY_NO);
        content.addView(logo, new LinearLayout.LayoutParams(dp(104), dp(104)));
        TextView title = text("ХОД", 34);
        title.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        content.addView(title);
        content.addView(text("APK " + getString(R.string.apk_version), 16));
        TextView author = text("Разработка и оригинальные материалы — GraphGiraffe.", 17);
        author.setPadding(0, dp(20), 0, dp(12));
        content.addView(author);
        addLink(content, "GraphGiraffe", "https://github.com/GraphGiraffe");
        addLink(content, "Сайт ХОД", "https://graphgiraffe.github.io/playroom-hod-test/");
        addLink(content, "Репозиторий паков", "https://github.com/GraphGiraffe/boardgame-playroom-paks");
        Button close = new Button(this);
        close.setText("Закрыть");
        close.setOnClickListener(view -> finish());
        addButton(content, close);
        setContentView(scroll);
    }

    private TextView text(String value, int size) {
        TextView view = new TextView(this);
        view.setText(value);
        view.setTextSize(size);
        view.setTextColor(getColor(R.color.phone_ink));
        view.setGravity(Gravity.CENTER);
        return view;
    }

    private void addLink(LinearLayout content, String label, String url) {
        Button button = new Button(this);
        button.setText(label);
        button.setOnClickListener(view -> {
            try {
                startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url)));
            } catch (ActivityNotFoundException error) {
                Toast.makeText(this, "Не удалось открыть ссылку.", Toast.LENGTH_SHORT).show();
            }
        });
        addButton(content, button);
    }

    private void addButton(LinearLayout content, Button button) {
        button.setAllCaps(false);
        button.setMinimumHeight(dp(48));
        content.addView(button, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }
}
