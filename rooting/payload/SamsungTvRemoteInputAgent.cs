using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading.Tasks;

internal static class SamsungTvRemoteInputAgent
{
    private const string ProtocolVersion = "SAMSUNG-TV-REMOTE/1";
    private const string Libc = "libc";
    private const string VconfApi = "/usr/lib/libvconf.so.0";
    private const string CurrentSourceTypeKey = "memory/system/source_type";
    private const string CurrentFullscreenAppIdKey =
        "memory/appfw/current_fullscreen_appid";
    private const string CurrentPartialAppIdKey =
        "memory/appfw/current_partial_appid";
    private const int ConnectTimeoutMilliseconds = 5000;
    private const int MaximumLineBytes = 64 * 1024;
    private const int OpenReadOnly = 0;
    private const int OpenWriteOnly = 1;
    private const int OpenNonblock = 2048;
    private const int InterruptedSystemCall = 4;
    private const short PollIn = 1;
    private const short PollError = 8;
    private const short PollHangup = 16;
    private const short PollInvalid = 32;
    private const ushort EventSynchronization = 0;
    private const ushort EventKey = 1;
    private const ushort EventMiscellaneous = 4;
    private const ushort MiscellaneousScan = 4;
    private const int KeyMaximum = 0x2ff;
    private const uint EviocGrab = 0x40044590;
    // EVIOCGKEY(96): the keys the remote holds down now, one bit per code up to KEY_MAX (0x2ff).
    private const uint EviocGetKeys = 0x80604518;
    private const int KeyBitmapBytes = (KeyMaximum + 1) / 8;
    private const uint UiSetEventBit = 0x40045564;
    private const uint UiSetKeyBit = 0x40045565;
    private const uint UiDeviceCreate = 0x00005501;
    private const uint UiDeviceDestroy = 0x00005502;
    private const uint UiSetPhysical32 = 0x4004556c;
    private const uint UiSetPhysical64 = 0x4008556c;
    // UI_GET_SYSNAME(64): the "inputN" name of the device uinput created.
    private const uint UiGetSysName = 0x8040552c;
    // Marks Vetro's own forwarding device; must match FORWARDED_PHYS in app/service/physical-input.js.
    private const string ForwardedPhys = "vetro-forwarded-remote";
    // Where the kernel refuses that Phys (UI_SET_PHYS errno 22 on a QE65QN900A, fw 2310.0, #417), the copy is marked by a file instead:
    // this prefix plus its sysfs name ("inputN"), holding the pid of the helper that made it (see UinputForwarder.MarkCopy).
    private const string CopyMarkPrefix = "/tmp/vetro-remote-copy.";
    private const int InvalidArgument = 22;  // EINVAL
    // Picture Off (screen off, sound on). deviced keeps its display state in memory/pm/state: 1 with the screen on, 3 while
    // it is off (read on a Q80A, fw 2310.0; the key is in deviced on Tizen 6.0, 6.5 and 9).
    private const string DisplayStateKey = "memory/pm/state";
    private const int DisplayStateOff = 3;
    private const string ScreensaverKey = "memory/window_system/screensaver_on_off";
    private const string ScreenOnCommand = "--timeout=3 call org.tizen.system.deviced /Org/Tizen/System/DeviceD/Display "
        + "org.tizen.system.deviced.display ChangeState s lcdon";
    private const string ScrsaverDbusCall =
        "dbus-send --system --reply-timeout=1000 --print-reply=literal --dest=org.enlightenment.wm /org/enlightenment/wm org.enlightenment.wm.info.scrsaver ";
    private const string ScreensaverActivityCommand =
        "lk='/tmp/vetro-scrsaver.lock'; "
        + "if ! mkdir \"$lk\" 2>/dev/null; then "
        + "for _ in 1 2 3 4 5; do [ -e \"$lk/p\" ] && break; done; "
        + "read -r lp < \"$lk/p\" 2>/dev/null || lp=; "
        + "if [ -n \"$lp\" ] && (kill -0 \"$lp\" 2>/dev/null || [ -d \"/proc/$lp\" ]); then exit 0; fi; "
        + "if [ -e \"$lk/d\" ]; then "
        + "if " + ScrsaverDbusCall + "int32:2 double:0 >/dev/null 2>&1 || " + ScrsaverDbusCall + "int32:2 double:0 >/dev/null 2>&1; then "
        + "rm -f \"$lk/d\" 2>/dev/null; else exit 1; fi; "
        + "fi; "
        + "rm -rf \"$lk\" 2>/dev/null; "
        + "mkdir \"$lk\" 2>/dev/null || exit 0; "
        + "fi; "
        + "trap '' HUP INT TERM; "
        + "echo $$ > \"$lk/p\" 2>/dev/null; "
        + "s=$(" + ScrsaverDbusCall + "int32:1 double:0 2>/dev/null); "
        + "case \"$s\" in *\"State: Enabled\"*) "
        + ": > \"$lk/d\" 2>/dev/null; "
        + ScrsaverDbusCall + "int32:3 double:0 >/dev/null 2>&1; "
        + "if " + ScrsaverDbusCall + "int32:2 double:0 >/dev/null 2>&1 || " + ScrsaverDbusCall + "int32:2 double:0 >/dev/null 2>&1; then "
        + "rm -f \"$lk/d\" 2>/dev/null; fi ;; esac; "
        + "if [ ! -e \"$lk/d\" ]; then rm -rf \"$lk\" 2>/dev/null; fi";
    private const int DeviceBusy = 16;   // EBUSY
    private const int UinputUserDeviceSize = 1116;
    private const int UinputNameBytes = 80;
    private const int HoldThresholdMs = 700;

    [StructLayout(LayoutKind.Sequential)]
    private struct PollDescriptor
    {
        public int FileDescriptor;
        public short Events;
        public short ReturnedEvents;
    }

    private sealed class InputDevice
    {
        public string Node = "";
        public string Name = "";
        public ushort Bus;
        public ushort Vendor;
        public ushort Product;
        public ushort Version;
    }

    private sealed class PresentationSnapshot
    {
        public string FullscreenApplicationId = "";
        public string PartialApplicationId = "";
    }

    private sealed class HoldPending
    {
        public byte[] DownEvent;
        public long DeadlineMs;
        public bool Fired;
        public string Key;
        public int? ScanCode;
    }

    private sealed class UinputForwarder : IDisposable
    {
        private int descriptor = -1;
        private readonly HashSet<ushort> pressedKeys = new HashSet<ushort>();
        private string copyMark;   // the file that marks this copy as Vetro's when it has no Phys (MarkCopy), deleted with the copy

