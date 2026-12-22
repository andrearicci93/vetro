using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Text;
using System.Threading;

namespace VetroPhysmapProbe
{
    internal static class FileServer
    {
        private static readonly string[][] Map = new string[][] {
            new[] { "/firmware-key.txt", "/tmp/vetro-nikel-key.txt", "/dev/shm/vetro-nikel-key.txt" },
            new[] { "/firmware-key-full.txt", "/tmp/vetro-nikel-key-full.txt" },
            new[] { "/items_hex.txt", "/tmp/vetro-nikel-items-hex.txt" },
            new[] { "/helper_raw.txt", "/tmp/vetro-nikel-helper-raw.txt" },
            new[] { "/vetro-collect.txt", "/tmp/vetro-collect.txt", "/opt/usr/media/vprobe/vetro-collect.txt", "/opt/usr/home/owner/content/Documents/vetro-collect.txt", "/opt/usr/home/owner/content/Downloads/vetro-collect.txt", "/dev/shm/xrun/vetro-collect.txt" },
            new[] { "/vetro-kernel-16m.bin", "/tmp/vetro-kernel-16m.bin", "/dev/shm/xrun/vetro-kernel-16m.bin", "/opt/usr/media/vprobe/vetro-kernel-16m.bin", "/opt/usr/home/owner/content/Documents/vetro-kernel-16m.bin", "/opt/usr/home/owner/content/Downloads/vetro-kernel-16m.bin" },
            new[] { "/vetro-tasks.bin", "/tmp/vetro-tasks.bin", "/dev/shm/xrun/vetro-tasks.bin", "/opt/usr/media/vprobe/vetro-tasks.bin", "/opt/usr/home/owner/content/Documents/vetro-tasks.bin", "/opt/usr/home/owner/content/Downloads/vetro-tasks.bin" },
            new[] { "/vetro-kallsyms.txt", "/tmp/vetro-kallsyms.txt", "/dev/shm/xrun/vetro-kallsyms.txt", "/opt/usr/media/vprobe/vetro-kallsyms.txt", "/opt/usr/home/owner/content/Documents/vetro-kallsyms.txt", "/opt/usr/home/owner/content/Downloads/vetro-kallsyms.txt" },
            new[] { "/vetro-config.gz", "/tmp/vetro-config.gz", "/dev/shm/xrun/vetro-config.gz", "/opt/usr/media/vprobe/vetro-config.gz", "/opt/usr/home/owner/content/Documents/vetro-config.gz", "/opt/usr/home/owner/content/Downloads/vetro-config.gz" },
            new[] { "/vetro-physmap-persist.txt", "/tmp/vetro-physmap-persist.txt" },
            new[] { "/sdp-probe.txt", "/tmp/vetro-sdp-probe.txt", "/opt/usr/media/vprobe/sdp-probe.txt" },
            new[] { "/vetro-physprobe.txt", "/tmp/vetro-physprobe.txt", "/opt/usr/media/vprobe/vetro-physprobe.txt" },
            new[] { "/RESULT_fulla", "/dev/shm/xrun/RESULT_fulla" },
            new[] { "/RESULT_fullb", "/dev/shm/xrun/RESULT_fullb" },
            new[] { "/out.txt", "/dev/shm/xrun/out.txt" },
            new[] { "/vetro-modprobe-ran.txt", "/dev/shm/vetro-modprobe-ran.txt" },
            new[] { "/vetro-x", "/dev/shm/x" },
            new[] { "/vetro-persist-boot.txt", "/opt/etc/persist-boot.txt", "/tmp/vetro-persist-boot.txt", "/opt/usr/media/vprobe/persist-boot.txt" },
            new[] { "/hook-debug.txt", "/opt/usr/media/vprobe/hook-debug.txt", "/tmp/vetro-hook-debug.txt" },
            new[] { "/vetro-agent-launch.log", "/tmp/vetro-agent-launch.log" },
            new[] { "/vetro-agent-lock.log", "/dev/shm/vetro-agent-lock.log" }
        };

