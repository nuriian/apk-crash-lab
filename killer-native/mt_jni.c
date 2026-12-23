#include <jni.h>
#include <sys/types.h>
#include <sys/stat.h>
#include <sys/syscall.h>
#include <stdarg.h>
#include <fcntl.h>
#include <malloc.h>
#include <unistd.h>
#include <dirent.h>
#include <stdbool.h>
#include <string.h>
#include <dlfcn.h>
#include <android/log.h>
#include <sys/system_properties.h>
#include "xhook.h"
#include "xh_log.h"

#define LOG_TAG "MTKSIG"
#define LOGI(...) __android_log_print(ANDROID_LOG_ERROR, LOG_TAG, __VA_ARGS__)

static char apkPathBuf[1024];
static char repPathBuf[1024];
const char *apkPath__ = apkPathBuf;
const char *repPath__ = repPathBuf;

static int isApkPath(const char *pathname) {
    return pathname != NULL && apkPathBuf[0] != '\0' && strcmp(pathname, apkPathBuf) == 0;
}

int (*old_open)(const char *, int, mode_t);
static int openImpl(const char *pathname, int flags, mode_t mode) {
    if (isApkPath(pathname)) {
        LOGI("redirect open %s -> %s", pathname, repPath__);
        return old_open(repPath__, flags, mode);
    }
    return old_open(pathname, flags, mode);
}

int (*old_open64)(const char *, int, mode_t);
static int open64Impl(const char *pathname, int flags, mode_t mode) {
    if (isApkPath(pathname)) return old_open64(repPath__, flags, mode);
    return old_open64(pathname, flags, mode);
}

int (*old_openat)(int, const char*, int, mode_t);
static int openatImpl(int fd, const char *pathname, int flags, mode_t mode) {
    if (isApkPath(pathname)) {
        LOGI("redirect openat %s -> %s", pathname, repPath__);
        return old_openat(fd, repPath__, flags, mode);
    }
    return old_openat(fd, pathname, flags, mode);
}

int (*old_openat64)(int, const char*, int, mode_t);
static int openat64Impl(int fd, const char *pathname, int flags, mode_t mode) {
    if (isApkPath(pathname)) return old_openat64(fd, repPath__, flags, mode);
    return old_openat64(fd, pathname, flags, mode);
}

int (*old___openat_2)(int, const char*, int);
static int __openat_2Impl(int fd, const char *pathname, int flags) {
    if (isApkPath(pathname)) {
        LOGI("redirect __openat_2 %s -> %s", pathname, repPath__);
        return old___openat_2(fd, repPath__, flags);
    }
    return old___openat_2(fd, pathname, flags);
}

int (*old___open_2)(const char*, int);
static int __open_2Impl(const char *pathname, int flags) {
    if (isApkPath(pathname)) {
        LOGI("redirect __open_2 %s -> %s", pathname, repPath__);
        return old___open_2(repPath__, flags);
    }
    return old___open_2(pathname, flags);
}

int (*old_access)(const char*, int);
static int accessImpl(const char *pathname, int mode) {
    if (isApkPath(pathname)) {
        LOGI("redirect access %s -> %s", pathname, repPath__);
        return old_access(repPath__, mode);
    }
    return old_access(pathname, mode);
}

int (*old_faccessat)(int, const char*, int, int);
static int faccessatImpl(int dirfd, const char *pathname, int mode, int flags) {
    if (isApkPath(pathname)) return old_faccessat(dirfd, repPath__, mode, flags);
    return old_faccessat(dirfd, pathname, mode, flags);
}

ssize_t (*old_readlink)(const char*, char*, size_t);
static int isRepTarget(const char *target) {
    if (repPathBuf[0] == '\0') return 0;
    if (strcmp(target, repPathBuf) == 0) return 1;
    const char *slash = strrchr(repPathBuf, '/');
    const char *base = slash ? slash + 1 : repPathBuf;
    size_t tl = strlen(target), bl = strlen(base);
    if (bl == 0 || tl < bl) return 0;
    if (strcmp(target + tl - bl, base) != 0) return 0;
    return (tl == bl) || (target[tl - bl - 1] == '/');
}
static ssize_t readlinkImpl(const char *pathname, char *buf, size_t bufsiz) {
    ssize_t r = old_readlink(pathname, buf, bufsiz);
    if (r > 0) {
        char tmp[512];
        if ((size_t) r < sizeof(tmp)) {
            memcpy(tmp, buf, (size_t) r);
            tmp[r] = '\0';
            if (strstr(tmp, "killer_origin") != NULL && !isRepTarget(tmp)) {
                LOGI("readlink raw %s -> %s (rep=%s)", pathname, tmp, repPathBuf);
            }
            if (isRepTarget(tmp)) {
                size_t n = strlen(apkPathBuf);
                if (n > bufsiz) n = bufsiz;
                memcpy(buf, apkPathBuf, n);
                LOGI("redirect readlink %s -> %s", tmp, apkPathBuf);
                return (ssize_t) n;
            }
        }
    }
    return r;
}