        public UinputForwarder(InputDevice source)
        {
            descriptor = open("/dev/uinput", OpenWriteOnly | OpenNonblock);
            if (descriptor < 0)
            {
                throw NativeError("open /dev/uinput");
            }
            try
            {
                RequireIoctl(descriptor, UiSetEventBit, EventSynchronization);
                RequireIoctl(descriptor, UiSetEventBit, EventKey);
                for (int code = 0; code <= KeyMaximum; code++)
                {
                    RequireIoctl(descriptor, UiSetKeyBit, code);
                }
                bool physical = SetPhysical();
                HashSet<string> before = physical ? null : VirtualInputs();
                byte[] definition = new byte[UinputUserDeviceSize];
                WriteFixedString(
                    definition,
                    0,
                    UinputNameBytes,
                    source.Name);
                WriteUInt16(definition, 80, source.Bus == 0 ? (ushort)6 : source.Bus);
                WriteUInt16(definition, 82, source.Vendor);
                WriteUInt16(definition, 84, source.Product);
                WriteUInt16(definition, 86, source.Version);
                RequireWrite(descriptor, definition);
                if (ioctl_no_argument(descriptor, UiDeviceCreate) != 0)
                {
                    throw NativeError("UI_DEV_CREATE");
                }
                string inputName = SysName();
                if (!physical)
                {
                    inputName = MarkCopy(inputName ?? NewVirtualInput(before, source.Name));
                }
                MarkAsRemoteControl(inputName);
            }
            catch
            {
                Dispose();
                throw;
            }
        }

        // UI_SET_PHYS gives the copy the Phys "vetro-forwarded-remote": with the real remote's name and ids (#143) that is what tells the two
        // apart, for Vetro's service and for every helper (FindInputDevice). The request number carries the pointer size, so a 32-bit helper
        // on a 64-bit kernel whose uinput lacks the compat translation for this one request gets EINVAL for the 32-bit number and is
        // understood only with the 64-bit one (a possible cause of errno 22 on a QE65QN900A, fw 2310.0, #417; not verified). So after an
        // EINVAL the other size is tried: a kernel that knows neither refuses that one too, with no effect. The Phys is optional for a uinput
        // device: when it cannot be set the copy is made all the same and marked another way (MarkCopy), and the interception goes on.
        // One fixed line goes to the log: "remocon phys: set", "remocon phys: set other size" or "remocon phys: unset errno N".
        private bool SetPhysical()
        {
            uint own = IntPtr.Size == 8 ? UiSetPhysical64 : UiSetPhysical32;
            uint other = IntPtr.Size == 8 ? UiSetPhysical32 : UiSetPhysical64;
            if (ioctl_string(descriptor, own, ForwardedPhys) == 0)
            {
                Console.Error.WriteLine("remocon phys: set");
                return true;
            }
            int error = Marshal.GetLastWin32Error();
            if (error == InvalidArgument && ioctl_string(descriptor, other, ForwardedPhys) == 0)
            {
                Console.Error.WriteLine("remocon phys: set other size");
                return true;
            }
            Console.Error.WriteLine("remocon phys: unset errno " + error);
            return false;
        }

        // The copy's sysfs name ("inputN") from UI_GET_SYSNAME, or null where that call fails (seen on a Q70C, Tizen 9, 2026-11-20).
        private string SysName()
        {
            byte[] sysName = new byte[64];
            if (ioctl_buffer(descriptor, UiGetSysName, sysName) < 0)
            {
                return null;
            }
            string inputName = Encoding.ASCII.GetString(sysName).TrimEnd('\0');
            return CopyNameValid(inputName) ? inputName : null;
        }

        // The copy without a Phys has the real remote's name and ids and nothing else of its own. A file named after its sysfs name, with this
        // helper's pid, marks it as Vetro's: no helper reads it as a remote (FindInputDevice), and it goes with the copy (Dispose; a helper
        // killed with -9 leaves it behind, which the pid check then ignores). Created with O_EXCL after removing what was there, so a link
        // left in /tmp is never followed. One fixed line goes to the log: "remocon copy: marked" or "remocon copy: unmarked". Returns the name.
        private string MarkCopy(string inputName)
        {
            if (inputName == null)
            {
                Console.Error.WriteLine("remocon copy: unmarked");
                return null;
            }
            string path = CopyMarkPrefix + inputName;
            try
            {
                File.Delete(path);
                using (FileStream mark = new FileStream(path, FileMode.CreateNew, FileAccess.Write))
                {
                    byte[] pid = Encoding.ASCII.GetBytes(getpid().ToString());
                    mark.Write(pid, 0, pid.Length);
                }
                copyMark = path;
                Console.Error.WriteLine("remocon copy: marked");
            }
            catch (Exception)
            {
                Console.Error.WriteLine("remocon copy: unmarked");
            }
            return inputName;
        }

        // The sysfs names of the virtual input devices now (every uinput device is a folder there).
        private static HashSet<string> VirtualInputs()
        {
            HashSet<string> names = new HashSet<string>();
            try
            {
                foreach (string folder in Directory.GetDirectories("/sys/devices/virtual/input", "input*"))
                {
                    names.Add(Path.GetFileName(folder));
                }
            }
            catch (Exception)
            {
            }
            return names;
        }

        // The copy just made, where UI_GET_SYSNAME cannot name it: the one virtual input device with the remote's name that was not there
        // before UI_DEV_CREATE. Null when there is none, or more than one.
        private static string NewVirtualInput(HashSet<string> before, string name)
        {
            string found = null;
            foreach (string inputName in VirtualInputs())
            {
                if (before == null || before.Contains(inputName) || !CopyNameValid(inputName))
                {
                    continue;
                }
                string current;
                try
                {
                    current = File.ReadAllText("/sys/devices/virtual/input/" + inputName + "/name").Trim();
                }
                catch (Exception)
                {
                    continue;
                }
                if (current != name)
                {
                    continue;
                }
                if (found != null)
                {
                    return null;
                }
                found = inputName;
            }
            return found;
        }

        // The TV's keyrouter gives the Remocon subclass to a device by its name (a list of Samsung remotes) or
        // when it has neither 'a' nor Esc. A forwarded device under a name outside that list is taken for a
        // keyboard and the on-screen keyboard hides on the first key it gets (issue #143). Newer firmware can
        // be told the subclass directly; older firmware has no such command, so a failure here is not an error.
        private void MarkAsRemoteControl(string inputName)
        {
            // inputName: the copy's sysfs name, from UI_GET_SYSNAME (or, for a copy without a Phys, as MarkCopy found it). Where that call
            // fails (seen as no "remocon subtype" line at all on a Q70C, Tizen 9, 2026-11-20) the copy is found by its Phys instead. Which
            // way it was found goes to the log as "remocon node: sysname / phys / none", read by the diagnostics with the outcome line below.
            // The outcome goes to the log as one fixed line ("remocon subtype: set / unsupported / refused / no tool / no node / failed"), read by
            // the diagnostics: on Tizen 9 boards keys passed on through this copy seem not to reach Samsung's apps or Vetro's TV page
            // (S95C, Q70C, 2026-11-19), and whether the copy became a Remocon there is the first thing to know.
            Task.Run(() =>
            {
                bool asked = false, told = false;
                string how = "none";
                try
                {
                    for (int attempt = 0; attempt < 12; attempt++)
                    {
                        System.Threading.Thread.Sleep(250);
                        string node = inputName == null ? null : EventNodeIn("/sys/devices/virtual/input/" + inputName);
                        how = node != null ? "sysname" : "none";
                        if (node == null)
                        {
                            node = FindForwardedNode();
                            if (node != null) how = "phys";
                        }
                        if (node == null)
                        {
                            continue;
                        }
                        if (!told)
                        {
                            Console.Error.WriteLine("remocon node: " + how);
                            told = true;
                        }
                        if (!File.Exists("/usr/bin/enlightenment_info"))
                        {
                            Console.Error.WriteLine("remocon subtype: no tool");
                            return;
                        }
                        asked = true;
                        using (System.Diagnostics.Process process = new System.Diagnostics.Process())
                        {
                            process.StartInfo.FileName = "/usr/bin/enlightenment_info";
                            process.StartInfo.Arguments = "-input_subtype_set " + node + " Remocon";
                            process.StartInfo.UseShellExecute = false;
                            process.StartInfo.RedirectStandardOutput = true;
                            process.StartInfo.RedirectStandardError = true;
                            process.Start();
                            string output = process.StandardOutput.ReadToEnd() + process.StandardError.ReadToEnd();
                            process.WaitForExit(5000);
                            if (output.Contains("Success"))
                            {
                                Console.Error.WriteLine("remocon subtype: set");
                                return;
                            }
                            // Firmware without the command (Tizen 6.0 on the Q80A answers "unknown option"): asking again changes nothing.
                            if (output.Contains("unknown option"))
                            {
                                Console.Error.WriteLine("remocon subtype: unsupported");
                                return;
                            }
                        }
                    }
                    if (!asked) Console.Error.WriteLine("remocon node: none");
                    Console.Error.WriteLine(asked ? "remocon subtype: refused" : "remocon subtype: no node");
                }
                catch (Exception)
                {
                    Console.Error.WriteLine("remocon subtype: failed");
                }
            });
        }