        // Everything a report needs and nobody can pull over sdb: one command each, capped at 4 s.
        private static readonly string[][] Probes = new string[][] {
            new[] { "probe/mounts.txt", "grep -E \" /dev/shm | /tmp | /opt \" /proc/mounts" },
            new[] { "probe/dmesg-uep.txt", "dmesg | grep -i uep | tail -n 40" },
            new[] { "probe/dev-shm.txt", "ls -la /dev/shm" },
            new[] { "probe/ps.txt", "ps -eo pid,user,args | grep -Ei \"dotnet|physmap|tvlauncher|vetro\" | grep -v grep | head -n 60" },
            new[] { "probe/prd-info.ini", "cat /etc/prd_info.ini" },
            new[] { "probe/tizen-release", "cat /etc/tizen-release" },
            new[] { "probe/lsmod-uep.txt", "lsmod | grep -i uep" }
        };

        private const string AgentJson = "/opt/usr/home/owner/share/vetro-physmap-agent.json";

        // A 16 MB kernel Image is normal, a 64 MB one is an accident; the cap keeps the bundle in RAM.
        private const long MaxEntryBytes = 64L * 1024 * 1024;
        private const int DiagnosticsBudgetMs = 45000;

        private static readonly byte[] HeaderEnd = new byte[] { 13, 10, 13, 10 };

        // Identity for the bundle name and manifest. The app calls SetIdentity before the listener opens,
        // and again once it knows which variant this TV is; unset means "unknown", never a null name.
        private static volatile string IdFirmware = "";
        private static volatile string IdModel = "";
        private static volatile string IdVariant = "";

        internal static void SetIdentity(string firmware, string model, string variant)
        {
            if (!string.IsNullOrEmpty(firmware)) IdFirmware = firmware;
            if (!string.IsNullOrEmpty(model)) IdModel = model;
            if (!string.IsNullOrEmpty(variant)) IdVariant = variant;
        }

