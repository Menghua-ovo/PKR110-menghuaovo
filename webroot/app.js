/* 梦华 Ace 5 Pro 工具箱 MIUIX WebUI 前端控制逻辑 */
(function () {
  "use strict";

  var DEFAULT_MODULE_DIR = "/data/adb/modules/menghua_ace5pro";
  var POLL_MS = 2500;
  var OP_TIMEOUT_MS = 25000;
  var CSV_NAME_RE = /^menghua_ace5pro-run-[0-9]{1,20}\.csv(\.gz)?$/;
  var UI_STYLE_KEY = "mht_ui_style";
  var UI_THEME_KEY = "mht_theme";
  var UI_STYLE_LABELS = { miuix: "MIUIX", material: "Material 3" };
  var UI_STYLE_ORDER = ["miuix", "material"];
  var ACCENT_KEY = "mht_accent";
  var ACCENT_DEFAULT = "#3482ff";

  function $(id) { return document.getElementById(id); }

  // 安全的 addEventListener：元素缺失只告警不抛错，避免单点缺失阻断后续事件绑定
  function onEl(id, ev, fn, opts) {
    var el = typeof id === "string" ? $(id) : id;
    if (!el) { console.warn("[bind] 缺少元素 #" + id + " ,已跳过 " + ev); return null; }
    el.addEventListener(ev, fn, opts);
    return el;
  }

  var PROTO_MAP = {
    "0": "未接入",
    "1": "USB SDP",
    "2": "USB CDP",
    "4": "DCP 5V",
    "6": "PD (不接管)",
    "8": "PPS",
    "14": "SVOOC (不接管)",
    "15": "UFCS"
  };

  var PHASE_MAP = {
    engaged:      { text: "控充接管", cls: "ok" },
    cv_only:      { text: "CV 只降不升", cls: "ok" },
    terminated:   { text: "满充待拔线", cls: "ok" },
    done_full:    { text: "满充待拔线", cls: "ok" },
    waiting_plug: { text: "等待插电", cls: "" },
    boot_delay:   { text: "启动缓冲", cls: "warn" },
    hard_red:     { text: "红线降流", cls: "warn" },
    emerg:        { text: "急降保护", cls: "warn" },
    bus_drop:     { text: "掉 5V 释放", cls: "warn" },
    drop_latched: { text: "掉 5V 熔断", cls: "warn" },
    high_temp:    { text: "高温交还原厂", cls: "warn" },
    bypass:       { text: "系统旁路供电", cls: "warn" },
    unsupported:  { text: "协议旁路", cls: "offline" },
    no_cap:       { text: "功率未知旁路", cls: "offline" },
    failsafe:     { text: "FAILSAFE 锁存", cls: "danger" },
    stopped:      { text: "服务已停用", cls: "offline" },
    idle:         { text: "待机", cls: "offline" }
  };

  var ERR_MAP = {
    menghua_ace5pro_not_loaded: "PKR110 内核模块未加载",
    invalid_temp_bounds: "高温退回阈值无效：需满足 30°C ≤ 恢复 < 退回 ≤ 50°C",
    invalid_value: "参数超出安全校验范围，请检查输入",
    fv_lt_setpoint: "FV 节点上限 FV_TARGET 不能小于恒压目标 SETPOINT",
    pps_sp_needs_ladder: "关闭阶梯钩子前，请先将 PPS_SETPOINT 降至 ≤4490mV",
    write_failed: "写入配置或节点失败",
    lock_busy: "配置文件正被占用，请稍后重试",
    not_found: "目标文件不存在",
    invalid_filename: "无效的记录文件名",
    csv_in_use: "当前记录正在写入中，请先停止充电接管后再删除",
    delete_failed: "删除记录文件失败",
    mkdir_failed: "创建 Download 导出目录失败",
    copy_failed: "导出复制失败",
    no_ksu: "未检测到 KernelSU WebUI 环境",
    unknown_key: "未知配置键名",
    invalid_arg: "命令参数无效",
    unknown_cmd: "未知后端命令",
    missing_common_sh: "缺少公共库 lib/menghua_ace5pro_common.sh，模块文件可能不完整",
    timeout: "命令执行超时，请稍后重试",
    all_protocols_disabled: "至少保留一种快充协议，不能同时关闭 UFCS / VOOC / PPS",
    use_set_conf: "请通过配置开关修改内核钩子，禁止直接启用内核节点",
    controller_running: "充电中请先停止接管"
  };

  var CSV_SERIES_META = [
    { key: "power",   label: "功率", unit: "W",  color: "var(--mx-primary)", dec: 1 },
    { key: "current", label: "电流", unit: "mA", color: "var(--mx-curr)",    dec: 0 },
    { key: "temp",    label: "温度", unit: "°C", color: "var(--mx-amber)",   dec: 1 },
    { key: "soc",     label: "SOC",  unit: "%",  color: "var(--mx-soc)",     dec: 0 },
    { key: "vbat",    label: "电压", unit: "V",  color: "var(--mx-green)",   dec: 3 }
  ];

  // Tab 2 全部表单字段统一定义：[confKey, inputId, label, scale, defaultVal, isHv]
  var FORM_FIELDS = [
    ["THERMAL_TARGET",          "inThermalTarget",    "目标平衡温度",             10, 500,   false],
    ["DERATE_FLOOR_MA",         "inThermalFloor",     "温控最低电流",             1,  910,   false],
    ["ENGAGE_MAX_TEMP",         "inEngageMaxTemp",    "退回阈值 MAX_TEMP",        10, 500,   false],
    ["ENGAGE_RESUME_TEMP",      "inEngageResumeTemp", "恢复阈值 RESUME_TEMP",     10, 480,   false],
    ["CAP_MAX",                 "inCapMax",           "CAP_MAX",                 1,  13700, false],
    ["PPS_CAP_MAX",             "inPpsCapMax",        "PPS_CAP_MAX",             1,  5000,  false],
    ["SOC_CV_ONLY",             "inSocCv",            "SOC_CV_ONLY",             1,  85,    false],
    ["VBAT_CV_ONLY",            "inVbatCv",           "VBAT_CV_ONLY",            1,  4560,  false],
    ["MAX_REENGAGE",            "inMaxReengage",      "MAX_REENGAGE",            1,  3,     false],
    ["KP",                      "inKp",               "KP",                      1,  2,     false],
    ["KI",                      "inKi",               "KI",                      1,  1,     false],
    ["KD",                      "inKd",               "KD",                      1,  6,     false],
    ["TERM_CURR",               "inTermCurr",         "TERM_CURR",               1,  1100,  false],
    ["TERM_SOC",                "inTermSoc",          "TERM_SOC",                1,  100,   false],
    ["FULL_HOOK_MAX_TEMP",      "inFullHookTemp",     "FULL_HOOK_MAX_TEMP",      10, 500,   false],
    ["LADDER_MV_MARGIN",        "inLadderMargin",     "LADDER_MV_MARGIN",        1,  15,    false],
    ["RAMP_COARSE_MA",          "inRampCoarse",       "RAMP_COARSE_MA",          1,  500,   false],
    ["RAMP_COARSE_BELOW_PCT",   "inRampPct",          "RAMP_COARSE_BELOW_PCT",   1,  85,    false],
    ["TERM_COUNT",              "inTermCount",        "TERM_COUNT",              1,  3,     false],
    ["GAUGE_RATE",              "inGaugeRate",        "GAUGE_RATE",              1,  1000,  false],
    ["VOTABLE_DIV",             "inVotableDiv",       "VOTABLE_DIV",             1,  1,     false],
    ["SETPOINT",                "inSetpoint",         "SETPOINT",                1,  4560,  true],
    ["PPS_SETPOINT",            "inPpsSetpoint",      "PPS_SETPOINT",            1,  4550,  true],
    ["FV_TARGET",               "inFvTarget",         "FV_TARGET",               1,  4560,  true],
    ["WARN_ZONE",               "inWarnZone",         "WARN_ZONE",               1,  4500,  true],
    ["STOP_ZONE",               "inStopZone",         "STOP_ZONE",               1,  4530,  true],
    ["VOLT_MAX",                "inVoltMax",          "VOLT_MAX",                1,  4565,  true],
    ["HARD_RED",                "inHardRed",          "HARD_RED",                1,  4570,  true],
    ["FAILSAFE",                "inFailsafe",         "FAILSAFE",                1,  4575,  true],
    ["FAILSAFE_HOLD_TICKS",     "inFsHold",           "FAILSAFE_HOLD_TICKS",     1,  3,     true],
    ["FAILSAFE_RECOVER_MV",     "inFsRecover",        "FAILSAFE_RECOVER_MV",     1,  4200,  true],
    ["BRIGHT_SCREEN_CAP_MAX",   "inBrightCapMax",     "亮屏上限",                1,  8000, false],
    ["SCREEN_OFF_CAP_MAX",      "inScreenOffCap",     "息屏上限",                1,  13700, false],
    ["GAUGE_SHUTDOWN_VOLTAGE",  "inShutdownVolt",     "软件关机电压",            1,  2800, false],
    ["GAUGE_TERM_VOLTAGE",      "inTermVolt",         "电量计截止电压",          1,  2800, false]
  ];

  var NOTE_EVENT_MAP = {
    BUS_DROP:          "掉 5V 释放",
    HARD_RED:          "硬红线降流",
    EMERG:             "急降保护",
    FAILSAFE:          "FAILSAFE 过压锁存",
    FAILSAFE_HOLD:     "FAILSAFE 锁存保持",
    FAILSAFE_RECOVER:  "FAILSAFE 解锁恢复",
    CV_ONLY:           "进入 CV 只降不升",
    TIMER_START:       "开始 Timer Reset",
    TIMER_DONE:        "Timer Reset 完成",
    TIMER_RESET:       "触发 Timer Reset",
    PROTO_LOST:        "协议掉线重协商",
    LADDER_DEAD:       "阶梯钩子停写",
    LADDER_NOHOOK:     "阶梯钩子未注册",
    DONE_FULL_RESUME:  "电量回落恢复接管",
    REENGAGE:          "重新接管",
    "RE-ENGAGE":       "重新接管",
    HIGH_TEMP_RELEASE: "高温退回原厂",
    HIGH_TEMP_HOLD:    "高温保持",
    HIGH_TEMP_RESUME:  "高温恢复",
    TERMINATE:         "满充终止",
    ENGAGE:            "开始接管"
  };

  var state = {
    appNames: {},
    tab: "overview",
    status: null,
    formBaseline: null,
    dirty: false,
    hvUnlocked: false,
    logFilter: "all",
    rawLogs: "",
    csvLoaded: false,
    csvLoading: false,
    csvPoints: [],
    csvDetail: null,
    csvSeries: { power: true, current: true, temp: true, soc: false, vbat: false },
    csvScrubIdx: null,
    touchCustomOpen: false,
    volumeCustomOpen: false,
    zramCustomOpen: false,
    zramAlgoSig: "",
    liveBuf: [],
    healthOpen: false,
    busy: false
  };

  // 实时曲线：每 POLL_MS 采一点，保留最近 10 分钟（240 点）
  var LIVE_MAX = 240;

  var csvDetailPlot = null;
  var scrubX = 0, scrubPending = false;
  var csvScrubbing = false;
  var csvScrubEls = null;
  var csvReadoutEls = null;
  var csvSheetBusy = false;
  var csvSheetTimer = null;

  var moduleDir = resolveModuleDir();
  var cbSeq = 0;
  var toastTimer = null;
  var polling = false;
  var statusGen = 0;
  var mutationGen = 0;
  var csvLoadGen = 0;
  var mutationQueue = Promise.resolve();
  var modalCallback = null;
  var lastNoticeKey = null;
  var lastCsvListKey = null;

  function dSvgRect(svg) { try { return svg.getBoundingClientRect(); } catch (e) { return { left: 0, width: 0 }; } }

  function hasKsu() {
    return !!(window.ksu && typeof window.ksu.exec === "function");
  }

  function isSafeDir(dir) {
    return typeof dir === "string" && dir.length > 0 && dir.length <= 200 &&
      dir.charAt(0) === "/" && dir.indexOf("..") < 0 && /^\/[A-Za-z0-9_.\/-]+$/.test(dir);
  }

  function isValidCsvName(name) {
    return typeof name === "string" && CSV_NAME_RE.test(name);
  }

  function resolveModuleDir() {
    var dir = "";
    try {
      if (window.ksu && typeof window.ksu.moduleInfo === "function") {
        var info = window.ksu.moduleInfo();
        if (info && typeof info === "object") {
          dir = info.moduleDir || info.dir || info.path || "";
        } else if (typeof info === "string") {
          var m = info.match(/"moduleDir"\s*:\s*"([^"]+)"/);
          if (m) dir = m[1];
        }
      }
    } catch (e) { dir = ""; }
    return isSafeDir(dir) ? dir : DEFAULT_MODULE_DIR;
  }

  function execAsync(cmd, timeoutMs) {
    timeoutMs = timeoutMs || OP_TIMEOUT_MS;
    return new Promise(function (resolve) {
      if (!hasKsu()) {
        resolve({ code: -1, out: "", err: "no_ksu" });
        return;
      }
      var name = "__menghua_ace5pro_cb_" + (++cbSeq) + "_" + Date.now();
      var done = false;
      var timer = setTimeout(function () { finish(-2, "", "timeout"); }, timeoutMs);

      function finish(code, out, err) {
        if (done) return;
        done = true;
        clearTimeout(timer);
        try { delete window[name]; } catch (e) { window[name] = undefined; }
        var numCode = (code === null || code === undefined || code === "") ? -1 : Number(code);
        if (!isFinite(numCode)) numCode = -1;
        resolve({
          code: numCode,
          out: out == null ? "" : String(out),
          err: err == null ? "" : String(err)
        });
      }

      window[name] = function (a, b, c) {
        if (a && typeof a === "object") finish(a.errno, a.stdout, a.stderr);
        else finish(a, b, c);
      };

      try {
        var ret = window.ksu.exec(cmd, name);
        if (ret && typeof ret.then === "function") {
          ret.then(function (r) {
            if (r && typeof r === "object") finish(r.errno, r.stdout, r.stderr);
            else finish(0, r, "");
          })["catch"](function (e) { finish(-1, "", String(e)); });
        }
      } catch (e) {
        try {
          var out = window.ksu.exec(cmd);
          if (out && typeof out.then === "function") {
            out.then(function (r) {
              if (r && typeof r === "object") finish(r.errno, r.stdout, r.stderr);
              else finish(0, r, "");
            })["catch"](function (e2) { finish(-1, "", String(e2)); });
          } else {
            finish(0, String(out == null ? "" : out), "");
          }
        } catch (e2) {
          finish(-1, "", String((e2 && e2.message) || e2));
        }
      }
    });
  }

  function sh(args) {
    return "sh " + moduleDir + "/bin/menghua_ace5pro_webui.sh " + args;
  }

  // 串行化所有写配置/节点/删除类操作，避免快速连点导致并发写竞争
  function enqueueMutation(fn) {
    var next = mutationQueue.then(fn, fn).then(undefined, function (err) {
      console.error("[mutation]", err);
    });
    mutationQueue = next;
    return next;
  }

  function parseKV(text) {
    var out = {};
    var bodySplit = String(text || "").split(/\r?\n---BEGIN---(?:\r?\n|$)/);
    var head = bodySplit[0];
    var lines = head.split(/\r?\n/);
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i];
      var eq = line.indexOf("=");
      if (eq <= 0) continue;
      var k = line.slice(0, eq).trim();
      if (!/^[A-Z][A-Z0-9_]*$/.test(k)) continue;
      out[k] = line.slice(eq + 1).trim();
    }
    if (bodySplit.length > 1) out._BODY = bodySplit.slice(1).join("\n---BEGIN---\n");
    return out;
  }

  function isCmdOk(res, kv) {
    return !!(res && res.code === 0 && kv && kv.RESULT === "ok");
  }

  function num(v, fallback) {
    if (v === "" || v === null || v === undefined) return fallback !== undefined ? fallback : 0;
    var n = Number(v);
    return isFinite(n) ? n : (fallback !== undefined ? fallback : 0);
  }

  function valOr(v, fallback) {
    return (v !== undefined && v !== null && v !== "") ? v : fallback;
  }

  function readNumInput(id, label, scale) {
    var el = $(id);
    if (!el) return null;
    var raw = String(el.value || "").trim();
    if (!raw) {
      toast("请填写有效数值: " + label);
      return null;
    }
    var n = Number(raw);
    if (!isFinite(n)) {
      toast("数值格式无效: " + label);
      return null;
    }
    // 前端先按 min/max 预校验，避免无效值下发后端
    var mn = el.min !== "" ? Number(el.min) : NaN;
    var mx = el.max !== "" ? Number(el.max) : NaN;
    if (isFinite(mn) && n < mn) { toast(label + " 不能小于 " + el.min); try { el.focus(); } catch (e) {} return null; }
    if (isFinite(mx) && n > mx) { toast(label + " 不能大于 " + el.max); try { el.focus(); } catch (e) {} return null; }
    var val = Math.round(n * (scale || 1));
    if (!isFinite(val) || val < 0 || val > 1e9) {
      toast("数值超出允许范围: " + label);
      return null;
    }
    return val;
  }

  function setBusy(on) {
    state.busy = !!on;
    var bar = $("busyBar");
    if (bar) bar.hidden = !on;
  }

  function toast(msg) {
    var el = $("toast");
    if (!el) return;
    el.textContent = msg;
    el.classList.add("show");
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.classList.remove("show"); }, 2800);
  }

  function syncScrollLock() {
    var bd = $("csvModalBackdrop");
    var mb = $("modalBackdrop");
    var shLayer = $("csvSheet");
    var anyOpen = (bd && !bd.hidden) || (mb && !mb.hidden) || (shLayer && !shLayer.hidden);
    document.documentElement.classList.toggle("modal-open", !!anyOpen);
    document.body.classList.toggle("modal-open", !!anyOpen);
  }

  // touchmove guard：任一弹层打开时，起点落在弹层内容区外的拖动直接拦截，防止穿透滚动底层面板
  document.addEventListener("touchmove", function (e) {
    var bd = $("csvModalBackdrop");
    var mb = $("modalBackdrop");
    var shLayer = $("csvSheet");
    var open = (bd && !bd.hidden) || (mb && !mb.hidden) || (shLayer && !shLayer.hidden);
    if (!open) return;
    var csvSheetEl = bd && !bd.hidden ? bd.querySelector(".csv-modal-sheet") : null;
    var dlgEl = mb && !mb.hidden ? mb.querySelector(".miuix-dialog") : null;
    var pickSheetEl = shLayer && !shLayer.hidden ? shLayer.querySelector(".mx-sheet") : null;
    var t = e.target;
    var inside = (csvSheetEl && csvSheetEl.contains(t)) ||
      (dlgEl && dlgEl.contains(t)) ||
      (pickSheetEl && pickSheetEl.contains(t));
    if (!inside && e.cancelable) e.preventDefault();
  }, { passive: false });

  function openModal(title, body, onConfirm) {
    $("modalTitle").textContent = title;
    $("modalBody").textContent = body;
    modalCallback = onConfirm || null;
    $("modalBackdrop").hidden = false;
    syncScrollLock();
  }

  function closeModal() {
    $("modalBackdrop").hidden = true;
    modalCallback = null;
    syncScrollLock();
  }

  function setSwitch(id, on) {
    var el = $(id);
    if (!el) return;
    el.classList.toggle("on", !!on);
    el.setAttribute("aria-checked", on ? "true" : "false");
  }

  function renderTouchRate(rate, available, enabled) {
    var group = $("touchRateGroup");
    if (!group) return;
    var isPreset = rate === 120 || rate === 240 || rate === 360;
    var showCustom = state.touchCustomOpen || !isPreset;
    var btns = group.querySelectorAll("[data-touch-rate]");
    for (var i = 0; i < btns.length; i++) {
      var v = btns[i].getAttribute("data-touch-rate");
      var active = v === "custom" ? showCustom : (!showCustom && Number(v) === rate);
      btns[i].classList.toggle("active", active);
      btns[i].setAttribute("aria-pressed", active ? "true" : "false");
      btns[i].disabled = !available;
    }
    var row = $("touchCustomRow");
    if (row) row.hidden = !showCustom;
    var input = $("inTouchRate");
    if (input) {
      input.disabled = !available;
      if (document.activeElement !== input) input.value = String(rate);
    }
    var applyBtn = $("touchRateApplyBtn");
    if (applyBtn) applyBtn.disabled = !available;
    var cur = $("touchRateCurrent");
    if (cur) {
      if (!available) cur.textContent = "未检测到 touchHidlTest";
      else if (!enabled) cur.textContent = rate + "Hz（已关闭）";
      else cur.textContent = rate + "Hz";
    }
  }

  function formatCmdError(res, kv, fallbackMsg) {
    var code = (kv && (kv.CODE || kv.ERR)) || (res && res.err) || "";
    var base = ERR_MAP[code] || (fallbackMsg + (code ? (": " + code) : (res && res.code !== 0 ? (" (exit=" + res.code + ")") : "")));
    if (kv && kv.DETAIL) return base + " (" + kv.DETAIL + ")";
    return base;
  }

  function syncFsRecoverMax(warnMv) {
    var fsEl = $("inFsRecover");
    if (!fsEl) return;
    var w = num(warnMv, 4500);
    if (w < 4200 || w > 4580) w = 4500;
    fsEl.max = String(w);
  }

  function updateProtoRowNodeState(pillId, enabled, disActive, disVal, isHt) {
    var el = $(pillId);
    if (!el) return;
    var forcedOff = (disActive === "1" && disVal === "1");
    el.className = "node-pill";
    if (forcedOff) {
      el.classList.add("warn");
      el.textContent = enabled ? "节点仍禁用(待同步)" : "节点已禁用";
    } else if (!enabled && isHt) {
      el.classList.add("warn");
      el.textContent = "高温放行(延迟生效)";
    } else if (!enabled) {
      el.classList.add("offline");
      el.textContent = "节点未禁用(待同步)";
    } else {
      el.classList.add("ok");
      el.textContent = "节点已放行";
    }
  }

  function updateHookNodePill(pillId, cfgOn, kernelOn, hookLoaded, isHt, koDegraded) {
    var el = $(pillId);
    if (!el) return;
    el.className = "node-pill";
    if (!hookLoaded) {
      el.classList.add("offline");
      el.textContent = "模块未加载";
    } else if (koDegraded) {
      el.classList.add("offline");
      el.textContent = "钩子已降级";
    } else if (kernelOn) {
      if (cfgOn) {
        el.classList.add("ok");
        el.textContent = "内核生效中";
      } else {
        el.classList.add("warn");
        el.textContent = "待释放关闭";
      }
    } else if (cfgOn && isHt) {
      el.classList.add("warn");
      el.textContent = "高温已暂关";
    } else if (cfgOn) {
      el.classList.add("offline");
      el.textContent = "待接管启用";
    } else {
      el.classList.add("offline");
      el.textContent = "未启用";
    }
  }

  function addNotice(kind, text) {
    var host = $("notices");
    if (!host) return;
    var box = document.createElement("div");
    box.className = "notice " + kind;
    var ico = document.createElement("div");
    ico.className = "notice-ico";
    var sp = document.createElement("span");
    sp.textContent = kind === "ok" ? "✓" : (kind === "danger" ? "!" : "i");
    ico.appendChild(sp);
    var msg = document.createElement("div");
    msg.textContent = text;
    box.appendChild(ico);
    box.appendChild(msg);
    host.appendChild(box);
  }

  // full_stat = "seen blocked kprobe_ok"
  function parseFullStat(d) {
    var p = String((d && d.FULL_STAT) || "").trim().split(/\s+/);
    return {
      seen: p.length >= 1 ? num(p[0], 0) : 0,
      blocked: p.length >= 2 ? num(p[1], 0) : 0,
      kprobeOk: p.length >= 3 ? p[2] !== "0" : true
    };
  }
  function fullBlocked(d) {
    return String(parseFullStat(d).blocked);
  }

  // warm_stat = "u_ok u_cap u_act u_orig p_ok p_cap p_act p_orig calls patched skipped"
  function parseWarmStat(d) {
    var p = String((d && d.WARM_STAT) || "").trim().split(/\s+/);
    if (p.length < 11) {
      return { valid: false, uOk: false, uCap: false, uAct: false, uOrig: 0, pOk: false, pCap: false, pAct: false, pOrig: 0, calls: 0, patched: 0, skipped: 0 };
    }
    return {
      valid: true,
      uOk: p[0] === "1", uCap: p[1] === "1", uAct: p[2] === "1", uOrig: num(p[3], 0),
      pOk: p[4] === "1", pCap: p[5] === "1", pAct: p[6] === "1", pOrig: num(p[7], 0),
      calls: num(p[8], 0), patched: num(p[9], 0), skipped: num(p[10], 0)
    };
  }

  function updateWarmNodePill(pillId, d, isHt) {
    var el = $(pillId);
    if (!el) return;
    el.className = "node-pill";
    if (!d || d.HOOK_LOADED !== "1") {
      el.classList.add("offline");
      el.textContent = "模块未加载";
      return;
    }
    if (d.KO_FALLBACK === "1") {
      el.classList.add("offline");
      el.textContent = "钩子已降级";
      return;
    }
    var ws = parseWarmStat(d);
    if (ws.valid && !ws.uOk && !ws.pOk) {
      el.classList.add("warn");
      el.textContent = "探针未注册";
    } else if (d.WARM_HOOK === "1") {
      el.classList.add("ok");
      el.textContent = (ws.uAct || ws.pAct) ? "已升至 50.0°C" : "已开启待捕获";
    } else if (isHt) {
      el.classList.add("warn");
      el.textContent = "高温已恢复";
    } else {
      el.classList.add("offline");
      el.textContent = "待插电自动启用";
    }
  }

  function renderKvTwoLine(el, mainText, subText) {
    if (!el) return;
    el.textContent = "";
    el.appendChild(document.createTextNode(mainText || "—"));
    if (subText) {
      var sub = document.createElement("small");
      sub.className = "kv-sub";
      sub.textContent = subText;
      el.appendChild(sub);
    }
  }

  function fmtZramSize(mb) {
    var v = num(mb, 0) / 1024;
    if (!isFinite(v) || v <= 0) return "—";
    return (v >= 10 ? (Math.round(v * 10) / 10).toFixed(v % 1 ? 1 : 0) : v.toFixed(1)) + "G";
  }

  function setStatusTile(id, cls, mainText, subText) {
    var el = $(id);
    if (!el) return;
    var wide = id === "stService" ? " wide" : "";
    el.className = "status-tile" + wide + (cls ? " " + cls : "");
    var m = $(id + "Main"), s = $(id + "Sub");
    if (m) m.textContent = mainText || "—";
    if (s) s.textContent = subText || "";
  }

  function renderModuleStatus(d) {
    var okCount = 0, warnCount = 0;

    var ph = PHASE_MAP[d.CTL_PHASE] || { text: d.CTL_PHASE || "未知", cls: "offline" };
    var chargeCls = ph.cls === "danger" ? "danger" : (ph.cls || "offline");
    var chargeSub = d.WIRED_ONLINE === "1"
      ? ((PROTO_MAP[d.CHARGE_TYPE] || ("协议 " + (d.CHARGE_TYPE || "?"))) + " · " + (d.VBAT_MV || "—") + " mV")
      : "未接入电源 · 等待插电";
    if (d.KO_FALLBACK === "1") {
      chargeCls = "warn";
      chargeSub += " · 用户态降级";
    }
    if (chargeCls === "ok") okCount++; else if (chargeCls === "warn" || chargeCls === "danger") warnCount++;
    setStatusTile("stCharge", chargeCls, ph.text, chargeSub);

    var touchOn = d.CFG_TOUCH_ENABLE === "1";
    var touchAvail = d.TOUCH_AVAILABLE === "1";
    var touchApplied = d.TOUCH_APPLIED === "1";
    var touchLoop = num(d.TOUCH_LOOP_PID, 0) > 0;
    var tRate = num(d.TOUCH_RATE, num(d.CFG_TOUCH_RATE, 360));
    var tAuto = d.CFG_TOUCH_AUTO_SWITCH === "1";
    var tGlobal = num(d.CFG_TOUCH_RATE_GLOBAL, num(d.CFG_TOUCH_RATE, 360));
    var tRules = num(state.touchRuleCount, 0);
    var tCls, tMain, tSub;
    if (!touchOn) {
      tCls = "offline"; tMain = "已关闭"; tSub = "原厂 120Hz";
    } else if (!touchAvail) {
      tCls = "warn"; tMain = "不可用"; tSub = "缺少 touchHidlTest";
    } else if (touchApplied && touchLoop) {
      tCls = "ok";
      tMain = tRate + " Hz";
      if (tAuto) {
        /* 按应用切换：副标题说明当前档由规则决定，并标出全局兜底档 */
        tSub = "全局 " + tGlobal + " Hz";
        if (tRules > 0) tSub += " · " + tRules + " 条规则";
      } else {
        tSub = "固定档 · 采样率写入中";
      }
    } else if (touchLoop) {
      tCls = "warn"; tMain = "写入异常"; tSub = "采样服务运行中";
    } else {
      tCls = "warn"; tMain = "服务未运行"; tSub = "采样循环未启动";
    }
    if (tCls === "ok") okCount++; else if (tCls === "warn") warnCount++;
    setStatusTile("stTouch", tCls, tMain, tSub);

    var volCfg = Math.round(num(d.CFG_MEDIA_VOLUME_STEPS, 30));
    var volActive = Math.round(num(d.MEDIA_VOLUME_ACTIVE, 0));
    var volManaged = d.MEDIA_VOLUME_PROP_MANAGED === "1";
    var vCls, vMain, vSub;
    if (volCfg === 0) {
      vCls = "offline"; vMain = "系统默认"; vSub = "未覆盖音量档位";
    } else if (volActive === volCfg && volManaged) {
      vCls = "ok"; vMain = volCfg + " 阶"; vSub = "属性值 " + (volCfg - 1) + " · 已生效";
    } else if (volActive > 0) {
      vCls = "warn"; vMain = volCfg + " 阶"; vSub = "当前系统 " + volActive + " 阶 · 待重启";
    } else {
      vCls = "warn"; vMain = volCfg + " 阶"; vSub = "重启后生效";
    }
    if (vCls === "ok") okCount++; else if (vCls === "warn") warnCount++;
    setStatusTile("stVolume", vCls, vMain, vSub);

    var zramEn = d.CFG_ZRAM_ENABLE === "1";
    var zramSup = d.ZRAM_SUPPORTED === "1";
    var zramActive = d.ZRAM_ACTIVE === "1";
    var zramManaged = d.ZRAM_MANAGED === "1";
    var zramMb = Math.round(num(d.ZRAM_SIZE_ACTIVE_MB, 0));
    var zramAlgo = String(d.ZRAM_ALGO_ACTIVE || "");
    var zCls, zMain, zSub;
    if (!zramEn) {
      zCls = "offline"; zMain = "未接管"; zSub = zramActive ? ("系统默认 · " + fmtZramSize(zramMb)) : "系统默认 ZRAM";
    } else if (!zramSup) {
      zCls = "warn"; zMain = "内核不支持"; zSub = "未检测到 zram0";
    } else if (zramActive && zramManaged) {
      zCls = "ok"; zMain = fmtZramSize(zramMb) + " · " + (zramAlgo || "—"); zSub = "swap 已挂载";
    } else if (zramActive) {
      zCls = "warn"; zMain = "待应用"; zSub = "当前 " + fmtZramSize(zramMb) + " · " + (zramAlgo || "—");
    } else {
      zCls = "warn"; zMain = "已启用 · 未挂载"; zSub = "等待开机或应用";
    }
    if (zCls === "ok") okCount++; else if (zCls === "warn") warnCount++;
    setStatusTile("stZram", zCls, zMain, zSub);

    var svcUp = num(d.SVC_PID, 0) > 0;
    var zwUp = num(d.ZW_PID, 0) > 0;
    var cwUp = num(d.CW_PID, 0) > 0;
    var sCls, sMain, sSub;
    if (svcUp && zwUp) {
      sCls = "ok"; sMain = "守护运行 · 控制器活跃"; sSub = "service.sh PID " + d.SVC_PID;
    } else if (svcUp && cwUp) {
      sCls = "ok"; sMain = "守护运行 · 等待插电"; sSub = "charger_wait 监听中";
    } else if (svcUp) {
      sCls = "ok"; sMain = "守护运行 · 控制器空闲"; sSub = "service.sh PID " + d.SVC_PID;
    } else {
      sCls = "offline"; sMain = "守护未运行"; sSub = "请重启模块服务";
    }
    if (sCls === "ok") okCount++;
    setStatusTile("stService", sCls, sMain, sSub);

    if ($("modSummaryBadge")) {
      $("modSummaryBadge").textContent = warnCount > 0 ? ("正常 " + okCount + " / 5 · 待处理 " + warnCount) : ("正常 " + okCount + " / 5");
    }
  }

  function renderVolumeControls(d) {
    var cfg = Math.round(num(d.CFG_MEDIA_VOLUME_STEPS, 30));
    var active = Math.round(num(d.MEDIA_VOLUME_ACTIVE, 0));
    var managed = d.MEDIA_VOLUME_PROP_MANAGED === "1";
    var presets = [15, 30, 50];
    var isPreset = presets.indexOf(cfg) >= 0;

    var btns = $("volumeStepsGroup") ? $("volumeStepsGroup").querySelectorAll(".chip-btn") : [];
    for (var i = 0; i < btns.length; i++) {
      var v = btns[i].getAttribute("data-vol-steps");
      var on = v === "custom" ? (!isPreset && cfg !== 0) : (String(cfg) === v);
      btns[i].classList.toggle("active", on);
    }
    if (state.volumeCustomOpen || (!isPreset && cfg !== 0)) {
      if (!state.volumeCustomOpen) state.volumeCustomOpen = true;
    }
    if ($("volumeCustomRow")) $("volumeCustomRow").hidden = !state.volumeCustomOpen;
    var inVol = $("inVolumeSteps");
    if (inVol && document.activeElement !== inVol && state.volumeCustomOpen) {
      inVol.value = cfg >= 5 ? String(cfg) : "";
    }
    if ($("volumeCurrent")) {
      $("volumeCurrent").textContent = active > 0 ? ("当前系统 " + active + " 阶") : "当前系统未知";
    }
    if ($("volumePill")) {
      var pill = $("volumePill");
      pill.className = "badge";
      if (cfg === 0) {
        pill.textContent = "系统默认";
      } else if (active === cfg && managed) {
        pill.textContent = cfg + " 阶 · 已生效";
      } else if (active > 0) {
        pill.textContent = "待重启 · 当前 " + active + " 阶";
      } else {
        pill.textContent = cfg + " 阶 · 待重启";
      }
    }
    if ($("volumeTip")) {
      if (cfg === 0) {
        $("volumeTip").textContent = "当前未覆盖系统音量档位；选择上方档位即可由模块接管。";
      } else if (active === cfg && managed) {
        $("volumeTip").textContent = "已生效：总档位 " + cfg + "，系统属性 ro.config.media_vol_steps=" + (cfg - 1) + "。修改后需重启才会切换。";
      } else {
        $("volumeTip").textContent = "已保存为 " + cfg + " 阶（写入属性值 " + (cfg - 1) + "），重启后生效；当前系统仍为 " + (active > 0 ? active + " 阶" : "未知") + "。";
      }
    }
  }

  function renderZramControls(d) {
    var en = d.CFG_ZRAM_ENABLE === "1";
    var supported = d.ZRAM_SUPPORTED === "1";
    var size = Math.round(num(d.CFG_ZRAM_SIZE_MB, 16384));
    var active = d.ZRAM_ACTIVE === "1";
    var managed = d.ZRAM_MANAGED === "1";
    var activeMb = Math.round(num(d.ZRAM_SIZE_ACTIVE_MB, 0));
    var activeAlgo = String(d.ZRAM_ALGO_ACTIVE || "");
    var cfgAlgo = String(d.CFG_ZRAM_ALGO || "zstd");
    var presets = [10240, 12288, 16384, 20480, 24576];
    var isPreset = presets.indexOf(size) >= 0;

    setSwitch("zramSwitch", en);
    if ($("zramSwitch")) $("zramSwitch").disabled = !supported;
    if (!isPreset) state.zramCustomOpen = true;
    if ($("zramCustomRow")) $("zramCustomRow").hidden = !state.zramCustomOpen;
    var inSize = $("inZramSize");
    if (inSize && document.activeElement !== inSize && state.zramCustomOpen) {
      inSize.value = size >= 256 ? String(size) : "";
    }

    var btns = $("zramSizeGroup") ? $("zramSizeGroup").querySelectorAll(".chip-btn") : [];
    for (var i = 0; i < btns.length; i++) {
      var v = btns[i].getAttribute("data-zram-mb");
      var on = v === "custom" ? !isPreset : (String(size) === v);
      btns[i].classList.toggle("active", on);
    }
    if ($("zramSizeCurrent")) {
      $("zramSizeCurrent").textContent = size + " MB · " + fmtZramSize(size);
    }
    if ($("zramNodePill")) {
      var np = $("zramNodePill");
      np.className = "node-pill";
      if (!supported) {
        np.classList.add("offline");
        np.textContent = "内核不支持";
      } else if (!en) {
        np.classList.add("offline");
        np.textContent = "已关闭";
      } else if (active && managed) {
        np.classList.add("ok");
        np.textContent = "运行中";
      } else {
        np.classList.add("warn");
        np.textContent = "等待应用";
      }
    }
    if ($("zramPill")) {
      var zp = $("zramPill");
      zp.className = "badge";
      if (!supported) {
        zp.textContent = "不可用";
      } else if (!en) {
        zp.textContent = active ? ("未接管 · 当前 " + fmtZramSize(activeMb)) : "已关闭";
      } else if (active && managed) {
        zp.textContent = fmtZramSize(activeMb) + " · " + (activeAlgo || "—");
      } else {
        zp.textContent = "已启用 · 待应用";
      }
    }

    // 算法下拉：仅在列表变化时重建，避免轮询打断展开
    var algos = String(d.ZRAM_AVAILABLE_ALGOS || "").trim().split(/\s+/).filter(Boolean);
    var sig = algos.join(",") + "|" + cfgAlgo;
    var sel = $("zramAlgoSelect");
    if (sel && sig !== state.zramAlgoSig) {
      state.zramAlgoSig = sig;
      sel.textContent = "";
      var seen = {};
      for (var ai = 0; ai < algos.length; ai++) {
        if (seen[algos[ai]]) continue;
        seen[algos[ai]] = 1;
        var opt = document.createElement("option");
        opt.value = algos[ai];
        opt.textContent = algos[ai] + (algos[ai] === activeAlgo ? "（当前）" : "");
        sel.appendChild(opt);
      }
      if (!seen[cfgAlgo]) {
        var opt2 = document.createElement("option");
        opt2.value = cfgAlgo;
        opt2.textContent = cfgAlgo + "（配置值 · 本机不支持时自动回退）";
        sel.appendChild(opt2);
        seen[cfgAlgo] = 1;
      }
      if (!sel.options.length) {
        var opt3 = document.createElement("option");
        opt3.value = cfgAlgo;
        opt3.textContent = cfgAlgo;
        sel.appendChild(opt3);
      }
      sel.value = cfgAlgo;
    } else if (sel && sel.value !== cfgAlgo) {
      sel.value = cfgAlgo;
    }
    if ($("zramAlgoTip")) {
      if (!supported) {
        $("zramAlgoTip").textContent = "未检测到 zram0 或内核未启用 ZRAM，无法读取压缩算法列表。";
      } else {
        var listTxt = algos.length ? algos.join(" · ") : "读取失败";
        var runTxt = active ? ("当前运行 " + (activeAlgo || "—") + " / " + fmtZramSize(activeMb)) : "当前未挂载 swap";
        $("zramAlgoTip").textContent = "本机内核支持：" + listTxt + "；" + runTxt + "。配置值不可用时会自动回退。";
      }
    }
  }

  // puc_stat = "calls patched kprobe_ok poisoned src desc_off skipped reason"
  function ladderStateText(d, compact) {
    if (!d || d.HOOK_LOADED !== "1") return compact ? "未加载" : "模块未加载";
    var p = ((d.PUC_STAT) || "").split(/\s+/);
    if (p.length >= 8) {
      if (p[3] === "1") return compact ? "已停写 (需重置)" : "已停写（校验失败，需重置）";
      if (p[2] === "0") return compact ? "未注册" : "未注册（锚点解析失败）";
    }
    if (d.LADDER_HOOK === "1") return compact ? "生效中" : "内核生效中";
    if (d.CFG_LADDER_HOOK_ENABLE !== "0") return compact ? "待接管启用" : "已配置（待接管启用）";
    return "未启用";
  }

  /* 亮屏快充：只管开关与输入框可用性；数值由 Tab2 统一回填/保存机制处理 */
  function renderBrightCap(d) {
    var on = d.CFG_BRIGHT_SCREEN_CAP_ENABLE === "1";
    setSwitch("brightCapSwitch", on);
    var a1 = $("inBrightCapMax"); if (a1) a1.disabled = !on;
    var a2 = $("inScreenOffCap"); if (a2) a2.disabled = !on;
    var blk = $("brightCapBlock");
    if (blk) { blk.style.opacity = on ? "" : "0.55"; blk.style.pointerEvents = on ? "" : "none"; }
  }
  function renderTouchAuto(d) {
    var on = d.CFG_TOUCH_AUTO_SWITCH === "1";
    setSwitch("touchAutoSwitch", on);
    var g = num(d.CFG_TOUCH_RATE_GLOBAL, num(d.CFG_TOUCH_RATE, 360));
    var cur = $("touchGlobalCurrent");
    if (cur) cur.textContent = on ? ("全局 " + g + "Hz") : "未启用";
    var grp = $("touchGlobalGroup");
    if (grp) {
      var btns = grp.querySelectorAll("[data-touch-global]");
      for (var i = 0; i < btns.length; i++) {
        var v = num(btns[i].getAttribute("data-touch-global"), 0);
        btns[i].classList.toggle("active", v === g);
      }
      grp.style.opacity = on ? "" : "0.5";
    }
    renderTouchRulesVisibility(on);
    updateTouchAutoState(on, num(state.touchRuleCount, 0), g);
  }

  /* 折叠条上的状态徽标：收起时也能看出当前配置 */
  function updateTouchAutoState(on, ruleCount, globalRate) {
    var el = $("touchAutoState");
    if (!el) return;
    if (!on) {
      el.textContent = "关闭";
      el.className = "touch-auto-state off";
      return;
    }
    var parts = ["自动"];
    if (ruleCount > 0) parts.push(ruleCount + " 条规则");
    parts.push(globalRate + "Hz");
    el.textContent = parts.join(" · ");
    el.className = "touch-auto-state on";
  }

  function renderTouchRulesVisibility(autoOn) {
    var blk = $("touchRulesBlock");
    if (!blk) return;
    blk.style.opacity = autoOn ? "" : "0.55";
    blk.style.pointerEvents = autoOn ? "" : "none";
  }

  function renderTouchRules(kv) {
    var list = $("touchRulesList");
    var cnt = $("touchRulesCount");
    if (!list) return;
    var n = num(kv.RULE_COUNT, 0);
    state.touchRuleCount = n;
    if (cnt) cnt.textContent = n > 0 ? (n + " 条") : "暂无";
    if (state.status) {
      updateTouchAutoState(
        state.status.CFG_TOUCH_AUTO_SWITCH === "1", n,
        num(state.status.CFG_TOUCH_RATE_GLOBAL, num(state.status.CFG_TOUCH_RATE, 360)));
    }
    list.innerHTML = "";
    if (n === 0) {
      var p = document.createElement("p");
      p.className = "touch-tip";
      p.textContent = "暂无规则。点下方「选择应用」挑选（常见应用自动带名称，其他显示包名）。";
      list.appendChild(p);
      return;
    }
    for (var i = 1; i <= n; i++) {
      var pkg = kv["RULE_" + i + "_PKG"] || "";
      var rate = kv["RULE_" + i + "_RATE"] || "";
      if (!pkg) continue;
      var row = document.createElement("div");
      row.className = "touch-rule-row";
      var name = document.createElement("span");
      name.className = "touch-rule-pkg";
      var _al = (typeof appLabel === "function") ? appLabel(pkg) : "";
      name.textContent = _al ? (_al + "  " + pkg) : pkg;
      if (_al) name.title = pkg;
      var badge = document.createElement("span");
      badge.className = "touch-rule-rate";
      badge.textContent = rate + "Hz";
      var del = document.createElement("button");
      del.type = "button";
      del.className = "touch-rule-del";
      del.textContent = "×";
      del.setAttribute("data-rule-del", pkg);
      row.appendChild(name);
      row.appendChild(badge);
      row.appendChild(del);
      /* 点整行（除删除键外）打开采样率编辑 */
      (function (p, r) {
        row.addEventListener("click", function (e) {
          if (e.target === del) return;
          openRuleEdit(p, r);
        });
      })(pkg, rate);
      list.appendChild(row);
    }
  }

  async function loadTouchRules() {
    var res = await execAsync(sh("touch_rules list"));
    var kv = parseKV(res.out);
    renderTouchRules(kv);
    return kv;
  }

  function renderNotices(d) {
    var hasK = hasKsu();
    var isHt = d.CTL_PHASE === "high_temp" || d.HT_HOLD === "1";
    var isBypass = d.CTL_PHASE === "bypass" || d.PLC_BYPASS === "1";
    var key = [
      hasK ? 1 : 0,
      d.MOD_DISABLED || "",
      d.HOOK_LOADED || "",
      d.KO_FALLBACK || "",
      d.LADDER_HOOK || "",
      d.FULL_HOOK || "",
      d.WARM_HOOK || "",
      d.CFG_FULL_HOOK_ENABLE || "",
      d.CFG_LADDER_HOOK_ENABLE || "",
      d.CTL_PHASE || "",
      d.HT_HOLD || "",
      d.PLC_BYPASS || "",
      d.ZW_PID || "",
      d.CFG_UFCS_ENABLE || "",
      d.CFG_VOOC_ENABLE || "",
      d.CFG_PPS_ENABLE || "",
      d.WIRED_ONLINE || "",
      d.CHARGE_TYPE || "",
      d.CFG_THERMAL_TARGET || "",
      d.CFG_ENGAGE_MAX_TEMP || "",
      d.CFG_ENGAGE_RESUME_TEMP || "",
      d.CFG_FAILSAFE_RECOVER_MV || "",
      d.CFG_TOUCH_ENABLE || "",
      d.CFG_TOUCH_RATE || "",
      d.TOUCH_AVAILABLE || "",
      d.TOUCH_APPLIED || "",
      d.TOUCH_LOOP_PID || "",
      d.CFG_MEDIA_VOLUME_STEPS || "",
      d.MEDIA_VOLUME_ACTIVE || "",
      d.MEDIA_VOLUME_PROP_MANAGED || "",
      d.CFG_ZRAM_ENABLE || "",
      d.CFG_ZRAM_ALGO || "",
      d.ZRAM_SUPPORTED || "",
      d.ZRAM_ACTIVE || "",
      d.ZRAM_MANAGED || "",
      d.ZRAM_ALGO_ACTIVE || ""
    ].join("|");
    if (key === lastNoticeKey) return;
    lastNoticeKey = key;

    var host = $("notices");
    host.textContent = "";
    if (!hasK) {
      addNotice("warn", "当前处于浏览器预览或非 KernelSU 环境，无法执行 root 读取与控制操作。");
      return;
    }
    if (d.MOD_DISABLED === "1") {
      addNotice("warn", "模块在 KernelSU 中处于禁用状态。");
    }
    var fastProtoOn = d.CFG_UFCS_ENABLE === "1" || d.CFG_PPS_ENABLE === "1";
    if (!isHt && fastProtoOn) {
      if (d.KO_FALLBACK === "1" || d.HOOK_LOADED !== "1") {
        var effTh = (num(d.EFF_THERMAL_TARGET, 430) / 10).toFixed(1);
        var effPps = num(d.EFF_PPS_SETPOINT, 4550);
        addNotice("warn", "Ace 5 Pro 已进入用户态安全降级（内核钩子不可用）：温控目标 " + effTh + "°C，PPS 目标 " + effPps + "mV，UFCS 目标 ≤4500mV；满充票拦截/阶梯改写/WARM 扩展关闭。");
      } else if (d.CFG_FULL_HOOK_ENABLE !== "1") {
        addNotice("warn", "满充票拦截未开启（FULL_HOOK_ENABLE=0），PPS/UFCS 可能在原厂满充阈值附近误判满充而掉回 5V。");
      }
    }
    if (isHt) {
      var mxT = (num(d.CFG_ENGAGE_MAX_TEMP, 500) / 10).toFixed(1);
      var rsT = (num(d.CFG_ENGAGE_RESUME_TEMP, 480) / 10).toFixed(1);
      addNotice("warn", "当前已触发高温退回（≥" + mxT + "°C），强控节点已清零且关闭内核钩子，完全交还原厂；降温至 " + rsT + "°C 以下自动恢复。");
    }
    if (isBypass) {
      addNotice("warn", "检测到系统旁路充电（PLC）已开启，强控节点与内核钩子已自动释放交还原厂；关闭旁路供电后自动恢复接管。");
    }
    if (d.CFG_TOUCH_ENABLE === "1" && d.TOUCH_AVAILABLE !== "1") {
      addNotice("warn", "未检测到 touchHidlTest，触控采样率写入不可用；触控 XML 仍会按开关状态在开机时尝试挂载。");
    } else if (d.CFG_TOUCH_ENABLE === "1" && d.TOUCH_AVAILABLE === "1" && num(d.TOUCH_LOOP_PID, 0) === 0) {
      addNotice("warn", "触控采样服务未运行，请重启模块服务或设备后再试。");
    }
    var volCfgN = Math.round(num(d.CFG_MEDIA_VOLUME_STEPS, 30));
    var volActiveN = Math.round(num(d.MEDIA_VOLUME_ACTIVE, 0));
    if (volCfgN > 0 && volActiveN > 0 && volCfgN !== volActiveN) {
      addNotice("warn", "媒体音量已保存为 " + volCfgN + " 阶，当前系统仍为 " + volActiveN + " 阶；重启后生效。");
    }
    if (d.CFG_ZRAM_ENABLE === "1" && d.ZRAM_SUPPORTED !== "1") {
      addNotice("warn", "ZRAM 已启用但未检测到可用的 /sys/block/zram0，当前内核或设备不支持 ZRAM 接管。");
    } else if (d.CFG_ZRAM_ENABLE === "1" && d.ZRAM_SUPPORTED === "1" && d.ZRAM_ACTIVE !== "1") {
      addNotice("warn", "ZRAM 已启用但 swap 未挂载，请重启设备或重新应用配置。");
    }
    if (d.CFG_ZRAM_ENABLE === "1" && d.ZRAM_MANAGED !== "1" && d.ZRAM_ACTIVE === "1") {
      addNotice("warn", "ZRAM 当前运行参数与配置不一致（配置 " + fmtZramSize(num(d.CFG_ZRAM_SIZE_MB, 0)) + " / " + (d.CFG_ZRAM_ALGO || "—") + "），重新应用后会重建。");
    }
    if (d.CTL_PHASE === "failsafe") {
      var recMv = num(d.CFG_FAILSAFE_RECOVER_MV, 4200);
      addNotice("danger", "已触发 FAILSAFE 过压锁存保护（CHG_DISABLE=1），需单芯电压回落至 " + recMv + "mV 以下或物理拔线恢复。");
    }
    var protoConflict = d.WIRED_ONLINE === "1" && (
      (d.CHARGE_TYPE === "15" && d.CFG_UFCS_ENABLE === "0") ||
      (d.CHARGE_TYPE === "14" && d.CFG_VOOC_ENABLE === "0") ||
      (d.CHARGE_TYPE === "8"  && d.CFG_PPS_ENABLE === "0")
    );
    if (protoConflict) {
      var curProtoName = PROTO_MAP[d.CHARGE_TYPE] || ("type=" + d.CHARGE_TYPE);
      if (isHt) {
        addNotice("warn", "当前协议与配置不一致，需重新拔插生效（当前 " + curProtoName + "；高温退回原厂期间配置将在降温恢复后生效）。");
      } else {
        addNotice("warn", "当前协议与配置不一致，需重新拔插生效（当前仍为 " + curProtoName + "）。");
      }
    }
  }

  // ---- 实时功率曲线 ----
  // 数据完全来自已有轮询结果，不新增后端请求：
  // 每次 loadStatus 成功后把 PACK_MW/IBAT_MA/BATT_TEMP/UI_SOC 追加进环形缓冲，
  // 插电时绘制实时功率，未插电时保留最后一次会话的走势。
  function livePush(d) {
    var mw = num(d.PACK_MW, 0);
    var pt = {
      ts: Date.now(),
      power: mw / 1000,
      ibat: Math.abs(num(d.IBAT_MA, 0)),
      temp: num(d.BATT_TEMP, 0) / 10,
      soc: num(d.UI_SOC, 0),
      online: d.WIRED_ONLINE === "1"
    };
    var buf = state.liveBuf;
    buf.push(pt);
    while (buf.length > LIVE_MAX) buf.shift();
  }

  function liveRender() {
    var svg = $("liveSvg");
    if (!svg) return;
    var buf = state.liveBuf;
    var nowEl = $("liveChartNow");
    var rangeEl = $("liveChartRange");
    var hintEl = $("liveChartHint");

    // 清空画布
    while (svg.firstChild) svg.removeChild(svg.firstChild);

    if (buf.length < 2) {
      if (nowEl) nowEl.textContent = "— W";
      if (rangeEl) rangeEl.textContent = "等待数据";
      return;
    }

    var W = 340, H = 76, padT = 8, padB = 8;
    var vals = [];
    for (var i = 0; i < buf.length; i++) vals.push(buf[i].power);
    var hi = Math.max.apply(null, vals);
    var lo = Math.min.apply(null, vals);
    // 纵轴留 10% 余量并避免 0 跨度
    var span = hi - lo;
    if (span < 1) { span = 1; }
    var top = hi + span * 0.1;
    var bot = Math.max(0, lo - span * 0.1);
    var rng = top - bot || 1;

    var pts = [];
    for (var j = 0; j < buf.length; j++) {
      var x = buf.length === 1 ? 0 : (j / (buf.length - 1)) * W;
      var y = padT + (1 - (buf[j].power - bot) / rng) * (H - padT - padB);
      pts.push([x, y]);
    }

    var NS = "http://www.w3.org/2000/svg";
    function el(name, attrs) {
      var e = document.createElementNS(NS, name);
      for (var k in attrs) { if (attrs.hasOwnProperty(k)) e.setAttribute(k, attrs[k]); }
      return e;
    }

    // 渐变填充
    var defs = el("defs", {});
    var grad = el("linearGradient", { id: "liveGrad", x1: "0", y1: "0", x2: "0", y2: "1" });
    grad.appendChild(el("stop", { offset: "0%", "stop-color": "currentColor", "stop-opacity": "0.28" }));
    grad.appendChild(el("stop", { offset: "100%", "stop-color": "currentColor", "stop-opacity": "0" }));
    defs.appendChild(grad);
    svg.appendChild(defs);

    var line = pts.map(function (p, idx) { return (idx === 0 ? "M" : "L") + p[0].toFixed(1) + " " + p[1].toFixed(1); }).join(" ");
    svg.appendChild(el("path", {
      d: line + " L" + W + " " + H + " L0 " + H + " Z",
      fill: "url(#liveGrad)",
      stroke: "none"
    }));
    svg.appendChild(el("path", {
      d: line,
      fill: "none",
      stroke: "currentColor",
      "stroke-width": "1.8",
      "stroke-linejoin": "round",
      "stroke-linecap": "round",
      "vector-effect": "non-scaling-stroke"
    }));

    // 末端圆点
    var last = pts[pts.length - 1];
    svg.appendChild(el("circle", { cx: last[0].toFixed(1), cy: last[1].toFixed(1), r: "2.6", fill: "currentColor" }));

    if (nowEl) nowEl.textContent = buf[buf.length - 1].power.toFixed(1) + " W";
    if (rangeEl) {
      var spanMin = Math.max(1, Math.round((buf[buf.length - 1].ts - buf[0].ts) / 60000));
      rangeEl.textContent = "峰值 " + hi.toFixed(1) + " W · 跨度 " + spanMin + " 分钟";
    }
    if (hintEl) {
      hintEl.textContent = buf[buf.length - 1].online ? "实时 · 最近 10 分钟" : "未插电 · 最后一段走势";
    }
  }

  function renderHealth(d) {
    var soh = d.BATT_SOH;
    if ($("healthSoh")) $("healthSoh").textContent = soh && soh !== "0" ? soh : "—";
    if ($("healthCycle")) $("healthCycle").textContent = d.HEALTH_CYCLE || "—";

    var rm = num(d.BATT_RM, 0);
    var fcc = num(d.BATT_FCC, 0);
    if ($("healthCap")) {
      $("healthCap").textContent = (rm > 0 && fcc > 0) ? (rm + " / " + fcc) : "—";
    }
    // 截止电压：取运行期实际生效值，未启用时显示原厂 3100
    if ($("healthCutoff")) {
      var _cutEn = d.CFG_SHUTDOWN_ENABLE === "1";
      var _cutS = num(d.CFG_GAUGE_SHUTDOWN_VOLTAGE, num(d.CFG_SHUTDOWN_VOLTAGE, 2800));
      var _cutT = num(d.CFG_GAUGE_TERM_VOLTAGE, _cutS);
      $("healthCutoff").textContent = _cutEn ? (_cutS + " / " + _cutT) : ("3100 / 3100");
    }
  }

  function renderStatus(d) {    d.CFG_UFCS_ENABLE = d.CFG_UFCS_ENABLE === "0" ? "0" : "1";
    d.CFG_VOOC_ENABLE = d.CFG_VOOC_ENABLE === "0" ? "0" : "1";
    d.CFG_PPS_ENABLE  = d.CFG_PPS_ENABLE  === "0" ? "0" : "1";
    d.CFG_FULL_HOOK_ENABLE   = d.CFG_FULL_HOOK_ENABLE   === "1" ? "1" : "0";
    d.CFG_LADDER_HOOK_ENABLE = d.CFG_LADDER_HOOK_ENABLE === "1" ? "1" : "0";
    d.CFG_PPS_55W_ENABLE     = d.CFG_PPS_55W_ENABLE     === "0" ? "0" : "1";
    d.CFG_SHUTDOWN_ENABLE    = d.CFG_SHUTDOWN_ENABLE    === "0" ? "0" : "1";
    d.CFG_TOUCH_ENABLE       = d.CFG_TOUCH_ENABLE       === "0" ? "0" : "1";
    var isHt = d.CTL_PHASE === "high_temp" || d.HT_HOLD === "1";
    var isBypass = d.CTL_PHASE === "bypass" || d.PLC_BYPASS === "1";

    state.status = d;
    if ($("verText")) $("verText").textContent = d.MOD_VERSION || "—";
    if ($("aboutVersion")) $("aboutVersion").textContent = d.MOD_VERSION || "—";

    var ph = PHASE_MAP[d.CTL_PHASE] || { text: d.CTL_PHASE || "未知", cls: "offline" };
    var pill = $("phasePill");
    pill.className = "status-pill " + (ph.cls || "");
    $("phaseText").textContent = ph.text;

    renderNotices(d);

    var rawIbat = num(d.IBAT_MA, 0);
    var packMw = num(d.PACK_MW, 0);
    var isDischarging = rawIbat > 0 && packMw > 0;
    var pwrW = (isDischarging && packMw >= 50 ? "-" : "") + (packMw / 1000).toFixed(1);
    $("heroPower").textContent = pwrW;
    $("heroKicker").textContent = d.WIRED_ONLINE === "1"
      ? (isDischarging ? "2S 实时包功率 · 净放电" : "2S 实时包功率")
      : (isDischarging ? "未接入电源 · 电池待机放电" : "未接入电源 · 电池待机");

    var protoName = PROTO_MAP[d.CHARGE_TYPE] || ("type=" + d.CHARGE_TYPE);
    $("protoChip").textContent = "协议 " + protoName;
    $("socChip").textContent = "真实SOC " + (d.BATT_SOC || "—") + "%";
    var hookLoaded0 = d.HOOK_LOADED === "1";
    var koFb0 = d.KO_FALLBACK === "1";
    if (!hookLoaded0) {
      $("hookChip").textContent = "钩子 未加载";
    } else if (isHt) {
      $("hookChip").textContent = "钩子 高温退回";
    } else if (isBypass) {
      $("hookChip").textContent = "钩子 旁路让渡";
    } else if (koFb0) {
      $("hookChip").textContent = "钩子 已降级";
    } else {
      var activeHooks = [];
      if (d.WARM_HOOK === "1") activeHooks.push("WARM");
      if (d.LADDER_HOOK === "1") activeHooks.push("阶梯");
      if (d.FULL_HOOK === "1") activeHooks.push("满充(" + fullBlocked(d) + ")");
      if (activeHooks.length === 1 && d.WARM_HOOK === "1") {
        $("hookChip").textContent = "WARM 50°C";
      } else if (activeHooks.length > 0) {
        $("hookChip").textContent = "钩子 " + activeHooks.join("·");
      } else if (d.CFG_FULL_HOOK_ENABLE === "1" || d.CFG_LADDER_HOOK_ENABLE === "1") {
        $("hookChip").textContent = "钩子 待接管";
      } else {
        $("hookChip").textContent = "钩子 自动待机";
      }
    }

    var uiSoc = Math.max(0, Math.min(100, num(d.UI_SOC, 0)));
    $("socRing").style.setProperty("--soc", String(uiSoc));
    $("socRingVal").textContent = d.UI_SOC || "—";

    $("vbatVal").textContent = d.VBAT_MV || "—";
    $("ibatVal").textContent = d.IBAT_MA || "—";
    if ($("battSocVal")) $("battSocVal").textContent = d.UI_SOC || "—";
    var bt = (num(d.BATT_TEMP, 0) / 10).toFixed(1);
    var st = (num(d.SHELL_TEMP, 0) / 10).toFixed(1);
    $("tempVal").textContent = bt + " / " + st;
    var adpW = (num(d.ADAPTER_POWER, 0) / 1000).toFixed(1);
    $("vbusVal").textContent = d.VBUS_MV || "—";
    $("vbusUnit").textContent = "mV · " + adpW + "W";

    var hasDynCeil = d.DYN_CEILING && num(d.DYN_CEILING, 0) > 0;
    var effCeil = hasDynCeil ? d.DYN_CEILING : "—";
    $("capVal").textContent = d.DYN_CAP || "—";
    $("targetVal").textContent = d.LAST_TARGET_MA || "0";
    $("targetUnit").textContent = "mA";

    // 智能温控（闭环）状态
    $("curveCeilBadge").textContent = hasDynCeil ? ("温限 " + effCeil + " mA") : "温限 —";
    if ($("thermalTemp")) $("thermalTemp").textContent = bt;
    if ($("thermalTargetVal")) $("thermalTargetVal").textContent = (num(d.CFG_THERMAL_TARGET, 450) / 10).toFixed(1);
    if ($("thermalCeil")) $("thermalCeil").textContent = effCeil;

    /* 亮屏上限：关闭显示原厂 7~9W，开启显示接管值 */
    var _bfOn = d.CFG_BRIGHT_SCREEN_CAP_ENABLE === "1";
    var _bfMax = num(d.CFG_BRIGHT_SCREEN_CAP_MAX, 8000);
    var _bfVal = $("brightFccVal");
    var _bfUnit = $("brightFccUnit");
    if (_bfVal) _bfVal.textContent = _bfOn ? String(_bfMax) : "原厂";
    if (_bfUnit) _bfUnit.textContent = _bfOn ? "mA · 已接管" : "7~9W 限流中";
    if ($("thermalEngage")) {
      $("thermalEngage").textContent = (num(d.CFG_ENGAGE_MAX_TEMP, 500) / 10).toFixed(1);
    }
    var thermalActive = hasDynCeil || d.CTL_PHASE === "engaged" || d.CTL_PHASE === "cv_only" || d.CTL_PHASE === "hard_red" || d.CTL_PHASE === "emerg";
    var hasThermalPred = d.THERMAL_PRED !== undefined && d.THERMAL_PRED !== "" && isFinite(Number(d.THERMAL_PRED)) && (thermalActive || num(d.THERMAL_PRED, 0) !== 0);
    if ($("thermalPred")) $("thermalPred").textContent = hasThermalPred ? (num(d.THERMAL_PRED, 0) / 10).toFixed(1) : "—";

    // Tab 2 协议与实验策略开关（即时生效）
    var ufcsOn = d.CFG_UFCS_ENABLE === "1";
    var voocOn = d.CFG_VOOC_ENABLE === "1";
    var ppsOn  = d.CFG_PPS_ENABLE === "1";
    setSwitch("ufcsSwitch", ufcsOn);
    setSwitch("voocSwitch", voocOn);
    setSwitch("ppsSwitch", ppsOn);
    setSwitch("pps55wSwitch", d.CFG_PPS_55W_ENABLE === "1");
    if ($("pps55wPill")) {
      var p55El = $("pps55wPill");
      p55El.className = "node-pill";
      if (koFb0) {
        p55El.classList.add("offline");
        p55El.textContent = "钩子降级 · 已关闭";
      } else if (d.CFG_PPS_55W_ENABLE !== "1") {
        p55El.classList.add("offline");
        p55El.textContent = "已关闭 · 33W 档";
      } else if (d.CHARGE_TYPE === "8" && num(d.PPS_CAP_EFF, 0) > 0) {
        p55El.classList.add(num(d.PPS_CAP_EFF, 0) >= 4000 ? "ok" : "warn");
        p55El.textContent = "PPS 上限 " + d.PPS_CAP_EFF + " mA";
      } else {
        p55El.classList.add("offline");
        p55El.textContent = "待 PPS 接入";
      }
    }
    $("ufcsSwitch").disabled = false;
    $("voocSwitch").disabled = false;
    $("ppsSwitch").disabled = false;
    $("pps55wSwitch").disabled = koFb0;
    updateProtoRowNodeState("ufcsNodePill", ufcsOn, d.UFCS_DIS_ACTIVE, d.UFCS_DIS_VAL, isHt);
    updateProtoRowNodeState("voocNodePill", voocOn, d.VOOC_DIS_ACTIVE, d.VOOC_DIS_VAL, isHt);
    updateProtoRowNodeState("ppsNodePill",  ppsOn,  d.PPS_DIS_ACTIVE,  d.PPS_DIS_VAL,  isHt);
    setSwitch("shutdownSwitch", d.CFG_SHUTDOWN_ENABLE === "1");
    if ($("shutdownPill")) {
      var sdEl = $("shutdownPill");
      sdEl.className = "node-pill";
      if (d.CFG_SHUTDOWN_ENABLE === "1") {
        sdEl.classList.add("ok");
        sdEl.textContent = "2800 mV";
      } else {
        sdEl.classList.add("offline");
        sdEl.textContent = "原厂 3100 mV";
      }
    }

    // 2% 防超级省电
    var lowBattOn = d.CFG_LOW_BATT_HOLD_ENABLE === "1";
    var lowBattPid = num(d.LOW_BATT_PID, 0);
    setSwitch("lowBattSwitch", lowBattOn);
    if ($("lowBattPill")) {
      var lbEl = $("lowBattPill");
      lbEl.className = "node-pill";
      if (!lowBattOn) {
        lbEl.classList.add("offline");
        lbEl.textContent = "已关闭";
      } else if (lowBattPid > 1) {
        lbEl.classList.add("ok");
        lbEl.textContent = "守护运行中";
      } else {
        lbEl.classList.add("warn");
        lbEl.textContent = "待重启生效";
      }
    }

    // Tab 2 触控优化
    var touchOn = d.CFG_TOUCH_ENABLE === "1";
    var touchAvail = d.TOUCH_AVAILABLE === "1";
    var touchApplied = d.TOUCH_APPLIED === "1";
    var touchLoop = num(d.TOUCH_LOOP_PID, 0) > 0;
    var touchCfgRate = num(d.CFG_TOUCH_RATE, 360);
    var touchEffRate = num(d.TOUCH_RATE, touchCfgRate);
    setSwitch("touchSwitch", touchOn);
    renderBrightCap(d);
    renderTouchAuto(d);
    renderTouchRate(touchCfgRate, touchAvail, touchOn);
    if ($("touchNodePill")) {
      var tpEl = $("touchNodePill");
      tpEl.className = "node-pill";
      if (!touchAvail) {
        tpEl.classList.add("offline");
        tpEl.textContent = "缺少 touchHidlTest";
      } else if (!touchOn) {
        tpEl.classList.add("offline");
        tpEl.textContent = "已关闭 · 原厂 120Hz";
      } else if (touchApplied && touchLoop) {
        tpEl.classList.add("ok");
        tpEl.textContent = "写入中 · " + touchEffRate + "Hz";
      } else if (touchLoop) {
        tpEl.classList.add("warn");
        tpEl.textContent = "写入异常";
      } else {
        tpEl.classList.add("warn");
        tpEl.textContent = "采样服务未运行";
      }
    }
    if ($("touchPill")) {
      var tpill = $("touchPill");
      tpill.className = "badge";
      if (!touchAvail) tpill.textContent = "不可用";
      else if (!touchOn) tpill.textContent = "已关闭";
      else tpill.textContent = touchEffRate + " Hz";
    }
    if ($("touchTip")) {
      if (!touchAvail) {
        $("touchTip").textContent = "未检测到 touchHidlTest，采样率写入不可用；触控 XML 仍会按开关状态在开机时尝试挂载。";
      } else if (!touchOn) {
        $("touchTip").textContent = "已关闭采样率写入，恢复原厂 120Hz 并关闭游戏增强位；XML 触控优化将在下次开机时跳过。";
      } else {
        $("touchTip").textContent = "当前写入 " + touchEffRate + "Hz；XML 触控参数在开机时挂载，切换开关后需重启生效。";
      }
    }

    // Tab 2 内核钩子开关：绑定配置意图 + 独立徽标显示内核实时状态
    var hookLoaded = d.HOOK_LOADED === "1";
    var koDegraded = d.KO_FALLBACK === "1";
    var hookUsable = hookLoaded && !koDegraded;
    var cfgLadderOn = d.CFG_LADDER_HOOK_ENABLE === "1";
    var cfgFullOn   = d.CFG_FULL_HOOK_ENABLE === "1";
    setSwitch("ladderSwitch", cfgLadderOn);
    setSwitch("fullHookSwitch", cfgFullOn);
    $("ladderSwitch").disabled = !hookUsable;
    $("fullHookSwitch").disabled = !hookUsable;
    if ($("ladderResetBtn")) $("ladderResetBtn").disabled = !hookUsable;
    updateHookNodePill("ladderNodePill", cfgLadderOn, d.LADDER_HOOK === "1", hookLoaded, isHt, koDegraded);
    updateHookNodePill("fullHookNodePill", cfgFullOn, d.FULL_HOOK === "1", hookLoaded, isHt, koDegraded);
    updateWarmNodePill("warmNodePill", d, isHt);
    if ($("ladderResetHint")) $("ladderResetHint").textContent = ladderStateText(d, false);

    // Tab 1 服务状态 & 清节点按钮运行态禁用
    var svcUp = num(d.SVC_PID, 0) > 0;
    var zwUp = num(d.ZW_PID, 0) > 0;
    var cwUp = num(d.CW_PID, 0) > 0;
    $("svcSummary").textContent =
      (svcUp ? "守护运行中" : "守护未运行") + " · " +
      (zwUp ? "控制器接管线程活跃" : (cwUp ? "Netlink 等待插电" : "控制器空闲"));

    var clearBtn = $("clearNodesBtn");
    var clearHint = $("clearNodesHint");
    if (clearBtn) {
      clearBtn.disabled = zwUp;
      clearBtn.title = zwUp ? "充电中请先停止接管" : "";
    }
    if (clearHint) clearHint.hidden = !zwUp;

    // Tab 3 诊断指标（8 格：3 进程 + 电池 + 3 内核钩子 + 掉压保护）
    $("pidSvc").textContent = svcUp ? d.SVC_PID : "未运行";
    $("pidZw").textContent = zwUp ? d.ZW_PID : "未运行";
    $("pidCw").textContent = cwUp ? d.CW_PID : "空闲";

    var soh = String(d.BATT_SOH || "").trim();
    var hasRm = d.BATT_RM !== undefined && d.BATT_RM !== "" && isFinite(Number(d.BATT_RM)) && Number(d.BATT_RM) >= 0;
    var rm = hasRm ? Math.round(Number(d.BATT_RM)) : -1;
    var fcc = num(d.BATT_FCC, 0);
    var capText = fcc > 0 ? (rm >= 0 ? (rm + " / " + fcc + " mAh") : (fcc + " mAh")) : "";
    if (soh && soh !== "0") {
      renderKvTwoLine($("battSoh"), soh + "%", capText);
    } else {
      renderKvTwoLine($("battSoh"), capText || "—", "");
    }

    var ws = parseWarmStat(d);
    if (!hookLoaded) {
      renderKvTwoLine($("warmState"), "未加载", "");
    } else if (koDegraded) {
      renderKvTwoLine($("warmState"), "钩子已降级", "用户态控充");
    } else if (ws.valid && !ws.uOk && !ws.pOk) {
      renderKvTwoLine($("warmState"), "探针未注册", "见 dmesg");
    } else if (d.WARM_HOOK === "1") {
      var wMain = (ws.uAct || ws.pAct) ? "生效中 (50.0°C)" : "已开启 · 待捕获";
      var wSub = "";
      if (ws.uAct && ws.pAct) {
        wSub = "UFCS/PPS · 改写 " + ws.patched;
      } else if (ws.uAct) {
        wSub = "UFCS" + (ws.uOrig > 0 ? (" 原" + (ws.uOrig / 10).toFixed(1) + "°C") : "") + " · " + ws.patched + "次";
      } else if (ws.pAct) {
        wSub = "PPS" + (ws.pOrig > 0 ? (" 原" + (ws.pOrig / 10).toFixed(1) + "°C") : "") + " · " + ws.patched + "次";
      } else {
        wSub = (ws.uOk && ws.pOk ? "UFCS/PPS 就绪" : (ws.uOk ? "UFCS 就绪" : "PPS 就绪"));
      }
      renderKvTwoLine($("warmState"), wMain, wSub);
    } else {
      var wIdleMain = isHt ? "高温恢复原厂" : "待机 (原厂)";
      var origT = ws.uOrig || ws.pOrig;
      var wIdleSub = origT > 0
        ? ("原值 " + (origT / 10).toFixed(1) + "°C · 改写 " + ws.patched)
        : ((ws.uOk && ws.pOk ? "UFCS/PPS 就绪" : (ws.uOk ? "UFCS 就绪" : (ws.pOk ? "PPS 就绪" : "就绪"))) + (ws.patched > 0 ? (" · 改写 " + ws.patched) : ""));
      renderKvTwoLine($("warmState"), wIdleMain, wIdleSub);
    }

    var fs = parseFullStat(d);
    if (!hookLoaded) {
      renderKvTwoLine($("fullHookState"), "未加载", "");
    } else if (koDegraded) {
      renderKvTwoLine($("fullHookState"), "钩子已降级", "用户态控充");
    } else if (!fs.kprobeOk) {
      renderKvTwoLine($("fullHookState"), "未注册", "");
    } else {
      var fMain = d.FULL_HOOK === "1" ? "生效中" : (isHt ? "高温暂关" : (cfgFullOn ? "待接管启用" : "未启用"));
      renderKvTwoLine($("fullHookState"), fMain, "已拦截 " + fs.blocked + " 次");
    }

    renderKvTwoLine(
      $("ladderState"),
      koDegraded ? "钩子已降级" : ladderStateText(d, true),
      koDegraded ? "用户态控充 · 阶梯改写不可用" : (hookLoaded ? ("改写 " + (d.PUC_PATCHED || "0") + " · 跳过 " + (d.PUC_SKIPPED || "0")) : "")
    );

    var dropCnt = num(d.DROP_COUNT, 0);
    var maxRe = num(d.CFG_MAX_REENGAGE, 3);
    var dropSub = d.CTL_PHASE === "drop_latched" ? "已熔断（降温/5min 恢复）"
      : (d.CTL_PHASE === "bus_drop" ? "掉 5V 释放中"
      : (dropCnt > 0 ? "已触发重接管保护" : (zwUp ? "本次会话正常" : "待机")));
    renderKvTwoLine($("dropState"), dropCnt + " / " + maxRe + " 次", dropSub);

    renderModuleStatus(d);
    renderVolumeControls(d);
    renderZramControls(d);
    livePush(d);
    liveRender();
    renderHealth(d);

    var activeEl = document.activeElement;
    var editingTuning = !!(activeEl && activeEl.tagName === "INPUT" && $("tab-tuning") && $("tab-tuning").contains(activeEl));
    if (!state.dirty && !editingTuning) {
      fillTuningForm(d);
    }
  }

  function formatFieldValue(intVal, scale) {
    return scale === 10 ? (intVal / 10).toFixed(1) : String(intVal);
  }

  function fillTuningForm(d) {
    var baseline = {};
    for (var i = 0; i < FORM_FIELDS.length; i++) {
      var f = FORM_FIELDS[i];
      var confKey = f[0], inputId = f[1], scale = f[3], defVal = f[4];
      var intVal = Math.round(num(d["CFG_" + confKey], defVal));
      baseline[confKey] = intVal;
      var el = $(inputId);
      if (el) el.value = formatFieldValue(intVal, scale);
    }
    state.formBaseline = baseline;
    syncFsRecoverMax(baseline.WARN_ZONE);
    setDirty(false);
  }

  function restoreAllFieldsFromBaseline() {
    var base = state.formBaseline;
    if (!base) return;
    for (var i = 0; i < FORM_FIELDS.length; i++) {
      var f = FORM_FIELDS[i];
      var el = $(f[1]);
      if (el && base[f[0]] !== undefined) {
        el.value = formatFieldValue(base[f[0]], f[3]);
      }
    }
    syncFsRecoverMax(base.WARN_ZONE);
  }

  function syncBaselineFromPairs(pairs) {
    if (!pairs || !pairs.length) return;
    var kvMap = {};
    for (var i = 0; i < pairs.length; i++) {
      var eq = pairs[i].indexOf("=");
      if (eq > 0) kvMap[pairs[i].slice(0, eq)] = pairs[i].slice(eq + 1);
    }
    if (state.status) {
      for (var k in kvMap) {
        if (kvMap.hasOwnProperty(k)) state.status["CFG_" + k] = kvMap[k];
      }
    }
    if (!state.formBaseline) return;
    for (var j = 0; j < FORM_FIELDS.length; j++) {
      var f = FORM_FIELDS[j];
      var confKey = f[0];
      if (kvMap.hasOwnProperty(confKey)) {
        state.formBaseline[confKey] = Math.round(num(kvMap[confKey], f[4]));
      }
    }
    if (kvMap.hasOwnProperty("WARN_ZONE")) {
      syncFsRecoverMax(state.formBaseline.WARN_ZONE);
    }
  }

  function restoreHvFieldsFromBaseline() {
    var base = state.formBaseline;
    if (!base) return;
    for (var i = 0; i < FORM_FIELDS.length; i++) {
      var f = FORM_FIELDS[i];
      if (!f[5]) continue;
      var el = $(f[1]);
      if (el && base[f[0]] !== undefined) {
        el.value = formatFieldValue(base[f[0]], f[3]);
      }
    }
    syncFsRecoverMax(base.WARN_ZONE);
  }

  function isFormDirty() {
    var base = state.formBaseline;
    if (!base) return false;
    for (var i = 0; i < FORM_FIELDS.length; i++) {
      var f = FORM_FIELDS[i];
      if (f[5] && !state.hvUnlocked) continue;
      var el = $(f[1]);
      if (!el) continue;
      var raw = String(el.value || "").trim();
      if (!raw) return true;
      var n = Number(raw);
      if (!isFinite(n)) return true;
      var curInt = Math.round(n * f[3]);
      if (curInt !== base[f[0]]) return true;
    }
    return false;
  }

  function setDirty(on) {
    state.dirty = !!on;
    $("saveBar").classList.toggle("dirty", !!on);
    $("dirtyText").textContent = on ? "有未保存的参数更改" : "参数已同步";
    $("discardBtn").disabled = !on;
    $("saveConfBtn").disabled = !on;
  }

  async function loadStatus(force) {
    if (csvScrubbing) return;
    if (polling && !force) return;
    polling = true;
    var myStatusGen = ++statusGen;
    var startMutGen = mutationGen;
    try {
      var res = await execAsync(sh("status"));
      if (myStatusGen !== statusGen || startMutGen !== mutationGen) return;
      var kv = parseKV(res.out);
      if (isCmdOk(res, kv)) {
        renderStatus(kv);
      } else {
        $("phasePill").className = "status-pill offline";
        $("phaseText").textContent = hasKsu() ? "读取失败" : "预览模式";
        renderNotices({});
      }
    } finally {
      if (myStatusGen === statusGen) polling = false;
    }
  }

  async function applyConfPairs(pairs, opts) {
    opts = opts || {};
    if (!opts.quiet) setBusy(true);
    mutationGen++;
    try {
      var quotedPairs = [];
      for (var pi = 0; pi < pairs.length; pi++) {
        if (!/^[A-Z][A-Z0-9_]*=[A-Za-z0-9_-]+$/.test(pairs[pi])) {
          toast("无效的参数格式: " + pairs[pi]);
          if (opts.onRollback) opts.onRollback();
          return false;
        }
        quotedPairs.push("'" + pairs[pi] + "'");
      }
      var res = await execAsync(sh("set_conf " + quotedPairs.join(" ")));
      var kv = parseKV(res.out);
      if (isCmdOk(res, kv)) {
        syncBaselineFromPairs(pairs);
        if (opts.successMsg) {
          toast(opts.successMsg);
        } else if (kv.VOLUME_REBOOT_REQUIRED === "1" || kv.ZRAM_CHANGED === "1") {
          var msgs = [];
          if (kv.VOLUME_REBOOT_REQUIRED === "1") {
            msgs.push("媒体音量档位已保存，重启后生效");
          }
          if (kv.ZRAM_CHANGED === "1") {
            if (kv.ZRAM_APPLY_RC === "0") {
              var zmsg = "ZRAM 已立即应用：" + fmtZramSize(kv.ZRAM_APPLIED_MB) + " · " + (kv.ZRAM_APPLIED_ALGO || "—");
              if (kv.ZRAM_FALLBACK === "1") zmsg += "（配置算法不可用，已自动回退）";
              msgs.push(zmsg);
            } else {
              msgs.push("ZRAM 配置已保存，但立即应用失败（rc=" + (kv.ZRAM_APPLY_RC || "?") + "），重启后将重试");
            }
          }
          toast(msgs.join("；"));
        } else if (kv.DEFERRED_HIGH_TEMP === "1") {
          toast("配置已保存；当前处于高温退回原厂状态，降温恢复后自动生效");
        } else if (kv.REPLUG_REQUIRED === "1") {
          toast("配置已保存，请物理重新拔插充电器使其生效");
        } else {
          toast("配置已应用并生效");
        }
        if (!opts.keepDirty) setDirty(isFormDirty());
        await loadStatus(true);
        return true;
      } else {
        toast(formatCmdError(res, kv, "保存失败"));
        if (opts.onRollback) opts.onRollback();
        if (opts.revertOnFail) await loadStatus(true);
        return false;
      }
    } finally {
      if (!opts.quiet) setBusy(false);
    }
  }

  function renderNodesFromLines(lines) {
    var host = $("nodesList");
    var mmiVal = null;
    var favs = [];
    var effMap = {};
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i];
      if (line.indexOf("MMI=") === 0) {
        mmiVal = line.slice(4);
      } else if (line.indexOf("FAV=") === 0) {
        var p = line.slice(4).split("|");
        favs.push({ name: p[0], fa: p[1], fv: p[2] });
      } else if (line.indexOf("EFF=") === 0) {
        var ep = line.slice(4).split("|");
        effMap[ep[0]] = ep[1] || "NA";
      }
    }
    host.textContent = "";
    function appendNodeRow(name, isForced, metaPrefix, metaBold, metaSuffix) {
      var row = document.createElement("div");
      row.className = "node-item" + (isForced ? " forced" : "");
      var nEl = document.createElement("span");
      nEl.className = "node-name";
      nEl.textContent = name;
      var mEl = document.createElement("span");
      mEl.className = "node-meta";
      mEl.appendChild(document.createTextNode(metaPrefix));
      var bEl = document.createElement("b");
      bEl.textContent = metaBold;
      mEl.appendChild(bEl);
      if (metaSuffix) mEl.appendChild(document.createTextNode(metaSuffix));
      row.appendChild(nEl);
      row.appendChild(mEl);
      host.appendChild(row);
    }
    if (mmiVal !== null) {
      appendNodeRow("mmi_charging_enable", mmiVal === "0", "当前 ", mmiVal, "");
    }
    for (var j = 0; j < favs.length; j++) {
      var n = favs[j];
      var eff = effMap[n.name] || "NA";
      appendNodeRow(n.name, n.fa === "1", "force=", n.fa + ":" + n.fv, " · eff=" + eff);
    }
    var subEl = $("nodesSubtitle");
    if (subEl && favs.length > 0) {
      subEl.textContent = favs.length + " 个核心强控节点实时状态";
    }
    if (!host.childNodes.length) {
      var empty = document.createElement("div");
      empty.className = "empty-tip";
      empty.textContent = "未能读取节点信息";
      host.appendChild(empty);
    }
  }

  function resetCsvUiEmpty(msg) {
    csvLoadGen++;
    state.csvDetail = null;
    state.csvPoints = [];
    var statsHost = $("csvStats");
    if (statsHost) {
      statsHost.textContent = "";
      var placeholders = ["点数 —", "峰值功率 —", "峰值温度 —", "Reset —"];
      for (var i = 0; i < placeholders.length; i++) {
        var sp = document.createElement("span");
        sp.textContent = placeholders[i];
        statsHost.appendChild(sp);
      }
    }
    if ($("csvSvg")) {
      var textEl = document.createElementNS("http://www.w3.org/2000/svg", "text");
      textEl.setAttribute("x", "170");
      textEl.setAttribute("y", "78");
      textEl.setAttribute("text-anchor", "middle");
      textEl.setAttribute("fill", "var(--mx-text-muted)");
      textEl.setAttribute("font-size", "12");
      textEl.textContent = msg || "暂无充电会话记录";
      $("csvSvg").textContent = "";
      $("csvSvg").appendChild(textEl);
    }
  }

  function updateCsvActionButtons(hasCsv) {
    if ($("exportCsvBtn")) $("exportCsvBtn").disabled = !hasCsv;
    if ($("deleteCsvBtn")) $("deleteCsvBtn").disabled = !hasCsv;
  }

  function renderCsvSelectFromLinesRaw(csvLines, key) {
    var sel = $("csvSelect");
    var prevVal = sel.value;
    if (key === lastCsvListKey && sel.options.length > 0) {
      updateCsvActionButtons(!!prevVal);
      return prevVal;
    }
    lastCsvListKey = key;

    sel.textContent = "";
    for (var j = 0; j < csvLines.length; j++) {
      var parts = csvLines[j].slice(4).split("|");
      var opt = document.createElement("option");
      opt.value = parts[0];
      opt.textContent = parts[0] + " (" + (parts[1] || 0) + " 行)";
      sel.appendChild(opt);
    }
    if (csvLines.length > 0) {
      if (prevVal) {
        for (var k = 0; k < sel.options.length; k++) {
          if (sel.options[k].value === prevVal) { sel.value = prevVal; break; }
        }
      }
      updateCsvActionButtons(true);
      return sel.value;
    }
    var emptyOpt = document.createElement("option");
    emptyOpt.value = "";
    emptyOpt.textContent = "暂无充电 CSV 记录";
    sel.appendChild(emptyOpt);
    updateCsvActionButtons(false);
    resetCsvUiEmpty();
    return "";
  }

  function syncCsvSheet(csvLines, current) {
    var list = [], i;
    for (i = 0; i < csvLines.length; i++) list.push(csvLines[i].slice(4).split("|"));
    var box = $("csvOptions");
    if (box) {
      box.textContent = "";
      for (i = 0; i < list.length; i++) {
        var nm = list[i][0], rows = list[i][1] || 0;
        var rowWrap = document.createElement("div");
        rowWrap.className = "mx-opt-row";
        var btn = document.createElement("button");
        btn.type = "button";
        btn.className = "mx-opt";
        btn.setAttribute("role", "option");
        btn.setAttribute("data-v", nm);
        btn.setAttribute("aria-selected", nm === current ? "true" : "false");
        btn.innerHTML = '<span class="mx-opt__check"><svg viewBox="0 0 26 26" aria-hidden="true">' +
          '<path d="M5.061 13.464 L10.725 18.943 L20.429 7.429" fill="none" stroke="currentColor" ' +
          'stroke-width="3.25" stroke-linecap="round" stroke-linejoin="round" pathLength="1"/></svg></span>' +
          '<span class="mx-opt__text"><span class="mx-opt__title"></span><span class="mx-opt__summary"></span></span>';
        btn.querySelector(".mx-opt__title").textContent = nm;
        btn.querySelector(".mx-opt__summary").textContent = rows + " 行";
        btn.addEventListener("click", function () {
          var v = this.getAttribute("data-v");
          var sel = $("csvSelect");
          if (sel) sel.value = v;
          markCsvSelected();
          closeCsvSheet();
          loadCsvData(v);
        });
        var delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.className = "mx-opt__del";
        delBtn.setAttribute("data-del", nm);
        delBtn.setAttribute("aria-label", "删除 " + nm);
        delBtn.setAttribute("title", "删除此记录");
        delBtn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
          '<polyline points="3 6 5 6 21 6"></polyline>' +
          '<path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"></path>' +
          '<path d="M10 11v6"></path><path d="M14 11v6"></path>' +
          '<path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"></path></svg>';
        delBtn.addEventListener("click", function (ev) {
          ev.stopPropagation();
          var targetFile = this.getAttribute("data-del");
          requestDeleteCsv(targetFile);
        });
        rowWrap.appendChild(btn);
        rowWrap.appendChild(delBtn);
        box.appendChild(rowWrap);
      }
    }
    var lbl = $("csvSelectValue");
    if (lbl) lbl.textContent = current || "—";
    var sm = $("csvSelectSummary");
    if (sm) {
      var cur = null;
      for (i = 0; i < list.length; i++) if (list[i][0] === current) cur = list[i];
      sm.textContent = cur ? (cur[1] || 0) + " 行 · 共 " + list.length + " 份会话" : "暂无充电会话记录";
    }
    return current || "";
  }

  function markCsvSelected() {
    var sel = $("csvSelect");
    var cur = sel ? sel.value : "";
    var box = $("csvOptions");
    if (!box) return;
    var opts = box.querySelectorAll(".mx-opt");
    for (var i = 0; i < opts.length; i++) {
      opts[i].setAttribute("aria-selected", opts[i].getAttribute("data-v") === cur ? "true" : "false");
    }
    if ($("csvSelectValue")) $("csvSelectValue").textContent = cur || "—";
  }

  // ---- 电池全部数据弹层 ----
  function fillHealthSheet(d) {
    function setv(id, v) { if ($(id)) $(id).textContent = (v === "" || v === undefined || v === null) ? "—" : v; }
    var bt = (num(d.BATT_TEMP, 0) / 10).toFixed(1);
    var st = (num(d.SHELL_TEMP, 0) / 10).toFixed(1);
    setv("hsSoc", d.UI_SOC ? d.UI_SOC + " %" : "—");
    setv("hsBattSoc", d.BATT_SOC ? d.BATT_SOC + " %" : "—");
    setv("hsVbat", d.VBAT_MV ? d.VBAT_MV + " mV" : "—");
    setv("hsIbat", d.IBAT_MA ? d.IBAT_MA + " mA" : "—");
    setv("hsTemp", bt + " / " + st + " °C");
    setv("hsPower", (num(d.PACK_MW, 0) / 1000).toFixed(1) + " W");

    setv("hsSoh", (d.HEALTH_SOH && d.HEALTH_SOH !== "0") ? d.HEALTH_SOH + " %" : ((d.BATT_SOH && d.BATT_SOH !== "0") ? d.BATT_SOH + " %" : "—"));
    setv("hsCycle", d.HEALTH_CYCLE ? d.HEALTH_CYCLE + " 次" : "—");
    setv("hsRm", d.HEALTH_RM ? d.HEALTH_RM + " mAh" : (d.BATT_RM ? d.BATT_RM + " mAh" : "—"));
    setv("hsFcc", d.HEALTH_FCC ? d.HEALTH_FCC + " mAh" : (d.BATT_FCC ? d.BATT_FCC + " mAh" : "—"));
    setv("hsVdiff", d.HEALTH_VDIFF ? d.HEALTH_VDIFF + " mV" : "—");

    setv("hsManu", d.HEALTH_MANU || "—");
    setv("hsNotify", d.HEALTH_NOTIFY !== undefined && d.HEALTH_NOTIFY !== "" ? d.HEALTH_NOTIFY : "—");
    var ttf = num(d.HEALTH_TTF, 0);
    setv("hsTtf", ttf > 0 ? Math.round(ttf / 60) + " 分钟" : "—");

    var cut = num(d.EFF_SHUTDOWN_VOLTAGE, 0);
    var cutEn = d.EFF_SHUTDOWN_ENABLE === "1" || d.CFG_SHUTDOWN_ENABLE === "1";
    var cutS = num(d.CFG_GAUGE_SHUTDOWN_VOLTAGE, cut || 2800);
    var cutT = num(d.CFG_GAUGE_TERM_VOLTAGE, cutS);
    setv("hsCutoff", cutEn ? (cutS + " mV") : "原厂 3100 mV");
    setv("hsTerm", cutEn ? (cutT + " mV") : "原厂 3100 mV");
    setv("hsJierong", cutEn ? ("已启用 · 门限 " + Math.min(cutS, cutT) + " mV") : "未启用");
  }

  function openHealthSheet() {
    var layer = $("healthSheet");
    if (!layer) return;
    if (state.status) fillHealthSheet(state.status);
    var sheet = layer.querySelector(".mx-sheet");
    if (!sheet) return;
    layer.classList.remove("is-open");
    sheet.classList.remove("is-in", "is-out");
    layer.hidden = false;
    syncScrollLock();
    var started = false;
    function startAnim() {
      if (started) return;
      started = true;
      layer.classList.add("is-open");
      sheet.classList.add("is-in");
    }
    requestAnimationFrame(function () { requestAnimationFrame(startAnim); });
    setTimeout(startAnim, 32);
  }

  function closeHealthSheet() {
    var layer = $("healthSheet");
    if (!layer || layer.hidden) return;
    var sheet = layer.querySelector(".mx-sheet");
    if (sheet) {
      sheet.classList.remove("is-in");
      sheet.classList.add("is-out");
    }
    layer.classList.remove("is-open");
    setTimeout(function () {
      layer.hidden = true;
      if (sheet) sheet.classList.remove("is-out");
      syncScrollLock();
    }, 240);
  }

  function openCsvSheet() {
    if (csvSheetBusy) return;
    var layer = $("csvSheet");
    if (!layer || !$("csvOptions").children.length) { toast("暂无充电会话记录"); return; }
    var sheet = layer.querySelector(".mx-sheet");
    if (csvSheetTimer) { clearTimeout(csvSheetTimer); csvSheetTimer = null; }
    layer.classList.remove("is-open");
    sheet.classList.remove("is-in", "is-out");
    markCsvSelected();
    layer.hidden = false;
    $("csvSelectTrigger").setAttribute("aria-expanded", "true");
    syncScrollLock();
    var started = false;
    function startAnim() {
      if (started) return;
      started = true;
      layer.classList.add("is-open");
      sheet.classList.add("is-in");
      var cur = $("csvOptions").querySelector('[aria-selected="true"]');
      if (cur && cur.scrollIntoView) cur.scrollIntoView({ block: "center" });
    }
    requestAnimationFrame(function () { requestAnimationFrame(startAnim); });
    csvSheetTimer = setTimeout(startAnim, 32);
  }

  function closeCsvSheet() {
    var layer = $("csvSheet");
    if (!layer || layer.hidden || csvSheetBusy) return;
    csvSheetBusy = true;
    if (csvSheetTimer) { clearTimeout(csvSheetTimer); csvSheetTimer = null; }
    var sheet = layer.querySelector(".mx-sheet");
    sheet.classList.remove("is-in");
    sheet.classList.add("is-out");
    layer.classList.remove("is-open");
    setTimeout(function () {
      layer.hidden = true;
      sheet.classList.remove("is-out");
      if ($("csvSelectTrigger")) $("csvSelectTrigger").setAttribute("aria-expanded", "false");
      csvSheetBusy = false;
      syncScrollLock();
    }, 270);
  }

  function renderCsvSelectFromLines(lines) {
    var csvLines = [];
    for (var i = 0; i < lines.length; i++) {
      if (lines[i].indexOf("CSV=") === 0) csvLines.push(lines[i]);
    }
    var key = csvLines.join("\n");
    var sel = $("csvSelect");
    var unchanged = (key === lastCsvListKey && sel && sel.options.length > 0);
    var v = renderCsvSelectFromLinesRaw(csvLines, key);
    if (!unchanged) {
      syncCsvSheet(csvLines, v);
    } else {
      markCsvSelected();
    }
    return v;
  }

  async function loadDiag(includeCsvChart) {
    var res = await execAsync(sh("diag"));
    var kv = parseKV(res.out);
    if (!isCmdOk(res, kv)) {
      if (hasKsu()) toast(formatCmdError(res, kv, "加载诊断信息失败"));
      return false;
    }
    var raw = String(res.out || "");
    var split = raw.split(/\r?\n---BEGIN---(?:\r?\n|$)/);
    var headLines = split[0].split(/\r?\n/);
    renderNodesFromLines(headLines);
    var firstCsv = renderCsvSelectFromLines(headLines);
    state.rawLogs = split.length > 1 ? split.slice(1).join("\n---BEGIN---\n") : "(暂无日志)";
    renderLogs();
    if (includeCsvChart && firstCsv) {
      await loadCsvData(firstCsv);
    }
    return true;
  }

  function triggerLoadDiag(includeCsvChart) {
    if (state.csvLoading) return;
    state.csvLoading = true;
    loadDiag(includeCsvChart).then(function (ok) {
      if (ok && includeCsvChart) state.csvLoaded = true;
      state.csvLoading = false;
    }, function () {
      state.csvLoading = false;
    });
  }

  async function loadNodes() {
    var res = await execAsync(sh("nodes"));
    var kv = parseKV(res.out);
    if (!isCmdOk(res, kv)) {
      if (hasKsu()) toast(formatCmdError(res, kv, "读取节点失败"));
      return false;
    }
    renderNodesFromLines(String(res.out || "").split(/\r?\n/));
    return true;
  }

  async function loadLogs() {
    var res = await execAsync(sh("logs 120"));
    var kv = parseKV(res.out);
    if (!isCmdOk(res, kv)) {
      if (hasKsu()) toast(formatCmdError(res, kv, "读取日志失败"));
      return false;
    }
    state.rawLogs = kv._BODY || "(暂无日志)";
    renderLogs();
    return true;
  }

  function renderLogs() {
    var lines = String(state.rawLogs || "").split(/\r?\n/);
    var f = state.logFilter;
    var filtered = [];
    for (var i = 0; i < lines.length; i++) {
      var l = lines[i];
      if (!l) continue;
      if (f === "events") {
        if (/ENGAGE|RE-ENGAGE|CAP |CV_ONLY|CV_UNLATCH|HIGH_TEMP_RELEASE|HIGH_TEMP_HOLD|HIGH_TEMP_BOOT_HOLD|HIGH_TEMP_RESUME|TIMER_RESET|TERMINATE|DONE_FULL_RESUME|WARM_HOOK|FULL_HOOK|LADDER_HOOK|LADDER_MV|BUS_DROP|DROP_RESET|DROP_DECAY|FAILSAFE|HARD_RED|EMERG|PROTO_SWITCH|PROTO_LOST|UFCS_ENABLE|VOOC_ENABLE|PPS_ENABLE|ALL_PROTOCOLS_DISABLED|STOP_AND_CLEAR|start /.test(l)) filtered.push(l);
      } else if (f === "warn") {
        if (/FAILSAFE|HARD_RED|EMERG|BUS_DROP|DROP_GATE|drop limit|HIGH_TEMP_RELEASE|HIGH_TEMP_HOLD|HIGH_TEMP_BOOT_HOLD|LADDER_HOOK_DEAD|ALL_PROTOCOLS_DISABLED|STOP_AND_CLEAR|FAIL|ERROR|MISSING|REPLUG|RELEASE_ALL|CLEANUP|PROTO_LOST/.test(l)) filtered.push(l);
      } else {
        filtered.push(l);
      }
    }
    $("logPre").textContent = filtered.length ? filtered.join("\n") : "(当前过滤条件下无日志)";
  }

  function pad2(n) {
    return n < 10 ? "0" + n : String(n);
  }

  function fmtClock(tsSec, withDate) {
    var t = Number(tsSec);
    if (!isFinite(t) || t <= 0) return "—";
    if (t < 1000000000) return fmtDuration(Math.round(t));
    var d = new Date(t * 1000);
    if (isNaN(d.getTime())) return "—";
    var hm = pad2(d.getHours()) + ":" + pad2(d.getMinutes()) + ":" + pad2(d.getSeconds());
    return withDate ? (pad2(d.getMonth() + 1) + "-" + pad2(d.getDate()) + " " + hm) : hm;
  }

  function fmtDuration(sec) {
    var s = Math.max(0, Math.round(Number(sec) || 0));
    var h = Math.floor(s / 3600);
    var m = Math.floor((s % 3600) / 60);
    var r = s % 60;
    if (h > 0) return h + "h " + pad2(m) + "m";
    if (m > 0) return m + "m " + pad2(r) + "s";
    return r + "s";
  }

  function parseCsvPoints(rows) {
    var out = [];
    for (var i = 0; i < rows.length; i++) {
      var c = rows[i].split(",");
      var s0 = String(c[0] || "").trim(), s1 = String(c[1] || "").trim(), s2 = String(c[2] || "").trim();
      if (!/^[0-9]+(\.[0-9]+)?$/.test(s0) || !/^[0-9]+$/.test(s1) || !/^[0-9]+$/.test(s2)) continue;
      if (Number(s2) <= 0) continue;
      var vb = num(c[2], 0);
      var ib = Math.abs(num(c[3], 0));
      out.push({
        ts: num(c[0], 0),
        soc: num(c[1], 0),
        vbat: vb,
        ibat: ib,
        temp: num(c[4], 0) / 10,
        vbus: num(c[5], 0),
        chgtype: String(c[6] || "").trim(),
        target: num(c[7], 0),
        note: c.length > 8 ? c.slice(8).join(",").trim() : "",
        power: (2 * vb * ib) / 1000000
      });
    }
    return out;
  }

  function getSeriesVal(pt, key) {
    if (key === "power") return pt.power;
    if (key === "current") return pt.ibat;
    if (key === "temp") return pt.temp;
    if (key === "soc") return pt.soc;
    return pt.vbat / 1000;
  }

  function createKvCell(label, valueText, subText) {
    var cell = document.createElement("div");
    cell.className = "kv-cell";
    var sp = document.createElement("span");
    sp.textContent = label;
    var b = document.createElement("b");
    b.textContent = valueText;
    cell.appendChild(sp);
    cell.appendChild(b);
    if (subText) {
      var sm = document.createElement("small");
      sm.textContent = subText;
      cell.appendChild(sm);
    }
    return cell;
  }

  function renderCsvDetailKpis(kv, points) {
    var grid = $("csvDetailGrid");
    if (!grid) return;
    grid.textContent = "";
    var proto = PROTO_MAP[kv.PROTO] || (kv.PROTO || "—");
    var durS = num(kv.DURATION_S, 0);
    var startSoc = num(kv.START_SOC, points.length ? points[0].soc : 0);
    var endSoc = num(kv.END_SOC, points.length ? points[points.length - 1].soc : 0);
    var dSoc = endSoc - startSoc;
    var ah = num(kv.CHARGE_AH, 0).toFixed(3);
    var wh = num(kv.CHARGE_WH, 0).toFixed(2);
    var minV = (num(kv.MIN_VBAT_MV, 0) / 1000).toFixed(3);
    var maxV = (num(kv.MAX_VBAT_MV, 0) / 1000).toFixed(3);
    var peakVbus = (num(kv.PEAK_VBUS_MV, 0) / 1000).toFixed(1);
    var fccRaw = kv.EST_FCC_AH || "NA";
    var fccVal = fccRaw !== "NA" ? ("~" + fccRaw + " Ah") : "不足以估算";
    var cvSocRaw = kv.CV_ONLY_SOC || "NA";
    var cvText = cvSocRaw !== "NA" ? (cvSocRaw + "% 触发") : "未触发";

    grid.appendChild(createKvCell("充电耗时 · 协议", fmtDuration(durS) + " · " + proto, "有效样本 " + valOr(kv.ROWS, points.length) + " 点"));
    grid.appendChild(createKvCell("SOC 变化", startSoc + "% → " + endSoc + "%", "净充入 " + (dSoc >= 0 ? "+" : "") + dSoc + "%"));
    grid.appendChild(createKvCell("估算充入电量", ah + " Ah", wh + " Wh (梯形积分)"));
    grid.appendChild(createKvCell("峰值功率 / 电流", valOr(kv.PEAK_W, "0.0") + " W · " + valOr(kv.PEAK_MA, "0") + " mA", "最低 " + valOr(kv.MIN_W, "0.0") + " W · " + valOr(kv.MIN_MA, "0") + " mA"));
    grid.appendChild(createKvCell("温区与电压区间", valOr(kv.MIN_T, "0.0") + "~" + valOr(kv.PEAK_T, "0.0") + " °C", minV + "~" + maxV + "V · VBUS≤" + peakVbus + "V"));
    var badRows = num(kv.BAD_ROWS, 0);
    grid.appendChild(createKvCell("等效容量与事件", fccVal, "保护 " + valOr(kv.PROTECT_HITS, 0) + " · TR " + valOr(kv.TIMER_DONE, 0) + " · CV " + cvText + (badRows > 0 ? " · 坏行 " + badRows + " 已跳过" : "")));
  }

  function niceCeil(v, steps) {
    for (var i = 0; i < steps.length; i++) { if (v <= steps[i]) return steps[i]; }
    var m = steps[steps.length - 1];
    return Math.ceil(v / m) * m;
  }

  // 多量纲策略：左轴为 2S 包功率(W)；其余指标归一化显示（电流 0~峰值档、温度 20℃ 档、SOC 0~100%、单芯电压 2.8~5.0V）
  function buildScrubOverlay(svg) {
    var g = document.createElementNS("http://www.w3.org/2000/svg", "g");
    g.setAttribute("id", "csvScrubGroup");
    var line = document.createElementNS("http://www.w3.org/2000/svg", "line");
    line.setAttribute("stroke", "var(--mx-text-muted)");
    line.setAttribute("stroke-width", "1.2");
    line.setAttribute("stroke-dasharray", "3 2");
    line.style.display = "none";
    g.appendChild(line);
    var dots = {};
    for (var i = 0; i < CSV_SERIES_META.length; i++) {
      var k = CSV_SERIES_META[i].key;
      var cir = document.createElementNS("http://www.w3.org/2000/svg", "circle");
      cir.setAttribute("r", "3.6");
      cir.setAttribute("fill", CSV_SERIES_META[i].color);
      cir.setAttribute("stroke", "var(--mx-surface)");
      cir.setAttribute("stroke-width", "1.5");
      cir.style.display = "none";
      g.appendChild(cir);
      dots[k] = cir;
    }
    svg.appendChild(g);
    csvScrubEls = { g: g, line: line, dots: dots };
  }

  function syncSeriesChipsUi() {
    var bar = $("csvSeriesBar");
    if (!bar) return;
    var btns = bar.querySelectorAll(".series-chip");
    for (var i = 0; i < btns.length; i++) {
      var k = btns[i].getAttribute("data-series");
      btns[i].classList.toggle("active", !!state.csvSeries[k]);
    }
  }

  function buildReadoutDom() {
    var box = $("csvDetailReadout");
    if (!box) return;
    box.textContent = "";
    var top = document.createElement("div");
    top.className = "readout-top";
    var timeEl = document.createElement("span");
    var noteEl = document.createElement("span");
    noteEl.className = "readout-note";
    noteEl.hidden = true;
    top.appendChild(timeEl);
    top.appendChild(noteEl);
    var metrics = document.createElement("div");
    metrics.className = "readout-metrics";
    var vals = {};
    var spec = [["power", "功率(包)", "W"], ["ibat", "电流", "mA"], ["vbat", "单芯电压", "V"], ["temp", "温度", "°C"], ["vbus", "VBUS", "V"], ["target", "目标电流", "mA"]];
    for (var i = 0; i < spec.length; i++) {
      var wrap = document.createElement("span");
      var em = document.createElement("span");
      em.className = "ro-k";
      em.textContent = spec[i][1] + " ";
      var b = document.createElement("b");
      wrap.appendChild(em);
      wrap.appendChild(b);
      metrics.appendChild(wrap);
      vals[spec[i][0]] = b;
    }
    box.appendChild(top);
    box.appendChild(metrics);
    csvReadoutEls = { box: box, timeEl: timeEl, noteEl: noteEl, vals: vals };
  }

  // 温度轴按 20℃ 档位吸附，避免小幅温升被拉满整个高度
  function tempBucketDomain(points) {
    var lo = Infinity, hi = -Infinity;
    for (var i = 0; i < points.length; i++) {
      var v = points[i].temp;
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
    if (!isFinite(lo) || !isFinite(hi)) return { lo: 20, hi: 60 };
    var a2 = Math.floor(lo / 20) * 20, b2 = Math.ceil(hi / 20) * 20;
    if (b2 - a2 < 20) b2 = a2 + 20;
    return { lo: a2, hi: b2 };
  }

  function renderCsvDetailChart() {
    var svg = $("csvDetailSvg");
    if (!svg) return;
    var detail = state.csvDetail;
    var points = detail ? detail.points : [];
    var kv = detail ? detail.kv : {};
    if (!points.length) {
      csvDetailPlot = null;
      csvScrubEls = null;
      svg.innerHTML = '<text x="180" y="102" text-anchor="middle" fill="var(--mx-text-muted)" font-size="12">该会话暂无有效采样点</text>';
      updateCsvScrubVisual();
      return;
    }
    var active = [];
    for (var si = 0; si < CSV_SERIES_META.length; si++) {
      if (state.csvSeries[CSV_SERIES_META[si].key]) active.push(CSV_SERIES_META[si]);
    }
    if (!active.length) active.push(CSV_SERIES_META[0]);

    var W = 360, H = 198, padL = 21, padR = 10, padT = 27, padB = 20;
    var plotW = W - padL - padR, plotH = H - padT - padB;

    var maxP = 0, maxI = 0;
    for (var k = 0; k < points.length; k++) {
      if (points[k].power > maxP) maxP = points[k].power;
      if (points[k].ibat > maxI) maxI = points[k].ibat;
    }
    maxP = Math.max(maxP, num(kv.PEAK_W, 0));
    var axP = niceCeil(maxP * 1.06, [20, 30, 40, 60, 80, 100, 120, 140, 160, 200]);
    // SOC 固定 0~100%、单芯电压固定 2.8~5.0V、温度按 20℃ 档位、电流 0~niceCeil(峰值)
    var domains = {
      temp: tempBucketDomain(points),
      soc: { lo: 0, hi: 100 },
      vbat: { lo: 2.8, hi: 5.0 },
      current: { lo: 0, hi: niceCeil(Math.max(1000, maxI * 1.05), [2000, 4000, 6000, 8000, 10000, 12000, 14000]) }
    };

    var t0 = points[0].ts, t1 = points[points.length - 1].ts;
    var useTs = points.length > 1 && t1 > t0 && t0 > 0;
    var px = [], ysArr = {};
    for (var aj = 0; aj < active.length; aj++) ysArr[active[aj].key] = [];
    for (var p2 = 0; p2 < points.length; p2++) {
      var pt = points[p2];
      var rx = points.length === 1 ? 0.5 : (useTs ? ((pt.ts - t0) / (t1 - t0)) : (p2 / (points.length - 1)));
      rx = Math.max(0, Math.min(1, rx));
      var x = padL + rx * plotW;
      px.push(x);
      for (var aj2 = 0; aj2 < active.length; aj2++) {
        var mm = active[aj2], val, ry;
        if (mm.key === "power") { val = pt.power; ry = val / axP; }
        else { var d = domains[mm.key] || { lo: 0, hi: 1 }; val = getSeriesVal(pt, mm.key); ry = (val - d.lo) / (d.hi - d.lo || 1); }
        ry = Math.max(0, Math.min(1, ry));
        // 功率用整轴；其余系列在绘图区上方 92% 高度内展开（底部留 8% 缓冲）
        var yy2 = (mm.key === "power") ? (H - padB - ry * plotH) : (padT + (1 - ry) * plotH * 0.92);
        ysArr[mm.key].push(yy2);
      }
    }
    csvDetailPlot = { W: W, H: H, padL: padL, padR: padR, padT: padT, padB: padB, active: active, px: px, ys: ysArr, rect: null };

    var html = [];
    for (var g2 = 0; g2 <= 4; g2++) {
      var gy = padT + (g2 / 4) * plotH;
      html.push('<line x1="' + padL + '" y1="' + gy.toFixed(1) + '" x2="' + (W - padR) + '" y2="' + gy.toFixed(1) + '" stroke="var(--mx-border)" stroke-width="1"/>');
    }
    if (state.csvSeries.power) {
      for (var gl = 0; gl <= 4; gl++) {
        var lv = axP * (4 - gl) / 4;
        html.push('<text x="' + (padL - 4) + '" y="' + (padT + (gl / 4) * plotH + 3).toFixed(1) + '" text-anchor="end" fill="var(--mx-text-muted)" font-size="9">' + Math.round(lv) + '</text>');
      }
      html.push('<text x="2" y="9" text-anchor="start" fill="var(--mx-text-muted)" font-size="9" font-weight="600">功率 W</text>');
    }

    // 后端已按极值+事件保真降采样（<=160 点）。
    // 用 Catmull-Rom 转三次贝塞尔，避免扎眼的折线；点数多时张力取 1.0 足够顺滑又不过冲。
    for (var ci = 0; ci < active.length; ci++) {
      var m2 = active[ci];
      var xs2 = px, ys2 = ysArr[m2.key];
      var n2 = xs2.length;
      if (n2 === 0) continue;
      if (n2 === 1) {
        html.push('<circle cx="' + xs2[0].toFixed(1) + '" cy="' + ys2[0].toFixed(1) + '" r="2" fill="' + m2.color + '"/>');
        continue;
      }
      var dpath = "M" + xs2[0].toFixed(1) + "," + ys2[0].toFixed(1);
      for (var ii = 0; ii < n2 - 1; ii++) {
        var p0x = (ii > 0) ? xs2[ii - 1] : xs2[ii];
        var p0y = (ii > 0) ? ys2[ii - 1] : ys2[ii];
        var p1x = xs2[ii], p1y = ys2[ii];
        var p2x = xs2[ii + 1], p2y = ys2[ii + 1];
        var p3x = (ii + 2 < n2) ? xs2[ii + 2] : p2x;
        var p3y = (ii + 2 < n2) ? ys2[ii + 2] : p2y;
        var c1x = p1x + (p2x - p0x) / 6;
        var c1y = p1y + (p2y - p0y) / 6;
        var c2x = p2x - (p3x - p1x) / 6;
        var c2y = p2y - (p3y - p1y) / 6;
        dpath += " C" + c1x.toFixed(1) + "," + c1y.toFixed(1) +
                 " " + c2x.toFixed(1) + "," + c2y.toFixed(1) +
                 " " + p2x.toFixed(1) + "," + p2y.toFixed(1);
      }
      html.push('<path d="' + dpath + '" fill="none" stroke="' + m2.color +
        '" stroke-width="' + (m2.key === "power" ? 1.7 : 1.2) +
        '" stroke-linejoin="round" stroke-linecap="round"/>');
    }

    // 各系列最高/最低点标注（带简易碰撞检测顺移，避免文字重叠）
    var placed = [];
    for (var ti = 0; ti < active.length; ti++) {
      var mm2 = active[ti];
      var hiIdx = -1, loIdx = -1, hiV = -Infinity, loV = Infinity;
      for (var qi = 0; qi < points.length; qi++) {
        var qv = getSeriesVal(points[qi], mm2.key);
        if (qv > hiV) { hiV = qv; hiIdx = qi; }
        if (qv < loV) { loV = qv; loIdx = qi; }
      }
      var tagAt = function (idx2, isMax) {
        if (idx2 < 0 || ysArr[mm2.key][idx2] === undefined) return;
        var yy = ysArr[mm2.key][idx2];
        var v = getSeriesVal(points[idx2], mm2.key);
        var txt = mm2.key === "power" ? v.toFixed(1) + "W"
          : mm2.key === "current" ? Math.round(v) + "mA"
          : mm2.key === "temp" ? v.toFixed(1) + "℃"
          : mm2.key === "soc" ? Math.round(v) + "%"
          : v.toFixed(3) + "V";
        html.push('<circle cx="' + px[idx2].toFixed(1) + '" cy="' + yy.toFixed(1) + '" r="2.4" fill="' + mm2.color + '"/>');
        var tx = Math.max(padL + 20, Math.min(W - padR - 18, px[idx2]));
        var topL = padT + 4, botL = H - padB + 2;
        var ty = isMax ? (yy - 5) : (yy + 9);
        for (var attempt = 0; attempt < 4; attempt++) {
          var clash = false;
          for (var qq = 0; qq < placed.length; qq++) {
            if (Math.abs(placed[qq].y - ty) < 8 && Math.abs(placed[qq].x - tx) < 46) { clash = true; break; }
          }
          if (!clash) break;
          ty += isMax ? -9 : 9;
        }
        if (ty > botL) ty = yy - 5;
        if (ty < topL) ty = yy + 9;
        ty = Math.max(topL, Math.min(botL, ty));
        placed.push({ x: tx, y: ty });
        html.push('<text x="' + tx.toFixed(1) + '" y="' + ty.toFixed(1) + '" text-anchor="middle" fill="' + mm2.color + '" font-size="8" font-weight="700">' + txt + '</text>');
      };
      tagAt(hiIdx, true);
      if (loIdx !== hiIdx) tagAt(loIdx, false);
    }

    var xShort = (t1 - t0) < 120;
    var fmtX = function (ts) { var s = fmtClock(ts, false); return xShort ? s : s.slice(0, 5); };
    html.push('<text x="' + padL + '" y="' + (H - 5) + '" text-anchor="start" fill="var(--mx-text-muted)" font-size="9.5">' + fmtX(t0) + '</text>');
    if (points.length > 2) {
      var midTs = useTs ? (t0 + (t1 - t0) * 0.5) : points[Math.floor(points.length / 2)].ts;
      html.push('<text x="' + (padL + plotW / 2).toFixed(1) + '" y="' + (H - 5) + '" text-anchor="middle" fill="var(--mx-text-muted)" font-size="9.5">' + fmtX(midTs) + '</text>');
    }
    html.push('<text x="' + (W - padR) + '" y="' + (H - 5) + '" text-anchor="end" fill="var(--mx-text-muted)" font-size="9.5">' + fmtX(t1) + '</text>');

    if ($("csvAxisNote")) {
      var parts = [];
      if (state.csvSeries.power) parts.push("左轴 功率(包) 0–" + axP + "W");
      if (state.csvSeries.current) parts.push("电流 0–" + Math.round(domains.current.hi) + "mA");
      if (state.csvSeries.temp) parts.push("温度 " + domains.temp.lo + "–" + domains.temp.hi + "℃ 档");
      if (state.csvSeries.soc) parts.push("SOC 0–100%");
      if (state.csvSeries.vbat) parts.push("电压 2.8–5.0V(单芯)");
      $("csvAxisNote").textContent = "显示口径：" + parts.join("　·　");
    }

    svg.innerHTML = html.join("");
    buildScrubOverlay(svg);
  }

  function updateCsvScrubVisual() {
    var els = csvScrubEls;
    if (!els) { renderCsvDetailReadout(); return; }
    var plot = csvDetailPlot;
    var idx = state.csvScrubIdx;
    if (!plot || idx === null || idx < 0 || idx >= plot.px.length) {
      els.line.style.display = "none";
      for (var dk in els.dots) if (els.dots.hasOwnProperty(dk)) els.dots[dk].style.display = "none";
      renderCsvDetailReadout();
      return;
    }
    var xv = plot.px[idx];
    els.line.setAttribute("x1", xv.toFixed(1));
    els.line.setAttribute("x2", xv.toFixed(1));
    els.line.setAttribute("y1", plot.padT);
    els.line.setAttribute("y2", plot.H - plot.padB);
    els.line.style.display = "";
    var act = {};
    for (var i = 0; i < plot.active.length; i++) act[plot.active[i].key] = 1;
    for (var k2 in els.dots) {
      if (!els.dots.hasOwnProperty(k2)) continue;
      if (act[k2] && plot.ys[k2] && plot.ys[k2][idx] !== undefined) {
        els.dots[k2].setAttribute("cx", xv.toFixed(1));
        els.dots[k2].setAttribute("cy", plot.ys[k2][idx].toFixed(1));
        els.dots[k2].style.display = "";
      } else {
        els.dots[k2].style.display = "none";
      }
    }
    renderCsvDetailReadout();
  }

  function friendlyNote(note) {
    var raw = String(note || "").trim();
    if (!raw) return "";
    var out = [];
    if (NOTE_EVENT_MAP[raw]) {
      return NOTE_EVENT_MAP[raw];
    }
    for (var k in NOTE_EVENT_MAP) {
      if (NOTE_EVENT_MAP.hasOwnProperty(k) && raw.indexOf(k) === 0 && (raw.length === k.length || /[\s:(]/.test(raw.charAt(k.length)))) {
        out.push(NOTE_EVENT_MAP[k]);
        break;
      }
    }
    var mAdj = /adj=(-?\d+)/.exec(raw);
    var mErr = /err=(-?\d+)/.exec(raw);
    if (mAdj) out.push("每拍调整 " + (Number(mAdj[1]) > 0 ? "+" : "") + mAdj[1] + "%");
    if (mErr) out.push("电压误差 " + mErr[1] + " mV");
    if (out.length) return out.join(" · ");
    return raw;
  }

  function renderCsvDetailReadout() {
    if (!csvReadoutEls) buildReadoutDom();
    var R = csvReadoutEls;
    if (!R) return;
    var detail = state.csvDetail;
    var idx = state.csvScrubIdx;
    if (!detail || !detail.points.length || idx === null || idx < 0 || idx >= detail.points.length) {
      R.box.classList.remove("active");
      R.timeEl.textContent = "触摸图表查看详细数据";
      R.noteEl.hidden = true;
      for (var z in R.vals) if (R.vals.hasOwnProperty(z)) R.vals[z].textContent = "—";
      return;
    }
    var pt = detail.points[idx];
    R.box.classList.add("active");
    R.timeEl.textContent = fmtClock(pt.ts, false) + " · SOC " + pt.soc + "% · " + (PROTO_MAP[pt.chgtype] || (pt.chgtype || "—"));
    if (pt._nf === undefined) pt._nf = friendlyNote(pt.note);
    R.noteEl.textContent = pt._nf;
    R.noteEl.hidden = !pt._nf;
    R.vals.power.textContent = pt.power.toFixed(1);
    R.vals.ibat.textContent = pt.ibat;
    R.vals.vbat.textContent = (pt.vbat / 1000).toFixed(3);
    R.vals.temp.textContent = pt.temp.toFixed(1);
    R.vals.vbus.textContent = (pt.vbus / 1000).toFixed(2);
    R.vals.target.textContent = pt.target;
  }

  function openCsvModal() {
    var detail = state.csvDetail;
    if (!detail) {
      toast("暂无可分析的 CSV 会话");
      return;
    }
    var kv = detail.kv || {};
    var proto = PROTO_MAP[kv.PROTO] || (kv.PROTO || "—");
    var sClock = fmtClock(kv.START_TS, true);
    var eClock = fmtClock(kv.END_TS, false);
    $("csvModalKicker").textContent = "会话分析 · " + proto;
    $("csvModalTitle").textContent = (sClock !== "—" ? (sClock + " ~ " + eClock) : detail.file);
    $("csvModalSub").textContent = valOr(kv.ROWS, detail.points.length) + " 采样点 · 时长 " + fmtDuration(num(kv.DURATION_S, 0)) + " · " + detail.file;
    state.csvScrubIdx = null;
    syncSeriesChipsUi();
    renderCsvDetailKpis(kv, detail.points);
    try { renderCsvDetailChart(); } catch (e) { csvDetailPlot = null; }
    $("csvModalBackdrop").hidden = false;
    syncScrollLock();
  }

  function closeCsvModal() {
    var bd = $("csvModalBackdrop");
    if (bd) bd.hidden = true;
    csvScrubbing = false;
    scrubPending = false;
    if (csvDetailPlot) csvDetailPlot.rect = null;
    syncScrollLock();
  }

  function scrubCsvAtClientX(clientX) {
    if (!csvDetailPlot || !csvDetailPlot.px || !csvDetailPlot.px.length) return;
    var svg = $("csvDetailSvg");
    if (!svg) return;
    var rect = csvDetailPlot.rect;
    if (!rect || !rect.width) { rect = dSvgRect(svg); csvDetailPlot.rect = rect; }
    if (!rect.width) return;
    var svgX = ((clientX - rect.left) / rect.width) * csvDetailPlot.W;
    var bestIdx = 0;
    var bestDist = Infinity;
    var pxs = csvDetailPlot.px;
    for (var i = 0; i < pxs.length; i++) {
      var d = Math.abs(pxs[i] - svgX);
      if (d < bestDist) {
        bestDist = d;
        bestIdx = i;
      }
    }
    if (state.csvScrubIdx !== bestIdx) {
      state.csvScrubIdx = bestIdx;
      updateCsvScrubVisual();
    }
  }

  async function loadCsvData(filename) {
    if (!filename) return false;
    if (!isValidCsvName(filename)) {
      toast("无效的记录文件名");
      return false;
    }
    var myGen = ++csvLoadGen;
    var res = await execAsync(sh("csv_read '" + filename + "'"));
    if (myGen !== csvLoadGen) return false;
    var kv = parseKV(res.out);
    if (!isCmdOk(res, kv)) {
      resetCsvUiEmpty("读取充电记录失败");
      toast(formatCmdError(res, kv, "读取充电记录失败"));
      return false;
    }

    var protoLabel = PROTO_MAP[kv.PROTO] || (kv.PROTO || "—");
    /* 诊断页已改为会话列表，csvStats 容器不再存在——必须判空，
       否则这里抛 TypeError 会被外层 catch 成「读取该会话失败」。 */
    var statsHost = $("csvStats");
    if (statsHost) {
      statsHost.textContent = "";
      var statItems = [
        "点数 " + (kv.ROWS || 0),
        "峰值 " + (kv.PEAK_W || 0) + "W",
        "峰温 " + (kv.PEAK_T || 0) + "°C",
        protoLabel + " · TR " + (kv.TIMER_DONE || 0)
      ];
      for (var sIdx = 0; sIdx < statItems.length; sIdx++) {
        var sp = document.createElement("span");
        sp.textContent = statItems[sIdx];
        statsHost.appendChild(sp);
      }
    }

    var rows = String(kv._BODY || "").trim().split(/\r?\n/).filter(Boolean);
    var points = parseCsvPoints(rows);
    state.csvDetail = { file: filename, kv: kv, points: points };
    state.csvPoints = points;
    renderCsvChart(points);
    var modal = $("csvModalBackdrop");
    if (modal && !modal.hidden) {
      openCsvModal();
    }
    return true;
  }

  function requestDeleteCsv(filename) {
    if (state.busy) return;
    if (!filename || !isValidCsvName(filename)) {
      toast("暂无可删除的 CSV 记录");
      return;
    }
    openModal("删除充电记录", "确认永久删除 " + filename + "？此操作不可撤销。", function () {
      enqueueMutation(async function () {
        setBusy(true);
        try {
          var res = await execAsync(sh("csv_delete '" + filename + "'"));
          var kv = parseKV(res.out);
          if (!isCmdOk(res, kv)) {
            toast(formatCmdError(res, kv, "删除记录失败"));
            return;
          }
          var sel = $("csvSelect");
          var curSelected = (sel && sel.value) || (state.csvDetail ? state.csvDetail.file : "");
          var isCurrent = (filename === curSelected) || !!(state.csvDetail && state.csvDetail.file === filename);
          lastCsvListKey = null;
          if (isCurrent) {
            closeCsvModal();
            closeCsvSheet();
            if (sel) sel.value = "";
            resetCsvUiEmpty();
            updateCsvActionButtons(false);
            if ($("csvSelectValue")) $("csvSelectValue").textContent = "—";
            if ($("csvSelectSummary")) $("csvSelectSummary").textContent = "暂无充电会话记录";
            await loadDiag(true);
          } else {
            var ok = await loadDiag(false);
            if (ok) {
              var nowSel = sel ? sel.value : "";
              if (!nowSel) {
                closeCsvModal();
                closeCsvSheet();
              } else if (nowSel !== curSelected) {
                await loadCsvData(nowSel);
              }
            }
          }
          toast("已删除记录: " + filename);
        } finally {
          setBusy(false);
        }
      });
    });
  }

  /* ---------------- 充电会话列表（迷你折线）---------------- */
  function fmtDur(sec) {
    sec = Math.max(0, Math.round(sec));
    var h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s2 = sec % 60;
    if (h > 0) return h + "小时" + m + "分";
    if (m > 0) return m + "分" + s2 + "秒";
    return s2 + "秒";
  }

  function fmtTime(epoch) {
    var d = new Date(epoch * 1000);
    if (isNaN(d.getTime())) return "—";
    var mm = ("0" + (d.getMonth() + 1)).slice(-2);
    var dd = ("0" + d.getDate()).slice(-2);
    var hh = ("0" + d.getHours()).slice(-2);
    var mi = ("0" + d.getMinutes()).slice(-2);
    return mm + "/" + dd + " " + hh + ":" + mi;
  }

  function renderCsvChart(points) {
    var svg = $("csvSvg");
    // 诊断页已改为按钮入口，内嵌预览图不再存在；保留函数供详细弹窗复用
    if (!svg) return;
    if (!points.length) {
      svg.innerHTML = '<text x="170" y="78" text-anchor="middle" fill="var(--mx-text-muted)" font-size="12">该会话暂无有效采样点</text>';
      return;
    }
    var W = 340, H = 150, padL = 8, padR = 8, padT = 10, padB = 14;
    var pwrs = [], vbats = [], temps = [];
    for (var i = 0; i < points.length; i++) {
      pwrs.push(points[i].power);
      vbats.push(points[i].vbat / 1000);
      temps.push(points[i].temp);
    }
    var maxP = Math.max(10, Math.max.apply(null, pwrs) * 1.1);
    var minV = 3.2, maxV = 4.65;
    var minT = 20, maxT = 60;

    function mkLine(arr, lo, hi, color) {
      var pts = [];
      for (var j = 0; j < arr.length; j++) {
        var x = padL + (arr.length === 1 ? 0.5 : j / (arr.length - 1)) * (W - padL - padR);
        var ratio = (arr[j] - lo) / (hi - lo || 1);
        ratio = Math.max(0, Math.min(1, ratio));
        var y = H - padB - ratio * (H - padT - padB);
        pts.push(x.toFixed(1) + "," + y.toFixed(1));
      }
      return '<polyline points="' + pts.join(" ") + '" fill="none" stroke="' + color + '" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>';
    }

    svg.innerHTML =
      '<line x1="' + padL + '" y1="' + (H - padB) + '" x2="' + (W - padR) + '" y2="' + (H - padB) + '" stroke="var(--mx-divider)" stroke-width="1"/>' +
      mkLine(vbats, minV, maxV, "var(--mx-green)") +
      mkLine(temps, minT, maxT, "var(--mx-amber)") +
      mkLine(pwrs, 0, maxP, "var(--mx-primary)");
  }

  var TAB_NAMES = ["overview", "tuning", "diag", "settings"];
  var TAB_ORDER = { overview: 0, tuning: 1, diag: 2, settings: 3 };
  var curIdx = 0, baseX = 0, slideTimer = 0, slideListener = null;

  function clearSlideWait() {
    if (slideTimer) { clearTimeout(slideTimer); slideTimer = 0; }
    if (slideListener) {
      var track = $("mxTrack");
      if (track) track.removeEventListener("transitionend", slideListener);
      slideListener = null;
    }
  }

  function afterSlide(fn) {
    clearSlideWait();
    var track = $("mxTrack");
    var done = false;
    function run(e) {
      if (e && e.target !== track) return;
      if (done) return;
      done = true;
      clearSlideWait();
      fn();
    }
    slideListener = run;
    if (track) track.addEventListener("transitionend", run);
    slideTimer = setTimeout(function () { run(); }, 460);
  }

  function applyTab(i) {
    i = Math.max(0, Math.min(TAB_NAMES.length - 1, i));
    curIdx = i;
    var tab = TAB_NAMES[i];
    var track = $("mxTrack"), wrapEl = $("mxSwipe");
    if (track) {
      baseX = -(i * (wrapEl ? wrapEl.clientWidth : 0));
      track.style.transform = "translate3d(" + baseX + "px,0,0)";
    }
    var panels = document.querySelectorAll(".tab-panel");
    for (var k = 0; k < panels.length; k++) {
      var on = k === i;
      panels[k].classList.toggle("active", on);
      if (on) { panels[k].removeAttribute("aria-hidden"); panels[k].removeAttribute("inert"); }
      else { panels[k].setAttribute("aria-hidden", "true"); panels[k].setAttribute("inert", ""); }
    }
    var navs = document.querySelectorAll(".nav-item");
    for (var j = 0; j < navs.length; j++) {
      navs[j].classList.toggle("active", navs[j].getAttribute("data-tab") === tab);
    }
    state.tab = tab;
    if (typeof state.syncBackTop === "function") state.syncBackTop();
    clearSlideWait();
    if (tab === "diag") {
      afterSlide(function () {
        if (state.tab !== "diag") return;
        if (state.csvLoaded) {
          try { renderCsvChart(state.csvPoints || []); } catch (e) {}
          loadNodes();
          loadLogs();
        } else {
          triggerLoadDiag(true);
        }
      });
    }
  }

  function switchTab(tab) {
    if (TAB_ORDER[tab] === undefined || state.tab === tab) return;
    applyTab(TAB_ORDER[tab]);
  }

  function recalcBase() {
    var track = $("mxTrack"), wrapEl = $("mxSwipe");
    if (!track || !wrapEl) return;
    baseX = -(curIdx * wrapEl.clientWidth);
    track.style.transform = "translate3d(" + baseX + "px,0,0)";
  }
  window.addEventListener("resize", recalcBase);

  function bindSwipe() {
    var wrap = $("mxSwipe"), track = $("mxTrack");
    if (!wrap || !track) return;
    var N = TAB_NAMES.length, sx = 0, sy = 0, dx = 0, axis = null, dragging = false, raf2 = 0;
    function paint() { raf2 = 0; track.style.transform = "translate3d(" + (baseX + dx) + "px,0,0)"; }
    function sched() { if (!raf2) raf2 = requestAnimationFrame(paint); }
    wrap.addEventListener("touchstart", function (e) {
      if (e.touches.length !== 1) return;
      sx = e.touches[0].clientX; sy = e.touches[0].clientY;
      dx = 0; axis = null; dragging = true;
      track.classList.add("is-dragging");
      baseX = -(curIdx * (wrap.clientWidth || 0));
      if (raf2) { cancelAnimationFrame(raf2); raf2 = 0; }
      track.style.transform = "translate3d(" + baseX + "px,0,0)";
    }, { passive: true });
    wrap.addEventListener("touchmove", function (e) {
      if (!dragging || e.touches.length !== 1) return;
      if (axis === "v") return;
      var mx = e.touches[0].clientX - sx, my = e.touches[0].clientY - sy;
      if (axis === null) {
        var amx = Math.abs(mx), amy = Math.abs(my);
        if (amy > 6 && amy > amx) { axis = "v"; return; }
        if (amx <= 6 || amx <= amy) return;
        axis = "h";
      }
      if (e.cancelable) e.preventDefault();
      var d = mx;
      if ((curIdx === 0 && d > 0) || (curIdx === N - 1 && d < 0)) d /= 3;
      dx = d; sched();
    }, { passive: false });
    function end() {
      if (!dragging) return;
      dragging = false; axis = null;
      if (raf2) { cancelAnimationFrame(raf2); raf2 = 0; }
      track.classList.remove("is-dragging");
      var w = wrap.clientWidth || 0;
      var th = w ? Math.min(w * 0.22, 96) : 64;
      var next = curIdx;
      if (dx < -th && curIdx < N - 1) next = curIdx + 1;
      else if (dx > th && curIdx > 0) next = curIdx - 1;
      dx = 0;
      track.style.transform = "translate3d(" + baseX + "px,0,0)";
      if (next !== curIdx) applyTab(next);
    }
    wrap.addEventListener("touchend", end, { passive: true });
    wrap.addEventListener("touchcancel", end, { passive: true });
  }

  // Android WebView 对非 <a> 元素的 :active 不即时生效，补 is-pressed
  (function bindNavPress() {
    var items = document.querySelectorAll(".nav-item");
    for (var i = 0; i < items.length; i++) {
      (function (btn) {
        function on() { btn.classList.add("is-pressed"); }
        function off() { btn.classList.remove("is-pressed"); }
        btn.addEventListener("pointerdown", on, { passive: true });
        ["pointerup", "pointercancel", "pointerleave", "blur"].forEach(function (t) {
          btn.addEventListener(t, off, { passive: true });
        });
      })(items[i]);
    }
  })();

  function tryFullscreen() {
    try {
      if (document.fullscreenElement) return;
      var el = document.documentElement;
      if (!el.requestFullscreen) return;
      var pr = el.requestFullscreen({ navigationUI: "hide" });
      if (pr && pr.catch) pr.catch(function () {});
    } catch (e) {}
  }

  function applyThemeMode(mode, notify) {
    var next = (mode === "light" || mode === "dark") ? mode : "auto";
    if (next === "auto") document.documentElement.removeAttribute("data-theme");
    else document.documentElement.setAttribute("data-theme", next);
    try { localStorage.setItem(UI_THEME_KEY, next); } catch (e) {}

    var segs = document.querySelectorAll(".theme-seg-btn");
    for (var i = 0; i < segs.length; i++) {
      var on = segs[i].getAttribute("data-theme-mode") === next;
      segs[i].classList.toggle("active", on);
      segs[i].setAttribute("aria-pressed", on ? "true" : "false");
    }
    if (notify) {
      toast(next === "auto" ? "已跟随系统外观" : (next === "dark" ? "已切换到暗色主题" : "已切换到亮色主题"));
    }
  }

  function initTheme() {
    var saved = "auto";
    try { saved = localStorage.getItem(UI_THEME_KEY) || "auto"; } catch (e) {}
    applyThemeMode(saved, false);

    var segs = document.querySelectorAll(".theme-seg-btn");
    for (var i = 0; i < segs.length; i++) {
      segs[i].addEventListener("click", function () {
        applyThemeMode(this.getAttribute("data-theme-mode"), true);
      });
    }

    // 顶栏已移除快速切换按钮，亮暗仅由设置页分段控件控制
  }

  function getUiStyle() {
    var s = document.documentElement.getAttribute("data-ui-style");
    return UI_STYLE_ORDER.indexOf(s) >= 0 ? s : "miuix";
  }

  function applyUiStyle(style, notify) {
    var next = UI_STYLE_ORDER.indexOf(style) >= 0 ? style : "miuix";
    document.documentElement.setAttribute("data-ui-style", next);
    try { localStorage.setItem(UI_STYLE_KEY, next); } catch (e) {}
    try { window.dispatchEvent(new Event("resize")); } catch (e) {}

    var segs = document.querySelectorAll(".style-seg-btn[data-ui-style]");
    for (var i = 0; i < segs.length; i++) {
      var on = segs[i].getAttribute("data-ui-style") === next;
      segs[i].classList.toggle("active", on);
      segs[i].setAttribute("aria-pressed", on ? "true" : "false");
    }

    if (notify) toast("界面风格：" + UI_STYLE_LABELS[next]);
  }

  function initUiStyle() {
    var segs = document.querySelectorAll(".style-seg-btn[data-ui-style]");
    for (var i = 0; i < segs.length; i++) {
      segs[i].addEventListener("click", function () {
        applyUiStyle(this.getAttribute("data-ui-style"), true);
      });
    }
    // 顶栏已移除快速切换按钮，风格仅由设置页分段控件控制
    applyUiStyle(getUiStyle(), false);
  }

  // ---- 强调色 ----
  // 双风格共用同一强调色偏好，写入 CSS 变量 --mx-primary 系列。
  function isHexColor(v) {
    return typeof v === "string" && /^#[0-9a-fA-F]{6}$/.test(v);
  }

  function hexToRgb(hex) {
    return {
      r: parseInt(hex.slice(1, 3), 16),
      g: parseInt(hex.slice(3, 5), 16),
      b: parseInt(hex.slice(5, 7), 16)
    };
  }

  // 按亮度选择白字或黑字，保证按钮文字对比度
  function readableOn(hex) {
    var c = hexToRgb(hex);
    var lum = (0.299 * c.r + 0.587 * c.g + 0.114 * c.b) / 255;
    return lum > 0.62 ? "#16181d" : "#ffffff";
  }

  function applyAccent(hex, notify) {
    var next = isHexColor(hex) ? hex.toLowerCase() : ACCENT_DEFAULT;
    var root = document.documentElement;
    var c = hexToRgb(next);

    // 只注入"原始强调色"；所有派生色（按下态/浅底/暗色版）交给各风格 CSS
    // 用 color-mix 按当前主题计算，避免内联值把暗色主题和 Material 容器色锁死。
    root.style.setProperty("--accent-base", next);
    root.style.setProperty("--accent-rgb", c.r + "," + c.g + "," + c.b);
    root.style.setProperty("--md-primary", next);
    root.style.setProperty("--md-on-primary", readableOn(next));
    root.style.setProperty("--mx-on-primary", readableOn(next));

    try { localStorage.setItem(ACCENT_KEY, next); } catch (e) {}

    var sws = document.querySelectorAll(".accent-swatch[data-accent]");
    for (var i = 0; i < sws.length; i++) {
      var on = String(sws[i].getAttribute("data-accent")).toLowerCase() === next;
      sws[i].classList.toggle("active", on);
      sws[i].setAttribute("aria-pressed", on ? "true" : "false");
    }
    var picker = $("accentColor");
    if (picker && picker.value.toLowerCase() !== next) picker.value = next;
    var hexIn = $("accentHex");
    if (hexIn && document.activeElement !== hexIn) hexIn.value = next.toUpperCase();
    var tip = $("accentTip");
    if (tip) {
      tip.textContent = next === ACCENT_DEFAULT
        ? "点击色块快速切换，也可用取色器或输入 #RRGGBB 自定义；当前使用默认蓝。"
        : "点击色块快速切换，也可用取色器或输入 #RRGGBB 自定义；当前 " + next.toUpperCase() + "。";
    }

    if (notify) toast("强调色已更新：" + next.toUpperCase());
  }

  function getAccent() {
    var v = "";
    try { v = localStorage.getItem(ACCENT_KEY) || ""; } catch (e) {}
    return isHexColor(v) ? v.toLowerCase() : ACCENT_DEFAULT;
  }

  function initAccent() {
    var sws = document.querySelectorAll(".accent-swatch[data-accent]");
    for (var i = 0; i < sws.length; i++) {
      sws[i].addEventListener("click", function () {
        applyAccent(this.getAttribute("data-accent"), true);
      });
    }

    onEl("accentApplyBtn", "click", function () {
      var hexIn = $("accentHex");
      var raw = hexIn ? String(hexIn.value || "").trim() : "";
      if (raw && raw.charAt(0) !== "#") raw = "#" + raw;
      if (!isHexColor(raw)) {
        toast("请输入有效的 #RRGGBB 颜色值");
        if (hexIn) hexIn.focus();
        return;
      }
      applyAccent(raw, true);
    });

    onEl("accentResetBtn", "click", function () { applyAccent(ACCENT_DEFAULT, true); });

    onEl("accentColor", "input", function () { applyAccent(this.value, false); });

    var hexIn = $("accentHex");
    if (hexIn) {
      hexIn.addEventListener("keydown", function (e) {
        if (e.key === "Enter") { e.preventDefault(); if ($("accentApplyBtn")) $("accentApplyBtn").click(); }
      });
    }

    applyAccent(getAccent(), false);
  }

  // 返回顶部：仅当前 tab 面板滚动超过阈值时显示
  function bindBackTop() {
    var btn = $("backTopBtn");
    if (!btn) return;
    var THRESHOLD = 320;
    var ticking = false;

    function currentPanel() {
      return $("tab-" + state.tab);
    }

    function sync() {
      ticking = false;
      var p = currentPanel();
      var show = !!(p && p.scrollTop > THRESHOLD);
      btn.hidden = false; // 先解除 hidden，交给 class 控制可见性
      btn.classList.toggle("is-visible", show);
    }

    function onScroll() {
      if (ticking) return;
      ticking = true;
      requestAnimationFrame(sync);
    }

    // 每个面板独立滚动，需分别监听
    var panels = document.querySelectorAll(".tab-panel");
    for (var i = 0; i < panels.length; i++) {
      panels[i].addEventListener("scroll", onScroll, { passive: true });
    }

    btn.addEventListener("click", function () {
      var p = currentPanel();
      if (!p) return;
      try {
        p.scrollTo({ top: 0, behavior: "smooth" });
      } catch (e) {
        p.scrollTop = 0;
      }
    });

    // tab 切换后重新评估（不同面板滚动位置不同）
    state.syncBackTop = sync;
    sync();
  }

  // ---- 外链跳转：优先唤起本机 App（方案三：三级降级） ----
  //
  // 背景：KernelSU WebUI 跑在 WebView 内，iframe 触发自定义 scheme 在
  // 现代 WebView 中会被静默拦截，window.open 也常被禁用。
  // 因此按可靠性从高到低分三级：
  //   ① ksu.exec 调 `am start`（root shell，KernelSU 环境下确定可用）
  //   ② 顶层 location.href 跳 scheme（WebView 通常允许顶层导航）
  //   ③ 回退浏览器打开 https 链接
  function openExternal(scheme, fallback, label) {
    var settled = false;
    var timers = [];

    function done() {
      settled = true;
      for (var i = 0; i < timers.length; i++) clearTimeout(timers[i]);
      timers.length = 0;
    }

    function toFallback(reason) {
      if (settled) return;
      done();
      try {
        window.open(fallback, "_blank", "noopener");
      } catch (e) {
        try { location.href = fallback; } catch (e2) {}
      }
      toast("未能唤起 App，已改用浏览器打开" + (label ? "（" + label + "）" : ""));
    }

    // ① ksu.exec 调 am start —— 成功即视为已处理
    if (hasKsu()) {
      try {
        var cmd = 'am start -a android.intent.action.VIEW -d "' + scheme.replace(/"/g, '') + '"';
        window.ksu.exec(cmd, function (errno, stdout, stderr) {
          // errno 非 0 或输出含 Error 视为失败，交给下一级
          if (errno && errno !== 0) { toFallback("am_start_failed"); }
        });
        // am start 是同步的，给 600ms 观察窗口；无回调则视为已发出
        timers.push(setTimeout(function () {
          if (!settled) done();
        }, 600));
        return;
      } catch (e) {}
    }

    // ② 顶层导航到 scheme
    try {
      location.href = scheme;
    } catch (e) {
      toFallback("location_failed");
      return;
    }
    // 若页面仍在前台（没被切走），1.5s 后回退浏览器
    timers.push(setTimeout(function () {
      // 切到后台时 document.hidden 会变 true，说明 App 已接管
      if (document.hidden) { done(); return; }
      toFallback("no_response");
    }, 1500));
  }

  function bindAboutLinks() {
    var pairs = [
      ["openGithubBtn", "GitHub"],
      ["openCoolapkBtn", "酷安"]
    ];
    for (var i = 0; i < pairs.length; i++) {
      (function (id, label) {
        onEl(id, "click", function () {
          var scheme = this.getAttribute("data-scheme");
          var fallback = this.getAttribute("data-fallback");
          if (!scheme || !fallback) return;
          openExternal(scheme, fallback, label);
        });
      })(pairs[i][0], pairs[i][1]);
    }
  }

  function bindEvents() {
    // Tab 2 表单输入级事件委托：实时与 formBaseline 比对更新 dirty 状态
    (function bindDirtyDelegation() {
      var panel = $("tab-tuning");
      if (!panel) return;
      function syncDirty() { setDirty(isFormDirty()); }
      panel.addEventListener("input", syncDirty, true);
      panel.addEventListener("change", syncDirty, true);
    })();

    // 底部导航
    var navs = document.querySelectorAll(".nav-item");
    for (var i = 0; i < navs.length; i++) {
      navs[i].addEventListener("click", function () {
        switchTab(this.getAttribute("data-tab"));
      });
    }

    onEl("refreshBtn", "click", function () {
      if (state.busy) return;
      loadStatus(true);
      if (state.tab === "diag") loadDiag(true);
      toast("已刷新");
    });

    // Tab 2 协议开关（串行化 + 乐观更新 + 失败本地回滚，与表单 dirty 隔离）
    function handleProtoSwitchClick(cfgKey, switchId) {
      enqueueMutation(async function () {
        if (!state.status) return;
        var curU = state.status.CFG_UFCS_ENABLE === "0" ? "0" : "1";
        var curV = state.status.CFG_VOOC_ENABLE === "0" ? "0" : "1";
        var curP = state.status.CFG_PPS_ENABLE === "0" ? "0" : "1";
        var prevVal = state.status[cfgKey] === "0" ? "0" : "1";
        var next = prevVal === "1" ? "0" : "1";

        var nextU = cfgKey === "CFG_UFCS_ENABLE" ? next : curU;
        var nextV = cfgKey === "CFG_VOOC_ENABLE" ? next : curV;
        var nextP = cfgKey === "CFG_PPS_ENABLE" ? next : curP;

        if (nextU === "0" && nextV === "0" && nextP === "0") {
          setSwitch(switchId, prevVal === "1");
          toast("至少保留一种快充协议，不能同时关闭 UFCS / VOOC / PPS");
          return;
        }

        setSwitch(switchId, next === "1");
        state.status[cfgKey] = next;
        var confKey = cfgKey.replace(/^CFG_/, "");
        await applyConfPairs([confKey + "=" + next], {
          quiet: true,
          revertOnFail: true,
          keepDirty: true,
          onRollback: function () {
            if (state.status) state.status[cfgKey] = prevVal;
            setSwitch(switchId, prevVal === "1");
          }
        });
      });
    }

    onEl("ufcsSwitch", "click", function () { handleProtoSwitchClick("CFG_UFCS_ENABLE", "ufcsSwitch"); });
    onEl("voocSwitch", "click", function () { handleProtoSwitchClick("CFG_VOOC_ENABLE", "voocSwitch"); });
    onEl("ppsSwitch", "click", function () { handleProtoSwitchClick("CFG_PPS_ENABLE", "ppsSwitch"); });

    onEl("pps55wSwitch", "click", function () {
      enqueueMutation(async function () {
        if (!state.status || state.status.KO_FALLBACK === "1") return;
        var prevVal = state.status.CFG_PPS_55W_ENABLE === "0" ? "0" : "1";
        var next = prevVal === "1" ? "0" : "1";
        setSwitch("pps55wSwitch", next === "1");
        state.status.CFG_PPS_55W_ENABLE = next;
        await applyConfPairs(["PPS_55W_ENABLE=" + next], {
          quiet: true,
          revertOnFail: true,
          keepDirty: true,
          onRollback: function () {
            if (state.status) state.status.CFG_PPS_55W_ENABLE = prevVal;
            setSwitch("pps55wSwitch", prevVal === "1");
          }
        });
      });
    });

    onEl("shutdownSwitch", "click", function () {
      enqueueMutation(async function () {
        if (!state.status) return;
        var prevVal = state.status.CFG_SHUTDOWN_ENABLE === "0" ? "0" : "1";
        var next = prevVal === "1" ? "0" : "1";
        setSwitch("shutdownSwitch", next === "1");
        state.status.CFG_SHUTDOWN_ENABLE = next;
        await applyConfPairs(["SHUTDOWN_ENABLE=" + next, "SHUTDOWN_VOLTAGE=2800"], {
          quiet: true,
          revertOnFail: true,
          keepDirty: true,
          onRollback: function () {
            if (state.status) state.status.CFG_SHUTDOWN_ENABLE = prevVal;
            setSwitch("shutdownSwitch", prevVal === "1");
          }
        });
      });
    });

    // 2% 防超级省电开关：写入配置，后端守护按开关状态自行启停
    onEl("lowBattSwitch", "click", function () {
      enqueueMutation(async function () {
        if (!state.status) return;
        var prevVal = state.status.CFG_LOW_BATT_HOLD_ENABLE === "1" ? "1" : "0";
        var next = prevVal === "1" ? "0" : "1";
        setSwitch("lowBattSwitch", next === "1");
        state.status.CFG_LOW_BATT_HOLD_ENABLE = next;
        await applyConfPairs(["LOW_BATT_HOLD_ENABLE=" + next], {
          quiet: true,
          revertOnFail: true,
          keepDirty: true,
          onRollback: function () {
            if (state.status) state.status.CFG_LOW_BATT_HOLD_ENABLE = prevVal;
            setSwitch("lowBattSwitch", prevVal === "1");
          }
        });
        toast(next === "1" ? "已开启 2% 防省电，守护将自动接管" : "已关闭，已恢复真实电量显示");
      });
    });

    // Tab 2 触控优化：开关与采样率即时写入 menghua_ace5pro.conf，后端立即应用一次
    function applyTouchRate(rate) {
      if (!state.status) return;
      var prevRate = num(state.status.CFG_TOUCH_RATE, 360);
      state.status.CFG_TOUCH_RATE = String(rate);
      state.touchCustomOpen = false;
      renderTouchRate(rate, state.status.TOUCH_AVAILABLE === "1", state.status.CFG_TOUCH_ENABLE === "1");
      enqueueMutation(async function () {
        await applyConfPairs(["TOUCH_RATE=" + rate], {
          quiet: true,
          revertOnFail: true,
          keepDirty: true,
          successMsg: "触控采样率已设置为 " + rate + "Hz",
          onRollback: function () {
            if (state.status) state.status.CFG_TOUCH_RATE = String(prevRate);
            renderTouchRate(prevRate, state.status.TOUCH_AVAILABLE === "1", state.status.CFG_TOUCH_ENABLE === "1");
          }
        });
      });
    }

    onEl("touchSwitch", "click", function () {
      enqueueMutation(async function () {
        if (!state.status) return;
        var prevVal = state.status.CFG_TOUCH_ENABLE === "0" ? "0" : "1";
        var next = prevVal === "1" ? "0" : "1";
        setSwitch("touchSwitch", next === "1");
        state.status.CFG_TOUCH_ENABLE = next;
        var pairs = ["TOUCH_ENABLE=" + next];
        if (next === "1") pairs.push("TOUCH_RATE=" + num(state.status.CFG_TOUCH_RATE, 360));
        await applyConfPairs(pairs, {
          quiet: true,
          revertOnFail: true,
          keepDirty: true,
          successMsg: next === "1"
            ? (state.status.TOUCH_AVAILABLE === "1"
                ? "触控优化已开启；采样率立即生效，XML 触控参数需重启后生效"
                : "触控优化已开启；未检测到 touchHidlTest，仅 XML 触控参数会在重启后尝试挂载")
            : "触控优化已关闭；已恢复原厂 120Hz，XML 挂载将在下次开机时跳过",
          onRollback: function () {
            if (state.status) state.status.CFG_TOUCH_ENABLE = prevVal;
            setSwitch("touchSwitch", prevVal === "1");
          }
        });
      });
    });

    /* ---- 亮屏策略 ---- */
    onEl("brightCapSwitch", "click", function () {
      enqueueMutation(async function () {
        if (!state.status) return;
        var prev = state.status.CFG_BRIGHT_SCREEN_CAP_ENABLE === "1" ? "1" : "0";
        var next = prev === "1" ? "0" : "1";
        setSwitch("brightCapSwitch", next === "1");
        state.status.CFG_BRIGHT_SCREEN_CAP_ENABLE = next;
        await applyConfPairs(["BRIGHT_SCREEN_CAP_ENABLE=" + next], {
          quiet: true,
          revertOnFail: true,
          keepDirty: true,
          successMsg: next === "1"
            ? "亮屏限制已开启；亮屏时电流压到上限值，息屏自动恢复"
            : "亮屏限制已关闭；电流上限恢复到完整值",
          onRollback: function () {
            if (state.status) state.status.CFG_BRIGHT_SCREEN_CAP_ENABLE = prev;
            setSwitch("brightCapSwitch", prev === "1");
          }
        });
        renderBrightCap(state.status || {});
      });
    });


    /* ---- 按应用自动切换 ---- */
    onEl("touchAutoSwitch", "click", function () {
      enqueueMutation(async function () {
        if (!state.status) return;
        var prev = state.status.CFG_TOUCH_AUTO_SWITCH === "1" ? "1" : "0";
        var next = prev === "1" ? "0" : "1";
        setSwitch("touchAutoSwitch", next === "1");
        state.status.CFG_TOUCH_AUTO_SWITCH = next;
        var pairs = ["TOUCH_AUTO_SWITCH=" + next];
        if (next === "1") {
          pairs.push("TOUCH_RATE_GLOBAL=" + num(state.status.CFG_TOUCH_RATE_GLOBAL, num(state.status.CFG_TOUCH_RATE, 360)));
        }
        await applyConfPairs(pairs, {
          quiet: true, revertOnFail: true, keepDirty: true,
          successMsg: next === "1"
            ? "按应用切换已开启；约 2 秒内按规则生效，未命中规则用全局档"
            : "按应用切换已关闭；恢复单一固定采样率",
          onRollback: function () {
            if (state.status) state.status.CFG_TOUCH_AUTO_SWITCH = prev;
            setSwitch("touchAutoSwitch", prev === "1");
          }
        });
        renderTouchAuto(state.status);
      });
    });

    (function bindTouchGlobalGroup() {
      var group = $("touchGlobalGroup");
      if (!group) return;
      group.addEventListener("click", function (e) {
        var btn = e.target && e.target.closest ? e.target.closest("[data-touch-global]") : null;
        if (!btn || !group.contains(btn)) return;
        var v = num(btn.getAttribute("data-touch-global"), 0);
        if (!v) return;
        enqueueMutation(async function () {
          var prev = num(state.status ? state.status.CFG_TOUCH_RATE_GLOBAL : 360, 360);
          if (state.status) state.status.CFG_TOUCH_RATE_GLOBAL = String(v);
          renderTouchAuto(state.status || {});
          await applyConfPairs(["TOUCH_RATE_GLOBAL=" + v], {
            quiet: true, revertOnFail: true, keepDirty: true,
            successMsg: "全局档位已设为 " + v + "Hz",
            onRollback: function () {
              if (state.status) state.status.CFG_TOUCH_RATE_GLOBAL = String(prev);
              renderTouchAuto(state.status || {});
            }
          });
        });
      });
    })();

    /* ---- 规则增删 ---- */
    (function bindTouchRuleRate() {
      var grp = $("touchRuleRateGroup");
      if (!grp) return;
      grp.addEventListener("click", function (e) {
        var btn = e.target && e.target.closest ? e.target.closest("[data-rule-rate]") : null;
        if (!btn || !grp.contains(btn)) return;
        state.touchRuleRate = num(btn.getAttribute("data-rule-rate"), 120);
        var all = grp.querySelectorAll("[data-rule-rate]");
        for (var i = 0; i < all.length; i++) {
          all[i].classList.toggle("active", all[i] === btn);
        }
      });
    })();

    onEl("touchRuleFgBtn", "click", openAppPicker);

    onEl("appPickerSearch", "input", function () {
      var kw = this.value;
      if (appSearchTimer) clearTimeout(appSearchTimer);
      appSearchTimer = setTimeout(function () { doAppSearch(kw); }, 320);
    });

    onEl("appPickerSheet", "click", function (e) {
      if (e.target && e.target.hasAttribute && e.target.hasAttribute("data-close")) closeAppPicker();
    });

    onEl("ruleEditSheet", "click", function (e) {
      if (e.target && e.target.hasAttribute && e.target.hasAttribute("data-close")) closeRuleEdit();
    });

    onEl("ruleEditSave", "click", function () {
      var pkg = RULE_EDIT.pkg, rate = RULE_EDIT.rate;
      if (!pkg) return;
      enqueueMutation(async function () {
        var res = await execAsync(sh("touch_rules add '" + pkg + "' " + rate));
        var kv = parseKV(res.out);
        if (isCmdOk(res, kv)) {
          toast(pkg + " \u2192 " + rate + "Hz");
          closeRuleEdit();
          await loadTouchRules();
        } else {
          toast(formatCmdError(res, kv, "保存失败"));
        }
      });
    });

    onEl("touchRuleAddBtn", "click", function () {
      enqueueMutation(async function () {
        var inp = $("inTouchRulePkg");
        var pkg = inp ? String(inp.value || "").trim() : "";
        if (!/^[A-Za-z0-9_.]+$/.test(pkg)) { toast("包名格式不对"); return; }
        var rate = state.touchRuleRate || 120;
        var res = await execAsync(sh("touch_rules add '" + pkg + "' " + rate));
        var kv = parseKV(res.out);
        if (isCmdOk(res, kv)) {
          toast("已添加 " + pkg + " → " + rate + "Hz");
          if (inp) inp.value = "";
          await loadTouchRules();
        } else {
          toast("添加失败");
        }
      });
    });

    $("touchRulesList") && $("touchRulesList").addEventListener("click", function (e) {
      var btn = e.target && e.target.closest ? e.target.closest("[data-rule-del]") : null;
      if (!btn) return;
      var pkg = btn.getAttribute("data-rule-del");
      enqueueMutation(async function () {
        await execAsync(sh("touch_rules del '" + pkg + "'"));
        toast("已删除 " + pkg);
        await loadTouchRules();
      });
    });

    onEl("touchRuleClearBtn", "click", function () {
      enqueueMutation(async function () {
        await execAsync(sh("touch_rules clear"));
        toast("规则已清空");
        await loadTouchRules();
      });
    });

    (function bindTouchRateGroup() {
      var group = $("touchRateGroup");
      if (!group) return;
      group.addEventListener("click", function (e) {
        var btn = e.target && e.target.closest ? e.target.closest("[data-touch-rate]") : null;
        if (!btn || !group.contains(btn)) return;
        var v = btn.getAttribute("data-touch-rate");
        if (v === "custom") {
          state.touchCustomOpen = true;
          if (state.status) {
            renderTouchRate(num(state.status.CFG_TOUCH_RATE, 360),
              state.status.TOUCH_AVAILABLE === "1",
              state.status.CFG_TOUCH_ENABLE === "1");
          }
          var inp = $("inTouchRate");
          if (inp) { inp.focus(); inp.select(); }
          return;
        }
        var rate = Number(v);
        if (!isFinite(rate) || rate < 60 || rate > 1000) return;
        applyTouchRate(rate);
      });
    })();

    onEl("touchRateApplyBtn", "click", function () {
      var inp = $("inTouchRate");
      if (!inp) return;
      var v = parseInt(inp.value, 10);
      if (!isFinite(v) || v < 60 || v > 1000) {
        toast("采样率需为 60–1000 的整数");
        inp.focus();
        return;
      }
      applyTouchRate(v);
    });
    onEl("inTouchRate", "keydown", function (e) {
      if (e.key === "Enter") {
        e.preventDefault();
        if ($("touchRateApplyBtn")) $("touchRateApplyBtn").click();
      }
    });

    // Tab 2 媒体音量总阶数：写配置 + 模块 system.prop，重启后由 resetprop 生效
    function applyVolumeSteps(steps) {
      if (!state.status) return;
      var prev = Math.round(num(state.status.CFG_MEDIA_VOLUME_STEPS, 30));
      if (steps === prev) {
        toast("媒体音量已是 " + steps + " 阶");
        return;
      }
      var isPreset = steps === 15 || steps === 30 || steps === 50;
      state.volumeCustomOpen = !isPreset;
      state.status.CFG_MEDIA_VOLUME_STEPS = String(steps);
      renderVolumeControls(state.status);
      enqueueMutation(async function () {
        var ok = await applyConfPairs(["MEDIA_VOLUME_STEPS=" + steps], {
          quiet: true,
          revertOnFail: true,
          keepDirty: true
        });
        if (!ok && state.status) {
          state.status.CFG_MEDIA_VOLUME_STEPS = String(prev);
          renderVolumeControls(state.status);
        }
      });
    }

    (function bindVolumeGroup() {
      var group = $("volumeStepsGroup");
      if (!group) return;
      group.addEventListener("click", function (e) {
        var btn = e.target && e.target.closest ? e.target.closest("[data-vol-steps]") : null;
        if (!btn || !group.contains(btn)) return;
        var v = btn.getAttribute("data-vol-steps");
        if (v === "custom") {
          state.volumeCustomOpen = true;
          if (state.status) renderVolumeControls(state.status);
          var inp = $("inVolumeSteps");
          if (inp) { inp.focus(); inp.select(); }
          return;
        }
        var steps = Number(v);
        if (!isFinite(steps) || steps < 5 || steps > 100) return;
        applyVolumeSteps(steps);
      });
    })();

    onEl("volumeApplyBtn", "click", function () {
      var inp = $("inVolumeSteps");
      if (!inp) return;
      var v = parseInt(inp.value, 10);
      if (!isFinite(v) || v < 5 || v > 100) {
        toast("媒体音量总档位需为 5–100 的整数");
        inp.focus();
        return;
      }
      applyVolumeSteps(v);
    });
    onEl("inVolumeSteps", "keydown", function (e) {
      if (e.key === "Enter") {
        e.preventDefault();
        if ($("volumeApplyBtn")) $("volumeApplyBtn").click();
      }
    });

    // Tab 2 ZRAM：开关 / 容量 / 算法；开启或变更后由后端立即重建 zram0
    onEl("zramSwitch", "click", function () {
      enqueueMutation(async function () {
        if (!state.status) return;
        var prev = state.status.CFG_ZRAM_ENABLE === "1" ? "1" : "0";
        var next = prev === "1" ? "0" : "1";
        if (next === "1" && state.status.ZRAM_SUPPORTED !== "1") {
          toast("当前内核或设备不支持 ZRAM 接管");
          renderZramControls(state.status);
          return;
        }
        setSwitch("zramSwitch", next === "1");
        state.status.CFG_ZRAM_ENABLE = next;
        renderZramControls(state.status);
        var ok = await applyConfPairs(["ZRAM_ENABLE=" + next], {
          quiet: true,
          revertOnFail: true,
          keepDirty: true,
          successMsg: next === "1" ? undefined : "ZRAM 已关闭，重启后恢复系统默认"
        });
        if (!ok && state.status) {
          state.status.CFG_ZRAM_ENABLE = prev;
          renderZramControls(state.status);
        }
      });
    });

    function applyZramSize(mb) {
      if (!state.status) return;
      var prev = Math.round(num(state.status.CFG_ZRAM_SIZE_MB, 16384));
      if (mb === prev) {
        toast("ZRAM 容量已是 " + fmtZramSize(mb));
        return;
      }
      var enabled = state.status.CFG_ZRAM_ENABLE === "1";
      var isPreset = [10240, 12288, 16384, 20480, 24576].indexOf(mb) >= 0;
      state.zramCustomOpen = !isPreset;
      state.status.CFG_ZRAM_SIZE_MB = String(mb);
      renderZramControls(state.status);
      enqueueMutation(async function () {
        var ok = await applyConfPairs(["ZRAM_SIZE_MB=" + mb], {
          quiet: true,
          revertOnFail: true,
          keepDirty: true,
          successMsg: enabled ? undefined : ("ZRAM 容量已保存为 " + fmtZramSize(mb) + "，开启后应用")
        });
        if (!ok && state.status) {
          state.status.CFG_ZRAM_SIZE_MB = String(prev);
          renderZramControls(state.status);
        }
      });
    }

    (function bindZramSizeGroup() {
      var group = $("zramSizeGroup");
      if (!group) return;
      group.addEventListener("click", function (e) {
        var btn = e.target && e.target.closest ? e.target.closest("[data-zram-mb]") : null;
        if (!btn || !group.contains(btn)) return;
        var v = btn.getAttribute("data-zram-mb");
        if (v === "custom") {
          state.zramCustomOpen = true;
          if (state.status) renderZramControls(state.status);
          var inp = $("inZramSize");
          if (inp) { inp.focus(); inp.select(); }
          return;
        }
        var mb = Number(v);
        if (!isFinite(mb) || mb < 256 || mb > 32768) return;
        applyZramSize(mb);
      });
    })();

    onEl("zramSizeApplyBtn", "click", function () {
      var inp = $("inZramSize");
      if (!inp) return;
      var v = parseInt(inp.value, 10);
      if (!isFinite(v) || v < 256 || v > 32768) {
        toast("ZRAM 容量需为 256–32768 MB 的整数");
        inp.focus();
        return;
      }
      applyZramSize(v);
    });
    onEl("inZramSize", "keydown", function (e) {
      if (e.key === "Enter") {
        e.preventDefault();
        if ($("zramSizeApplyBtn")) $("zramSizeApplyBtn").click();
      }
    });

    onEl("zramAlgoSelect", "change", function () {
      var val = String(this.value || "");
      if (!/^[A-Za-z0-9_-]{1,24}$/.test(val)) {
        toast("无效的压缩算法名称");
        return;
      }
      if (!state.status || val === state.status.CFG_ZRAM_ALGO) return;
      var prev = state.status.CFG_ZRAM_ALGO || "zstd";
      var enabled = state.status.CFG_ZRAM_ENABLE === "1";
      state.status.CFG_ZRAM_ALGO = val;
      enqueueMutation(async function () {
        var ok = await applyConfPairs(["ZRAM_ALGO=" + val], {
          quiet: true,
          revertOnFail: true,
          keepDirty: true,
          successMsg: enabled ? undefined : ("压缩算法已保存为 " + val + "，开启后应用")
        });
        if (!ok && state.status) {
          state.status.CFG_ZRAM_ALGO = prev;
          state.zramAlgoSig = "";
          renderZramControls(state.status);
        }
      });
    });

    // Tab 2 内核钩子配置开关：写 menghua_ace5pro.conf，由运行中的 menghua_ace5pro_power_policy.sh 热同步，不直接裸写内核节点
    function enqueueHookToggle(switchId, cfgKey, confKey, extraPairs) {
      return enqueueMutation(async function () {
        if (!state.status || state.status.HOOK_LOADED !== "1") return;
        var prevVal = state.status[cfgKey] === "1" ? "1" : "0";
        var nextVal = prevVal === "1" ? "0" : "1";
        var pairs = [confKey + "=" + nextVal];
        if (extraPairs && extraPairs.length) pairs = pairs.concat(extraPairs);
        setSwitch(switchId, nextVal === "1");
        state.status[cfgKey] = nextVal;
        await applyConfPairs(pairs, {
          quiet: true,
          revertOnFail: true,
          keepDirty: true,
          onRollback: function () {
            if (state.status) state.status[cfgKey] = prevVal;
            setSwitch(switchId, prevVal === "1");
          }
        });
      });
    }
    onEl("ladderSwitch", "click", function () {
      if (!state.status || state.status.HOOK_LOADED !== "1") return;
      var curOn = state.status.CFG_LADDER_HOOK_ENABLE === "1";
      var curPpsSp = num(state.status.CFG_PPS_SETPOINT, 4550);
      if (curOn && curPpsSp > 4490) {
        openModal(
          "关闭阶梯末档改写",
          "当前 PPS_SETPOINT 为 " + curPpsSp + "mV（>4490mV）。关闭阶梯钩子将同步把 PPS_SETPOINT 降至 4480mV 以避开三方 PPS 4500mV 掉压门限，是否继续？",
          function () {
            enqueueMutation(async function () {
              if (!state.status || state.status.HOOK_LOADED !== "1") return;
              var prevVal = state.status.CFG_LADDER_HOOK_ENABLE === "1" ? "1" : "0";
              if (prevVal === "0") return;
              setSwitch("ladderSwitch", false);
              state.status.CFG_LADDER_HOOK_ENABLE = "0";
              var ok = await applyConfPairs(["LADDER_HOOK_ENABLE=0", "PPS_SETPOINT=4480"], {
                quiet: true,
                revertOnFail: true,
                keepDirty: true,
                onRollback: function () {
                  if (state.status) state.status.CFG_LADDER_HOOK_ENABLE = prevVal;
                  setSwitch("ladderSwitch", prevVal === "1");
                }
              });
              if (ok) {
                if (state.formBaseline) state.formBaseline.PPS_SETPOINT = 4480;
                if (state.status) state.status.CFG_PPS_SETPOINT = "4480";
                if ($("inPpsSetpoint")) $("inPpsSetpoint").value = "4480";
                setDirty(isFormDirty());
              }
            });
          }
        );
        return;
      }
      enqueueHookToggle("ladderSwitch", "CFG_LADDER_HOOK_ENABLE", "LADDER_HOOK_ENABLE");
    });
    onEl("fullHookSwitch", "click", function () {
      enqueueHookToggle("fullHookSwitch", "CFG_FULL_HOOK_ENABLE", "FULL_HOOK_ENABLE");
    });

    onEl("ladderResetBtn", "click", function () {
      if (state.busy) return;
      enqueueMutation(async function () {
        setBusy(true);
        mutationGen++;
        try {
          var res = await execAsync(sh("set_hook reset 1"));
          var kv = parseKV(res.out);
          if (!isCmdOk(res, kv)) {
            toast(formatCmdError(res, kv, "重置阶梯钩子失败"));
            await loadStatus(true);
            return;
          }
          toast("已清除停写标记，拔插充电器后生效");
          await loadStatus(true);
        } finally { setBusy(false); }
      });
    });

    // Tab 1 服务与安全运维按钮
    onEl("restartSvcBtn", "click", function () {
      if (state.busy) return;
      openModal("重启控制服务", "将停止当前控制器并清理全部强控节点与内核钩子后重新拉起 service.sh（已启动系统将立即重连监听）。是否继续？", function () {
        enqueueMutation(async function () {
          setBusy(true);
          mutationGen++;
          try {
            var res = await execAsync(sh("restart_service"));
            var kv = parseKV(res.out);
            if (!isCmdOk(res, kv)) {
              toast(formatCmdError(res, kv, "重启控制服务失败"));
              return;
            }
            toast("服务已重启，正在重新接入监听");
            setTimeout(function () { loadStatus(true); }, 1500);
          } finally { setBusy(false); }
        });
      });
    });

    onEl("stopClearBtn", "click", function () {
      if (state.busy) return;
      openModal("停用控充并释放节点", "将停止所有后台服务、清零全部强控 votable 节点与内核钩子并恢复 mmi=1，立即退回原厂充电策略（不卸载模块）。", function () {
        enqueueMutation(async function () {
          setBusy(true);
          mutationGen++;
          try {
            var res = await execAsync(sh("stop_and_clear"));
            var kv = parseKV(res.out);
            if (!isCmdOk(res, kv)) {
              toast(formatCmdError(res, kv, "停用控充失败"));
              await loadStatus(true);
              return;
            }
            toast("已停用控充并释放全部强控节点");
            await loadStatus(true);
          } finally { setBusy(false); }
        });
      });
    });

    onEl("clearNodesBtn", "click", function () {
      if (state.busy) return;
      if (state.status && num(state.status.ZW_PID, 0) > 0) {
        toast("充电中请先停止接管");
        return;
      }
      openModal("仅清强控节点 / MMI", "会清空 FV_MAX/CHG_DISABLE 等强制写入节点并释放控制（仅在非充电接管期可用），确定继续？", function () {
        enqueueMutation(async function () {
          setBusy(true);
          mutationGen++;
          try {
            var res = await execAsync(sh("clear_forces"));
            var kv = parseKV(res.out);
            toast(isCmdOk(res, kv) ? "已清空强控节点" : formatCmdError(res, kv, "清理失败"));
          } finally {
            setBusy(false);
            await loadStatus(true);
          }
        });
      });
    });

    onEl("resetConfBtn", "click", function () {
      if (state.busy) return;
      openModal("恢复默认配置", "将把 menghua_ace5pro.conf 重置为默认参数（一加 Ace 5 Pro 性能档：UFCS 4560mV / PPS 4550mV / 55W PPS 开关开启 / 2.8V 关机 / 50.0°C 温控 / 触控 360Hz / 媒体音量 30 阶 / ZRAM 关闭；55W 的硬前提是已刷入配套 DTBO；无可用 ko 时自动降级为 PPS 4480mV、PPS 封顶 3A、温控 43.0°C；触控 XML 与音量档位变更需重启生效）。确认重置？", function () {
        enqueueMutation(async function () {
          setBusy(true);
          mutationGen++;
          try {
            var res = await execAsync(sh("reset_conf"));
            var kv = parseKV(res.out);
            if (!isCmdOk(res, kv)) {
              toast(formatCmdError(res, kv, "恢复默认配置失败"));
              await loadStatus(true);
              return;
            }
            setDirty(false);
            if (kv.VOLUME_REBOOT_REQUIRED === "1") {
              toast("已恢复默认配置；媒体音量 30 阶将在重启后生效");
            } else if (kv.DEFERRED_HIGH_TEMP === "1") {
              toast("已恢复默认配置；当前处于高温退回原厂状态，降温恢复后自动生效");
            } else if (kv.REPLUG_REQUIRED === "1") {
              toast("已恢复默认配置，请物理重新拔插充电器使其生效");
            } else {
              toast("已恢复默认配置");
            }
            await loadStatus(true);
          } finally { setBusy(false); }
        });
      });
    });

    onEl("inWarnZone", "input", function () {
      var w = Number(String(this.value || "").trim());
      if (isFinite(w) && w >= 4200 && w <= 4580) {
        syncFsRecoverMax(Math.round(w));
      }
    });

    onEl("discardBtn", "click", function () {
      restoreAllFieldsFromBaseline();
      setDirty(false);
      // 开关类改动即时生效，同步回填本地基线后再异步拉取后端真实状态校验
      loadStatus(true);
      toast("已撤销未保存修改（开关类改动已即时生效，不受撤销影响）");
    });

    // Tab 2 增量保存：先做完整前端范围与跨键预校验，再仅提交相对 formBaseline 变更的键
    onEl("saveConfBtn", "click", function () {
      if (!state.status || state.busy) return;
      var base = state.formBaseline || {};
      var vals = {};
      var pairs = [];

      for (var sIdx = 0; sIdx < FORM_FIELDS.length; sIdx++) {
        var f = FORM_FIELDS[sIdx];
        var key = f[0], inputId = f[1], label = f[2], scale = f[3], defVal = f[4], isHv = f[5];
        if (isHv && !state.hvUnlocked) {
          vals[key] = base[key] !== undefined ? base[key] : defVal;
          continue;
        }
        var val = readNumInput(inputId, label, scale);
        if (val === null) return;
        vals[key] = val;
        if (base[key] === undefined || val !== base[key]) {
          pairs.push(key + "=" + val);
        }
      }

      // 完整跨键预校验（与 menghua_ace5pro_common.sh:conf_validate_vars 一致）
      if (vals.ENGAGE_RESUME_TEMP >= vals.ENGAGE_MAX_TEMP) {
        toast("恢复阈值 RESUME_TEMP 必须小于退回阈值 MAX_TEMP");
        return;
      }
      if (vals.WARN_ZONE >= vals.STOP_ZONE) {
        toast("慢升区 WARN_ZONE (" + vals.WARN_ZONE + "mV) 必须小于停升区 STOP_ZONE (" + vals.STOP_ZONE + "mV)");
        return;
      }
      if (vals.STOP_ZONE >= vals.SETPOINT) {
        toast("停升区 STOP_ZONE (" + vals.STOP_ZONE + "mV) 必须小于目标 SETPOINT (" + vals.SETPOINT + "mV)");
        return;
      }
      if (vals.SETPOINT >= vals.HARD_RED) {
        toast("目标 SETPOINT (" + vals.SETPOINT + "mV) 必须小于硬红线 HARD_RED (" + vals.HARD_RED + "mV)");
        return;
      }
      if (vals.HARD_RED >= vals.FAILSAFE) {
        toast("硬红线 HARD_RED (" + vals.HARD_RED + "mV) 必须小于锁存线 FAILSAFE (" + vals.FAILSAFE + "mV)");
        return;
      }
      if (vals.VOLT_MAX < vals.SETPOINT) {
        toast("急降阈值 VOLT_MAX (" + vals.VOLT_MAX + "mV) 不能小于目标 SETPOINT (" + vals.SETPOINT + "mV)");
        return;
      }
      if (vals.FV_TARGET < vals.SETPOINT) {
        toast("FV 节点上限 FV_TARGET (" + vals.FV_TARGET + "mV) 不能小于目标 SETPOINT (" + vals.SETPOINT + "mV)");
        return;
      }
      if (vals.FAILSAFE_RECOVER_MV > vals.WARN_ZONE) {
        toast("解锁电压 FAILSAFE_RECOVER_MV (" + vals.FAILSAFE_RECOVER_MV + "mV) 不能大于慢升区 WARN_ZONE (" + vals.WARN_ZONE + "mV)");
        return;
      }
      if (state.status.CFG_LADDER_HOOK_ENABLE === "0" && vals.PPS_SETPOINT > 4490) {
        toast("阶梯钩子关闭时 PPS_SETPOINT (" + vals.PPS_SETPOINT + "mV) 不能大于 4490mV");
        return;
      }

      if (pairs.length === 0) {
        setDirty(false);
        toast("没有需要保存的改动");
        return;
      }

      enqueueMutation(function () { return applyConfPairs(pairs); });
    });

    // 高压区解锁开关：关锁时仅还原高压字段回 formBaseline，保留非高压未保存改动
    onEl("unlockHvSwitch", "click", function () {
      if (state.hvUnlocked) {
        state.hvUnlocked = false;
        setSwitch("unlockHvSwitch", false);
        var hvInputs = $("hvFields").querySelectorAll("input");
        for (var i = 0; i < hvInputs.length; i++) hvInputs[i].disabled = true;
        restoreHvFieldsFromBaseline();
        var stillDirty = isFormDirty();
        setDirty(stillDirty);
        toast(stillDirty ? "已锁定高压参数并放弃高压改动（其他未保存改动已保留）" : "已锁定高压参数，未保存的高压改动已放弃");
        return;
      }
      openModal("解锁高压保护参数", "修改 SETPOINT / PPS_SETPOINT / HARD_RED / FAILSAFE 直接影响电芯过压保护边界，建议保持默认基线。确认解锁编辑？", function () {
        state.hvUnlocked = true;
        setSwitch("unlockHvSwitch", true);
        var hvInputs = $("hvFields").querySelectorAll("input");
        for (var i = 0; i < hvInputs.length; i++) hvInputs[i].disabled = false;
      });
    });

    // Tab 1 CSV 选择、详情分析、导出与删除
    onEl("csvSelect", "change", function () {
      loadCsvData(this.value);
    });
    onEl("csvSelectTrigger", "click", openCsvSheet);
    onEl("csvSelectTrigger", "keydown", function (e) {
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openCsvSheet(); }
    });
    onEl("csvSheet", "click", function (e) {
      if (e.target.hasAttribute("data-close")) closeCsvSheet();
    });

    // 电池全部数据弹层
    onEl("healthMoreBtn", "click", openHealthSheet);
    onEl("healthSheet", "click", function (e) {
      if (e.target.hasAttribute("data-close")) closeHealthSheet();
    });

    onEl("csvChartTrigger", "click", openCsvModal);
    onEl("csvChartTrigger", "keydown", function (e) {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        openCsvModal();
      }
    });
    onEl("csvModalClose", "click", closeCsvModal);
    onEl("csvModalDelete", "click", function () {
      var fn = state.csvDetail ? state.csvDetail.file : $("csvSelect").value;
      requestDeleteCsv(fn);
    });
    onEl("deleteCsvBtn", "click", function () {
      var sel = $("csvSelect");
      var bn = sel ? sel.value : "";
      if (!bn) { toast("暂无可删除的 CSV 记录"); return; }
      requestDeleteCsv(bn);
    });
    onEl("csvModalBackdrop", "click", function (e) {
      if (e.target === $("csvModalBackdrop")) closeCsvModal();
    });

    var seriesBtns = $("csvSeriesBar").querySelectorAll(".series-chip");
    for (var sbi = 0; sbi < seriesBtns.length; sbi++) {
      seriesBtns[sbi].addEventListener("click", function () {
        var sk = this.getAttribute("data-series");
        if (!sk) return;
        if (state.csvSeries[sk]) {
          var cnt = 0;
          for (var x = 0; x < CSV_SERIES_META.length; x++) {
            if (state.csvSeries[CSV_SERIES_META[x].key]) cnt++;
          }
          if (cnt <= 1) {
            toast("至少保留 1 条曲线");
            return;
          }
        }
        state.csvSeries[sk] = !state.csvSeries[sk];
        syncSeriesChipsUi();
        try { renderCsvDetailChart(); } catch (e2) { csvDetailPlot = null; }
        updateCsvScrubVisual();
      });
    }

    var dSvg = $("csvDetailSvg");
    function flushScrub() { scrubPending = false; scrubCsvAtClientX(scrubX); }
    dSvg.addEventListener("pointerdown", function (e) {
      csvScrubbing = true;
      if (csvDetailPlot) csvDetailPlot.rect = dSvgRect(dSvg);
      try { dSvg.setPointerCapture(e.pointerId); } catch (_err) {}
      scrubX = e.clientX;
      scrubPending = false;
      scrubCsvAtClientX(scrubX);
    });
    dSvg.addEventListener("pointermove", function (e) {
      if (!csvScrubbing) return;
      scrubX = e.clientX;
      if (scrubPending) return;
      scrubPending = true;
      requestAnimationFrame(flushScrub);
    });
    dSvg.addEventListener("pointerup", function () {
      csvScrubbing = false;
      if (scrubPending) flushScrub();
    });
    dSvg.addEventListener("pointercancel", function () { csvScrubbing = false; scrubPending = false; });
    onEl("csvDetailReadout", "click", function () {
      if (state.csvScrubIdx !== null) {
        state.csvScrubIdx = null;
        updateCsvScrubVisual();
      }
    });

    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape") {
        // 按 z-index 从顶到底依次关闭：确认弹窗 -> 电池详情 -> 会话选择器 -> CSV 详情弹窗
        if (!$("modalBackdrop").hidden) { closeModal(); return; }
        if ($("healthSheet") && !$("healthSheet").hidden) { closeHealthSheet(); return; }
        if ($("csvSheet") && !$("csvSheet").hidden) { closeCsvSheet(); return; }
        if (!$("csvModalBackdrop").hidden) closeCsvModal();
      }
    });

    onEl("exportCsvBtn", "click", async function () {
      if (state.busy) return;
      var sel = $("csvSelect");
      var bn = sel ? sel.value : "";
      if (!bn) { toast("暂无可导出的 CSV"); return; }
      if (!isValidCsvName(bn)) { toast("无效的记录文件名"); return; }
      setBusy(true);
      try {
        var res = await execAsync(sh("export csv '" + bn + "'"));
        var kv = parseKV(res.out);
        toast(isCmdOk(res, kv) ? ("已导出: " + kv.PATH) : formatCmdError(res, kv, "导出失败"));
      } finally { setBusy(false); }
    });

    // Tab 3 诊断与日志事件
    onEl("reloadNodesBtn", "click", async function () {
      if (await loadNodes()) toast("节点已刷新");
    });

    onEl("reloadLogBtn", "click", async function () {
      if (await loadLogs()) toast("日志已刷新");
    });

    onEl("exportLogBtn", "click", async function () {
      if (state.busy) return;
      setBusy(true);
      try {
        var res2 = await execAsync(sh("export log"));
        var kv2 = parseKV(res2.out);
        toast(isCmdOk(res2, kv2) ? ("已导出: " + kv2.PATH) : formatCmdError(res2, kv2, "导出失败"));
      } finally { setBusy(false); }
    });

    var fBtns = $("logFilters").querySelectorAll(".chip-btn");
    for (var fi = 0; fi < fBtns.length; fi++) {
      fBtns[fi].addEventListener("click", function () {
        for (var x = 0; x < fBtns.length; x++) fBtns[x].classList.remove("active");
        this.classList.add("active");
        state.logFilter = this.getAttribute("data-filter");
        renderLogs();
      });
    }

    // 确认弹窗事件（仅由 confirm 处理器调用一次 closeModal）
    onEl("modalCancel", "click", closeModal);
    onEl("modalBackdrop", "click", function (e) {
      if (e.target === $("modalBackdrop")) closeModal();
    });
    onEl("modalConfirm", "click", function () {
      var cb = modalCallback;
      closeModal();
      if (cb) {
        try { cb(); } catch (e) { console.error(e); }
      }
    });
  }

  document.addEventListener("pointerdown", function once() {
    document.removeEventListener("pointerdown", once);
    tryFullscreen();
  }, { passive: true });

  initUiStyle();
  initTheme();
  initAccent();
  bindEvents();
  bindSwipe();
  bindBackTop();
  bindAboutLinks();
  loadStatus(true).catch(function () {});
  loadTouchRules().catch(function () {});
  loadAppNames().then(function () { loadTouchRules().catch(function () {}); }).catch(function () {});

  /* ================= 充电会话（独立实现，不依赖旧的 csvSelect 渲染） ================= */










  /* ================= 应用选择器 + 规则编辑 ================= */
  /* 常见应用别名（拿不到系统 label，用内置表补中文名，搜「王者」也能命中） */
  var APP_ALIAS = {
    /* ---- 腾讯 · 游戏 ---- */
    "com.tencent.tmgp.sgame": "王者荣耀",
    "com.tencent.tmgp.pubgmhd": "和平精英",
    "com.tencent.tmgp.speedmobile": "QQ飞车",
    "com.tencent.tmgp.speed": "QQ飞车",
    "com.tencent.lolm": "英雄联盟手游",
    "com.riotgames.league.wildrift": "英雄联盟手游",
    "com.tencent.gamehelper.smoba": "掌上英雄联盟",
    "com.tencent.gamehelper.pg": "和平营地",
    "com.tencent.tmgp.dfm": "三角洲行动",
    "com.tencent.tmgp.cf": "穿越火线",
    "com.tencent.tmgp.dnf": "DNF手游",
    "com.tencent.tmgp.wuxia": "天涯明月刀",
    "com.tencent.tmgp.gnyx": "火影忍者",
    "com.tencent.KiHan": "火影忍者",
    "com.tencent.jkchess": "金铲铲之战",
    "com.tencent.tmgp.zzs": "火影忍者OL",
    "com.tencent.tmgp.qqsgs": "QQ三国",
    "com.tencent.tmgp.koei": "三国志战略版",
    "com.tencent.tmgp.legou": "乐高无限",
    "com.tencent.tmgp.ffom": "自由幻想",
    "com.tencent.tmgp.speed2": "QQ飞车",
    "com.tencent.tmgp.ddtank": "弹弹堂",
    /* ---- 腾讯 · 应用 ---- */
    "com.tencent.mm": "微信",
    "com.tencent.mobileqq": "QQ",
    "com.tencent.tim": "TIM",
    "com.tencent.wework": "企业微信",
    "com.tencent.mtt": "QQ浏览器",
    "com.tencent.qqlive": "腾讯视频",
    "com.tencent.qqmusic": "QQ音乐",
    "com.tencent.karaoke": "全民K歌",
    "com.tencent.androidqqmail": "QQ邮箱",
    "com.tencent.djcity": "腾讯文档",
    "com.tencent.start": "腾讯START",
    "com.tencent.weishi": "微视",
    "com.tencent.qqpim": "QQ同步助手",
    /* ---- 网易 ---- */
    "com.netease.party": "蛋仔派对",
    "com.netease.mrzh": "明日之后",
    "com.netease.g78na.gb": "第五人格",
    "com.netease.onmyoji": "阴阳师",
    "com.netease.cloudmusic": "网易云音乐",
    "com.netease.music": "网易云音乐",
    "com.netease.newsreader.activity": "网易新闻",
    "com.netease.nshm": "逆水寒",
    "com.netease.pm02": "暗黑破坏神不朽",
    "com.netease.acerola": "蛋仔派对",
    "com.netease.yhtj": "永劫无间手游",
    /* ---- 米哈游 / 库洛 ---- */
    "com.miHoYo.Yuanshen": "原神",
    "com.miHoYo.hkrpg": "崩坏星穹铁道",
    "com.miHoYo.bh3": "崩坏3",
    "com.miHoYo.zenless": "绝区零",
    "com.HoYoverse.hkrpgoversea": "崩铁国际服",
    "com.kurogame.mingchao": "鸣潮",
    "com.kurogame.kjq": "库街区",
    "com.kurogame.pgr": "战双帕弥什",
    /* ---- 字节 / 其他大厂 ---- */
    "com.ss.android.ugc.aweme": "抖音",
    "com.ss.android.article.news": "今日头条",
    "com.ss.android.ugc.live": "抖音火山版",
    "com.ss.android.article.lite": "头条极速版",
    "com.xingin.xhs": "小红书",
    "com.phoenix.read": "番茄小说",
    "com.sina.weibo": "微博",
    "com.zhihu.android": "知乎",
    "tv.danmaku.bili": "哔哩哔哩",
    "com.douban.frodo": "豆瓣",
    "com.taptap": "TapTap",
    "com.taptap.global": "TapTap国际",
    "com.taobao.taobao": "淘宝",
    "com.eg.android.AlipayGphone": "支付宝",
    "com.alibaba.android.rimet": "钉钉",
    "com.taobao.idlefish": "闲鱼",
    "com.cainiao.wireless": "菜鸟",
    "com.jingdong.app.mall": "京东",
    "com.xunmeng.pinduoduo": "拼多多",
    "com.achievo.vipshop": "唯品会",
    "com.sankuai.meituan": "美团",
    "me.ele": "饿了么",
    "com.autonavi.minimap": "高德地图",
    "com.baidu.BaiduMap": "百度地图",
    "com.baidu.searchbox": "百度",
    "com.UCMobile": "UC浏览器",
    "com.qiyi.video": "爱奇艺",
    "com.youku.phone": "优酷",
    "com.hunantv.imgo.activity": "芒果TV",
    "air.tv.douyu.android": "斗鱼",
    "com.duowan.kiwi": "虎牙直播",
    "com.xycz.simple_live": "Simple Live",
    "com.xunlei.downloadprovider": "迅雷",
    "com.netease.uuremote": "UU加速器",
    /* ---- 游戏 · 其他 ---- */
    "com.dts.freefireth": "Free Fire",
    "com.tencent.ig": "PUBG Mobile",
    "com.garena.game.codm": "使命召唤手游",
    "com.activision.callofduty.shooter": "使命召唤手游",
    "com.ea.gp.apexlegendsmobilefps": "Apex手游",
    "com.mobile.legends": "无尽对决",
    "com.supercell.clashofclans": "部落冲突",
    "com.supercell.brawlstars": "荒野乱斗",
    "com.levelinfinite.sgameGlobal": "王者荣耀国际服",
    "com.mojang.minecraftpe": "我的世界",
    "com.netease.mc": "我的世界网易版",
    "com.hottagames.yh.laohu": "元气骑士",
    "com.aliothmoon.maameow": "MAA",
    "com.hypergryph.arknights": "明日方舟",
    "com.hypergryph.arknights.bilibili": "明日方舟B服",
    "com.bilibili.fatego": "FGO",
    "com.miHoYo.bh3.bilibili": "崩坏3B服",
    /* ---- 系统 / 工具 ---- */
    "com.oplus.camera": "相机",
    "com.coloros.gallery3d": "相册",
    "com.coloros.calculator": "计算器",
    "com.coloros.calendar": "日历",
    "com.coloros.alarmclock": "时钟",
    "com.coloros.soundrecorder": "录音机",
    "com.coloros.note": "便签",
    "com.coloros.filemanager": "文件管理",
    "com.coloros.weather2": "天气",
    "com.android.settings": "设置",
    "com.android.chrome": "Chrome",
    "com.microsoft.emmx": "Edge",
    "com.google.android.youtube": "YouTube",
    "com.twitter.android": "X",
    "com.github.android": "GitHub",
    "com.termux": "Termux",
    "com.itos.metric.monitor": "Metric Monitor",
    "com.pmahz": "pmahz",
    "com.vasthread.webviewtv.v2": "WebViewTV",
    "bin.mt.plus": "MT管理器",
    "com.ireddragonicy.konabessnext": "Konabess",
    "cn.astriafr.acobattery": "ACO Battery",
    "com.dijia1124.plusplusbattery": "++Battery",
    "com.zte.smarthome": "中兴智慧生活",
    "com.MobileTicket": "铁路12306",
    "com.chinamworld.main": "中国建设银行",
    "cn.wps.moffice_eng": "WPS Office",
    "com.example.piliplus": "PiliPlus",
    "com.tencent.tmgp.pubgm": "和平精英",
    "com.tencent.tmgp.sgame.lite": "王者荣耀"
  };

  var APP_LIST = [];

  function appLabel(pkg) {
    if (!pkg) return "";
    /* 优先级：用户映射 app_names.conf > 内置别名表 */
    if (state.appNames && state.appNames[pkg]) return state.appNames[pkg];
    return APP_ALIAS[pkg] || "";
  }

  /* 读 app_names.conf（用户维护的应用名） */
  async function loadAppNames() {
    try {
      var res = await execAsync(sh("touch_names list"));
      var kv = parseKV(res.out);
      var n = num(kv.NAME_COUNT, 0);
      var map = {};
      for (var i = 1; i <= n; i++) {
        var p = kv["NAME_" + i + "_PKG"] || "";
        var v = kv["NAME_" + i + "_VAL"] || "";
        if (p) map[p] = v;
      }
      state.appNames = map;
      return map;
    } catch (e) {
      state.appNames = state.appNames || {};
      return state.appNames;
    }
  }

  /* 把名称写进 app_names.conf（选应用时自动记录一次，之后就有名字了） */
  async function rememberAppName(pkg, name) {
    if (!pkg || !name) return;
    if (state.appNames && state.appNames[pkg] === name) return;
    try {
      await execAsync(sh("touch_names setname '" + pkg + "' '" + String(name).replace(/'/g, "") + "'"));
      if (!state.appNames) state.appNames = {};
      state.appNames[pkg] = name;
    } catch (e) { /* 静默 */ }
  }

  /* 应用列表：不在前端缓存全量（30KB 会被 exec 截断），改为按关键词向后端要 */
  async function fetchApps(keyword) {
    var kw = String(keyword || "").trim();
    var cmd = kw ? ("touch_apps '" + kw.replace(/'/g, "") + "' 80") : "touch_apps";
    var res = await execAsync(sh(cmd));
    var kv = parseKV(res.out);
    var n = num(kv.APP_COUNT, 0);
    var out = [];
    for (var i = 1; i <= n; i++) {
      var raw = kv["APP_" + i] || "";
      if (!raw) continue;
      var seg = raw.split("|");
      var pkg = (seg[0] || "").trim();
      if (!pkg) continue;
      out.push({ pkg: pkg, label: (seg[1] || "").trim(), sys: ((seg[2] || "3").trim() === "1") });
    }
    return out;
  }

  /* 中文别名 -> 包名（后端只认包名，中文关键词先在这里翻译成包名再补进结果） */
  function aliasMatch(kw) {
    var out = [];
    if (!kw) return out;
    var k = kw.toLowerCase();
    for (var pkg in APP_ALIAS) {
      if (!APP_ALIAS.hasOwnProperty(pkg)) continue;
      if (APP_ALIAS[pkg].toLowerCase().indexOf(k) >= 0) out.push(pkg);
    }
    return out;
  }

  function renderAppRows(list, keyword) {
    var box = $("appPickerList");
    if (!box) return;
    box.textContent = "";
    var kw = String(keyword || "").trim().toLowerCase();

    /* 中文别名命中项排前面 */
    var seen = {};
    var merged = [];
    /* 系统返回的结果（已带真实应用名），保持后端顺序 */
    for (var j = 0; j < list.length; j++) {
      var it = list[j];
      var pk = (typeof it === "string") ? it : it.pkg;
      if (!pk || seen[pk]) continue;
      seen[pk] = 1;
      merged.push({ pkg: pk, label: (typeof it === "string") ? "" : (it.label || ""), sys: (typeof it === "string") ? false : !!it.sys });
    }
    /* 别名表命中但后端没返回的，补到前面（中文搜索兜底） */
    var aliases = aliasMatch(kw);
    var front = [];
    for (var i = 0; i < aliases.length; i++) {
      if (!seen[aliases[i]]) { seen[aliases[i]] = 1; front.push({ pkg: aliases[i], label: appLabel(aliases[i]), sys: false }); }
    }
    merged = front.concat(merged);

    if (!merged.length) {
      var e = document.createElement("div");
      e.className = "sess-empty";
      e.textContent = kw ? "没有匹配的应用（已搜索全部 743 个应用）" : "没有可用的应用";
      box.appendChild(e);
      return;
    }

    for (var k = 0; k < merged.length; k++) {
      var item = merged[k];
      var p = item.pkg;
      var label = item.label || appLabel(p);
      var row = document.createElement("div");
      row.className = "app-picker-item";
      row.setAttribute("data-pkg", p);

      var nm = document.createElement("span");
      nm.className = "app-picker-name";
      nm.textContent = label || p.split(".").pop();

      var pg = document.createElement("span");
      pg.className = "app-picker-pkg";
      pg.textContent = p;

      row.appendChild(nm);
      row.appendChild(pg);
      row.addEventListener("click", function () {
        var pkg = this.getAttribute("data-pkg");
        var inp = $("inTouchRulePkg");
        if (inp) inp.value = pkg;
        var known = appLabel(pkg);
        if (known) rememberAppName(pkg, known);
        closeAppPicker();
        toast("已选择：" + (known ? (known + "（" + pkg + "）") : pkg));
      });
      box.appendChild(row);
    }
  }

  var appSearchTimer = null;

  function doAppSearch(kw) {
    var box = $("appPickerList");
    if (box) box.innerHTML = '<div class="sess-empty">搜索中…</div>';
    fetchApps(kw).then(function (list) {
      renderAppRows(list, kw);
    }).catch(function () {
      if (box) box.innerHTML = '<div class="sess-empty">搜索失败</div>';
    });
  }

  function openAppPicker() {
    var layer = $("appPickerSheet");
    if (!layer) return;
    var sheet = layer.querySelector(".mx-sheet");
    if (!sheet) return;
    var box = $("appPickerList");
    if (box) box.innerHTML = '<div class="sess-empty">加载中…</div>';
    var inp = $("appPickerSearch");
    if (inp) inp.value = "";
    layer.classList.remove("is-open");
    sheet.classList.remove("is-in", "is-out");
    layer.hidden = false;
    if (typeof syncScrollLock === "function") syncScrollLock();
    var started = false;
    function anim() {
      if (started) return;
      started = true;
      layer.classList.add("is-open");
      sheet.classList.add("is-in");
    }
    requestAnimationFrame(function () { requestAnimationFrame(anim); });
    setTimeout(anim, 32);
    doAppSearch("");
  }

  function closeAppPicker() {
    var layer = $("appPickerSheet");
    if (!layer || layer.hidden) return;
    var sheet = layer.querySelector(".mx-sheet");
    if (sheet) {
      sheet.classList.remove("is-in");
      sheet.classList.add("is-out");
    }
    layer.classList.remove("is-open");
    setTimeout(function () {
      layer.hidden = true;
      if (sheet) sheet.classList.remove("is-out");
      if (typeof syncScrollLock === "function") syncScrollLock();
    }, 240);
  }

  /* ---- 规则编辑 ---- */
  var RULE_EDIT = { pkg: "", rate: 0 };

  function openRuleEdit(pkg, rate) {
    RULE_EDIT.pkg = pkg;
    RULE_EDIT.rate = num(rate, 120);
    var layer = $("ruleEditSheet");
    if (!layer) return;
    var sheet = layer.querySelector(".mx-sheet");
    if (!sheet) return;
    var t = $("ruleEditTitle");
    if (t) t.textContent = "修改采样率";
    var p = $("ruleEditPkg");
    if (p) p.textContent = (appLabel(pkg) ? appLabel(pkg) + " · " : "") + pkg;

    var grp = $("ruleEditRates");
    if (grp) {
      grp.textContent = "";
      var opts = [120, 180, 240, 300, 360];
      for (var i = 0; i < opts.length; i++) {
        (function (v) {
          var b = document.createElement("button");
          b.type = "button";
          b.className = "chip-btn" + (v === RULE_EDIT.rate ? " active" : "");
          b.textContent = v + "Hz";
          b.addEventListener("click", function () {
            RULE_EDIT.rate = v;
            var all = grp.querySelectorAll(".chip-btn");
            for (var k = 0; k < all.length; k++) all[k].classList.toggle("active", all[k] === b);
          });
          grp.appendChild(b);
        })(opts[i]);
      }
    }

    layer.classList.remove("is-open");
    sheet.classList.remove("is-in", "is-out");
    layer.hidden = false;
    if (typeof syncScrollLock === "function") syncScrollLock();
    var started = false;
    function anim2() {
      if (started) return;
      started = true;
      layer.classList.add("is-open");
      sheet.classList.add("is-in");
    }
    requestAnimationFrame(function () { requestAnimationFrame(anim2); });
    setTimeout(anim2, 32);
  }

  function closeRuleEdit() {
    var layer = $("ruleEditSheet");
    if (!layer || layer.hidden) return;
    var sheet = layer.querySelector(".mx-sheet");
    if (sheet) {
      sheet.classList.remove("is-in");
      sheet.classList.add("is-out");
    }
    layer.classList.remove("is-open");
    setTimeout(function () {
      layer.hidden = true;
      if (sheet) sheet.classList.remove("is-out");
      if (typeof syncScrollLock === "function") syncScrollLock();
    }, 240);
  }

  setInterval(function () {
    if (!document.hidden) loadStatus(false);
  }, POLL_MS);
})();