        // The event node inside one input device's sysfs folder, or null.
        private static string EventNodeIn(string folder)
        {
            try
            {
                if (!Directory.Exists(folder))
                {
                    return null;
                }
                foreach (string entry in Directory.GetDirectories(folder, "event*"))
                {
                    return "/dev/input/" + Path.GetFileName(entry);
                }
            }
            catch (Exception)
            {
            }
            return null;
        }

        // This helper's copy found by its Phys among the virtual input devices (every uinput device is a real folder there; the
        // /sys/class/input entries are links): the newest one (highest inputN) if an older copy lingers.
        private static string FindForwardedNode()
        {
            string found = null;
            int newest = -1;
            try
            {
                foreach (string folder in Directory.GetDirectories("/sys/devices/virtual/input", "input*"))
                {
                    int number;
                    if (!int.TryParse(Path.GetFileName(folder).Substring(5), out number) || number <= newest)
                    {
                        continue;
                    }
                    string phys;
                    try
                    {
                        phys = File.ReadAllText(Path.Combine(folder, "phys")).Trim();
                    }
                    catch (Exception)
                    {
                        continue;
                    }
                    if (phys != ForwardedPhys)
                    {
                        continue;
                    }
                    string node = EventNodeIn(folder);
                    if (node != null)
                    {
                        found = node;
                        newest = number;
                    }
                }
            }
            catch (Exception)
            {
            }
            return found;
        }

        public void Forward(byte[] inputEvent)
        {
            RequireWrite(descriptor, inputEvent);
            int typeOffset = IntPtr.Size == 8 ? 16 : 8;
            int codeOffset = typeOffset + 2;
            int valueOffset = codeOffset + 2;
            ushort type = BitConverter.ToUInt16(inputEvent, typeOffset);
            if (type != EventKey)
            {
                return;
            }
            ushort code = BitConverter.ToUInt16(inputEvent, codeOffset);
            int value = BitConverter.ToInt32(inputEvent, valueOffset);
            if (value == 0)
            {
                pressedKeys.Remove(code);
            }
            else
            {
                pressedKeys.Add(code);
            }
        }

        public void ForwardSyn()
        {
            int eventSize = IntPtr.Size == 8 ? 24 : 16;
            byte[] synchronization = new byte[eventSize];
            RequireWrite(descriptor, synchronization);
        }

        public void Dispose()
        {
            int current = descriptor;
            descriptor = -1;
            if (current < 0)
            {
                return;
            }
            try
            {
                ReleasePressedKeys(current);
            }
            catch (Exception exception)
            {
                Console.Error.WriteLine(
                    "failed to release forwarded remote keys: " + exception.Message);
            }
            ioctl_no_argument(current, UiDeviceDestroy);
            close(current);
            if (copyMark != null)
            {
                try
                {
                    File.Delete(copyMark);
                }
                catch (Exception)
                {
                }
                copyMark = null;
            }
        }

        private void ReleasePressedKeys(int current)
        {
            int eventSize = IntPtr.Size == 8 ? 24 : 16;
            int typeOffset = IntPtr.Size == 8 ? 16 : 8;
            int codeOffset = typeOffset + 2;
            int valueOffset = codeOffset + 2;
            foreach (ushort code in pressedKeys)
            {
                byte[] release = new byte[eventSize];
                WriteUInt16(release, typeOffset, EventKey);
                WriteUInt16(release, codeOffset, code);
                WriteInt32(release, valueOffset, 0);
                RequireWrite(current, release);
            }
            if (pressedKeys.Count != 0)
            {
                byte[] synchronization = new byte[eventSize];
                WriteUInt16(
                    synchronization,
                    typeOffset,
                    EventSynchronization);
                RequireWrite(current, synchronization);
                pressedKeys.Clear();
            }
        }
    }

    private static void WaitForNoKeyDown(int descriptor)
    {
        var keys = new byte[KeyBitmapBytes];
        for (int attempt = 0; attempt < 20; attempt++)
        {
            Array.Clear(keys, 0, keys.Length);
            if (ioctl_buffer(descriptor, EviocGetKeys, keys) < 0) return;   // the driver cannot say: grab as before
            bool down = false;
            for (int i = 0; i < keys.Length && !down; i++) down = keys[i] != 0;
            if (!down) return;
            System.Threading.Thread.Sleep(50);
        }
    }

    [DllImport(Libc, SetLastError = true)]
    private static extern int open(string path, int flags);

    [DllImport(Libc, SetLastError = true)]
    private static extern int read(int descriptor, byte[] buffer, int count);

    [DllImport(Libc, SetLastError = true)]
    private static extern int write(int descriptor, byte[] buffer, int count);

    [DllImport(Libc, SetLastError = true)]
    private static extern int close(int descriptor);

    [DllImport(Libc, SetLastError = true)]
    private static extern int poll(
        [In, Out] PollDescriptor[] descriptors,
        uint count,
        int timeout);

    [DllImport(Libc, SetLastError = true, EntryPoint = "ioctl")]
    private static extern int ioctl_integer(int descriptor, uint request, int value);

    [DllImport(Libc, SetLastError = true, EntryPoint = "ioctl")]
    private static extern int ioctl_no_argument(int descriptor, uint request);

    [DllImport(Libc, SetLastError = true, EntryPoint = "ioctl")]
    private static extern int ioctl_buffer(int descriptor, uint request, [Out] byte[] buffer);

    [DllImport(Libc, SetLastError = true, EntryPoint = "ioctl", CharSet = CharSet.Ansi)]
    private static extern int ioctl_string(int descriptor, uint request, string value);

    [DllImport(Libc)]
    private static extern int getpid();

    [DllImport(Libc)]
    private static extern int getuid();

    [DllImport(Libc)]
    private static extern int getgid();

    [DllImport(VconfApi, EntryPoint = "vconf_get_bool")]
    private static extern int VconfGetBool(string key, out int value);

    [DllImport(VconfApi, EntryPoint = "vconf_get_int")]
    private static extern int VconfGetInt(string key, out int value);

