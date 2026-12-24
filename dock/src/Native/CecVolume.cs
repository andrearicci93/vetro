using System;
using System.IO;
using Launcher.Core;

namespace Launcher.Native
{
    /// <summary>
    /// A receiver on HDMI, driven the way Samsung's volume app drives it but without that app's bar: the Vol keys go straight to the
    /// HDMI-CEC service, and the level the receiver reports back is read from the service's memory (<see cref="CecStateLayout"/>). The
    /// dock runs as root, which may read /proc/&lt;pid&gt;/mem. Everything here fails closed: when the service, its layout or a sane value is
    /// missing, the caller passes Vol to Samsung as before.
    /// </summary>
    internal sealed class CecVolume
    {
        private const string Service = "hdmicec-service";
        private readonly Action<string> _log;
        private readonly ProcFile _proc = new ProcFile();
        private int _pid, _badPid;   // _badPid: a run of the service whose binary was refused, not read again
        private uint _volumeAt, _muteAt;
        private string _refused;

        public CecVolume(Action<string> log) { _log = log; }

        /// <summary>Why the level cannot be read on this TV, once worked out (null: it can, or it was not tried yet).</summary>
        public string Refused { get { return _refused; } }

        /// <summary>
        /// The level (0-100) and mute state the receiver last reported. The layout is worked out once per run of the service: a service
        /// started again (a new pid) is looked at again.
        /// </summary>
        public bool TryRead(out int level, out bool muted)
        {
            level = 0; muted = false;
            int pid = FindPid();
            if (pid <= 0) { Refuse("the HDMI-CEC service is not running"); return false; }
            if (pid == _badPid || (pid != _pid && !Resolve(pid))) return false;
            byte[] v = ReadMemory(pid, _volumeAt, 4), m = ReadMemory(pid, _muteAt, 1);
            if (v == null || m == null) { Forget("its memory cannot be read"); return false; }
            int value = BitConverter.ToInt32(v, 0);
            if (value < 0 || value > 100 || m[0] > 1) { Forget("an unexpected value (" + value + ", " + m[0] + ")"); return false; }
            level = value; muted = m[0] == 1;
            return true;
        }

        /// <summary>
        /// Presses and releases a Vol key at the service, as Samsung's volume app does (D-Bus, the volume app's own channel): the service
        /// sends it over HDMI-CEC and the receiver reports its new level. The service wants a real time (ms since boot) and a short press.
        /// Started in the background; one press at a time (see <see cref="CecPresses"/>).
        /// </summary>
        public static int SendKey(string native)
        {
            string send = "busctl call org.tizen.tv.hdmicec /org/tizen/volumeapp/CommunicationChannel/cec org.tizen.volumeapp.DbusCommunication Send " +
                "\"a(ss)\" 4 key " + native + " type $1 device SR time $(awk '{printf \"%d\", $1*1000}' /proc/uptime) >/dev/null 2>&1";
            string line = "k() { " + send + "; }; k pressed; sleep 0.09; k released";
            return Libc.system("( " + line + " ) </dev/null >/dev/null 2>&1 &");
        }

        private bool Resolve(int pid)
        {
            _pid = 0;
            byte[] image;
            try { image = File.ReadAllBytes("/proc/" + pid + "/exe"); }
            catch (Exception ex) { Refuse("its binary cannot be read (" + ex.Message + ")"); return false; }
            uint vol, mute; string why;
            if (!CecStateLayout.Resolve(image, out vol, out mute, out why)) { _badPid = pid; Refuse(why); return false; }
            _pid = pid; _volumeAt = vol; _muteAt = mute; _refused = null;
            _log("receiver: level read from " + Service + " pid " + pid + " at 0x" + vol.ToString("x") + ", mute at 0x" + mute.ToString("x"));
            return true;
        }

        private void Forget(string why) { _pid = 0; Refuse(why); }

        private void Refuse(string why)
        {
            if (why == _refused) return;
            _refused = why;
            _log("receiver: the receiver's level cannot be read: " + why + "; Vol goes to Samsung");
        }

        private int FindPid()
        {
            foreach (int known in new[] { _pid, _badPid })
                if (known > 0 && _proc.ReadText("/proc/" + known + "/comm").Trim() == Service) return known;
            try
            {
                foreach (string dir in Directory.GetDirectories("/proc"))
                {
                    string name = Path.GetFileName(dir);
                    int pid;
                    if (name.Length == 0 || name[0] < '0' || name[0] > '9' || !int.TryParse(name, out pid)) continue;
                    if (_proc.ReadText(dir + "/comm").Trim() == Service) return pid;
                }
            }
            catch (Exception) { }
            return 0;
        }

        private static byte[] ReadMemory(int pid, uint address, int count)
        {
            try
            {
                using (var s = new FileStream("/proc/" + pid + "/mem", FileMode.Open, FileAccess.Read, FileShare.ReadWrite, 1))
                {
                    s.Seek(address, SeekOrigin.Begin);
                    byte[] b = new byte[count];
                    int got = 0;
                    while (got < count) { int n = s.Read(b, got, count - got); if (n <= 0) return null; got += n; }
                    return b;
                }
            }
            catch (Exception) { return null; }
        }
    }

    /// <summary>
    /// Samsung's volume bar and mute icon (the volume app's "volume" and "mute" banners) switched off and on again. The volume app takes a `disable` / `enable`
    /// request of two strings: the banner, then who asks; it keeps the banner off for that caller until asked again or until it starts
    /// again (so the request is made again before each key). The caller has to look like a system app (its name holds "org.tizen." or
    /// "com.samsung."). While the banner is off a receiver on HDMI shows no Samsung bar, and Samsung's own Vol on the TV speakers shows none
    /// either, which is why it is switched back on before Vol goes to Samsung for any other output, and when the option or the launcher stops.
    /// </summary>
    internal static class SamsungVolumeBanner
    {
        private const string App = "org.tizen.volume-app", Caller = "org.tizen.vetro", Operation = "http://tizen.org/appcontrol/operation/default";
        // One request names one banner: Vol shows "volume", Mute shows "mute" (Q80A, 2026-12-13: with only "volume" off, Mute still drew Samsung's icon).
        private static readonly string[] Banners = { "volume", "mute" };

        public static bool Send(bool off)
        {
            bool ok = true;
            foreach (string banner in Banners) ok &= Send(off, banner);
            return ok;
        }

        private static bool Send(bool off, string banner)
        {
            IntPtr ac;
            if (Efl.app_control_create(out ac) != 0) return false;
            try
            {
                Efl.app_control_set_app_id(ac, App);
                Efl.app_control_set_operation(ac, Operation);
                if (Efl.app_control_add_extra_data_array(ac, off ? "disable" : "enable", new[] { banner, Caller }, 2) != 0) return false;
                return Efl.app_control_send_launch_request(ac, IntPtr.Zero, IntPtr.Zero) == 0;
            }
            catch (Exception) { return false; }
            finally { Efl.app_control_destroy(ac); }
        }
    }
}
