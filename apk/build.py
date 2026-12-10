#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
梦华工具箱 APK 构建脚本（无 Gradle，直接用 SDK 工具链）

跨平台：Windows 本地 / Linux CI 均可运行。

依赖：
  - JDK 17（javac / keytool，从 PATH 或 JAVA_HOME 找）
  - Android SDK（从 ANDROID_HOME / ANDROID_SDK_ROOT 找，含 build-tools 与 platforms）
  - Pillow（缩放图标）

环境变量（可选，CI 用）：
  KS_PASS      签名密码，默认 menghua2024
  KS_ALIAS     签名别名，默认 menghua
  KS_PATH      签名密钥路径，默认 apk/menghua.jks

版本号从 ../module.prop 读取，不在这里硬编码。

注意：aapt2 无法处理含中文的路径，所以工作目录会自动切到纯 ASCII 的临时目录。
"""

import glob
import os
import shutil
import subprocess
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
PROJECT = os.path.dirname(HERE)


# ==================== 工具定位 ====================

def _is_windows():
    return os.name == 'nt'


def find_sdk():
    """定位 Android SDK 根目录。"""
    for key in ('ANDROID_HOME', 'ANDROID_SDK_ROOT', 'ANDROID_SDK'):
        v = os.environ.get(key)
        if v and os.path.isdir(v):
            return v
    # Windows 常见位置
    for c in (r'D:\android-sdk', r'C:\android-sdk',
              os.path.expanduser(r'~\AppData\Local\Android\Sdk')):
        if os.path.isdir(c):
            return c
    raise SystemExit('找不到 Android SDK：请设置 ANDROID_HOME 或 ANDROID_SDK_ROOT')


def find_build_tools(sdk):
    """在 build-tools 下挑一个版本（优先 34.x，否则取最高的）。"""
    root = os.path.join(sdk, 'build-tools')
    if not os.path.isdir(root):
        raise SystemExit('缺少 %s' % root)
    versions = sorted(
        [d for d in os.listdir(root) if os.path.isdir(os.path.join(root, d))],
        key=lambda s: [int(x) if x.isdigit() else 0 for x in s.replace('-', '.').split('.')],
        reverse=True,
    )
    if not versions:
        raise SystemExit('build-tools 为空')
    pref = [v for v in versions if v.startswith('34.')]
    return os.path.join(root, (pref or versions)[0])


def find_android_jar(sdk):
    """找 platform 的 android.jar（优先 34）。"""
    root = os.path.join(sdk, 'platforms')
    if not os.path.isdir(root):
        raise SystemExit('缺少 %s' % root)
    plats = sorted(os.listdir(root), reverse=True)
    pref = [p for p in plats if p == 'android-34'] or [p for p in plats if p.startswith('android-')]
    for p in pref:
        jar = os.path.join(root, p, 'android.jar')
        if os.path.isfile(jar):
            return jar
    raise SystemExit('找不到 android.jar')


def tool(build_tools, name):
    """解析 SDK 工具的可执行文件名（Windows 有 .exe/.bat 差异）。"""
    if _is_windows():
        for ext in ('.exe', '.bat', '.cmd'):
            p = os.path.join(build_tools, name + ext)
            if os.path.isfile(p):
                return p
    p = os.path.join(build_tools, name)
    if os.path.isfile(p):
        return p
    p = os.path.join(build_tools, name + '.exe')
    if os.path.isfile(p):
        return p
    raise SystemExit('找不到工具 %s（在 %s）' % (name, build_tools))


def find_jdk_tool(name):
    """优先 PATH，其次 JAVA_HOME，最后 Windows 本地路径。"""
    p = shutil.which(name)
    if p:
        return p
    jh = os.environ.get('JAVA_HOME')
    if jh:
        for ext in ('.exe', ''):
            c = os.path.join(jh, 'bin', name + ext)
            if os.path.isfile(c):
                return c
    if _is_windows():
        c = os.path.join(r'C:\Program Files\Microsoft\jdk-17.0.21.103-hotspot', 'bin', name + '.exe')
        if os.path.isfile(c):
            return c
    raise SystemExit('找不到 %s：请设置 JAVA_HOME 或确保在 PATH 中' % name)


def pick_work_dir():
    """aapt2 不支持中文路径，含非 ASCII 则换临时目录。"""
    try:
        PROJECT.encode('ascii')
        return None  # 直接用项目目录即可
    except UnicodeEncodeError:
        pass
    tmp = os.path.join(tempfile.gettempdir(), 'menghua_apk_build')
    return tmp


# ==================== 主流程 ====================

def log(msg):
    print(msg, flush=True)


def run(cmd, check=True):
    if isinstance(cmd, str):
        cmd = [cmd]
    r = subprocess.run(cmd, capture_output=True, text=True,
                       encoding='utf-8', errors='replace')
    if r.stdout.strip():
        for line in r.stdout.strip().split('\n')[:30]:
            log('  ' + line)
    if r.returncode != 0:
        if r.stderr.strip():
            for line in r.stderr.strip().split('\n')[:30]:
                log('  [err] ' + line)
        if check:
            raise SystemExit('命令失败 (%d): %s' % (r.returncode, ' '.join(cmd[:3])))
    return r


def read_version():
    """从 module.prop 读 version / versionCode。"""
    prop = os.path.join(PROJECT, 'module.prop')
    if not os.path.isfile(prop):
        raise SystemExit('找不到 module.prop')
    vals = {}
    with open(prop, encoding='utf-8') as f:
        for line in f:
            line = line.strip()
            if line.startswith('version='):
                vals['version'] = line.split('=', 1)[1].strip()
            elif line.startswith('versionCode='):
                vals['versionCode'] = line.split('=', 1)[1].strip()
    if 'version' not in vals or 'versionCode' not in vals:
        raise SystemExit('module.prop 缺少 version / versionCode')
    return vals['version'], vals['versionCode']


def make_icons(dst_res):
    log('\n=== 生成图标 ===')
    from PIL import Image
    src_candidates = [
        os.path.join(PROJECT, 'assets', 'icon.png'),
        os.path.join(HERE, 'res', 'mipmap-xxxhdpi', 'ic_launcher.png'),
    ]
    src_path = next((p for p in src_candidates if os.path.isfile(p)), None)
    if not src_path:
        raise SystemExit('找不到图标源文件 assets/icon.png')
    src = Image.open(src_path).convert('RGBA')
    for density, size in {'mdpi': 48, 'hdpi': 72, 'xhdpi': 96,
                          'xxhdpi': 144, 'xxxhdpi': 192}.items():
        d = os.path.join(dst_res, 'mipmap-' + density)
        os.makedirs(d, exist_ok=True)
        src.resize((size, size), Image.LANCZOS).save(
            os.path.join(d, 'ic_launcher.png'), 'PNG', optimize=True)
        log('  mipmap-%-8s %dx%d' % (density, size, size))


def main():
    log('梦华工具箱 APK 构建')

    version, version_code = read_version()
    log('版本: %s (%s)' % (version, version_code))

    sdk = find_sdk()
    bt = find_build_tools(sdk)
    android_jar = find_android_jar(sdk)
    aapt2 = tool(bt, 'aapt2')
    d8 = tool(bt, 'd8')
    zipalign = tool(bt, 'zipalign')
    apksigner = tool(bt, 'apksigner')
    javac = find_jdk_tool('javac')
    keytool = find_jdk_tool('keytool')

    log('\n=== 工具链 ===')
    for n, p in [('sdk', sdk), ('build-tools', bt), ('aapt2', aapt2),
                 ('d8', d8), ('zipalign', zipalign), ('apksigner', apksigner),
                 ('javac', javac), ('android.jar', android_jar)]:
        log('  %-12s %s' % (n, p))

    # ---- 工作目录 ----
    tmp = pick_work_dir()
    if tmp:
        log('\n=== 使用 ASCII 临时目录 ===')
        log('  %s' % tmp)
        if os.path.isdir(tmp):
            shutil.rmtree(tmp, ignore_errors=True)
        os.makedirs(tmp, exist_ok=True)
        work = tmp
        src_dir = os.path.join(work, 'src')
        res_dir = os.path.join(work, 'res')
        shutil.copytree(os.path.join(HERE, 'src'), src_dir)
        shutil.copytree(os.path.join(HERE, 'res'), res_dir)
        manifest = os.path.join(work, 'AndroidManifest.xml')
        shutil.copy2(os.path.join(HERE, 'AndroidManifest.xml'), manifest)
    else:
        work = HERE
        src_dir = os.path.join(HERE, 'src')
        res_dir = os.path.join(HERE, 'res')
        manifest = os.path.join(HERE, 'AndroidManifest.xml')

    build = os.path.join(work, 'build')
    if os.path.isdir(build):
        shutil.rmtree(build, ignore_errors=True)
    os.makedirs(build, exist_ok=True)

    make_icons(res_dir)

    # ---- 编译资源 ----
    log('\n=== 编译资源 ===')
    compiled = os.path.join(build, 'compiled.zip')
    run([aapt2, 'compile', '--dir', res_dir, '-o', compiled])
    log('  compiled.zip  %d B' % os.path.getsize(compiled))

    log('\n=== 链接资源 ===')
    gen = os.path.join(build, 'gen')
    os.makedirs(gen, exist_ok=True)
    base_apk = os.path.join(build, 'base.apk')
    run([aapt2, 'link', '-o', base_apk,
         '-I', android_jar,
         '--manifest', manifest,
         '--java', gen,
         '--min-sdk-version', '29',
         '--target-sdk-version', '34',
         '--version-code', version_code,
         '--version-name', version,
         '--auto-add-overlay',
         compiled])
    log('  base.apk      %d B' % os.path.getsize(base_apk))

    # ---- 编译 Java ----
    log('\n=== 编译 Java ===')
    java_files = []
    for root, _d, fs in os.walk(src_dir):
        java_files += [os.path.join(root, x) for x in fs if x.endswith('.java')]
    for root, _d, fs in os.walk(gen):
        java_files += [os.path.join(root, x) for x in fs if x.endswith('.java')]
    log('  源文件 %d 个' % len(java_files))

    classes = os.path.join(build, 'classes')
    os.makedirs(classes, exist_ok=True)
    r = subprocess.run([javac, '-encoding', 'UTF-8', '-source', '8', '-target', '8',
                        '-bootclasspath', android_jar, '-d', classes, '-nowarn'] + java_files,
                       capture_output=True, text=True, encoding='utf-8', errors='replace')
    if r.returncode != 0:
        for line in (r.stderr or r.stdout).split('\n')[:40]:
            log('  [err] ' + line)
        raise SystemExit('Java 编译失败')
    n = sum(len([x for x in fs if x.endswith('.class')]) for _r, _d, fs in os.walk(classes))
    log('  生成 class %d 个' % n)

    # ---- dex ----
    log('\n=== 转换为 dex ===')
    dex_dir = os.path.join(build, 'dex')
    os.makedirs(dex_dir, exist_ok=True)
    class_files = []
    for root, _d, fs in os.walk(classes):
        class_files += [os.path.join(root, x) for x in fs if x.endswith('.class')]
    run([d8, '--min-api', '29', '--lib', android_jar, '--output', dex_dir] + class_files)
    dex_file = os.path.join(dex_dir, 'classes.dex')
    if not os.path.isfile(dex_file):
        raise SystemExit('d8 未生成 classes.dex')
    log('  classes.dex   %d B' % os.path.getsize(dex_file))

    # ---- 打包 ----
    log('\n=== 打包 APK ===')
    import zipfile
    unsigned = os.path.join(build, 'unsigned.apk')
    shutil.copyfile(base_apk, unsigned)
    with zipfile.ZipFile(unsigned, 'a', zipfile.ZIP_DEFLATED) as zf:
        zf.write(dex_file, 'classes.dex')
    log('  unsigned.apk  %d B' % os.path.getsize(unsigned))

    # ---- 签名 ----
    log('\n=== 对齐与签名 ===')
    ks_pass = os.environ.get('KS_PASS', 'menghua2024')
    ks_alias = os.environ.get('KS_ALIAS', 'menghua')
    ks_path = os.environ.get('KS_PATH', os.path.join(HERE, 'menghua.jks'))

    if not os.path.isfile(ks_path):
        log('  密钥不存在，生成新密钥: %s' % ks_path)
        run([keytool, '-genkeypair', '-keystore', ks_path,
             '-alias', ks_alias, '-keyalg', 'RSA', '-keysize', '2048',
             '-validity', '10000',
             '-storepass', ks_pass, '-keypass', ks_pass,
             '-dname', 'CN=Menghua, OU=Ace5Pro, O=Menghua, L=CN, ST=CN, C=CN'])

    aligned = os.path.join(build, 'aligned.apk')
    run([zipalign, '-f', '-p', '4', unsigned, aligned])
    log('  aligned.apk   %d B' % os.path.getsize(aligned))

    out_name = 'menghua-ace5pro-toolbox-%s.apk' % version
    out = os.path.join(HERE, out_name)
    run([apksigner, 'sign', '--ks', ks_path, '--ks-key-alias', ks_alias,
         '--ks-pass', 'pass:' + ks_pass, '--key-pass', 'pass:' + ks_pass,
         '--out', out, aligned])
    log('  已签名        %d B' % os.path.getsize(out))

    log('\n=== 校验签名 ===')
    run([apksigner, 'verify', '--print-certs', out])

    # 清理旧版本命名的产物
    for old in glob.glob(os.path.join(HERE, 'menghua-ace5pro-toolbox-*.apk')):
        if os.path.abspath(old) != os.path.abspath(out):
            try:
                os.remove(old)
            except OSError:
                pass

    log('\n=== 构建完成 ===')
    log('  输出: %s' % out)
    log('  大小: %.1f KB' % (os.path.getsize(out) / 1024.0))

    # 给 CI 用的输出
    if os.environ.get('GITHUB_OUTPUT'):
        with open(os.environ['GITHUB_OUTPUT'], 'a') as f:
            f.write('apk=%s\n' % out_name)
            f.write('apk_size_kb=%d\n' % (os.path.getsize(out) // 1024))


if __name__ == '__main__':
    main()