    [DllImport(VconfApi, EntryPoint = "vconf_get_str")]
    private static extern IntPtr VconfGetString(string key);

    [DllImport(Libc)]
    private static extern int system(string command);

    [DllImport(Libc)]
    private static extern void free(IntPtr pointer);

    public static int Main(string[] arguments)
    {
        byte[] secret = null;
        try
        {
            if (arguments.Length != 8)
            {
                throw new ArgumentException(
                    "usage: SamsungTvRemoteInputAgent.dll CALLBACK_IPV4 PORT "
                    + "TOKEN_FILE DEVICE_NAME TRANSPORT MODEL MODE BLOCKED_TOKENS");
            }
            int port;
            if (!int.TryParse(arguments[1], out port) || port < 1 || port > 65535)
            {
                throw new ArgumentException("invalid callback port");
            }
            bool filter;
            if (arguments[6] == "observe")
            {
                filter = false;
            }
            else if (arguments[6] == "filter")
            {
                filter = true;
            }
            else
            {
                throw new ArgumentException("remote-input mode must be observe or filter");
            }
            HashSet<string> blocked;
            HashSet<string> holdBlocked;
            ParseTokens(arguments[7], out blocked, out holdBlocked);
            if (!filter && (blocked.Count != 0 || holdBlocked.Count != 0))
            {
                throw new ArgumentException("observe mode cannot block input tokens");
            }
            secret = ReadAndRemoveSecret(arguments[2]);
            if (secret.Length < 32)
            {
                throw new InvalidDataException(
                    "remote-input secret must contain at least 32 bytes");
            }
            Run(
                arguments[0],
                port,
                secret,
                arguments[3],
                arguments[4],
                arguments[5],
                filter,
                blocked,
                holdBlocked);
            return 0;
        }
        catch (Exception exception)
        {
            Console.Error.WriteLine(
                exception.GetType().Name + ": " + exception.Message);
            return 1;
        }
        finally
        {
            if (secret != null)
            {
                Array.Clear(secret, 0, secret.Length);
            }
        }
    }

    private static void Run(
        string host,
        int port,
        byte[] secret,
        string deviceName,
        string transport,
        string model,
        bool filter,
        HashSet<string> blocked,
        HashSet<string> holdBlocked)
    {
        InputDevice device = FindInputDevice(deviceName);
        if (device == null)
        {
            throw new InvalidOperationException(
                "input device not found: " + deviceName);
        }
        using (TcpClient client = new TcpClient())
        {
            Task connection = client.ConnectAsync(host, port);
            if (!connection.Wait(ConnectTimeoutMilliseconds))
            {
                throw new TimeoutException("remote-input callback timed out");
            }
            connection.GetAwaiter().GetResult();
            client.NoDelay = true;
            client.SendTimeout = 2000;
            client.Client.SetSocketOption(
                SocketOptionLevel.Socket,
                SocketOptionName.KeepAlive,
                true);
            using (NetworkStream stream = client.GetStream())
            {
                // The service writes its hello at once; a helper whose service never speaks (or is gone) must not sit
                // there for ever holding nothing, so the first read gives up after 10 s.
                client.ReceiveTimeout = 10000;
                string hello = ReadLine(stream);
                client.ReceiveTimeout = 0;
                string[] helloFields = hello.Split('\t');
                if (helloFields.Length != 2 || helloFields[0] != ProtocolVersion)
                {
                    throw new InvalidDataException("invalid remote-input hello");
                }
                byte[] nonce = HexDecode(helloFields[1]);
                if (nonce.Length != 32)
                {
                    throw new InvalidDataException("invalid challenge length");
                }
                int inputDescriptor = open(device.Node, OpenReadOnly | OpenNonblock);
                if (inputDescriptor < 0)
                {
                    throw NativeError("open " + device.Node);
                }
                UinputForwarder forwarder = null;
                bool grabbed = false;
                try
                {
                    if (filter)
                    {
                        forwarder = new UinputForwarder(device);
                        // A key held down at the moment of the grab would never be released for the window system: its release
                        // then comes from the copy, while the remote still counts it as down, and Tizen 9 drops a release whose
                        // code is down on another device (a Play/Pause that then reads as held). Wait up to a second for no key down.
                        WaitForNoKeyDown(inputDescriptor);
                        // EBUSY: the helper of an earlier start may still be letting go of the remote (seen once on
                        // an AU7000); a short wait is enough, the service ends stale helpers before a new start.
                        int grab = ioctl_integer(inputDescriptor, EviocGrab, 1);
                        for (int attempt = 0; grab != 0 && Marshal.GetLastWin32Error() == DeviceBusy && attempt < 5; attempt++)
                        {
                            System.Threading.Thread.Sleep(300);
                            grab = ioctl_integer(inputDescriptor, EviocGrab, 1);
                        }
                        if (grab != 0)
                        {
                            throw NativeError("EVIOCGRAB " + device.Node);
                        }
                        grabbed = true;
                    }
                    WriteAuthenticated(
                        stream,
                        nonce,
                        secret,
                        string.Join(
                            "\t",
                            "AUTH",
                            getpid().ToString(),
                            getuid().ToString(),
                            getgid().ToString(),
                            Base64(device.Name),
                            Base64(device.Node),
                            Base64(transport),
                            Base64(model),
                            filter ? "filter" : "observe"));
                    ForwardEvents(
                        client,
                        stream,
                        inputDescriptor,
                        device,
                        transport,
                        model,
                        filter,
                        blocked,
                        holdBlocked,
                        forwarder,
                        nonce,
                        secret);
                }
                finally
                {
                    if (forwarder != null)
                    {
                        forwarder.Dispose();
                    }
                    if (grabbed)
                    {
                        ioctl_integer(inputDescriptor, EviocGrab, 0);
                    }
                    close(inputDescriptor);
                }
            }
        }
    }

