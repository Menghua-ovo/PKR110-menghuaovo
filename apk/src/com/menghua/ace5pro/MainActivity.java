package com.menghua.ace5pro;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.Intent;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowInsets;
import android.webkit.ValueCallback;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.TextView;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.util.HashMap;
import java.util.Map;

/**
 * 梦华 Ace 5 Pro 工具箱 —— APK 外壳。
 *
 * 职责：
 *   1. 检查 root
 *   2. 把模块的 webroot 复制到应用私有目录（绕过 SELinux）
 *   3. 用 WebView 加载，注入 window.ksu 的等价实现
 *   4. 处理系统栏 insets、返回键、外链
 *
 * 不修改模块任何文件，所有实际执行仍由模块的 webui.sh 完成。
 */
public final class MainActivity extends Activity {

    private static final String ASSET_HOST = "appassets.local";
    private static final String START_URL = "https://" + ASSET_HOST + "/index.html";

    private FrameLayout root;
    private WebView webView;
    private final ShellExecutor shell = new ShellExecutor();
    private KsuBridge bridge;
    private File webrootDir;

    private int lastTop = -1;
    private int lastBottom = -1;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        webrootDir = new File(getFilesDir(), "webroot");
        root = new FrameLayout(this);
        root.setBackgroundColor(Color.parseColor("#F7F7FA"));
        setContentView(root);

