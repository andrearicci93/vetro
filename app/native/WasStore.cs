using System;
using System.IO;
using System.IO.Compression;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Xml;

internal static class Program
{
    private const int SupportedStructSize = 132;
    private const int MaxManifestBytes = 65536;

    [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
    private delegate void WasAppNotifyCb(IntPtr appIdPtr, int eventType, int progress, int result, IntPtr userData);

    [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
    private delegate int GetSizeOfWasAppIdDelegate();

    [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
    private delegate int WasInstallWebappDelegate(WasAppId132 id, IntPtr pkgPath, IntPtr installPath, WasAppNotifyCb cb, IntPtr userData);

    [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
    private delegate IntPtr GMainLoopNewDelegate(IntPtr context, int isRunning);

    [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
    private delegate void GMainLoopRunDelegate(IntPtr loop);

    [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
    private delegate void GMainLoopQuitDelegate(IntPtr loop);

    [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
    private delegate void GMainLoopUnrefDelegate(IntPtr loop);

    [StructLayout(LayoutKind.Sequential)]
    private unsafe struct WasAppId132
    {
        public int Type;
        public fixed byte Id[128];
    }

    private static WasAppNotifyCb s_pinnedCb;

    public static int Main(string[] args)
    {
        if (args.Length < 1)
        {
            Console.Error.WriteLine("Usage: WasStore --probe | --install <storeId> [timeoutSec] [--log <path>] | --inspect-pkg <path>");
            return 2;
        }

        string cmd = args[0];
        if (cmd == "--probe") return RunProbe();
        if (cmd == "--inspect-pkg")
        {
            if (args.Length < 2)
            {
                Console.WriteLine("{\"ok\":false,\"error\":\"missing-path\"}");
                return 2;
            }
            return RunInspectPkg(args[1]);
        }
        if (cmd == "--install") return RunInstall(args);

        Console.Error.WriteLine("Unknown command: " + cmd);
        return 2;
    }

    private static bool TryLoadFirst(string[] names, out IntPtr handle)
    {
        for (int i = 0; i < names.Length; i++)
        {
            if (NativeLibrary.TryLoad(names[i], out handle))
                return true;
        }
        handle = IntPtr.Zero;
        return false;
    }

    private sealed class WasApi
    {
        public GetSizeOfWasAppIdDelegate GetStructSize;
        public WasInstallWebappDelegate InstallWebapp;
        public GMainLoopNewDelegate LoopNew;
        public GMainLoopRunDelegate LoopRun;
        public GMainLoopQuitDelegate LoopQuit;
        public GMainLoopUnrefDelegate LoopUnref;
    }

    private static bool TryResolveApi(out WasApi api, out string reason, out int structSize)
    {
        api = null;
        structSize = 0;

        IntPtr wasLib;
        if (!TryLoadFirst(new[] { "/usr/lib/libwas_manager_api.so", "libwas_manager_api.so", "libwas_manager_api.so.0" }, out wasLib))
        {
            reason = "was-lib-missing";
            return false;
        }

        IntPtr glibLib;
        if (!TryLoadFirst(new[] { "libglib-2.0.so.0", "/usr/lib/libglib-2.0.so.0", "libglib-2.0.so" }, out glibLib))
        {
            reason = "glib-missing";
            return false;
        }

        IntPtr pGetSize, pInstall, pLoopNew, pLoopRun, pLoopQuit, pLoopUnref;
        if (!NativeLibrary.TryGetExport(wasLib, "get_size_of_was_app_id_s", out pGetSize) ||
            !NativeLibrary.TryGetExport(wasLib, "was_install_webapp", out pInstall) ||
            !NativeLibrary.TryGetExport(glibLib, "g_main_loop_new", out pLoopNew) ||
            !NativeLibrary.TryGetExport(glibLib, "g_main_loop_run", out pLoopRun) ||
            !NativeLibrary.TryGetExport(glibLib, "g_main_loop_quit", out pLoopQuit) ||
            !NativeLibrary.TryGetExport(glibLib, "g_main_loop_unref", out pLoopUnref))
        {
            reason = "missing-exports";
            return false;
        }

        var getSize = (GetSizeOfWasAppIdDelegate)Marshal.GetDelegateForFunctionPointer(pGetSize, typeof(GetSizeOfWasAppIdDelegate));
        try
        {
            structSize = getSize();
        }
        catch
        {
            reason = "probe-call-failed";
            return false;
        }

        // Fail closed: was_install_webapp passes was_app_id_s by value on ARMv7 EABI, so an unverified ABI size would misalign stack arguments.
        if (structSize != SupportedStructSize)
        {
            reason = "abi-mismatch";
            return false;
        }

        api = new WasApi
        {
            GetStructSize = getSize,
            InstallWebapp = (WasInstallWebappDelegate)Marshal.GetDelegateForFunctionPointer(pInstall, typeof(WasInstallWebappDelegate)),
            LoopNew = (GMainLoopNewDelegate)Marshal.GetDelegateForFunctionPointer(pLoopNew, typeof(GMainLoopNewDelegate)),
            LoopRun = (GMainLoopRunDelegate)Marshal.GetDelegateForFunctionPointer(pLoopRun, typeof(GMainLoopRunDelegate)),
            LoopQuit = (GMainLoopQuitDelegate)Marshal.GetDelegateForFunctionPointer(pLoopQuit, typeof(GMainLoopQuitDelegate)),
            LoopUnref = (GMainLoopUnrefDelegate)Marshal.GetDelegateForFunctionPointer(pLoopUnref, typeof(GMainLoopUnrefDelegate))
        };
        reason = null;
        return true;
    }

    private static int RunProbe()
    {
        WasApi api;
        string reason;
        int structSize;
        bool ok = TryResolveApi(out api, out reason, out structSize);
        string reasonJson = reason == null ? "null" : ("\"" + EscapeJson(reason) + "\"");
        Console.WriteLine(
            "{\"supported\":" + (ok ? "true" : "false") +
            ",\"reason\":" + reasonJson +
            ",\"structSize\":" + structSize +
            ",\"supportedSizes\":[" + SupportedStructSize + "]}");
        return 0;
    }

    private static bool IsValidStoreId(string s)
    {
        if (string.IsNullOrEmpty(s) || s.Length > 64) return false;
        for (int i = 0; i < s.Length; i++)
        {
            char c = s[i];
            bool ok = (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '_' || c == '.' || c == '-';
            if (!ok) return false;
        }
        return true;
    }

    private static int RunInstall(string[] args)
    {
        if (args.Length < 2)
        {
            Console.Error.WriteLine("Missing storeId");
            return 2;
        }

        string storeId = args[1];
        if (!IsValidStoreId(storeId))
        {
            Console.Error.WriteLine("Invalid storeId");
            return 2;
        }

        int timeoutSec = 90;
        string logPath = null;
        for (int i = 2; i < args.Length; i++)
        {
            if (args[i] == "--log" && i + 1 < args.Length)
            {
                logPath = args[++i];
            }
            else if (int.TryParse(args[i], out int parsed))
            {
                timeoutSec = Math.Max(5, Math.Min(300, parsed));
            }
        }

        object logLock = new object();
        StreamWriter logWriter = null;
        if (!string.IsNullOrEmpty(logPath))
        {
            string dir = Path.GetDirectoryName(logPath);
            if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
            logWriter = new StreamWriter(new FileStream(logPath, FileMode.Create, FileAccess.Write, FileShare.ReadWrite), new UTF8Encoding(false))
            {
                AutoFlush = true
            };
        }

        Action<string> writeLine = line =>
        {
            lock (logLock)
            {
                Console.WriteLine(line);
                Console.Out.Flush();
                if (logWriter != null)
                {
                    try
                    {
                        logWriter.WriteLine(line);
                        logWriter.Flush();
                    }
                    catch { }
                }
            }
        };

        WasApi api;
        string reason;
        int structSize;
        if (!TryResolveApi(out api, out reason, out structSize))
        {
            writeLine("PROBE_FAIL|" + (reason ?? "unknown") + "|" + structSize);
            writeLine("EXIT|4");
            if (logWriter != null) logWriter.Dispose();
            return 4;
        }

        int managedSize = Marshal.SizeOf(typeof(WasAppId132));
        writeLine("WAS_APP_ID_SIZE=" + structSize + " MANAGED_SIZE=" + managedSize);
        if (managedSize != SupportedStructSize)
        {
            writeLine("EXIT|4");
            if (logWriter != null) logWriter.Dispose();
            return 4;
        }

        IntPtr loop = IntPtr.Zero;
        Timer timeoutTimer = null;
        Timer finishTimer = null;
        int quitting = 0;

        try
        {
            loop = api.LoopNew(IntPtr.Zero, 0);

            Action<string> quitLoop = msg =>
            {
                if (Interlocked.Exchange(ref quitting, 1) == 0)
                {
                    if (!string.IsNullOrEmpty(msg)) writeLine(msg);
                    if (loop != IntPtr.Zero) api.LoopQuit(loop);
                    // Samsung's libwas_manager_api callback thread can stall inside native teardown after quit; force clean exit.
                    Task.Delay(1000).ContinueWith(_ =>
                    {
                        writeLine("EXIT|0");
                        if (logWriter != null) { try { logWriter.Dispose(); } catch { } }
                        Environment.Exit(0);
                    });
                }
            };

            timeoutTimer = new Timer(_ => quitLoop("TIMEOUT"), null, timeoutSec * 1000, Timeout.Infinite);
            finishTimer = new Timer(_ => quitLoop("DONE_IDLE"), null, Timeout.Infinite, Timeout.Infinite);

            s_pinnedCb = (appIdPtr, eventType, progress, result, userData) =>
            {
                string aid = appIdPtr != IntPtr.Zero ? (Marshal.PtrToStringUTF8(appIdPtr) ?? "") : "";
                writeLine("CB|" + aid + "|" + eventType + "|" + progress + "|" + result);
                if (eventType == 110 || eventType == 111 || eventType == 103 || result != 0)
                {
                    quitLoop("");
                    return;
                }
                if (progress >= 100)
                {
                    try { finishTimer.Change(4000, Timeout.Infinite); } catch { }
                }
                else
                {
                    try { finishTimer.Change(Timeout.Infinite, Timeout.Infinite); } catch { }
                }
            };

            WasAppId132 wid;
            unsafe
            {
                wid = new WasAppId132 { Type = 0 };
                for (int i = 0; i < 128; i++) wid.Id[i] = 0;
                byte[] utf8 = Encoding.UTF8.GetBytes(storeId);
                int copyLen = Math.Min(utf8.Length, 127);
                for (int i = 0; i < copyLen; i++) wid.Id[i] = utf8[i];
            }

            int rc = api.InstallWebapp(wid, IntPtr.Zero, IntPtr.Zero, s_pinnedCb, IntPtr.Zero);
            writeLine("CALL_RC|" + rc);
            if (rc == 0 && loop != IntPtr.Zero)
            {
                api.LoopRun(loop);
            }
            GC.KeepAlive(s_pinnedCb);
            int exitCode = rc == 0 ? 0 : 1;
            writeLine("EXIT|" + exitCode);
            return exitCode;
        }
        finally
        {
            if (finishTimer != null) finishTimer.Dispose();
            if (timeoutTimer != null) timeoutTimer.Dispose();
            if (loop != IntPtr.Zero) api.LoopUnref(loop);
            if (logWriter != null) { try { logWriter.Dispose(); } catch { } }
        }
    }

    private static int RunInspectPkg(string pkgPath)
    {
        try
        {
            if (!File.Exists(pkgPath))
            {
                Console.WriteLine("{\"ok\":false,\"error\":\"file-not-found\"}");
                return 1;
            }

            using (var zip = ZipFile.OpenRead(pkgPath))
            {
                ZipArchiveEntry tpkEntry = zip.GetEntry("tizen-manifest.xml");
                ZipArchiveEntry wgtEntry = zip.GetEntry("config.xml");
                ZipArchiveEntry entry = tpkEntry ?? wgtEntry;
                string pkgType = tpkEntry != null ? "tpk" : (wgtEntry != null ? "wgt" : null);

                if (entry == null || pkgType == null)
                {
                    Console.WriteLine("{\"ok\":false,\"error\":\"manifest-not-found\"}");
                    return 1;
                }

                if (entry.Length > MaxManifestBytes)
                {
                    Console.WriteLine("{\"ok\":false,\"error\":\"manifest-too-large\"}");
                    return 1;
                }

                byte[] manifestBytes;
                using (var s = entry.Open())
                using (var ms = new MemoryStream())
                {
                    byte[] buf = new byte[4096];
                    int total = 0;
                    int read;
                    while ((read = s.Read(buf, 0, buf.Length)) > 0)
                    {
                        total += read;
                        if (total > MaxManifestBytes)
                        {
                            Console.WriteLine("{\"ok\":false,\"error\":\"manifest-too-large\"}");
                            return 1;
                        }
                        ms.Write(buf, 0, read);
                    }
                    manifestBytes = ms.ToArray();
                }

                string packageId = null;
                string version = null;
                var settings = new XmlReaderSettings
                {
                    DtdProcessing = DtdProcessing.Prohibit,
                    XmlResolver = null,
                    IgnoreComments = true,
                    IgnoreWhitespace = true
                };

                using (var ms = new MemoryStream(manifestBytes))
                using (var xr = XmlReader.Create(ms, settings))
                {
                    while (xr.Read())
                    {
                        if (xr.NodeType != XmlNodeType.Element) continue;
                        if (pkgType == "tpk" && xr.LocalName == "manifest")
                        {
                            packageId = xr.GetAttribute("package");
                            version = xr.GetAttribute("version");
                            break;
                        }
                        if (pkgType == "wgt")
                        {
                            if (xr.LocalName == "widget")
                            {
                                string v = xr.GetAttribute("version");
                                if (!string.IsNullOrEmpty(v)) version = v;
                                if (string.IsNullOrEmpty(packageId))
                                {
                                    string wid = xr.GetAttribute("id");
                                    if (!string.IsNullOrEmpty(wid)) packageId = wid;
                                }
                            }
                            else if (xr.LocalName == "application")
                            {
                                string p = xr.GetAttribute("package");
                                if (!string.IsNullOrEmpty(p)) packageId = p;
                            }
                        }
                    }
                }

                if (string.IsNullOrEmpty(packageId))
                {
                    Console.WriteLine("{\"ok\":false,\"error\":\"package-id-missing\"}");
                    return 1;
                }

                Console.WriteLine(
                    "{\"ok\":true,\"type\":\"" + EscapeJson(pkgType) +
                    "\",\"packageId\":\"" + EscapeJson(packageId) +
                    "\",\"version\":" + (version == null ? "null" : ("\"" + EscapeJson(version) + "\"")) + "}");
                return 0;
            }
        }
        catch (Exception ex)
        {
            Console.WriteLine("{\"ok\":false,\"error\":\"" + EscapeJson(ex.GetType().Name) + "\"}");
            return 1;
        }
    }

    private static string EscapeJson(string s)
    {
        if (string.IsNullOrEmpty(s)) return "";
        var sb = new StringBuilder(s.Length);
        for (int i = 0; i < s.Length; i++)
        {
            char c = s[i];
            if (c == '\\') sb.Append("\\\\");
            else if (c == '"') sb.Append("\\\"");
            else if (c == '\r') sb.Append("\\r");
            else if (c == '\n') sb.Append("\\n");
            else if (c == '\t') sb.Append("\\t");
            else if (c < 0x20) sb.Append("\\u" + ((int)c).ToString("x4"));
            else sb.Append(c);
        }
        return sb.ToString();
    }
}