    private static void ForwardEvents(
        TcpClient client,
        Stream stream,
        int inputDescriptor,
        InputDevice device,
        string transport,
        string model,
        bool filter,
        HashSet<string> blocked,
        HashSet<string> holdBlocked,
        UinputForwarder forwarder,
        byte[] nonce,
        byte[] secret)
    {
        int eventSize = IntPtr.Size == 8 ? 24 : 16;
        int typeOffset = IntPtr.Size == 8 ? 16 : 8;
        int codeOffset = typeOffset + 2;
        int valueOffset = codeOffset + 2;
        Dictionary<int, string> keyNames = ReadKeyNames();
        Dictionary<ushort, bool> pressedBlocked = new Dictionary<ushort, bool>();
        Dictionary<ushort, HoldPending> pendingHolds = new Dictionary<ushort, HoldPending>();
        HashSet<ushort> pressedWake = new HashSet<ushort>();
        long sequence = 0;
        int? scanCode = null;
        byte[] buffer = new byte[eventSize];
        PollDescriptor[] descriptors = new PollDescriptor[]
        {
            new PollDescriptor { FileDescriptor = inputDescriptor, Events = PollIn },
            new PollDescriptor
            {
                FileDescriptor = client.Client.Handle.ToInt32(),
                Events = PollIn,
            },
        };
        try
        {
            while (true)
            {
                int timeoutMs = -1;
                if (pendingHolds.Count != 0)
                {
                    long nowBeforePoll = MonotonicMilliseconds();
                    long minDeadline = long.MaxValue;
                    foreach (KeyValuePair<ushort, HoldPending> entry in pendingHolds)
                    {
                        if (!entry.Value.Fired && entry.Value.DeadlineMs < minDeadline)
                        {
                            minDeadline = entry.Value.DeadlineMs;
                        }
                    }
                    if (minDeadline != long.MaxValue)
                    {
                        long remaining = minDeadline - nowBeforePoll;
                        timeoutMs = remaining > int.MaxValue ? int.MaxValue : Math.Max(1, (int)remaining);
                    }
                }
                descriptors[0].ReturnedEvents = 0;
                descriptors[1].ReturnedEvents = 0;
                int ready = poll(descriptors, 2, timeoutMs);
                if (ready < 0)
                {
                    if (Marshal.GetLastWin32Error() == InterruptedSystemCall)
                    {
                        continue;
                    }
                    throw NativeError("poll remote input");
                }
                if ((descriptors[1].ReturnedEvents
                        & (PollError | PollHangup | PollInvalid)) != 0)
                {
                    return;
                }
                if ((descriptors[1].ReturnedEvents & PollIn) != 0)
                {
                    byte[] probe = new byte[1];
                    int count = client.Client.Receive(probe, 0, 1, SocketFlags.Peek);
                    if (count == 0)
                    {
                        return;
                    }
                    throw new InvalidDataException(
                        "remote-input host sent unexpected data");
                }
                if ((descriptors[0].ReturnedEvents
                        & (PollError | PollHangup | PollInvalid)) != 0)
                {
                    throw new IOException("remote input device disconnected");
                }
                if (pendingHolds.Count != 0)
                {
                    long nowAfterPoll = MonotonicMilliseconds();
                    foreach (KeyValuePair<ushort, HoldPending> entry in pendingHolds)
                    {
                        HoldPending pending = entry.Value;
                        if (!pending.Fired && nowAfterPoll >= pending.DeadlineMs)
                        {
                            pending.Fired = true;
                            pressedBlocked[entry.Key] = true;
                            EmitInputEvent(
                                stream,
                                nonce,
                                secret,
                                ref sequence,
                                pending.DownEvent,
                                device,
                                transport,
                                model,
                                filter,
                                entry.Key,
                                2,
                                pending.Key,
                                "blocked",
                                pending.ScanCode,
                                "hold");
                        }
                    }
                }
                if ((descriptors[0].ReturnedEvents & PollIn) == 0)
                {
                    continue;
                }
                while (true)
                {
                    int count = read(inputDescriptor, buffer, buffer.Length);
                    if (count != eventSize)
                    {
                        break;
                    }
                    ushort type = BitConverter.ToUInt16(buffer, typeOffset);
                    ushort code = BitConverter.ToUInt16(buffer, codeOffset);
                    int value = BitConverter.ToInt32(buffer, valueOffset);
                    if (type == EventMiscellaneous && code == MiscellaneousScan)
                    {
                        scanCode = value;
                    }
                    string key;
                    if (!keyNames.TryGetValue(code, out key))
                    {
                        key = "";
                    }
                    bool block = false;
                    // With the screen off, Samsung turns it back on at the first key that is not a volume or power key and drops
                    // that key. A key re-emitted through uinput only moves deviced's state back to "lcdon" and leaves the panel
                    // dark (Q80A, 2026-11-19), so while this agent holds the remote it does the same itself: the key (down,
                    // repeats and up) goes nowhere, not even to a shortcut, and deviced is asked for "lcdon".
                    bool wake = false;
                    if (filter && type == EventKey)
                    {
                        if (value == 1 && !KeepsScreenOff(code) && ScreenIsOff())
                        {
                            pressedWake.Add(code);
                            TurnScreenOn();
                        }
                        wake = pressedWake.Contains(code);
                        if (wake && value == 0)
                        {
                            pressedWake.Remove(code);
                        }
                    }
                    if (type == EventKey && !wake)
                    {
                        bool isBlocked = blocked.Contains(code.ToString())
                            || (!string.IsNullOrEmpty(key) && blocked.Contains(key));
                        bool isHoldBlocked = filter
                            && !isBlocked
                            && (holdBlocked.Contains(code.ToString())
                                || (!string.IsNullOrEmpty(key) && holdBlocked.Contains(key)));
                        if (isHoldBlocked)
                        {
                            if (value == 1)
                            {
                                NotifyFilteredKeyActivity(code, value);
                                byte[] downCopy = new byte[buffer.Length];
                                Buffer.BlockCopy(buffer, 0, downCopy, 0, buffer.Length);
                                pendingHolds[code] = new HoldPending
                                {
                                    DownEvent = downCopy,
                                    DeadlineMs = MonotonicMilliseconds() + HoldThresholdMs,
                                    Fired = false,
                                    Key = key,
                                    ScanCode = scanCode,
                                };
                                pressedBlocked.Remove(code);
                                EmitInputEvent(
                                    stream,
                                    nonce,
                                    secret,
                                    ref sequence,
                                    buffer,
                                    device,
                                    transport,
                                    model,
                                    filter,
                                    code,
                                    value,
                                    key,
                                    "hold-wait",
                                    scanCode,
                                    null);
                            }
                            else if (value == 2)
                            {
                                HoldPending pending;
                                if (pendingHolds.TryGetValue(code, out pending)
                                    && !pending.Fired
                                    && MonotonicMilliseconds() >= pending.DeadlineMs)
                                {
                                    pending.Fired = true;
                                    pressedBlocked[code] = true;
                                    EmitInputEvent(
                                        stream,
                                        nonce,
                                        secret,
                                        ref sequence,
                                        pending.DownEvent,
                                        device,
                                        transport,
                                        model,
                                        filter,
                                        code,
                                        2,
                                        pending.Key,
                                        "blocked",
                                        pending.ScanCode,
                                        "hold");
                                }
                            }
                            else if (value == 0)
                            {
                                HoldPending pending;
                                if (pendingHolds.TryGetValue(code, out pending))
                                {
                                    pendingHolds.Remove(code);
                                    if (!pending.Fired)
                                    {
                                        forwarder.Forward(pending.DownEvent);
                                        forwarder.ForwardSyn();
                                        forwarder.Forward(buffer);
                                        forwarder.ForwardSyn();
                                        EmitInputEvent(
                                            stream,
                                            nonce,
                                            secret,
                                            ref sequence,
                                            buffer,
                                            device,
                                            transport,
                                            model,
                                            filter,
                                            code,
                                            value,
                                            key,
                                            "native",
                                            scanCode,
                                            null);
                                    }
                                    else
                                    {
                                        pressedBlocked.Remove(code);
                                        EmitInputEvent(
                                            stream,
                                            nonce,
                                            secret,
                                            ref sequence,
                                            buffer,
                                            device,
                                            transport,
                                            model,
                                            filter,
                                            code,
                                            value,
                                            key,
                                            "blocked",
                                            scanCode,
                                            null);
                                    }
                                }
                                else
                                {
                                    forwarder.Forward(buffer);
                                    pressedBlocked.Remove(code);
                                    EmitInputEvent(
                                        stream,
                                        nonce,
                                        secret,
                                        ref sequence,
                                        buffer,
                                        device,
                                        transport,
                                        model,
                                        filter,
                                        code,
                                        value,
                                        key,
                                        "native",
                                        scanCode,
                                        null);
                                }
                            }
                            continue;
                        }
                        bool original;
                        if (value == 1)
                        {
                            block = isBlocked;
                            pressedBlocked[code] = block;
                        }
                        else if (pressedBlocked.TryGetValue(code, out original))
                        {
                            block = original;
                        }
                        else
                        {
                            block = isBlocked;
                        }
                    }
                    if (filter
                        && !block
                        && !wake
                        && (type == EventKey || type == EventSynchronization))
                    {
                        forwarder.Forward(buffer);
                    }
                    else if (filter
                        && block
                        && !wake
                        && type == EventKey
                        && (value == 1 || value == 2))
                    {
                        NotifyFilteredKeyActivity(code, value);
                    }
                    if (type == EventKey)
                    {
                        EmitInputEvent(
                            stream,
                            nonce,
                            secret,
                            ref sequence,
                            buffer,
                            device,
                            transport,
                            model,
                            filter,
                            code,
                            value,
                            key,
                            wake ? "wake" : block ? "blocked" : "native",
                            scanCode,
                            null);
                        if (value == 0)
                        {
                            pressedBlocked.Remove(code);
                        }
                    }
                    if (type == EventSynchronization)
                    {
                        scanCode = null;
                    }
                }
            }
        }
        finally
        {
            pendingHolds.Clear();
        }
    }

