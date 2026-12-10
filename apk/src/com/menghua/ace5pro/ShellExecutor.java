package com.menghua.ace5pro;

import android.util.Log;

import java.io.BufferedReader;
import java.io.BufferedWriter;
import java.io.IOException;
import java.io.InputStreamReader;
import java.io.OutputStreamWriter;

/**
 * 持久的 root shell 执行器。
 *
 * 关键设计：
 * - 依次尝试多个 su 路径，避免依赖 PATH（应用进程的 PATH 不一定含 /system/bin）
 * - 记录每次启动失败的具体原因到 logcat，便于排查
 * - 只启动一个 su 进程，所有命令复用
 * - 哨兵字符串分隔输出与退出码，看门狗线程负责超时
 */
public final class ShellExecutor {

    private static final String TAG = "MenghuaShell";
    private static final String MARKER = "__MENGHUA_DONE__";
    private static final long DEFAULT_TIMEOUT_MS = 25000L;

    /** 按优先级依次尝试的 su 位置。 */
    private static final String[] SU_CANDIDATES = {
            "/system/bin/su",           // KernelSU / SukiSU 的兼容层
            "/debug_ramdisk/su",        // Magisk
            "/sbin/su",                 // 老版本 Magisk
            "/data/adb/ksu/bin/su",     // KernelSU 自带
            "/system/xbin/su",          // 传统位置
            "su",                       // 最后才依赖 PATH
    };

    /** 最近一次启动失败的详细信息，供 UI 展示。 */
    public static String lastError = "";

    private Process process;
    private BufferedWriter stdin;
    private BufferedReader stdout;
    private String suPath;
    private final Object lock = new Object();

    public Result exec(String command) {
        return exec(command, DEFAULT_TIMEOUT_MS);
    }

    public Result exec(String command, long timeoutMs) {
        synchronized (lock) {
            if (!ensureShell()) {
                return new Result(-1, "", "root_unavailable");
            }

            final Process p = process;
            final boolean[] finished = new boolean[]{false};

            Thread watchdog = new Thread(new Runnable() {
                @Override
                public void run() {
                    try {
                        Thread.sleep(timeoutMs);
                    } catch (InterruptedException e) {
                        return;
                    }
                    if (!finished[0]) {
                        Log.w(TAG, "命令超时，强杀 shell");
                        try {
                            p.destroy();
                        } catch (Exception ignored) {
                        }
                    }
                }
            });
            watchdog.setDaemon(true);
            watchdog.start();

            try {
                stdin.write("(" + command + ") 2>&1\n");
                stdin.write("echo \"" + MARKER + "${?}\"\n");
                stdin.flush();

                StringBuilder sb = new StringBuilder();
                String line;
                while ((line = stdout.readLine()) != null) {
                    if (line.startsWith(MARKER)) {
                        finished[0] = true;
                        watchdog.interrupt();
                        int code = -1;
                        try {
                            code = Integer.parseInt(line.substring(MARKER.length()).trim());
                        } catch (NumberFormatException ignored) {
                        }
                        return new Result(code, sb.toString(), "");
                    }
                    sb.append(line).append('\n');
                }

                finished[0] = true;
                watchdog.interrupt();
                Log.w(TAG, "shell 意外关闭，输出长度=" + sb.length());
                destroy();
                return new Result(-1, sb.toString(), "shell_closed");

            } catch (Exception e) {
                finished[0] = true;
                watchdog.interrupt();
                Log.e(TAG, "读写 shell 失败: " + e, e);
                destroy();
                String msg = e.getMessage();
                return new Result(-1, "", msg == null ? e.getClass().getSimpleName() : msg);
            }
        }
    }

    /** 检查是否已取得 root。 */
    public boolean checkRoot() {
        Result r = exec("id -u", 15000L);
        Log.i(TAG, "checkRoot: code=" + r.code + " out=" + r.out.trim() + " err=" + r.err);
        return r.code == 0 && "0".equals(r.out.trim());
    }

    private boolean ensureShell() {
        if (process != null && process.isAlive()) {
            return true;
        }

        lastError = "";

        // 已确定过可用路径，优先重用
        if (suPath != null) {
            if (spawn(suPath)) {
                return true;
            }
            suPath = null;
        }

        for (String candidate : SU_CANDIDATES) {
            if (spawn(candidate)) {
                suPath = candidate;
                Log.i(TAG, "使用 su: " + candidate);
                return true;
            }
        }

        Log.e(TAG, "所有 su 路径均不可用");
        return false;
    }

    private boolean spawn(String path) {
        Process p = null;
        try {
            p = new ProcessBuilder(path).redirectErrorStream(false).start();

            BufferedWriter w = new BufferedWriter(new OutputStreamWriter(p.getOutputStream(), "UTF-8"));
            BufferedReader r = new BufferedReader(new InputStreamReader(p.getInputStream(), "UTF-8"));

            // stderr 后台消费，防止管道写满导致 su 阻塞
            final BufferedReader errStream =
                    new BufferedReader(new InputStreamReader(p.getErrorStream(), "UTF-8"));
            Thread errDrain = new Thread(new Runnable() {
                @Override
                public void run() {
                    try {
                        String l;
                        while ((l = errStream.readLine()) != null) {
                            Log.w(TAG, "su stderr: " + l);
                        }
                    } catch (IOException ignored) {
                    }
                }
            });
            errDrain.setDaemon(true);
            errDrain.start();

            process = p;
            stdin = w;
            stdout = r;
            return true;

        } catch (Exception e) {
            String em = path + " -> " + e.getClass().getSimpleName() + ": " + e.getMessage();
            lastError = lastError.isEmpty() ? em : (lastError + "\n" + em);
            Log.w(TAG, "启动失败 " + em);
            if (p != null) {
                try {
                    p.destroy();
                } catch (Exception ignored) {
                }
            }
            return false;
        }
    }

    public void destroy() {
        try {
            if (process != null) {
                process.destroy();
            }
        } catch (Exception ignored) {
        }
        process = null;
        stdin = null;
        stdout = null;
    }

    /** 命令执行结果。 */
    public static final class Result {
        public final int code;
        public final String out;
        public final String err;

        public Result(int code, String out, String err) {
            this.code = code;
            this.out = out == null ? "" : out;
            this.err = err == null ? "" : err;
        }
    }
}