        // Only [A-Za-z0-9._-] survive, so the name is safe in a header and on the TV filesystems alike.
        private static string SanitizePart(string raw, string fallback)
        {
            if (raw == null) raw = "";
            StringBuilder sb = new StringBuilder(raw.Length);
            for (int i = 0; i < raw.Length; i++)
            {
                char ch = raw[i];
                bool keep = (ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z') || (ch >= '0' && ch <= '9')
                    || ch == '.' || ch == '_' || ch == '-';
                sb.Append(keep ? ch : '-');
            }
            string s = sb.ToString();
            return s.Length > 0 ? s : fallback;
        }

        internal static string BundleFileName()
        {
            return SanitizePart(IdFirmware, "firmware") + "_" + SanitizePart(IdModel, "model") + "_"
                + SanitizePart(IdVariant, "variant") + "_" + DateTime.UtcNow.ToString("yyyyMMdd") + ".zip";
        }

        private static string LocalIps()
        {
            var ips = new List<string>();
            try
            {
                foreach (NetworkInterface ni in NetworkInterface.GetAllNetworkInterfaces())
                {
                    if (ni.OperationalStatus != OperationalStatus.Up) continue;
                    if (ni.NetworkInterfaceType == NetworkInterfaceType.Loopback) continue;
                    foreach (UnicastIPAddressInformation ua in ni.GetIPProperties().UnicastAddresses)
                    {
                        if (ua.Address.AddressFamily != AddressFamily.InterNetwork) continue;
                        string s = ua.Address.ToString();
                        if (s.StartsWith("169.254.")) continue;
                        if (!ips.Contains(s)) ips.Add(s);
                    }
                }
            }
            catch { }
            return string.Join(",", ips.ToArray());
        }

        private static string Resolve(string path)
        {
            for (int i = 0; i < Map.Length; i++)
            {
                if (Map[i][0] != path) continue;
                for (int j = 1; j < Map[i].Length; j++)
                {
                    string cand = Map[i][j];
                    if (cand.StartsWith("/dev/shm/xrun"))
                    {
                        string dyn = Payload.WorkDir + cand.Substring("/dev/shm/xrun".Length);
                        if (File.Exists(dyn)) return dyn;
                    }
                    if (File.Exists(cand)) return cand;
                }
            }
            return null;
        }

        internal static string Start()
        {
            try
            {
                TcpListener listener = null;
                int port = 0;
                foreach (int cand in new[] { 8899, 8888, 8080, 18080 })
                {
                    try
                    {
                        TcpListener l = new TcpListener(IPAddress.Any, cand);
                        l.Start();
                        listener = l; port = cand; break;
                    }
                    catch { }
                }
                bool loopOnly = false;
                if (listener == null)
                {
                    foreach (int cand in new[] { 8899, 8080, 18080 })
                    {
                        try
                        {
                            TcpListener l = new TcpListener(IPAddress.Loopback, cand);
                            l.Start();
                            listener = l; port = cand; loopOnly = true; break;
                        }
                        catch { }
                    }
                }
                if (listener == null) return "HTTP bind FAIL";
                TcpListener srv = listener;
                Thread th = new Thread(delegate () { Loop(srv); });
                th.IsBackground = true;
                th.Start();
                string ips = loopOnly ? "127.0.0.1" : LocalIps();
                if (ips.Length == 0) ips = "127.0.0.1";
                string first = "http://" + ips.Split(',')[0] + ":" + port + "/";
                return "HTTP " + first + (loopOnly ? " (loopback)" : "");
            }
            catch (Exception e) { return "HTTP ERR:" + e.GetType().Name + ":" + e.Message; }
        }

        private static void Loop(TcpListener l)
        {
            while (true)
            {
                try
                {
                    TcpClient c = l.AcceptTcpClient();
                    Thread t = new Thread(delegate () { Handle(c); });
                    t.IsBackground = true;
                    t.Start();
                }
                catch { Thread.Sleep(200); }
            }
        }

        private static void Send(NetworkStream ns, int code, string reason, string contentType, byte[] body)
        {
            string h = "HTTP/1.1 " + code + " " + reason + "\r\nContent-Type: " + contentType
                + "\r\nContent-Length: " + body.Length + "\r\nConnection: close\r\nCache-Control: no-store\r\n\r\n";
            byte[] hb = Encoding.ASCII.GetBytes(h);
            ns.Write(hb, 0, hb.Length);
            if (body.Length > 0) ns.Write(body, 0, body.Length);
        }

        // The zip cannot wait for the body to measure itself: HEAD still has to report the real length.
        private static void SendZip(NetworkStream ns, byte[] body, string name, bool headOnly)
        {
            string h = "HTTP/1.1 200 OK\r\nContent-Type: application/zip\r\nContent-Length: " + body.Length
                + "\r\nContent-Disposition: attachment; filename=\"" + name + "\""
                + "\r\nConnection: close\r\nCache-Control: no-store\r\n\r\n";
            byte[] hb = Encoding.ASCII.GetBytes(h);
            ns.Write(hb, 0, hb.Length);
            if (headOnly) return;
            int at = 0;
            while (at < body.Length)
            {
                int n = Math.Min(65536, body.Length - at);
                ns.Write(body, at, n);
                at += n;
            }
            ns.Flush();
        }

        private static void Handle(TcpClient c)
        {
            try
            {
                using (c)
                {
                    c.ReceiveTimeout = 5000;
                    c.SendTimeout = 60000;
                    NetworkStream ns = c.GetStream();
                    byte[] buf = new byte[4096];
                    int n = ns.Read(buf, 0, buf.Length);
                    if (n <= 0) return;
                    string req = Encoding.ASCII.GetString(buf, 0, n);
                    string first = req.Split('\n')[0].Trim();
                    string[] parts = first.Split(' ');
                    string path = parts.Length >= 2 ? parts[1] : "/";
                    int q = path.IndexOf('?');
                    if (q >= 0) path = path.Substring(0, q);
                    bool headOnly = parts.Length >= 1 && parts[0] == "HEAD";

                    if (path == "/" || path == "/list")
                    {
                        var sb = new StringBuilder();
                        sb.AppendLine("<html><body><h3>Vetro files</h3>");
                        sb.AppendLine("<p><a href=\"/bundle.zip\">" + BundleFileName() + "</a> - one zip: the firmware keys, the probes and the Vetro diagnostics.</p>");
                        sb.AppendLine("<ul>");
                        for (int i = 0; i < Map.Length; i++)
                        {
                            string f = Resolve(Map[i][0]);
                            if (f == null) { sb.AppendLine("<li>" + Map[i][0] + " (missing)</li>"); continue; }
                            long len = 0; try { len = new FileInfo(f).Length; } catch { }
                            sb.AppendLine("<li><a href=\"" + Map[i][0] + "\">" + Map[i][0] + "</a> " + len + " B</li>");
                        }
                        sb.AppendLine("</ul></body></html>");
                        byte[] b = Encoding.UTF8.GetBytes(sb.ToString());
                        if (headOnly) { Send(ns, 200, "OK", "text/html", new byte[0]); return; }
                        Send(ns, 200, "OK", "text/html; charset=utf-8", b);
                        return;
                    }

                    if (path == "/bundle.zip" || path == "/all.zip")
                    {
                        string name;
                        byte[] zip = null;
                        try { zip = BuildBundle(RequestUrl(req, path), ClientOf(c), out name); }
                        catch (Exception e)
                        {
                            // A half zip is worse than an error: say what broke and let the single files answer.
                            string msg = "bundle failed " + e.GetType().Name + ": " + e.Message + "\n";
                            Send(ns, 500, "Internal Server Error", "text/plain; charset=utf-8",
                                headOnly ? new byte[0] : Encoding.UTF8.GetBytes(msg));
                            return;
                        }
                        SendZip(ns, zip, name, headOnly);
                        return;
                    }

                    string file = Resolve(path);
                    if (file == null)
                    {
                        byte[] b = Encoding.ASCII.GetBytes("not found\n");
                        Send(ns, 404, "Not Found", "text/plain", headOnly ? new byte[0] : b);
                        return;
                    }
                    long flen = new FileInfo(file).Length;
                    string ct = path.EndsWith(".txt") ? "text/plain; charset=utf-8" : "application/octet-stream";
                    string h = "HTTP/1.1 200 OK\r\nContent-Type: " + ct + "\r\nContent-Length: " + flen
                        + "\r\nContent-Disposition: attachment; filename=\"" + Path.GetFileName(path) + "\""
                        + "\r\nConnection: close\r\nCache-Control: no-store\r\n\r\n";
                    byte[] hb = Encoding.ASCII.GetBytes(h);
                    ns.Write(hb, 0, hb.Length);
                    if (headOnly) return;
                    using (FileStream fs = new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.ReadWrite))
                    {
                        byte[] chunk = new byte[65536];
                        int r;
                        while ((r = fs.Read(chunk, 0, chunk.Length)) > 0) ns.Write(chunk, 0, r);
                    }
                    ns.Flush();
                }
            }
            catch { }
        }