    private static void EmitInputEvent(
        Stream stream,
        byte[] nonce,
        byte[] secret,
        ref long sequence,
        byte[] buffer,
        InputDevice device,
        string transport,
        string model,
        bool filter,
        ushort code,
        int value,
        string key,
        string decision,
        int? scanCode,
        string actionOverride)
    {
        sequence++;
        WriteAuthenticated(
            stream,
            nonce,
            secret,
            "EVENT\t"
            + sequence
            + "\t"
            + Convert.ToBase64String(
                Encoding.UTF8.GetBytes(
                    EventJson(
                        sequence,
                        buffer,
                        device,
                        transport,
                        model,
                        filter,
                        code,
                        value,
                        key,
                        decision,
                        scanCode,
                        actionOverride))));
    }

    private static string EventJson(
        long sequence,
        byte[] buffer,
        InputDevice device,
        string transport,
        string model,
        bool filter,
        ushort code,
        int value,
        string key,
        string decision,
        int? scanCode,
        string actionOverride)
    {
        long seconds = IntPtr.Size == 8
            ? BitConverter.ToInt64(buffer, 0)
            : BitConverter.ToInt32(buffer, 0);
        long microseconds = IntPtr.Size == 8
            ? BitConverter.ToInt64(buffer, 8)
            : BitConverter.ToInt32(buffer, 4);
        int sourceType = ReadCurrentSourceType();
        PresentationSnapshot presentation = ReadPresentationSnapshot();
        return "{"
            + "\"event\":\"input\""
            + ",\"sequence\":" + sequence
            + ",\"node\":\"" + EscapeJson(device.Node) + "\""
            + ",\"device\":\"" + EscapeJson(device.Name) + "\""
            + ",\"transport\":\"" + EscapeJson(transport) + "\""
            + ",\"model\":\"" + EscapeJson(model) + "\""
            + ",\"mode\":\"" + (filter ? "filter" : "observe") + "\""
            + ",\"time_seconds\":" + seconds
            + ",\"time_microseconds\":" + microseconds
            + ",\"type\":1"
            + ",\"code\":" + code
            + ",\"value\":" + value
            + ",\"type_name\":\"EV_KEY\""
            + ",\"key\":\"" + EscapeJson(key) + "\""
            + ",\"action\":\"" + (actionOverride ?? ActionName(value)) + "\""
            + ",\"decision\":\"" + decision + "\""
            + (scanCode.HasValue
                ? ",\"scan_code\":" + scanCode.Value
                    + ",\"scan_code_hex\":\"0x"
                    + unchecked((uint)scanCode.Value).ToString("X8") + "\""
                : "")
            + (sourceType >= 0
                ? ",\"tv_source\":\"" + SourceName(sourceType) + "\""
                    + ",\"tv_source_type\":" + sourceType
                : "")
            + (presentation != null
                ? ",\"tv_fullscreen_appid\":\""
                    + EscapeJson(presentation.FullscreenApplicationId)
                    + "\",\"tv_partial_appid\":\""
                    + EscapeJson(presentation.PartialApplicationId)
                    + "\""
                : "")
            + "}";
    }

    // Keys that leave the screen off in Samsung's Picture Off: volume and mute (66-68 on Samsung remotes, 113-115 on others)
    // and the power and sleep keys of tizen_key_layout.txt.tv.
    private static bool KeepsScreenOff(ushort code)
    {
        switch (code)
        {
            case 66: case 67: case 68: case 113: case 114: case 115:
            case 112: case 116: case 142: case 352: case 353: case 374:
            case 449: case 463: case 523: case 531:
                return true;
            default:
                return false;
        }
    }

    private static bool IsPowerOrSleepKey(ushort code)
    {
        switch (code)
        {
            case 112: case 116: case 142: case 352: case 353: case 374:
            case 449: case 463: case 523: case 531:
                return true;
            default:
                return false;
        }
    }

    private static bool ScreenIsOff()
    {
        int state;
        return VconfGetInt(DisplayStateKey, out state) == 0 && state >= DisplayStateOff;
    }

    private static bool IsScreensaverAppId(string appId)
    {
        if (string.IsNullOrEmpty(appId))
        {
            return false;
        }
        return appId == "com.samsung.tv.spotlight-ss"
            || appId == "com.samsung.tv.screen-saver"
            || appId == "org.tizen.rscm-screensaver"
            || appId == "org.tizen.screen-saver"
            || appId == "Default_Screensaver"
            || appId == "DefaultScreensaver"
            || appId.StartsWith("com.samsung.tv.glscreensaver", StringComparison.Ordinal)
            || appId.IndexOf("spotlight-ss", StringComparison.OrdinalIgnoreCase) >= 0
            || appId.IndexOf("screen-saver", StringComparison.OrdinalIgnoreCase) >= 0
            || appId.IndexOf("screensaver", StringComparison.OrdinalIgnoreCase) >= 0;
    }

    private static bool ScreensaverIsActive()
    {
        int val;
        if (VconfGetBool(ScreensaverKey, out val) == 0)
        {
            if (val != 0)
            {
                return true;
            }
        }
        else if (VconfGetInt(ScreensaverKey, out val) == 0 && val != 0)
        {
            return true;
        }
        string fullscreen;
        if (TryReadVconfString(CurrentFullscreenAppIdKey, out fullscreen)
            && IsScreensaverAppId(fullscreen))
        {
            return true;
        }
        string partial;
        return TryReadVconfString(CurrentPartialAppIdKey, out partial)
            && IsScreensaverAppId(partial);
    }

    private static readonly object ScreensaverResetLock = new object();
    private static bool screensaverResetRunning;
    private static bool screensaverResetPending;
    private static long lastScreensaverResetTicks;

