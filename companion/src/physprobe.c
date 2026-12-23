#define SYS_FORK 2
#define SYS_READ 3
#define SYS_WRITE 4
#define SYS_OPEN 5
#define SYS_CLOSE 6
#define SYS_IOCTL 54
#define SYS_MUNMAP 91
#define SYS_WAIT4 114
#define SYS_MMAP2 192
#define SYS_EXIT_GROUP 248

#define O_WRONLY 1
#define O_CREAT 0x40
#define O_TRUNC 0x200
#define O_APPEND 0x400
#define O_RDWR 2
#define O_CLOEXEC 0x80000
#define O_SYNC 0x101000
#define PROT_READ 1
#define PROT_RW 3
#define MAP_SHARED 1
#define MAP_FIXED 0x10

typedef unsigned int u32;

static long sys6(long n, long a, long b, long c, long d, long e, long f)
{
    register long r0 asm("r0") = a;
    register long r1 asm("r1") = b;
    register long r2 asm("r2") = c;
    register long r3 asm("r3") = d;
    register long r4 asm("r4") = e;
    register long r5 asm("r5") = f;
    register long r7 asm("r7") = n;
    asm volatile("svc #0" : "+r"(r0) : "r"(r1), "r"(r2), "r"(r3), "r"(r4), "r"(r5), "r"(r7) : "memory");
    return r0;
}
static long sys3(long n, long a, long b, long c) { return sys6(n, a, b, c, 0, 0, 0); }

static int report_fd = -1;
static int slen(const char *s) { int n = 0; while (s[n]) n++; return n; }
static void wr(const char *s, int n) { if (report_fd >= 0 && n > 0) sys3(SYS_WRITE, report_fd, (long)s, n); }
static void ws(const char *s) { wr(s, slen(s)); }
static void wdec(long v)
{
    char b[16]; int n = 0;
    unsigned long x = (unsigned long)v;
    if (v < 0) { ws("-"); x = (unsigned long)(-v); }
    if (!x) b[n++] = '0';
    while (x) { b[n++] = '0' + (x % 10); x /= 10; }
    while (n > 0) wr(&b[--n], 1);
}
static void whex32(u32 v)
{
    const char h[] = "0123456789abcdef";
    char b[8];
    for (int i = 0; i < 8; i++) b[i] = h[(v >> (28 - 4 * i)) & 15];
    wr(b, 8);
}
static void wbytes(const unsigned char *p, int n)
{
    const char h[] = "0123456789abcdef";
    for (int i = 0; i < n; i++) {
        char b[2]; b[0] = h[p[i] >> 4]; b[1] = h[p[i] & 15];
        wr(b, 2);
    }
}
static void line(const char *tag, const char *s)
{
    ws(tag); ws("="); ws(s); ws("\n");
}
static void line_dec(const char *tag, long v)
{
    ws(tag); ws("="); wdec(v); ws("\n");
}

static int is_err(long r) { return (unsigned long)r >= 0xfffff000UL; }

static void map_probe(int fd, const char *label, u32 base, u32 len, u32 off1, long off2)
{
    long pid = sys6(SYS_FORK, 0, 0, 0, 0, 0, 0);
    if (pid == 0) {
        long p = sys6(SYS_MMAP2, 0, (long)len, PROT_READ, MAP_SHARED, fd, (long)(base >> 12));
        if (is_err(p)) {
            ws(label); ws("=mmap_e"); wdec(-(long)p); ws("\n");
            sys3(SYS_EXIT_GROUP, 0, 0, 0);
        }
        ws(label); ws("=mmap_ok\n");
        if (off1 < len) {
            volatile unsigned char *src = (volatile unsigned char *)((unsigned long)p + off1);
            unsigned char b[16];
            for (int i = 0; i < 16; i++) b[i] = src[i];
            ws(label); ws("_r"); whex32(off1); ws("="); wbytes(b, 16); ws("\n");
        }
        if (off2 >= 0 && (u32)off2 < len) {
            volatile unsigned char *src = (volatile unsigned char *)((unsigned long)p + (u32)off2);
            unsigned char b[16];
            for (int i = 0; i < 16; i++) b[i] = src[i];
            ws(label); ws("_r"); whex32((u32)off2); ws("="); wbytes(b, 16); ws("\n");
        }
        sys3(SYS_MUNMAP, (long)p, (long)len, 0);
        sys3(SYS_EXIT_GROUP, 0, 0, 0);
    }
    if (pid < 0) { ws(label); ws("=child_fail_e"); wdec(-pid); ws("\n"); return; }
    long st = 0;
    sys6(SYS_WAIT4, pid, (long)&st, 0, 0, 0, 0);
    int sig = (int)(st & 0x7f);
    if (sig != 0) { ws(label); ws("_sig="); wdec(sig); ws("\n"); }
}