        // One request, one zip: the served files, the Vetro diagnostics, the probes and a manifest that
        // says what went in, what was too big and what the loopback answered.
        private static byte[] BuildBundle(string url, string client, out string name)
        {
            name = BundleFileName();
            List<string> manifest = new List<string>();
            manifest.Add("vetro bundle " + name);
            manifest.Add("utc=" + DateTime.UtcNow.ToString("yyyy-MM-dd HH:mm:ss") + "Z");
            manifest.Add("firmware=" + (IdFirmware.Length > 0 ? IdFirmware : "unknown"));
            manifest.Add("model=" + (IdModel.Length > 0 ? IdModel : "unknown"));
            manifest.Add("variant=" + (IdVariant.Length > 0 ? IdVariant : "unknown"));
            manifest.Add("url=" + url);
            manifest.Add("client=" + client);
            manifest.Add("limit=" + MaxEntryBytes + " bytes per artifact");

            using (MemoryStream ms = new MemoryStream())
            {
                using (ZipArchive zip = new ZipArchive(ms, ZipArchiveMode.Create, true))
                {
                    for (int i = 0; i < Map.Length; i++)
                    {
                        string virt = Map[i][0];
                        string entry = "artifacts/" + virt.TrimStart('/');
                        string file = Resolve(virt);
                        if (file == null) { manifest.Add("missing " + entry); continue; }
                        long len = -1;
                        try { len = new FileInfo(file).Length; } catch { }
                        if (len > MaxEntryBytes) { manifest.Add("skipped " + entry + " " + len + " bytes over the cap"); continue; }
                        byte[] data;
                        try { data = File.ReadAllBytes(file); }
                        catch (Exception e) { manifest.Add("error " + entry + " " + e.GetType().Name + ": " + e.Message); continue; }
                        if (data.Length > MaxEntryBytes) { manifest.Add("skipped " + entry + " " + data.Length + " bytes over the cap"); continue; }
                        AddEntry(zip, entry, data);
                        manifest.Add("file " + entry + " " + data.Length + " sha256=" + Persist.Sha256Hex(data));
                    }

                    string diagNote;
                    byte[] diag = FetchDiagnostics(out diagNote);
                    if (diag != null)
                    {
                        AddEntry(zip, "diagnostics.json", diag);
                        manifest.Add("file diagnostics.json " + diag.Length + " sha256=" + Persist.Sha256Hex(diag));
                    }
                    manifest.Add("diagnostics " + diagNote);

                    for (int i = 0; i < Probes.Length; i++)
                    {
                        byte[] outb;
                        try { outb = Encoding.UTF8.GetBytes(Collector.RunSh(Probes[i][1], 4000)); }
                        catch (Exception e) { outb = Encoding.UTF8.GetBytes("probe failed " + e.GetType().Name + ": " + e.Message + "\n"); }
                        AddEntry(zip, Probes[i][0], outb);
                        manifest.Add("file " + Probes[i][0] + " " + outb.Length + " sha256=" + Persist.Sha256Hex(outb));
                    }

                    // Last on purpose: the manifest lists every entry above it.
                    StringBuilder text = new StringBuilder();
                    for (int i = 0; i < manifest.Count; i++) text.AppendLine(manifest[i]);
                    AddEntry(zip, "manifest.txt", Encoding.UTF8.GetBytes(text.ToString()));
                }
                return ms.ToArray();
            }
        }

