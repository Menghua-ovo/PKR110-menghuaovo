#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
梦华工具箱 APK 构建脚本（无 Gradle，直接用 SDK 工具链）

注意：aapt2 不支持含中文的路径，因此所有编译都在 ASCII 临时目录进行，
最后把产物复制回项目目录。

用法：
  python build.py
"""

import os
import shutil
import subprocess

# ==================== 路径配置 ====================

HERE = os.path.dirname(os.path.abspath(__file__))
PROJECT = os.path.dirname(HERE)

# aapt2 无法处理中文路径 → 统一在 ASCII 目录构建
WORK = r'D:\_menghua_apk_build'

SDK = r'D:\android-sdk'
BUILD_TOOLS = os.path.join(SDK, 'build-tools', '34.0.0')
ANDROID_JAR = os.path.join(SDK, 'platforms', 'android-34', 'android.jar')
JDK = r'C:\Program Files\Microsoft\jdk-17.0.21.103-hotspot'

JAVAC = os.path.join(JDK, 'bin', 'javac.exe')
KEYTOOL = os.path.join(JDK, 'bin', 'keytool.exe')
AAPT2 = os.path.join(BUILD_TOOLS, 'aapt2.exe')
D8 = os.path.join(BUILD_TOOLS, 'd8.bat')
ZIPALIGN = os.path.join(BUILD_TOOLS, 'zipalign.exe')
APKSIGNER = os.path.join(BUILD_TOOLS, 'apksigner.bat')

SRC = os.path.join(HERE, 'src')
RES = os.path.join(HERE, 'res')
MANIFEST = os.path.join(HERE, 'AndroidManifest.xml')
KEYSTORE = os.path.join(HERE, 'menghua.jks')
ICON_SRC = os.path.join(PROJECT, 'assets', 'icon.png')

KS_PASS = 'menghua2024'
KS_ALIAS = 'menghua'
KS_DNAME = 'CN=Menghua, OU=Ace5Pro, O=Menghua, L=CN, ST=CN, C=CN'

DENSITIES = {'mdpi': 48, 'hdpi': 72, 'xhdpi': 96, 'xxhdpi': 144, 'xxxhdpi': 192}


def log(msg):
    print(msg, flush=True)


def run(cmd, check=True, quiet=False):
    if isinstance(cmd, str):
        cmd = [cmd]
    r = subprocess.run(cmd, capture_output=True, text=True, encoding='utf-8', errors='replace')
    if not quiet and r.stdout.strip():
        for line in r.stdout.strip().split('\n')[:30]:
            log('  ' + line)
    if r.returncode != 0:
        if r.stderr.strip():
            for line in r.stderr.strip().split('\n')[:30]:
                log('  [err] ' + line)
        if check:
            raise SystemExit('命令失败 (%d): %s' % (r.returncode, ' '.join(cmd)))
    return r


def check_tools():
    log('=== 检查工具链 ===')
    for name, path in [
        ('javac', JAVAC), ('aapt2', AAPT2), ('d8', D8),
        ('zipalign', ZIPALIGN), ('apksigner', APKSIGNER), ('android.jar', ANDROID_JAR),
    ]:
        ok = os.path.exists(path)
        log('  %-12s %s' % (name, 'OK ' if ok else 'MISS'))
        if not ok:
            raise SystemExit('缺少工具: ' + path)


def make_icons():
    log('\n=== 生成图标 ===')
    from PIL import Image
    src = Image.open(ICON_SRC).convert('RGBA')
    for density, size in DENSITIES.items():
        out_dir = os.path.join(RES, 'mipmap-' + density)
        os.makedirs(out_dir, exist_ok=True)
        out = os.path.join(out_dir, 'ic_launcher.png')
        src.resize((size, size), Image.LANCZOS).save(out, 'PNG', optimize=True)
        log('  mipmap-%-8s %dx%d' % (density, size, size))


def prepare_work():
    """把源码复制到 ASCII 工作目录。"""
    log('\n=== 准备构建目录 ===')
    if os.path.isdir(WORK):
        shutil.rmtree(WORK, ignore_errors=True)
    os.makedirs(WORK, exist_ok=True)

    shutil.copytree(SRC, os.path.join(WORK, 'src'))
    shutil.copytree(RES, os.path.join(WORK, 'res'))
    shutil.copy2(MANIFEST, os.path.join(WORK, 'AndroidManifest.xml'))
    log('  工作目录: %s' % WORK)


def compile_resources():
    log('\n=== 编译资源 ===')
    compiled = os.path.join(WORK, 'compiled.zip')
    run([AAPT2, 'compile', '--dir', os.path.join(WORK, 'res'), '-o', compiled])
    log('  compiled.zip  %d bytes' % os.path.getsize(compiled))

    log('\n=== 链接资源 ===')
    gen = os.path.join(WORK, 'gen')
    os.makedirs(gen, exist_ok=True)
    base_apk = os.path.join(WORK, 'base.apk')
    run([
        AAPT2, 'link', '-o', base_apk,
        '-I', ANDROID_JAR,
        '--manifest', os.path.join(WORK, 'AndroidManifest.xml'),
        '--java', gen,
        '--min-sdk-version', '29',
        '--target-sdk-version', '34',
        '--version-code', '20101',
        '--version-name', '2.1.1',
        '--auto-add-overlay',
        compiled,
    ])
    log('  base.apk      %d bytes' % os.path.getsize(base_apk))
    return base_apk, gen


def compile_java(gen_dir):
    log('\n=== 编译 Java ===')
    java_files = []
    for root, _d, files in os.walk(os.path.join(WORK, 'src')):
        java_files += [os.path.join(root, f) for f in files if f.endswith('.java')]
    for root, _d, files in os.walk(gen_dir):
        java_files += [os.path.join(root, f) for f in files if f.endswith('.java')]
    log('  源文件: %d 个' % len(java_files))

    classes = os.path.join(WORK, 'classes')
    os.makedirs(classes, exist_ok=True)

    r = run([JAVAC, '-encoding', 'UTF-8', '-source', '8', '-target', '8',
             '-bootclasspath', ANDROID_JAR, '-d', classes, '-nowarn'] + java_files,
            check=False)
    if r.returncode != 0:
        raise SystemExit('Java 编译失败')

    n = sum(len([f for f in fs if f.endswith('.class')])
            for _r, _d, fs in os.walk(classes))
    log('  生成 class: %d 个' % n)
    return classes


def dex(classes_dir):
    log('\n=== 转换为 dex ===')
    dex_dir = os.path.join(WORK, 'dex')
    os.makedirs(dex_dir, exist_ok=True)

    class_files = []
    for root, _d, files in os.walk(classes_dir):
        class_files += [os.path.join(root, f) for f in files if f.endswith('.class')]
    log('  输入 class: %d 个' % len(class_files))

    run([D8, '--min-api', '29', '--lib', ANDROID_JAR, '--output', dex_dir] + class_files)

    out = os.path.join(dex_dir, 'classes.dex')
    if not os.path.exists(out):
        raise SystemExit('d8 未生成 classes.dex')
    log('  classes.dex   %d bytes' % os.path.getsize(out))
    return out


def package_apk(base_apk, dex_file):
    log('\n=== 打包 APK ===')
    import zipfile
    unsigned = os.path.join(WORK, 'unsigned.apk')
    shutil.copyfile(base_apk, unsigned)
    with zipfile.ZipFile(unsigned, 'a', zipfile.ZIP_DEFLATED) as zf:
        zf.write(dex_file, 'classes.dex')
    log('  unsigned.apk  %d bytes' % os.path.getsize(unsigned))
    return unsigned


def sign(unsigned_apk):
    log('\n=== 对齐与签名 ===')

    if not os.path.exists(KEYSTORE):
        log('  生成签名密钥…')
        run([KEYTOOL, '-genkeypair', '-keystore', KEYSTORE,
             '-alias', KS_ALIAS, '-keyalg', 'RSA', '-keysize', '2048',
             '-validity', '10000', '-storepass', KS_PASS, '-keypass', KS_PASS,
             '-dname', KS_DNAME], quiet=True)
        log('  密钥已生成')

    aligned = os.path.join(WORK, 'aligned.apk')
    run([ZIPALIGN, '-f', '-p', '4', unsigned_apk, aligned])
    log('  aligned.apk   %d bytes' % os.path.getsize(aligned))

    out = os.path.join(HERE, 'menghua-ace5pro-toolbox.apk')
    run([APKSIGNER, 'sign', '--ks', KEYSTORE, '--ks-key-alias', KS_ALIAS,
         '--ks-pass', 'pass:' + KS_PASS, '--key-pass', 'pass:' + KS_PASS,
         '--out', out, aligned])
    log('  已签名        %d bytes' % os.path.getsize(out))

    log('\n=== 校验 ===')
    run([APKSIGNER, 'verify', '--print-certs', out])
    return out


def main():
    log('梦华工具箱 APK 构建')
    check_tools()
    make_icons()
    prepare_work()

    base_apk, gen = compile_resources()
    classes = compile_java(gen)
    dex_file = dex(classes)
    unsigned = package_apk(base_apk, dex_file)
    apk = sign(unsigned)

    log('\n=== 构建完成 ===')
    log('  输出: %s' % apk)
    log('  大小: %.2f MB' % (os.path.getsize(apk) / 1048576.0))


if __name__ == '__main__':
    main()
