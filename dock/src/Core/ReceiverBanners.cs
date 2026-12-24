using System;
using System.IO;

namespace Launcher.Core
{
    // Request only the banners the current output can replace. Do not write the TV's
    // global banner setting: other panels use it and it also affects the key guide.
    internal sealed class ReceiverBanners
    {
        private readonly ISourceControl _control;
        private readonly Func<int> _read;
        private readonly string _pending;
        private readonly int _mask;
        private readonly string _names;
        private double _deadline, _retryAt, _backoff;
        private int _attempts;
        private bool _restoring, _confirmed, _enableSent, _slow, _verify;

        // A short burst first, then one request per step: 1, 2, 4 ... 60 s apart.
        public const int BurstAttempts = 3;
        public const double BurstSeconds = 0.25, VerifySeconds = 0.3, FirstBackoff = 1, MaxBackoff = 60;

        public ReceiverBanners(ISourceControl control, Func<int> read, string pending, bool volumeOnly = false)
        {
            _control = control;
            _read = read;
            _pending = pending;
            // Mute is bit 0, volume bit 1. Bluetooth and optical leave mute to Samsung.
            _mask = volumeOnly ? 2 : 3;
            _names = volumeOnly ? "volume" : "mute|volume";
            Owned = File.Exists(pending);
            // A marker left by a killed instance is a release still owed: restore
            // before any new claim, and never treat it as a claim in progress.
            _restoring = Owned;
        }

        public bool Owned { get; private set; }
        public bool Restoring { get { return Owned && _restoring; } }
        // Past the burst: the caller's regular timer may stop, a slow one calls back.
        public bool Waiting { get { return Owned && _restoring && _slow; } }

        // When Restore next has work to do. Infinity when nothing is owed.
        public double NextCheck
        {
            get
            {
                return Owned && _restoring ? _retryAt : double.PositiveInfinity;
            }
        }

        private bool Send(bool enable)
        {
            IntPtr handle;
            try
            {
                if (_control.Create(out handle) != 0 || handle == IntPtr.Zero) return false;
                try
                {
                    return _control.SetAppId(handle, "org.tizen.volume-app") == 0 &&
                        _control.AddData(handle, enable ? "enable" : "disable", _names) == 0 &&
                        _control.AddData(handle, "called_app", "vetrotvapp.svc") == 0 &&
                        _control.Send(handle) == 0;
                }
                finally
                {
                    // Cleanup failure cannot undo an accepted request.
                    try { _control.Destroy(handle); } catch (Exception) { }
                }
            }
            catch (Exception) { return false; }
        }

        // Capture the only initial state we know how to restore. Leave any existing
        // volume/mute claim alone. A kill between sending and reading needs recovery too.
        public bool Begin(double now)
        {
            if (Owned) return false;
            int bits = _read();
            if (bits < 0 || (bits & _mask) != 0) return false;
            try { using (File.Open(_pending, FileMode.CreateNew, FileAccess.Write)) { } }
            catch (Exception) { return false; }
            Owned = true;
            _restoring = _confirmed = _enableSent = _slow = _verify = false;
            _attempts = 0;
            _deadline = now + 0.45;
            if (Send(false)) return true;
            // No accepted request. Never enable someone else's banners on a send error.
            Forget();
            return false;
        }

        private void Forget()
        {
            try { File.Delete(_pending); } catch (Exception) { }
            Owned = false;
            _restoring = _slow = _verify = false;
        }

        // Clear bits count only after an accepted enable: another app may clear them too.
        private bool Released()
        {
            if (!_enableSent) return false;
            int bits = _read();
            return bits >= 0 && (bits & _mask) == 0;
        }

        // AppControl dispatch is asynchronous. Do not show the replacement until
        // all requested bits are visible. A lost acknowledgement ends this attempt.
        public bool Ready(double now)
        {
            if (!Owned || _restoring) return false;
            int bits = _read();
            if ((_confirmed || now < _deadline) && bits >= 0 && (bits & _mask) == _mask)
            {
                _confirmed = true;
                return true;
            }
            if (_confirmed || bits < 0 || now >= _deadline) Restore(now);
            return false;
        }

        // True while the caller's regular timer must keep calling: the first burst
        // of BurstAttempts requests. After that the release stays owed (Owned, marker
        // kept for the next start and the service's stop helper) and Restore returns
        // false: the caller calls again at NextCheck, with growing delays, so a volume
        // app that was busy or restarting is still restored during the session.
        public bool Restore(double now)
        {
            if (!Owned) return false;
            if (_restoring)
            {
                if (_slow)
                {
                    // Cheap readback on every call: a key press notices a late acknowledgement.
                    if (Released()) { Forget(); return false; }
                    if (now < _retryAt) return false;
                    if (_verify)
                    {
                        _verify = false;
                        _retryAt = now + _backoff;
                        _backoff = Math.Min(_backoff * 2, MaxBackoff);
                        return false;
                    }
                    if (Send(true)) _enableSent = true;
                    _verify = true;
                    _retryAt = now + VerifySeconds;
                    return false;
                }
                if (now < _retryAt) return true;
                if (Released()) { Forget(); return false; }
                if (_attempts >= BurstAttempts)
                {
                    _slow = true;
                    _verify = false;
                    _retryAt = now + FirstBackoff;
                    _backoff = Math.Min(FirstBackoff * 2, MaxBackoff);
                    return false;
                }
            }
            _restoring = true;
            _attempts++;
            if (Send(true)) _enableSent = true;
            _retryAt = now + BurstSeconds;
            return true;
        }
    }
}
