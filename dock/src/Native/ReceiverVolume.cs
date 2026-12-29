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
        private readonly Efl.TaskCb _tick, _recover;
        private readonly Action<string> _log;
        // _timer runs at 60 ms only during a burst of keys and the first release burst.
        // _recoverTimer is one-shot, re-armed at the banners' NextCheck (backoff up to 60 s).
        private IntPtr _timer, _recoverTimer;
        private bool _retryLogged;

        // A previous launch may have used different options. Release both kinds
        // of pending requests before accepting any new one, without delaying Home.
        public static ReceiverVolume Start(ISourceControl control, Func<VolumePill> pill, Action<string> log,
            bool hdmi, bool bluetooth, bool optical)
        {
            var volume = new ReceiverVolume(control, pill, log, hdmi, bluetooth, optical);
            if (volume.Restoring) volume.RetryRelease();
            else if (!hdmi && !bluetooth && !optical) return null;
            return volume;
        }

        private ReceiverVolume(ISourceControl control, Func<VolumePill> pill, Action<string> log, bool hdmi, bool bluetooth, bool optical)
        {
            _log = log;
            _tick = Tick;
            _recover = RecoverTick;
            _hdmiBanners = new ReceiverBanners(control, Disabled, Marker);
            _volumeBanners = new ReceiverBanners(control, Disabled, VolumeOnlyMarker, volumeOnly: true);
            if (hdmi)
            {
                _hdmi = new ReceiverSession(_hdmiBanners, () => Task.Run(ReceiverReader.Read),
                    () => pill().Build(), f => pill().Show(f.Level, f.Muted), () => pill().Dismiss(), log);
            }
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

        private static ReceiverFeedback.DisplayBlock DisplayBlock()
        {
            try
            {
                // Voice Guide uses Samsung's volume announcements. Other menus may
                // also be suppressing banners on TVs that have the global setting.
                int all;
                if (Efl.elm_config_access_get() != 0) return ReceiverFeedback.DisplayBlock.Accessibility;
                if (Efl.vconf_get_int("memory/volume-app/banner_disable", out all) == 0 && all != 0)
                    return ReceiverFeedback.DisplayBlock.BannersDisabled;
                return ReceiverFeedback.DisplayBlock.None;
            }
            catch (Exception) { return ReceiverFeedback.DisplayBlock.Unknown; }
        }

        /// <summary>Voice Guide is on, or cannot be told: Samsung keeps the keys and its bar.</summary>
        public static bool VoiceGuide()
        {
            try { return Efl.elm_config_access_get() != 0; }
            catch (Exception) { return true; }
        }

        private static ReceiverFeedback.LocalRead HdmiLocal()
        {
            var block = DisplayBlock();
            return block == ReceiverFeedback.DisplayBlock.None ? ReceiverReader.ReadLocal()
                : new ReceiverFeedback.LocalRead { Block = block };
        }

        private static BluetoothSample BluetoothLocal()
        {
            if (DisplayBlock() != ReceiverFeedback.DisplayBlock.None) return default;
            return BluetoothOutput.Read(Sound.TryGetSpeakerSelection, Efl.vconf_get_int);
        }

        private static OpticalSample OpticalLocal()
        {
            if (DisplayBlock() != ReceiverFeedback.DisplayBlock.None) return default;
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
        public bool Key(int output, int direction, bool forwarded = false)
        {
            Route next = ForKey(output, direction);
            try
            {
                // Notice a late acknowledgement on the next key, even during a long backoff.
                if (Restoring && _timer == IntPtr.Zero) RetryRelease();
                if (!Restoring && _current != Route.None && _current != next) Stop();
                if (!Restoring && next != Route.None && (_current == Route.None || _current == next))
                {
                    _current = next;
                    double now = Efl.ecore_time_get();
                    switch (next)
                    {
                        case Route.Hdmi: _hdmi.Key(now, HdmiLocal(), forwarded); break;
                        case Route.Bluetooth: _bluetooth.Key(now, direction, BluetoothLocal()); break;
                        case Route.Optical: _optical.Key(now, direction, OpticalLocal()); break;
                    }
                    if (!AnyActive && !Owned)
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

        private bool Owned => _hdmiBanners.Owned || _volumeBanners.Owned;
        private bool Restoring => _hdmiBanners.Restoring || _volumeBanners.Restoring;
        private bool AnyActive => _hdmi?.Active == true || _bluetooth?.Active == true || _optical?.Active == true;

        // Called when the regular timer is not running. Either everything is released
        // (other outputs may start again) or a slow one-shot timer keeps retrying.
        private void Settle(double now)
        {
            if (!Owned)
            {
                if (_recoverTimer != IntPtr.Zero) { Efl.ecore_timer_del(_recoverTimer); _recoverTimer = IntPtr.Zero; }
                if (_retryLogged) { _retryLogged = false; _log("volume: receiver banners restored"); }
                if (!AnyActive) _current = Route.None;
                return;
            }
            if (!Restoring) return;
            if (!_retryLogged) { _retryLogged = true; _log("volume: receiver banner restoration unconfirmed, retrying"); }
            if (_timer != IntPtr.Zero || _recoverTimer != IntPtr.Zero) return;
            double next = Math.Min(_hdmiBanners.NextCheck, _volumeBanners.NextCheck);
            if (double.IsInfinity(next)) return;
            _recoverTimer = Efl.ecore_timer_add(Math.Max(0.05, next - now), _recover, IntPtr.Zero);
        }

        private byte RecoverTick(IntPtr data)
        {
            _recoverTimer = IntPtr.Zero;
            RetryRelease();
            return 0;
        }

        private void RetryRelease()
        {
            try
            {
                double now = Efl.ecore_time_get();
                // Only releases already owed: never end a claim a session is still showing.
                if (_hdmiBanners.Restoring) _hdmiBanners.Restore(now);
                if (_volumeBanners.Restoring) _volumeBanners.Restore(now);
                Settle(now);
            }
            catch (Exception ex) { _log("receiver restore: " + ex.Message); }
        }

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
                if (_timer == IntPtr.Zero) Settle(now);
                else if (!Owned) _current = Route.None;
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
                        if (_hdmi.Tick(now, _hdmi.Active ? HdmiLocal() : default)) return 1;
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
            try { Settle(Efl.ecore_time_get()); }
            catch (Exception ex) { _log("receiver restore: " + ex.Message); }
            return 0;
        }

        // Only at shutdown, outside the main loop. Bounded by the first
        // burst (about 0.75 s per marker): Restore returns false once it would back off.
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