ssize_t (*old_readlinkat)(int, const char*, char*, size_t);
static ssize_t readlinkatImpl(int dirfd, const char *pathname, char *buf, size_t bufsiz) {
    ssize_t r = old_readlinkat(dirfd, pathname, buf, bufsiz);
    if (r > 0) {
        char tmp[512];
        if ((size_t) r < sizeof(tmp)) {
            memcpy(tmp, buf, (size_t) r);
            tmp[r] = '\0';
            if (isRepTarget(tmp)) {
                size_t n = strlen(apkPathBuf);
                if (n > bufsiz) n = bufsiz;
                memcpy(buf, apkPathBuf, n);
                LOGI("redirect readlinkat %s -> %s", tmp, apkPathBuf);
                return (ssize_t) n;
            }
        }
    }
    return r;
}

static long (*old_syscall_fn)(long, ...);
static long syscallImpl(long number, ...) {
    va_list ap;
    va_start(ap, number);
    long a[6];
    for (int i = 0; i < 6; i++) a[i] = va_arg(ap, long);
    va_end(ap);
#ifdef __NR_openat
    if (number == __NR_openat) {
        const char *p = (const char *) a[1];
        if (p && (strstr(p, "base.apk") || strstr(p, "killer_origin.apk"))) LOGI("syscall openat %s flags=%lx", p, a[2]);
        if (isApkPath(p)) {
            LOGI("redirect syscall openat %s -> %s", p, repPath__);
            a[0] = AT_FDCWD;
            a[1] = (long) repPath__;
        }
    }
#endif
#ifdef __NR_faccessat
    if (number == __NR_faccessat) {
        const char *p = (const char *) a[1];
        if (p && (strstr(p, "base.apk") || strstr(p, "killer_origin.apk"))) LOGI("syscall faccessat %s", p);
        if (isApkPath(p)) { a[0] = AT_FDCWD; a[1] = (long) repPath__; }
    }
#endif
#ifdef __NR_readlinkat
    if (number == __NR_readlinkat) {
        const char *p = (const char *) a[1];
        if (p && (strstr(p, "base.apk") || strstr(p, "killer_origin.apk"))) LOGI("syscall readlinkat %s", p);
    }
#endif
    return old_syscall_fn(number, a[0], a[1], a[2], a[3], a[4], a[5]);
}

static int (*old_lstat)(const char *, struct stat *);
static int lstatImpl(const char *pathname, struct stat *buf) {
    if (isApkPath(pathname)) {
        LOGI("redirect lstat %s -> %s", pathname, repPath__);
        return old_lstat(repPath__, buf);
    }
    return old_lstat(pathname, buf);
}
static int (*old_stat_fn)(const char *, struct stat *);
static int statImpl(const char *pathname, struct stat *buf) {
    if (isApkPath(pathname)) {
        LOGI("redirect stat %s -> %s", pathname, repPath__);
        return old_stat_fn(repPath__, buf);
    }
    return old_stat_fn(pathname, buf);
}
static void registerHooks(void) {
    xhook_register(".*\\.so$", "openat64", (void *) openat64Impl, (void **) &old_openat64);
    xhook_register(".*\\.so$", "openat", (void *) openatImpl, (void **) &old_openat);
    xhook_register(".*\\.so$", "open64", (void *) open64Impl, (void **) &old_open64);
    xhook_register(".*\\.so$", "open", (void *) openImpl, (void **) &old_open);
    xhook_register(".*\\.so$", "__openat_2", (void *) __openat_2Impl, (void **) &old___openat_2);
    xhook_register(".*\\.so$", "__open_2", (void *) __open_2Impl, (void **) &old___open_2);
    xhook_register(".*\\.so$", "access", (void *) accessImpl, (void **) &old_access);
    xhook_register(".*\\.so$", "faccessat", (void *) faccessatImpl, (void **) &old_faccessat);
    xhook_register(".*\\.so$", "readlink", (void *) readlinkImpl, (void **) &old_readlink);
    xhook_register(".*\\.so$", "readlinkat", (void *) readlinkatImpl, (void **) &old_readlinkat);
    xhook_register(".*\\.so$", "syscall", (void *) syscallImpl, (void **) &old_syscall_fn);
    xhook_register(".*\\.so$", "lstat", (void *) lstatImpl, (void **) &old_lstat);
    xhook_register(".*\\.so$", "stat", (void *) statImpl, (void **) &old_stat_fn);
}