        private static void AddEntry(ZipArchive zip, string name, byte[] data)
        {
            ZipArchiveEntry e = zip.CreateEntry(name, CompressionLevel.Fastest);
            using (Stream s = e.Open()) s.Write(data, 0, data.Length);
        }

        // The Vetro service writes its token before it listens; missing or stale, the bundle only says why.
        private static byte[] FetchDiagnostics(out string note)
        {
            note = "unavailable: no secret in " + AgentJson;
            string secret = "";
            try { secret = JsonField(File.ReadAllText(AgentJson), "secret"); }
            catch (Exception e)
            {
                note = "unavailable: " + e.GetType().Name + " reading " + AgentJson;
                return null;
            }
            if (secret.Length == 0) return null;
            Stopwatch clock = Stopwatch.StartNew();
            string tried = "";
            foreach (int port in new[] { 8099, 8000, 8080, 18080 })
            {
                long left = DiagnosticsBudgetMs - clock.ElapsedMilliseconds;
                if (left < 500) break;
                string why;
                // The report reads the TV on purpose: firmware, startup and quick-wins sections take 10-40 s on a slow set.
                byte[] body = HttpGet(port, "/diagnostics/agent", secret, (int)Math.Min(25000, left), out why);
                if (body != null) { note = "ok port=" + port + " bytes=" + body.Length; return body; }
                tried += (tried.Length > 0 ? ", " : "") + port + " " + why;
            }
            // Every port is worth naming: 401 on 8099 means a stale token, refused everywhere means no service.
            note = "unavailable: " + (tried.Length > 0 ? tried : "no answer");
            return null;
        }

        // Loopback GET in the same raw style as the server itself: connect, one write, read to close.
        private static byte[] HttpGet(int port, string path, string secret, int timeoutMs, out string why)
        {
            why = "";
            try
            {
                using (TcpClient c = new TcpClient())
                {
                    IAsyncResult ar = c.BeginConnect(IPAddress.Loopback, port, null, null);
                    if (!ar.AsyncWaitHandle.WaitOne(Math.Min(timeoutMs, 2500))) { c.Close(); why = "connect timeout"; return null; }
                    c.EndConnect(ar);
                    c.ReceiveTimeout = timeoutMs;
                    c.SendTimeout = timeoutMs;
                    NetworkStream ns = c.GetStream();
                    string req = "GET " + path + " HTTP/1.0\r\nHost: 127.0.0.1:" + port
                        + "\r\nAuthorization: Bearer " + secret + "\r\nConnection: close\r\n\r\n";
                    byte[] rb = Encoding.ASCII.GetBytes(req);
                    ns.Write(rb, 0, rb.Length);
                    byte[] all = ReadAll(ns, 16 * 1024 * 1024);
                    int sep = IndexOf(all, HeaderEnd);
                    if (sep < 0) { why = "no header end"; return null; }
                    string[] lines = Encoding.ASCII.GetString(all, 0, sep).Split('\n');
                    string status = lines.Length > 0 ? lines[0].Trim() : "";
                    int code = StatusCode(status);
                    if (code != 200) { why = status.Length > 0 ? status : "bad status"; return null; }
                    bool chunked = false;
                    int len = -1;
                    for (int i = 1; i < lines.Length; i++)
                    {
                        string line = lines[i].Trim();
                        int colon = line.IndexOf(':');
                        if (colon <= 0) continue;
                        string key = line.Substring(0, colon).Trim();
                        string val = line.Substring(colon + 1).Trim();
                        if (key.Equals("Content-Length", StringComparison.OrdinalIgnoreCase)) int.TryParse(val, out len);
                        else if (key.Equals("Transfer-Encoding", StringComparison.OrdinalIgnoreCase)
                            && val.IndexOf("chunked", StringComparison.OrdinalIgnoreCase) >= 0) chunked = true;
                    }
                    int bodyAt = sep + HeaderEnd.Length;
                    byte[] body;
                    if (chunked) body = DeChunk(all, bodyAt);
                    else
                    {
                        int size = (len >= 0 && bodyAt + len <= all.Length) ? len : all.Length - bodyAt;
                        body = new byte[size];
                        if (size > 0) Buffer.BlockCopy(all, bodyAt, body, 0, size);
                    }
                    if (body.Length == 0) { why = "empty body"; return null; }
                    why = "ok";
                    return body;
                }
            }
            catch (Exception e) { why = e.GetType().Name; return null; }
        }

