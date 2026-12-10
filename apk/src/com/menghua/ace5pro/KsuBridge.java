package com.menghua.ace5pro;

import android.os.Handler;
import android.os.Looper;
import android.webkit.JavascriptInterface;

import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.ThreadFactory;

/**
 * 向 WebView 注入 window.ksu 的等价实现。
 *
 * WebUI 前端原本依赖 KernelSU 提供的：
 *   window.ksu.exec(cmd, callbackName)  -> 执行后回调 window[callbackName](errno, stdout, stderr)
 *   window.ksu.moduleInfo()             -> { moduleDir: "..." }
 *
 * 这里用 su 实现同样语义，前端代码零改动。
 */
public final class KsuBridge {

    public static final String MODULE_DIR = "/data/adb/modules/menghua_ace5pro";

    private final MainActivity activity;
    private final ShellExecutor shell;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final ExecutorService pool;

    public KsuBridge(MainActivity activity, ShellExecutor shell) {
        this.activity = activity;
        this.shell = shell;
        this.pool = Executors.newCachedThreadPool(new ThreadFactory() {
            @Override
            public Thread newThread(Runnable r) {
                Thread t = new Thread(r, "ksu-bridge");
                t.setDaemon(true);
                return t;
            }
        });
    }

    /** 对应 window.ksu.exec(cmd, callbackName)。 */
    @JavascriptInterface
    public void exec(final String cmd, final String callbackName) {
        if (cmd == null || callbackName == null) {
            return;
        }
        pool.execute(new Runnable() {
            @Override
            public void run() {
                final ShellExecutor.Result r = shell.exec(cmd);
                main.post(new Runnable() {
                    @Override
                    public void run() {
                        deliver(callbackName, r.code, r.out, r.err);
                    }
                });
            }
        });
    }

    /** 对应 window.ksu.moduleInfo()。 */
    @JavascriptInterface
    public String moduleInfo() {
        return "{\"moduleDir\":\"" + MODULE_DIR + "\"}";
    }

    /** 同步执行（少数场景前端可能直接取返回值）。 */
    @JavascriptInterface
    public String execSync(String cmd) {
        return shell.exec(cmd).out;
    }

    private void deliver(String callbackName, int code, String out, String err) {
        String js = "try{"
                + "var f=window[" + jsStr(callbackName) + "];"
                + "if(typeof f==='function'){f(" + code + "," + jsStr(out) + "," + jsStr(err) + ");}"
                + "}catch(e){}";
        activity.evalJs(js);
    }

    /** 把 Java 字符串安全转成 JS 字面量。 */
    static String jsStr(String s) {
        if (s == null || s.isEmpty()) {
            return "\"\"";
        }
        StringBuilder sb = new StringBuilder(s.length() + 16);
        sb.append('"');
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            switch (c) {
                case '"':
                    sb.append("\\\"");
                    break;
                case '\\':
                    sb.append("\\\\");
                    break;
                case '\n':
                    sb.append("\\n");
                    break;
                case '\r':
                    sb.append("\\r");
                    break;
                case '\t':
                    sb.append("\\t");
                    break;
                case '\u2028':
                    sb.append("\\u2028");
                    break;
                case '\u2029':
                    sb.append("\\u2029");
                    break;
                case '<':
                    sb.append("\\u003c");
                    break;
                case '>':
                    sb.append("\\u003e");
                    break;
                case '&':
                    sb.append("\\u0026");
                    break;
                default:
                    if (c < 0x20) {
                        sb.append(String.format("\\u%04x", (int) c));
                    } else {
                        sb.append(c);
                    }
            }
        }
        sb.append('"');
        return sb.toString();
    }

    public void shutdown() {
        try {
            pool.shutdownNow();
        } catch (Exception ignored) {
        }
    }
}