    // Swallowed keys in filter mode never reach /dev/uinput, so Enlightenment would otherwise count the user as idle
    // (launching spotlight-ss right over an open Dock / 123 pad) and leave active screensavers covering VolumePill / overlays.
    private static void NotifyFilteredKeyActivity(ushort code, int value)
    {
        if (IsPowerOrSleepKey(code) || ScreenIsOff())
        {
            return;
        }
        double minSeconds = (value == 1 && ScreensaverIsActive())
            ? 0.0
            : (value == 1 ? 1.0 : 2.5);
        long nowTicks = System.Diagnostics.Stopwatch.GetTimestamp();
        lock (ScreensaverResetLock)
        {
            if (minSeconds > 0.0 && lastScreensaverResetTicks != 0)
            {
                double elapsed = (nowTicks - lastScreensaverResetTicks)
                    / (double)System.Diagnostics.Stopwatch.Frequency;
                if (elapsed >= 0.0 && elapsed < minSeconds)
                {
                    return;
                }
            }
            lastScreensaverResetTicks = nowTicks;
            if (screensaverResetRunning)
            {
                screensaverResetPending = true;
                return;
            }
            screensaverResetRunning = true;
            screensaverResetPending = false;
        }
        Task.Run(() =>
        {
            try
            {
                while (true)
                {
                    try
                    {
                        system(ScreensaverActivityCommand);
                    }
                    catch (Exception)
                    {
                    }
                    lock (ScreensaverResetLock)
                    {
                        if (!screensaverResetPending)
                        {
                            screensaverResetRunning = false;
                            return;
                        }
                        screensaverResetPending = false;
                    }
                }
            }
            catch (Exception)
            {
                lock (ScreensaverResetLock)
                {
                    screensaverResetRunning = false;
                    screensaverResetPending = false;
                }
            }
        });
    }

    private static void TurnScreenOn()
    {
        Task.Run(() =>
        {
            try
            {
                using (System.Diagnostics.Process process = new System.Diagnostics.Process())
                {
                    process.StartInfo.FileName = "/usr/bin/busctl";
                    process.StartInfo.Arguments = ScreenOnCommand;
                    process.StartInfo.UseShellExecute = false;
                    process.StartInfo.RedirectStandardOutput = true;
                    process.StartInfo.RedirectStandardError = true;
                    process.Start();
                    process.StandardOutput.ReadToEnd();
                    process.StandardError.ReadToEnd();
                    process.WaitForExit(5000);
                }
            }
            catch (Exception)
            {
            }
        });
    }

    private static int ReadCurrentSourceType()
    {
        int sourceType;
        return VconfGetInt(CurrentSourceTypeKey, out sourceType) == 0
            ? sourceType
            : -1;
    }

    private static PresentationSnapshot ReadPresentationSnapshot()
    {
        string fullscreen;
        string partial;
        if (!TryReadVconfString(CurrentFullscreenAppIdKey, out fullscreen)
            || !TryReadVconfString(CurrentPartialAppIdKey, out partial))
        {
            return null;
        }
        return new PresentationSnapshot
        {
            FullscreenApplicationId = fullscreen,
            PartialApplicationId = partial,
        };
    }

    private static bool TryReadVconfString(string key, out string value)
    {
        IntPtr pointer = VconfGetString(key);
        if (pointer == IntPtr.Zero)
        {
            value = "";
            return false;
        }
        try
        {
            value = Marshal.PtrToStringAnsi(pointer) ?? "";
            return true;
        }
        finally
        {
            free(pointer);
        }
    }

    private static string SourceName(int sourceType)
    {
        switch (sourceType)
        {
            case 13:
                return "HDMI1";
            case 14:
                return "HDMI2";
            case 15:
                return "HDMI3";
            case 16:
                return "HDMI4";
            default:
                return "TV";
        }
    }

    private static string ActionName(int value)
    {
        switch (value)
        {
            case 0:
                return "up";
            case 1:
                return "down";
            case 2:
                return "repeat";
            default:
                return value.ToString();
        }
    }

    // A sysfs input name as the kernel gives it: "input" and a number. Nothing else is used in a mark's path.
    private static bool CopyNameValid(string inputName)
    {
        return inputName != null && Regex.IsMatch(inputName, "^input[0-9]{1,6}$");
    }

    // Whether this input device is a copy of the remote made by a live Vetro helper that could not give it its Phys (UinputForwarder.MarkCopy):
    // its mark names a process that is still a SamsungTvRemoteInputAgent. A mark left by a helper that was killed is removed, as the kernel
    // may give that input number to another device later.
    private static bool IsMarkedCopy(string inputName)
    {
        if (!CopyNameValid(inputName))
        {
            return false;
        }
        string path = CopyMarkPrefix + inputName;
        if (!File.Exists(path))
        {
            return false;
        }
        int pid;
        try
        {
            if (int.TryParse(File.ReadAllText(path).Trim(), out pid) && pid > 0
                && File.ReadAllText("/proc/" + pid + "/cmdline").Contains("SamsungTvRemoteInputAgent"))
            {
                return true;
            }
        }
        catch (Exception)
        {
        }
        try
        {
            File.Delete(path);
        }
        catch (Exception)
        {
        }
        return false;
    }

    private static InputDevice FindInputDevice(string expectedName)
    {
        // Vetro extension: bind an exact node as well as its registered name.
        string expectedNode = null;
        int separator = expectedName.LastIndexOf("@/dev/input/");
        if (separator >= 0)
        {
            expectedNode = expectedName.Substring(separator + 1);
            expectedName = expectedName.Substring(0, separator);
            if (!Regex.IsMatch(expectedNode, "^/dev/input/event[0-9]+$"))
                throw new ArgumentException("invalid exact input node");
        }
        if (!File.Exists("/proc/bus/input/devices"))
        {
            return null;
        }
        string text = File.ReadAllText("/proc/bus/input/devices");
        foreach (string block in Regex.Split(text.Trim(), "\\n\\s*\\n"))
        {
            Match nameMatch = Regex.Match(block, "N: Name=\\\"(.*)\\\"");
            if (!nameMatch.Success || nameMatch.Groups[1].Value != expectedName)
            {
                continue;
            }
            Match physMatch = Regex.Match(block, "P: Phys=(.*)");
            if (physMatch.Success && physMatch.Groups[1].Value.Trim() == ForwardedPhys)
            {
                continue;
            }
            // A copy made where the kernel refused its Phys has the real remote's name and an empty Phys: its mark tells it (MarkCopy).
            Match sysfsMatch = Regex.Match(block, "S: Sysfs=\\S*/(input[0-9]+)(?:\\s|$)");
            if (sysfsMatch.Success && IsMarkedCopy(sysfsMatch.Groups[1].Value))
            {
                continue;
            }
            Match eventMatch = Regex.Match(block, "\\bevent[0-9]+\\b");
            if (!eventMatch.Success)
            {
                continue;
            }
            Match identity = Regex.Match(
                block,
                "Bus=([0-9A-Fa-f]+) Vendor=([0-9A-Fa-f]+) "
                + "Product=([0-9A-Fa-f]+) Version=([0-9A-Fa-f]+)");
            InputDevice device = new InputDevice();
            device.Name = expectedName;
            device.Node = "/dev/input/" + eventMatch.Value;
            if (expectedNode != null && device.Node != expectedNode) continue;
            if (identity.Success)
            {
                device.Bus = ParseHex16(identity.Groups[1].Value);
                device.Vendor = ParseHex16(identity.Groups[2].Value);
                device.Product = ParseHex16(identity.Groups[3].Value);
                device.Version = ParseHex16(identity.Groups[4].Value);
            }
            return device;
        }
        return null;
    }

