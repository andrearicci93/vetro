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
        private const string BluetoothMarker = "/run/vetro-bluetooth-volume.pending";
        private readonly ReceiverSession _hdmi;
        private readonly BluetoothSession _bluetooth;
        private readonly ReceiverBanners _hdmiBanners, _bluetoothBanners;
        private readonly Efl.TaskCb _tick;
        private readonly Action<string> _log;
        private IntPtr _timer;

        public ReceiverVolume(ISourceControl control, Func<VolumePill> pill, Action<string> log, bool hdmi, bool bluetooth)
        {
            _log = log;
            _tick = Tick;
            if (hdmi)
            {
                _hdmiBanners = new ReceiverBanners(control, Disabled, Marker);
                _hdmi = new ReceiverSession(_hdmiBanners, () => Task.Run(ReceiverReader.Read),
                    () => pill().Build(), f => pill().Show(f.Level, f.Muted), () => pill().Dismiss(), log);
            }
            if (bluetooth)
            {
                _bluetoothBanners = new ReceiverBanners(control, Disabled, BluetoothMarker, volumeOnly: true);
                _bluetooth = new BluetoothSession(_bluetoothBanners, () => Task.Run(AudioOutputs.SingleConnectedSpeaker),
                    () => pill().Build(), level => pill().Show(level, false), () => pill().Dismiss(), log);
            }
        }

        private static int Disabled()
        {
            int bits;
            try { return Efl.vconf_get_int("memory/volume-app/disabled_state", out bits) == 0 ? bits : -1; }
            catch (Exception) { return -1; }
        }

        private static bool CanShow()
        {
            try
            {
                // Voice Guide uses Samsung's volume announcements. Other menus may
                // also be suppressing banners on TVs that have the global setting.
                int all;
                return Efl.elm_config_access_get() == 0 &&
                    (Efl.vconf_get_int("memory/volume-app/banner_disable", out all) != 0 || all == 0);
            }
            catch (Exception) { return false; }
        }

        private static BluetoothSample BluetoothLocal()
        {
            if (!CanShow()) return default;
            return BluetoothOutput.Read(Sound.TryGetSpeakerSelection, Efl.vconf_get_int);
        }

        // True also on a failed read for an opted-in output. A failed key handoff
        // must never start adjusting the TV master in place of that device.
        public bool Key(int output, int direction)
        {
            bool hdmi = _hdmi != null && output == ReceiverFeedback.SpeakerReceiver;
            bool bluetooth = _bluetooth != null && output == Sound.SpeakerBluetooth && direction != 0;
            try
            {
                double now = Efl.ecore_time_get();
                if (!hdmi && _hdmi?.Active == true) _hdmi.Stop(now);
                if (!bluetooth && _bluetooth?.Active == true) _bluetooth.Stop(now);
                // Both requests use the same caller. Do not start a new one
                // while the previous output still has a release in flight.
                if (hdmi && _bluetoothBanners?.Owned != true)
                    _hdmi.Key(now, CanShow() ? ReceiverReader.ReadLocal() : default);
                if (bluetooth && _hdmiBanners?.Owned != true)
                    _bluetooth.Key(now, direction, BluetoothLocal());
                if ((_hdmi?.Active == true || _bluetooth?.Active == true) && _timer == IntPtr.Zero)
                {
                    _timer = Efl.ecore_timer_add(0.06, _tick, IntPtr.Zero);
                    if (_timer == IntPtr.Zero) Stop();
                }
            }
            catch (Exception ex) { _log("receiver key: " + ex.Message); Stop(); }
            return hdmi || (_bluetooth != null && OutputPickerModel.IsBluetoothSelection(output));
        }

        public void Stop()
        {
            try
            {
                double now = Efl.ecore_time_get();
                _hdmi?.Stop(now);
                _bluetooth?.Stop(now);
            }
            catch (Exception ex) { _log("receiver stop: " + ex.Message); }
        }

        private byte Tick(IntPtr data)
        {
            try
            {
                double now = Efl.ecore_time_get();
                bool running = _hdmi != null && _hdmi.Tick(now, _hdmi.Active && CanShow() ? ReceiverReader.ReadLocal() : default);
                if (_bluetooth != null) running |= _bluetooth.Tick(now, _bluetooth.Active ? BluetoothLocal() : default);
                if (running) return 1;
            }
            catch (Exception ex)
            {
                _log("receiver feedback: " + ex.Message);
                Stop();
                return 1;
            }
            _timer = IntPtr.Zero;
            if (File.Exists(Marker) || File.Exists(BluetoothMarker)) _log("volume: receiver banner restoration unconfirmed");
            return 0;
        }

        // Only at startup or shutdown, outside the main loop.
        public static bool Recover(ISourceControl control)
        {
            return Recover(control, Marker, false) & Recover(control, BluetoothMarker, true);
        }

        private static bool Recover(ISourceControl control, string marker, bool volumeOnly)
        {
            if (!File.Exists(marker)) return true;
            var banners = new ReceiverBanners(control, Disabled, marker, volumeOnly);
            var clock = Stopwatch.StartNew();
            while (banners.Restore(clock.Elapsed.TotalSeconds)) Thread.Sleep(50);
            return !banners.Owned;
        }
    }
}
