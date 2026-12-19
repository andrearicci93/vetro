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
        // The marker describes the recovery action, not the output. Keep the
        // existing path so older services also restore volume-only requests.
        private const string VolumeOnlyMarker = "/run/vetro-bluetooth-volume.pending";
        private readonly ReceiverSession _hdmi;
        private readonly BluetoothSession _bluetooth;
        private readonly OpticalSession _optical;
        private readonly ReceiverBanners _hdmiBanners, _volumeBanners;
        private enum Route { None, Hdmi, Bluetooth, Optical }
        private Route _current;
        private readonly Efl.TaskCb _tick;
        private readonly Action<string> _log;
        private IntPtr _timer;

        public ReceiverVolume(ISourceControl control, Func<VolumePill> pill, Action<string> log, bool hdmi, bool bluetooth, bool optical = false)
        {
            _log = log;
            _tick = Tick;
            if (hdmi)
            {
                _hdmiBanners = new ReceiverBanners(control, Disabled, Marker);
                _hdmi = new ReceiverSession(_hdmiBanners, () => Task.Run(ReceiverReader.Read),
                    () => pill().Build(), f => pill().Show(f.Level, f.Muted), () => pill().Dismiss(), log);
            }
            if (bluetooth || optical)
                _volumeBanners = new ReceiverBanners(control, Disabled, VolumeOnlyMarker, volumeOnly: true);
            if (bluetooth)
                _bluetooth = new BluetoothSession(_volumeBanners, () => Task.Run(AudioOutputs.SingleConnectedSpeaker),
                    () => pill().Build(), level => pill().Show(level, false), () => pill().Dismiss(), log);
            if (optical)
                _optical = new OpticalSession(_volumeBanners, () => pill().Build(),
                    level => pill().Show(level, false), direction => pill().ShowDirection(direction), () => pill().Dismiss(), log);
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

        private static OpticalSample OpticalLocal()
        {
            if (!CanShow()) return default;
            return OpticalOutput.Read(Sound.TryGetSpeakerSelection, Efl.vconf_get_int);
        }

        private Route ForKey(int output, int direction)
        {
            if (_hdmi != null && output == ReceiverFeedback.SpeakerReceiver) return Route.Hdmi;
            if (direction == 0) return Route.None;
            if (_bluetooth != null && output == Sound.SpeakerBluetooth) return Route.Bluetooth;
            if (_optical != null && output == OpticalOutput.Speaker) return Route.Optical;
            return Route.None;
        }

        // Only the current session drives its banner request, including retries.
        // Another output must wait until the previous release is acknowledged.
        public bool Key(int output, int direction)
        {
            Route next = ForKey(output, direction);
            try
            {
                if (_current != Route.None && _current != next) Stop();
                if (next != Route.None && (_current == Route.None || _current == next))
                {
                    _current = next;
                    double now = Efl.ecore_time_get();
                    switch (next)
                    {
                        case Route.Hdmi: _hdmi.Key(now, CanShow() ? ReceiverReader.ReadLocal() : default); break;
                        case Route.Bluetooth: _bluetooth.Key(now, direction, BluetoothLocal()); break;
                        case Route.Optical: _optical.Key(now, direction, OpticalLocal()); break;
                    }
                    if (_hdmi?.Active != true && _bluetooth?.Active != true && _optical?.Active != true && !Owned)
                        _current = Route.None;
                    else if (_timer == IntPtr.Zero)
                    {
                        _timer = Efl.ecore_timer_add(0.06, _tick, IntPtr.Zero);
                        if (_timer == IntPtr.Zero) Stop();
                    }
                }
            }
            catch (Exception ex) { _log("receiver key: " + ex.Message); Stop(); }
            // Even when feedback is unavailable, the TV master cannot stand in
            // for the selected external device if key forwarding fails.
            return next == Route.Hdmi || (_bluetooth != null && OutputPickerModel.IsBluetoothSelection(output))
                || (_optical != null && OutputPickerModel.IsOpticalSelection(output));
        }

        private bool Owned => _hdmiBanners?.Owned == true || _volumeBanners?.Owned == true;

        public void Stop()
        {
            try
            {
                double now = Efl.ecore_time_get();
                switch (_current)
                {
                    case Route.Hdmi: _hdmi.Stop(now); break;
                    case Route.Bluetooth: _bluetooth.Stop(now); break;
                    case Route.Optical: _optical.Stop(now); break;
                }
                if (!Owned) _current = Route.None;
            }
            catch (Exception ex) { _log("receiver stop: " + ex.Message); }
        }

        private byte Tick(IntPtr data)
        {
            try
            {
                double now = Efl.ecore_time_get();
                switch (_current)
                {
                    case Route.Hdmi:
                        if (_hdmi.Tick(now, _hdmi.Active && CanShow() ? ReceiverReader.ReadLocal() : default)) return 1;
                        break;
                    case Route.Bluetooth:
                        if (_bluetooth.Tick(now, _bluetooth.Active ? BluetoothLocal() : default)) return 1;
                        break;
                    case Route.Optical:
                        if (_optical.Tick(now, _optical.Active ? OpticalLocal() : default)) return 1;
                        break;
                }
            }
            catch (Exception ex)
            {
                _log("receiver feedback: " + ex.Message);
                Stop();
                return 1;
            }
            _timer = IntPtr.Zero;
            if (Owned) _log("volume: receiver banner restoration unconfirmed");
            else _current = Route.None;
            return 0;
        }

        // Only at startup or shutdown, outside the main loop.
        public static bool Recover(ISourceControl control)
        {
            return Recover(control, Marker, false) & Recover(control, VolumeOnlyMarker, true);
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