static void preloadMtprotect(void) {
    Dl_info info;
    if (dladdr((void *) &registerHooks, &info) && info.dli_fname) {
        char path[1024];
        strncpy(path, info.dli_fname, sizeof(path) - 1);
        path[sizeof(path) - 1] = '\0';
        char *slash = strrchr(path, '/');
        if (slash) {
            strcpy(slash + 1, "libmtprotect.so");
            LOGI("preload attempt %s (self=%s)", path, info.dli_fname);
            void *h = dlopen(path, RTLD_NOW | RTLD_GLOBAL);
            LOGI("preload result %p err=%s", h, h ? "-" : dlerror());
        } else {
            LOGI("preload: no slash in %s", info.dli_fname);
        }
    } else {
        LOGI("preload: dladdr failed");
    }
}

static void invokeMtJniOnLoad(JavaVM *vm) {
    Dl_info info;
    if (!dladdr((void *) &registerHooks, &info) || !info.dli_fname) {
        LOGI("mt invoke: dladdr failed");
        return;
    }
    char path[1024];
    strncpy(path, info.dli_fname, sizeof(path) - 1);
    path[sizeof(path) - 1] = '\0';
    char *slash = strrchr(path, '/');
    if (!slash) return;
    strcpy(slash + 1, "libmtprotect.so");
    void *h = dlopen(path, RTLD_NOW | RTLD_GLOBAL);
    if (!h) { LOGI("mt invoke dlopen fail %s", dlerror()); return; }
    typedef jint (*mt_onload_t)(JavaVM *, void *);
    mt_onload_t fn = (mt_onload_t) dlsym(h, "JNI_OnLoad");
    LOGI("mt invoke fn=%p", (void *) fn);
    if (fn) {
        jint r = fn(vm, NULL);
        LOGI("mt invoke JNI_OnLoad rc=%d", (int) r);
    }
    dlclose(h);
}

static void readJavaProp(JNIEnv *env, const char *key, char *out, size_t outsz) {
    out[0] = '\0';
    jclass sys = (*env)->FindClass(env, "java/lang/System");
    if (!sys || (*env)->ExceptionCheck(env)) {
        if ((*env)->ExceptionCheck(env)) (*env)->ExceptionClear(env);
        return;
    }
    jmethodID mid = (*env)->GetStaticMethodID(env, sys, "getProperty", "(Ljava/lang/String;)Ljava/lang/String;");
    if (!mid || (*env)->ExceptionCheck(env)) {
        if ((*env)->ExceptionCheck(env)) (*env)->ExceptionClear(env);
        return;
    }
    jstring k = (*env)->NewStringUTF(env, key);
    jstring v = (jstring)(*env)->CallStaticObjectMethod(env, sys, mid, k);
    if ((*env)->ExceptionCheck(env)) {
        (*env)->ExceptionClear(env);
    } else if (v) {
        const char *s = (*env)->GetStringUTFChars(env, v, 0);
        if (s) {
            strncpy(out, s, outsz - 1);
            out[outsz - 1] = '\0';
            (*env)->ReleaseStringUTFChars(env, v, s);
        }
    }
}

JNIEXPORT jint JNICALL JNI_OnLoad(JavaVM *vm, void *reserved) {
    (void) reserved;
    apkPathBuf[0] = '\0';
    repPathBuf[0] = '\0';
    JNIEnv *env = NULL;
    if ((*vm)->GetEnv(vm, (void **) &env, JNI_VERSION_1_6) == JNI_OK && env != NULL) {
        readJavaProp(env, "mt.signature.killer.path1", apkPathBuf, sizeof(apkPathBuf));
        readJavaProp(env, "mt.signature.killer.path2", repPathBuf, sizeof(repPathBuf));
    }
    LOGI("JNI_OnLoad path1=%s path2=%s", apkPathBuf, repPathBuf);
    registerHooks();
    preloadMtprotect();
    int rc = xhook_refresh(0);
    LOGI("xhook_refresh rc=%d (preloaded, no manual invoke)", rc);
    return JNI_VERSION_1_6;
}

JNIEXPORT void JNICALL
Java_bin_mt_signature_KillerApplication_hookApkPath(JNIEnv *env, __attribute__((unused)) jclass clazz, jstring apkPath, jstring repPath) {
    const char *a = (*env)->GetStringUTFChars(env, apkPath, 0);
    const char *r = (*env)->GetStringUTFChars(env, repPath, 0);
    if (a && r) {
        strncpy(apkPathBuf, a, sizeof(apkPathBuf) - 1);
        apkPathBuf[sizeof(apkPathBuf) - 1] = '\0';
        strncpy(repPathBuf, r, sizeof(repPathBuf) - 1);
        repPathBuf[sizeof(repPathBuf) - 1] = '\0';
    }
    if (a) (*env)->ReleaseStringUTFChars(env, apkPath, a);
    if (r) (*env)->ReleaseStringUTFChars(env, repPath, r);
    registerHooks();
    preloadMtprotect();
    xhook_refresh(0);
}