        showLoading();
        prepareAsync();
    }

    // ==================== 启动流程 ====================

    private void prepareAsync() {
        Thread t = new Thread(new Runnable() {
            @Override
            public void run() {
                prepareBlocking();
            }
        }, "prepare");
        t.setDaemon(true);
        t.start();
    }

    private void prepareBlocking() {
        if (!shell.checkRoot()) {
            ShellExecutor.Result probe = shell.exec("id -u", 15000L);
            postError("未取得 root 权限\n\n"
                    + "请在弹出的授权窗口中允许本应用\n"
                    + "（KernelSU / SukiSU / Magisk）\n\n"
                    + "诊断信息：\ncode=" + probe.code + "\n"
                    + "out=" + (probe.out.trim().isEmpty() ? "(空)" : probe.out.trim()) + "\n"
                    + "err=" + (probe.err.isEmpty() ? "(空)" : probe.err)
                    + "\n\nspawn:\n"
                    + (ShellExecutor.lastError.isEmpty() ? "(无)" : ShellExecutor.lastError));
            return;
        }

        ShellExecutor.Result dirCheck =
                shell.exec("test -d " + KsuBridge.MODULE_DIR + "/webroot && echo __YES__");
        if (!dirCheck.out.contains("__YES__")) {
            postError("未检测到模块\n\n请先刷入「梦华 Ace 5 Pro 工具箱」模块\n再打开本应用");
            return;
        }

        deleteRecursive(webrootDir);
        if (!webrootDir.isDirectory() && !webrootDir.mkdirs()) {
            postError("无法创建资源目录");
            return;
        }

        String dst = webrootDir.getAbsolutePath();
        // 以 root 复制后必须把属主改回本应用，否则 700 权限下应用自己读不到
        int uid = android.os.Process.myUid();
        ShellExecutor.Result cp = shell.exec(
                "cp -rf " + KsuBridge.MODULE_DIR + "/webroot/. '" + dst + "'"
                        + " && chown -R " + uid + ":" + uid + " '" + dst + "'"
                        + " && chmod -R 700 '" + dst + "'"
                        + " && echo __COPIED__");
        if (!cp.out.contains("__COPIED__")) {
            String detail = cp.out.trim();
            if (detail.isEmpty()) {
                detail = cp.err.trim();
            }
            if (detail.isEmpty()) {
                detail = "未知错误";
            }
            postError("复制 WebUI 资源失败\n\n" + detail);
            return;
        }

        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                showWebView();
            }
        });
    }

    private void postError(final String message) {
        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                showError(message);
            }
        });
    }

    // ==================== WebView ====================

    @SuppressLint({"SetJavaScriptEnabled", "AddJavascriptInterface"})
    private void showWebView() {
        if (webView != null) {
            return;
        }

        webView = new WebView(this);
        webView.setLayoutParams(new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        webView.setBackgroundColor(Color.parseColor("#F7F7FA"));

        WebSettings s = webView.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setSupportZoom(false);
        s.setBuiltInZoomControls(false);
        s.setTextZoom(100);
        s.setCacheMode(WebSettings.LOAD_NO_CACHE);
        s.setMediaPlaybackRequiresUserGesture(true);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        }

        bridge = new KsuBridge(this, shell);
        webView.addJavascriptInterface(bridge, "ksu");

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                return serveLocal(request.getUrl());
            }

            @Override
            @SuppressWarnings("deprecation")
            public WebResourceResponse shouldInterceptRequest(WebView view, String url) {
                return serveLocal(Uri.parse(url));
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return handleUrl(request.getUrl());
            }

            @Override
            @SuppressWarnings("deprecation")
            public boolean shouldOverrideUrlLoading(WebView view, String url) {
                return handleUrl(Uri.parse(url));
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                applyInsets();
            }
        });

        webView.setOnApplyWindowInsetsListener(new View.OnApplyWindowInsetsListener() {
            @Override
            public WindowInsets onApplyWindowInsets(View v, WindowInsets insets) {
                updateInsets(insets);
                return insets;
            }
        });

        root.removeAllViews();
        root.addView(webView);
        webView.loadUrl(START_URL);
        applyInsets();
    }

    /** 把请求映射到应用私有目录里的 webroot 文件。 */
    private WebResourceResponse serveLocal(Uri uri) {
        if (uri == null) {
            return null;
        }
        if (!ASSET_HOST.equals(uri.getHost())) {
            return null;
        }

        String path = uri.getPath();
        if (path == null || path.isEmpty() || "/".equals(path)) {
            path = "/index.html";
        }
        if (path.contains("..")) {
            return notFound();
        }

        File f = new File(webrootDir, path.substring(1));
        if (!f.isFile()) {
            // 返回空 404，避免 WebView 去真实解析 appassets.local
            return notFound();
        }

        try {
            String abs = f.getCanonicalPath();
            if (!abs.startsWith(webrootDir.getCanonicalPath())) {
                return notFound();
            }
            Map<String, String> headers = new HashMap<String, String>();
            headers.put("Cache-Control", "no-store");
            return new WebResourceResponse(
                    mimeOf(path), "UTF-8", 200, "OK", headers, new FileInputStream(f));
        } catch (Exception e) {
            return notFound();
        }
    }

    private static WebResourceResponse notFound() {
        Map<String, String> headers = new HashMap<String, String>();
        headers.put("Cache-Control", "no-store");
        byte[] body = "<meta charset='utf-8'><body style='font:14px sans-serif;color:#6B6B70;padding:24px'>"
                .concat("<b>资源缺失</b><br><br>未找到请求的 WebUI 文件。<br>")
                .concat("请确认模块已正确安装，然后重启本应用。")
                .getBytes();
        return new WebResourceResponse("text/html", "UTF-8", 404, "Not Found",
                headers, new ByteArrayInputStream(body));
    }

    private static String mimeOf(String path) {
        String p = path.toLowerCase();
        if (p.endsWith(".html") || p.endsWith(".htm")) return "text/html";
        if (p.endsWith(".js")) return "application/javascript";
        if (p.endsWith(".css")) return "text/css";
        if (p.endsWith(".json")) return "application/json";
        if (p.endsWith(".svg")) return "image/svg+xml";
        if (p.endsWith(".png")) return "image/png";
        if (p.endsWith(".jpg") || p.endsWith(".jpeg")) return "image/jpeg";
        if (p.endsWith(".webp")) return "image/webp";
        if (p.endsWith(".woff2")) return "font/woff2";
        return "application/octet-stream";
    }

    /** 站内链接交给 WebView，站外链接跳浏览器。 */
    private boolean handleUrl(Uri uri) {
        if (uri == null) {
            return false;
        }
        String host = uri.getHost();
        String scheme = uri.getScheme();
        if (ASSET_HOST.equals(host)) {
            return false;
        }
        // KSU 的 insets.css 在 APK 里由原生注入替代，直接吞掉
        if (host != null && host.contains("kernelsu.org")) {
            return true;
        }
        if ("http".equals(scheme) || "https".equals(scheme)) {
            try {
                startActivity(new Intent(Intent.ACTION_VIEW, uri));
            } catch (Exception ignored) {
            }
            return true;
        }
        return true;
    }

    // ==================== 系统栏 insets ====================

    private void applyInsets() {
        if (webView != null) {
            webView.requestApplyInsets();
        }
    }

    private void updateInsets(WindowInsets insets) {
        int top;
        int bottom;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            android.graphics.Insets sb = insets.getInsets(
                    WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
            top = sb.top;
            bottom = sb.bottom;
        } else {
            top = insets.getSystemWindowInsetTop();
            bottom = insets.getSystemWindowInsetBottom();
        }
        if (top == lastTop && bottom == lastBottom) {
            return;
        }
        lastTop = top;
        lastBottom = bottom;
        evalJs("(function(){var r=document.documentElement.style;"
                + "r.setProperty('--window-inset-top','" + top + "px');"
                + "r.setProperty('--window-inset-bottom','" + bottom + "px');"
                + "})();");
    }

    // ==================== 状态界面 ====================

    private void showLoading() {
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setGravity(Gravity.CENTER);
        box.setLayoutParams(new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        box.addView(new ProgressBar(this));

        TextView tv = new TextView(this);
        tv.setText("正在启动…");
        tv.setTextColor(Color.parseColor("#6B6B70"));
        tv.setTextSize(14f);
        LinearLayout.LayoutParams tlp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        tlp.topMargin = dp(16);
        box.addView(tv, tlp);

        root.removeAllViews();
        root.addView(box);
    }

    private void showError(String message) {
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setGravity(Gravity.CENTER);
        box.setPadding(dp(32), dp(32), dp(32), dp(32));
        box.setLayoutParams(new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        TextView title = new TextView(this);
        title.setText("无法启动");
        title.setTextSize(20f);
        title.setTextColor(Color.parseColor("#1F1F22"));
        box.addView(title);

        TextView body = new TextView(this);
        body.setText(message);
        body.setTextSize(14f);
        body.setTextColor(Color.parseColor("#6B6B70"));
        body.setLineSpacing(dp(4), 1f);
        LinearLayout.LayoutParams blp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        blp.topMargin = dp(16);
        box.addView(body, blp);

        TextView btn = new TextView(this);
        btn.setText("重试");
        btn.setTextSize(15f);
        btn.setTextColor(Color.WHITE);
        btn.setGravity(Gravity.CENTER);
        btn.setBackgroundColor(Color.parseColor("#2F6BFF"));
        btn.setPadding(dp(28), dp(12), dp(28), dp(12));
        btn.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                showLoading();
                prepareAsync();
            }
        });
        LinearLayout.LayoutParams btnLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        btnLp.topMargin = dp(28);
        box.addView(btn, btnLp);

        root.removeAllViews();
        root.addView(box);
    }

    private int dp(int v) {
        return (int) (getResources().getDisplayMetrics().density * v + 0.5f);
    }

    // ==================== 生命周期 ====================

    void evalJs(String js) {
        if (webView == null) {
            return;
        }
        try {
            webView.evaluateJavascript(js, null);
        } catch (Exception ignored) {
        }
    }

    @Override
    public void onBackPressed() {
        if (webView == null) {
            super.onBackPressed();
            return;
        }
        String probe = "(function(){"
                + "var l=document.querySelector('.mx-sheet-layer.is-open');"
                + "if(l){var d=l.querySelector('[data-close]');if(d){d.click();return 'closed';}}"
                + "var m=document.querySelector('.csv-modal-backdrop:not([hidden])');"
                + "if(m){var b=m.querySelector('[data-close],.mx-sheet__close,.mx-btn');"
                + "if(b){b.click();return 'closed';}}"
                + "if(window.history.length>1){history.back();return 'back';}"
                + "return 'exit';"
                + "})()";
        try {
            webView.evaluateJavascript(probe, new ValueCallback<String>() {
                @Override
                public void onReceiveValue(String value) {
                    if (value != null && (value.contains("closed") || value.contains("back"))) {
                        return;
                    }
                    finish();
                }
            });
        } catch (Exception e) {
            finish();
        }
    }

    @Override
    protected void onDestroy() {
        if (bridge != null) {
            bridge.shutdown();
        }
        if (webView != null) {
            try {
                root.removeView(webView);
                webView.removeJavascriptInterface("ksu");
                webView.stopLoading();
                webView.destroy();
            } catch (Exception ignored) {
            }
            webView = null;
        }
        shell.destroy();
        super.onDestroy();
    }

    // ==================== 工具 ====================

    private static void deleteRecursive(File f) {
        if (f == null || !f.exists()) {
            return;
        }
        File[] children = f.listFiles();
        if (children != null) {
            for (File c : children) {
                deleteRecursive(c);
            }
        }
        //noinspection ResultOfMethodCallIgnored
        f.delete();
    }
}
