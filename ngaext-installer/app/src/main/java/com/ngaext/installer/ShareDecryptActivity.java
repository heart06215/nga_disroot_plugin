package com.ngaext.installer;

import android.app.Activity;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** 可选的免改包分享转译窗口（默认关闭，仅在安装器设置开关开启后出现在系统分享菜单）。 */
public class ShareDecryptActivity extends Activity {

    private final Handler ui = new Handler(Looper.getMainLooper());
    private TextView bodyView;
    private String lastText = "";

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setPadding(36, 42, 36, 36);
        root.setBackgroundColor(0xFFFBF7F0);

        TextView title = new TextView(this);
        title.setText("NGA 免改包转译");
        title.setTextSize(22);
        title.setTypeface(android.graphics.Typeface.DEFAULT_BOLD);
        title.setTextColor(0xFF2F271C);

        ScrollView scroll = new ScrollView(this);
        bodyView = new TextView(this);
        bodyView.setText("正在识别分享内容…");
        bodyView.setTextSize(16);
        bodyView.setTextColor(0xFF33291C);
        bodyView.setTextIsSelectable(true);
        bodyView.setPadding(0, 20, 0, 20);
        scroll.addView(bodyView);

        LinearLayout actions = new LinearLayout(this);
        actions.setOrientation(LinearLayout.HORIZONTAL);
        Button copyBtn = new Button(this);
        copyBtn.setText("复制结果");
        copyBtn.setAllCaps(false);
        copyBtn.setTextSize(16);
        copyBtn.setOnClickListener(v -> {
            ClipboardManager cm = (ClipboardManager) getSystemService(CLIPBOARD_SERVICE);
            if (cm != null) {
                cm.setPrimaryClip(ClipData.newPlainText("ngaext", lastText.isEmpty() ? bodyView.getText() : lastText));
                Toast.makeText(this, "已复制到剪贴板", Toast.LENGTH_SHORT).show();
            }
        });
        Button closeBtn = new Button(this);
        closeBtn.setText("关闭");
        closeBtn.setAllCaps(false);
        closeBtn.setTextSize(16);
        closeBtn.setOnClickListener(v -> finish());
        LinearLayout.LayoutParams half = new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f);
        actions.addView(copyBtn, half);
        actions.addView(closeBtn, half);

        root.addView(title);
        root.addView(scroll, new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f));
        root.addView(actions);
        setContentView(root);

        String input = extractInput(getIntent());
        if (input == null || input.trim().isEmpty()) {
            bodyView.setText("未收到文本内容。请从 NGA 选中链接后点击「分享 → NGA 免改包转译」。");
            return;
        }
        processInput(input);
    }

    private String extractInput(Intent intent) {
        if (intent != null && Intent.ACTION_SEND.equals(intent.getAction())) {
            CharSequence t = intent.getCharSequenceExtra(Intent.EXTRA_TEXT);
            if (t != null) return t.toString();
        }
        try {
            ClipboardManager cm = (ClipboardManager) getSystemService(CLIPBOARD_SERVICE);
            if (cm != null && cm.hasPrimaryClip() && cm.getPrimaryClip().getItemCount() > 0) {
                CharSequence c = cm.getPrimaryClip().getItemAt(0).getText();
                if (c != null) return c.toString();
            }
        } catch (Throwable ignored) {
        }
        return "";
    }

    private void processInput(String input) {
        Matcher plainM = Pattern.compile(
                "https?://(rentry\\.co|rentry\\.org|pastebin\\.com|dpaste\\.org|dpaste\\.com|paste\\.rs|paste\\.ee)/([A-Za-z0-9_/-]{3,40})",
                Pattern.CASE_INSENSITIVE).matcher(input);
        if (plainM.find()) {
            String host = plainM.group(1).toLowerCase(Locale.ROOT);
            String path = plainM.group(2);
            String rawUrl = toRawUrl(host, path);
            fetchAsync(rawUrl, host);
            return;
        }

        Matcher noteM = Pattern.compile("https?://notes\\.henr\\.ee/([A-Za-z0-9_-]{3,64})",
                Pattern.CASE_INSENSITIVE).matcher(input);
        if (noteM.find()) {
            fetchAsync("https://notes.henr.ee/api/fetch/" + noteM.group(1), "notes.henr.ee");
            return;
        }

        Matcher urlM = Pattern.compile("https?://\\S+", Pattern.CASE_INSENSITIVE).matcher(input);
        if (urlM.find()) {
            String found = urlM.group(0);
            lastText = found;
            bodyView.setText("已识别到加密外链：\n\n" + found
                    + "\n\n免改包分享模式当前仅直接拉取公开粘贴板与笔记原文；"
                    + "加密链接请使用「一键安装 NGA 插件」在帖子内本地解密，或点下方复制后用浏览器打开。");
            Button openBtn = new Button(this);
            openBtn.setText("用浏览器打开");
            openBtn.setAllCaps(false);
            openBtn.setOnClickListener(v -> {
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(found)));
                } catch (Throwable ignored) {
                }
            });
            ((LinearLayout) bodyView.getParent().getParent()).addView(openBtn, 1);
            return;
        }

        lastText = input;
        bodyView.setText("未识别到支持的链接，原始内容：\n\n" + input);
    }

    private static String toRawUrl(String host, String path) {
        while (path.endsWith("/")) path = path.substring(0, path.length() - 1);
        if (host.equals("rentry.co") || host.equals("rentry.org")) {
            return "https://" + host + "/" + (path.endsWith("/raw") ? path : (path + "/raw"));
        }
        if (host.equals("pastebin.com")) {
            return "https://pastebin.com/" + (path.startsWith("raw/") ? path : ("raw/" + path));
        }
        if (host.equals("dpaste.org")) {
            return "https://dpaste.org/" + (path.endsWith("/raw") ? path : (path + "/raw"));
        }
        if (host.equals("dpaste.com")) {
            return "https://dpaste.com/" + (path.endsWith(".txt") ? path : (path + ".txt"));
        }
        if (host.equals("paste.ee")) {
            return "https://paste.ee/" + (path.startsWith("p/") ? ("r/" + path.substring(2)) : path);
        }
        return "https://" + host + "/" + path;
    }

    private void fetchAsync(String urlStr, String host) {
        bodyView.setText("正在读取 " + host + " …");
        new Thread(() -> {
            HttpURLConnection c = null;
            try {
                c = (HttpURLConnection) new URL(urlStr).openConnection();
                c.setConnectTimeout(12000);
                c.setReadTimeout(20000);
                c.setRequestProperty("Accept", "text/plain,application/json,*/*");
                int code = c.getResponseCode();
                if (code != 200) throw new IllegalStateException("HTTP " + code);
                try (InputStream is = c.getInputStream();
                     ByteArrayOutputStream out = new ByteArrayOutputStream()) {
                    byte[] buf = new byte[8192];
                    int n;
                    while ((n = is.read(buf)) > 0) {
                        if (out.size() + n > 4 * 1024 * 1024) throw new IllegalStateException("内容过大");
                        out.write(buf, 0, n);
                    }
                    String text = new String(out.toByteArray(), StandardCharsets.UTF_8);
                    lastText = text;
                    ui.post(() -> bodyView.setText(text));
                }
            } catch (Throwable t) {
                String msg = String.valueOf(t.getMessage() == null ? t : t.getMessage());
                ui.post(() -> bodyView.setText("读取失败：" + msg));
            } finally {
                if (c != null) c.disconnect();
            }
        }, "share-fetch").start();
    }
}