    private static Dictionary<int, string> ReadKeyNames()
    {
        Dictionary<int, string> result = new Dictionary<int, string>();
        AddFallbackKeyNames(result);
        string path = "/usr/share/X11/xkb/tizen_key_layout.txt.tv";
        if (!File.Exists(path))
        {
            return result;
        }
        foreach (string line in File.ReadLines(path))
        {
            string[] parts = Regex.Split(line.Trim(), "\\s+");
            int code;
            if (parts.Length >= 2 && int.TryParse(parts[1], out code))
            {
                result[code] = parts[0];
            }
        }
        return result;
    }

    private static void AddFallbackKeyNames(Dictionary<int, string> result)
    {
        result[1] = "XF86Back";
        result[28] = "Return";
        result[59] = "XF86Red";
        result[60] = "XF86Green";
        result[61] = "XF86Yellow";
        result[62] = "XF86Blue";
        result[63] = "XF86Home";
        result[66] = "XF86AudioMute";
        result[67] = "XF86AudioLowerVolume";
        result[68] = "XF86AudioRaiseVolume";
        result[103] = "Up";
        result[105] = "Left";
        result[106] = "Right";
        result[108] = "Down";
        result[116] = "XF86PowerOff";
        result[127] = "XF86SimpleMenu";
        result[174] = "XF86Exit";
        result[188] = "XF86Info";
        result[213] = "XF86Caption";
    }

    private static void ParseTokens(
        string value,
        out HashSet<string> blocked,
        out HashSet<string> holdBlocked)
    {
        blocked = new HashSet<string>(StringComparer.Ordinal);
        holdBlocked = new HashSet<string>(StringComparer.Ordinal);
        foreach (string token in (value ?? "").Split(','))
        {
            string normalized = token.Trim();
            if (normalized.Length == 0)
            {
                continue;
            }
            if (normalized.EndsWith(":hold", StringComparison.Ordinal))
            {
                string target = normalized.Substring(0, normalized.Length - 5).Trim();
                if (target.Length > 0)
                {
                    holdBlocked.Add(target);
                }
            }
            else
            {
                blocked.Add(normalized);
            }
        }
        holdBlocked.ExceptWith(blocked);
    }

    private static long MonotonicMilliseconds()
    {
        long ticks = Stopwatch.GetTimestamp();
        long frequency = Stopwatch.Frequency;
        return (ticks / frequency) * 1000L + ((ticks % frequency) * 1000L) / frequency;
    }

    private static byte[] ReadAndRemoveSecret(string path)
    {
        try
        {
            return Convert.FromBase64String(File.ReadAllText(path).Trim());
        }
        finally
        {
            try
            {
                File.Delete(path);
            }
            catch
            {
            }
        }
    }

    private static void WriteAuthenticated(
        Stream stream,
        byte[] nonce,
        byte[] secret,
        string payload)
    {
        string line = payload + "\t" + Authenticate(nonce, secret, payload);
        byte[] bytes = Encoding.UTF8.GetBytes(line + "\n");
        stream.Write(bytes, 0, bytes.Length);
        stream.Flush();
    }

    private static string Authenticate(
        byte[] nonce,
        byte[] secret,
        string payload)
    {
        byte[] payloadBytes = Encoding.UTF8.GetBytes(payload);
        byte[] message = new byte[nonce.Length + 1 + payloadBytes.Length];
        Buffer.BlockCopy(nonce, 0, message, 0, nonce.Length);
        Buffer.BlockCopy(
            payloadBytes,
            0,
            message,
            nonce.Length + 1,
            payloadBytes.Length);
        using (HMACSHA256 hmac = new HMACSHA256(secret))
        {
            return HexEncode(hmac.ComputeHash(message));
        }
    }

    private static string ReadLine(Stream stream)
    {
        using (MemoryStream buffer = new MemoryStream())
        {
            while (buffer.Length <= MaximumLineBytes)
            {
                int value = stream.ReadByte();
                if (value < 0)
                {
                    throw new EndOfStreamException(
                        "remote-input host disconnected");
                }
                if (value == '\n')
                {
                    return Encoding.UTF8.GetString(buffer.ToArray()).TrimEnd('\r');
                }
                buffer.WriteByte((byte)value);
            }
        }
        throw new InvalidDataException("remote-input frame exceeds size limit");
    }

    private static void RequireIoctl(int descriptor, uint request, int value)
    {
        if (ioctl_integer(descriptor, request, value) != 0)
        {
            throw NativeError("ioctl 0x" + request.ToString("x"));
        }
    }

    private static void RequireWrite(int descriptor, byte[] buffer)
    {
        int count = write(descriptor, buffer, buffer.Length);
        if (count != buffer.Length)
        {
            throw NativeError(
                "write returned " + count + ", expected " + buffer.Length);
        }
    }

    private static Exception NativeError(string operation)
    {
        return new IOException(
            operation + " failed with errno " + Marshal.GetLastWin32Error());
    }

    private static void WriteFixedString(
        byte[] target,
        int offset,
        int length,
        string value)
    {
        byte[] source = Encoding.UTF8.GetBytes(value ?? "");
        Buffer.BlockCopy(source, 0, target, offset, Math.Min(source.Length, length - 1));
    }

    private static void WriteUInt16(byte[] target, int offset, ushort value)
    {
        byte[] bytes = BitConverter.GetBytes(value);
        Buffer.BlockCopy(bytes, 0, target, offset, bytes.Length);
    }

    private static void WriteInt32(byte[] target, int offset, int value)
    {
        byte[] bytes = BitConverter.GetBytes(value);
        Buffer.BlockCopy(bytes, 0, target, offset, bytes.Length);
    }

    private static ushort ParseHex16(string value)
    {
        return Convert.ToUInt16(value, 16);
    }

    private static string Base64(string value)
    {
        return Convert.ToBase64String(Encoding.UTF8.GetBytes(value ?? ""));
    }

    private static string EscapeJson(string value)
    {
        StringBuilder builder = new StringBuilder();
        foreach (char character in value ?? "")
        {
            switch (character)
            {
                case '"':
                case '\\':
                    builder.Append('\\').Append(character);
                    break;
                case '\n':
                    builder.Append("\\n");
                    break;
                case '\r':
                    builder.Append("\\r");
                    break;
                case '\t':
                    builder.Append("\\t");
                    break;
                default:
                    builder.Append(character);
                    break;
            }
        }
        return builder.ToString();
    }

    private static string HexEncode(byte[] bytes)
    {
        StringBuilder output = new StringBuilder(bytes.Length * 2);
        foreach (byte value in bytes)
        {
            output.Append(value.ToString("x2"));
        }
        return output.ToString();
    }

    private static byte[] HexDecode(string value)
    {
        if ((value.Length & 1) != 0)
        {
            throw new InvalidDataException("invalid hexadecimal length");
        }
        byte[] output = new byte[value.Length / 2];
        for (int index = 0; index < output.Length; index++)
        {
            output[index] = Convert.ToByte(value.Substring(index * 2, 2), 16);
        }
        return output;
    }
}