struct gem_create {
    unsigned long long size;
    unsigned int flags;
    unsigned int handle;
};

static void gem_probe(void)
{
    int fd = (int)sys3(SYS_OPEN, (long)"/dev/dri/card0", O_RDWR | O_CLOEXEC, 0);
    if (fd < 0) { ws("gem_open=e"); wdec(-fd); ws("\n"); return; }
    struct gem_create g;
    g.size = 0x4001000ULL;
    g.flags = 2u;
    g.handle = 0;
    long rc = sys3(SYS_IOCTL, fd, 0xC0106440L, (long)&g);
    if (rc < 0) { ws("gem_create=e"); wdec(-rc); ws("\n"); sys3(SYS_CLOSE, fd, 0, 0); return; }
    ws("gem_create=ok:"); wdec(g.handle); ws(":flags="); wdec(g.flags); ws("\n");

    long found = -1;
    long start = 0x10000000L;
    for (long n = 0; n < 4096; n++) {
        long off = start + n * 0x1000L;
        long p = sys6(SYS_MMAP2, 0, 0x1000, PROT_READ, MAP_SHARED, fd, off >> 12);
        if (!is_err(p)) {
            found = off;
            sys3(SYS_MUNMAP, p, 0x1000, 0);
            break;
        }
    }
    if (found < 0) { ws("gem_off=not_found\n"); sys3(SYS_CLOSE, fd, 0, 0); return; }
    ws("gem_off="); wdec(found); ws("\n");
    long pid = sys6(SYS_FORK, 0, 0, 0, 0, 0, 0);
    if (pid == 0) {
        long p = sys6(SYS_MMAP2, 0, (long)g.size, PROT_READ, MAP_SHARED, fd, found >> 12);
        if (is_err(p)) { ws("gem_map=e"); wdec(-p); ws("\n"); sys3(SYS_EXIT_GROUP, 0, 0, 0); }
        ws("gem_map=ok\n");
        volatile unsigned char *a = (volatile unsigned char *)p;
        unsigned char b[16];
        for (int i = 0; i < 16; i++) b[i] = a[i];
        ws("gem_r00000000="); wbytes(b, 16); ws("\n");
        volatile unsigned char *c = (volatile unsigned char *)((unsigned long)p + 0x4000000UL);
        for (int i = 0; i < 16; i++) b[i] = c[i];
        ws("gem_r04000000="); wbytes(b, 16); ws("\n");
        sys3(SYS_MUNMAP, p, (long)g.size, 0);
        sys3(SYS_EXIT_GROUP, 0, 0, 0);
    }
    if (pid < 0) { ws("gem_child_fail=e"); wdec(-pid); ws("\n"); }
    else {
        long st = 0;
        sys6(SYS_WAIT4, pid, (long)&st, 0, 0, 0, 0);
        int sig = (int)(st & 0x7f);
        if (sig != 0) { ws("gem_sig="); wdec(sig); ws("\n"); }
    }
    sys3(SYS_CLOSE, fd, 0, 0);
}

