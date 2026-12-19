using System;
using System.Diagnostics;
using System.IO;
using System.Threading;
using System.Threading.Tasks;
using Launcher.Core;
using Launcher.Ui;

namespace Launcher.Native
{
    internal sealed class ReceiverVolume
    {
        // Volatile, like the banner state. The service checks the same path after stopping the dock.
        private const string Marker = "/run/vetro-receiver-volume.pending";
        private readonly ReceiverSession _session;
        private readonly Efl.TaskCb _tick;
        private readonly Action<string> _log;
        private IntPtr _timer;

        public ReceiverVolume(ISourceControl control, Func<VolumePill> pill, Action<string> log)
        {
            _log = log;
            _tick = Tick;
            _session = new ReceiverSession(new ReceiverBanners(control, Disabled, Marker),
                () => Task.Run(ReceiverReader.Read), () => pill().Build(),
                f => pill().Show(f.Level, f.Muted), () => pill().Dismiss(), log);
        }

        private static int Disabled()
        {
            int bits;
            try { return Efl.vconf_get_int("memory/volume-app/disabled_state", out bits) == 0 ? bits : -1; }
            catch (Exception) { return -1; }
        }

        private static ReceiverFeedback.LocalRead Local()
        {
            try
            {
                // Voice Guide uses Samsung's volume announcements. Other menus may
                // also be suppressing banners on TVs that have the global setting.
                int all;
                if (Efl.elm_config_access_get() == 0 &&
                    (Efl.vconf_get_int("memory/volume-app/banner_disable", out all) != 0 || all == 0))
                    return ReceiverReader.ReadLocal();
            }
            catch (Exception) { }
            return default;
        }

        // Capture the baseline before Samsung receives the key. Never wait here for HDMI.
        public void Key()
        {
            try
            {
                _session.Key(Efl.ecore_time_get(), Local());
                if (_session.Active && _timer == IntPtr.Zero)
                {
                    _timer = Efl.ecore_timer_add(0.06, _tick, IntPtr.Zero);
                    if (_timer == IntPtr.Zero) Stop();
                }
            }
            catch (Exception ex) { _log("receiver key: " + ex.Message); Stop(); }
        }

        public void Stop()
        {
            try { _session.Stop(Efl.ecore_time_get()); }
            catch (Exception ex) { _log("receiver stop: " + ex.Message); }
        }

        private byte Tick(IntPtr data)
        {
            try
            {
                if (_session.Tick(Efl.ecore_time_get(), _session.Active ? Local() : default)) return 1;
            }
            catch (Exception ex)
            {
                _log("receiver feedback: " + ex.Message);
                Stop();
                return 1;
            }
            _timer = IntPtr.Zero;
            if (File.Exists(Marker)) _log("volume: receiver banner restoration unconfirmed");
            return 0;
        }

        // Only at startup or shutdown, outside the main loop.
        public static bool Recover(ISourceControl control)
        {
            if (!File.Exists(Marker)) return true;
            var banners = new ReceiverBanners(control, Disabled, Marker);
            var clock = Stopwatch.StartNew();
            while (banners.Restore(clock.Elapsed.TotalSeconds)) Thread.Sleep(50);
            return !banners.Owned;
        }
    }
}