        private static int StatusCode(string status)
        {
            string[] parts = status.Split(' ');
            int code;
            if (parts.Length >= 2 && int.TryParse(parts[1], out code)) return code;
            return 0;
        }

        private static byte[] ReadAll(NetworkStream ns, int cap)
        {
            MemoryStream ms = new MemoryStream();
            byte[] buf = new byte[16384];
            while (ms.Length < cap)
            {
                int n = ns.Read(buf, 0, buf.Length);
                if (n <= 0) break;
                ms.Write(buf, 0, n);
            }
            return ms.ToArray();
        }

        private static int IndexOf(byte[] hay, byte[] needle)
        {
            for (int i = 0; i + needle.Length <= hay.Length; i++)
            {
                int j = 0;
                while (j < needle.Length && hay[i + j] == needle[j]) j++;
                if (j == needle.Length) return i;
            }
            return -1;
        }

        // A server that answers chunked would otherwise put chunk framing into diagnostics.json.
        private static byte[] DeChunk(byte[] raw, int from)
        {
            MemoryStream ms = new MemoryStream();
            int i = from;
            while (i < raw.Length)
            {
                int eol = i;
                while (eol < raw.Length && raw[eol] != 10) eol++;
                string line = Encoding.ASCII.GetString(raw, i, eol - i).Trim();
                int semi = line.IndexOf(';');
                if (semi >= 0) line = line.Substring(0, semi).Trim();
                if (line.Length == 0) break;
                int size = 0;
                try { size = Convert.ToInt32(line, 16); } catch { break; }
                if (size <= 0) break;
                int at = eol + 1;
                if (at + size > raw.Length) size = raw.Length - at;
                ms.Write(raw, at, size);
                i = at + size + 2;
            }
            return ms.ToArray();
        }

        // The bundle needs the token only as a header value, so a plain string scan beats a JSON parser.
        private static string JsonField(string json, string key)
        {
            if (json == null) return "";
            string needle = "\"" + key + "\"";
            int at = json.IndexOf(needle, StringComparison.Ordinal);
            if (at < 0) return "";
            int i = at + needle.Length;
            while (i < json.Length && (json[i] == ' ' || json[i] == '\t' || json[i] == '\r' || json[i] == '\n')) i++;
            if (i >= json.Length || json[i] != ':') return "";
            i++;
            while (i < json.Length && (json[i] == ' ' || json[i] == '\t' || json[i] == '\r' || json[i] == '\n')) i++;
            if (i >= json.Length || json[i] != '"') return "";
            i++;
            int end = json.IndexOf('"', i);
            if (end < 0) return "";
            return json.Substring(i, end - i);
        }

        private static string RequestUrl(string req, string path)
        {
            string host = "";
            string[] lines = req.Split('\n');
            for (int i = 0; i < lines.Length; i++)
            {
                string line = lines[i].Trim();
                if (!line.StartsWith("Host:", StringComparison.OrdinalIgnoreCase)) continue;
                host = line.Substring(5).Trim();
                break;
            }
            if (host.Length == 0) host = "127.0.0.1";
            return "http://" + host + path;
        }

        private static string ClientOf(TcpClient c)
        {
            try { return c.Client.RemoteEndPoint.ToString(); } catch { return "?"; }
        }
    }
}