// The SDP window takes a fixed map at 0x6C300000 with the physical page as pgoff: that is the
// only shape that has ever read kernel memory through /dev/sdp_mem (PTML-1740.0, flags 0x11).
// The plain MAP_SHARED probes above ask a different question, so a refusal there says nothing
// about this one. The read happens in the child: a page that maps need not be readable, and a
// fault has to cost a forked process, never the run.
static void fixed_probe(int fd, const char *label, u32 phys, int prot)
{
    long pid = sys6(SYS_FORK, 0, 0, 0, 0, 0, 0);
    if (pid == 0) {
        long p = sys6(SYS_MMAP2, 0x6C300000L, 0x1000, prot, MAP_SHARED | MAP_FIXED, fd, (long)(phys >> 12));
        if (is_err(p)) {
            ws(label); ws("=fix_e"); wdec(-(long)p); ws("\n");
            sys3(SYS_EXIT_GROUP, 0, 0, 0);
        }
        volatile unsigned char *src = (volatile unsigned char *)p;
        unsigned char b[16];
        for (int i = 0; i < 16; i++) b[i] = src[i];
        ws(label); ws("=fix_ok:"); wbytes(b, 16); ws("\n");
        sys3(SYS_MUNMAP, p, 0x1000, 0);
        sys3(SYS_EXIT_GROUP, 0, 0, 0);
    }
    if (pid < 0) { ws(label); ws("=child_fail_e"); wdec(-pid); ws("\n"); return; }
    long st = 0;
    sys6(SYS_WAIT4, pid, (long)&st, 0, 0, 0, 0);
    int sig = (int)(st & 0x7f);
    if (sig != 0) { ws(label); ws("_sig="); wdec(sig); ws("\n"); }
}

static void sdp_mem_probe(void)
{
    int fd = (int)sys3(SYS_OPEN, (long)"/dev/sdp_mem", O_RDWR | O_SYNC | O_CLOEXEC, 0);
    if (fd < 0) { ws("sm_open=e"); wdec(-fd); ws("\n"); return; }
    ws("sm_open=ok\n");
    map_probe(fd, "sm_ram4000", 0x40000000u, 0x1000u, 0u, -1);
    map_probe(fd, "sm_e000_4k", 0xe0000000u, 0x1000u, 0u, -1);
    map_probe(fd, "sm_wrap_e000_512m", 0xe0000000u, 0x20000000u, 0x04000000u, 0);
    // 0x03008000 is the KSU2E-1722.0 Image, 0x20008000 the X22UD one: the fixed map has to be
    // asked about the page we know holds the Image, not a generic base.
    fixed_probe(fd, "smfix_img", 0x03008000u, PROT_READ);
    fixed_probe(fd, "smfix_img_w", 0x03008000u, PROT_RW);
    fixed_probe(fd, "smfix_ram", 0x03000000u, PROT_READ);
    fixed_probe(fd, "smfix_x22", 0x20008000u, PROT_READ);
    fixed_probe(fd, "smfix_400", 0x40000000u, PROT_READ);
    sys3(SYS_CLOSE, fd, 0, 0);
}

void _start(void)
{
    report_fd = (int)sys3(SYS_OPEN, (long)"/tmp/vetro-physprobe.txt",
                          O_WRONLY | O_CREAT | O_TRUNC | O_APPEND, 0644);
    ws("PHYSPROBE start\n");
    ws("uid="); wdec(sys3(24, 0, 0, 0)); ws(" pid="); wdec(sys3(20, 0, 0, 0)); ws("\n");
    sdp_mem_probe();
    gem_probe();
    ws("PHYSPROBE_DONE\n");
    if (report_fd >= 0) sys3(SYS_CLOSE, report_fd, 0, 0);
    sys3(SYS_EXIT_GROUP, 0, 0, 0);
    for (;;) asm volatile("svc #0" ::: "memory");
}
