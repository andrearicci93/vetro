namespace Launcher.Core
{
    /// <summary>
    /// Vetro's volume bar while the sound is on Bluetooth. The level stays with Samsung: Bluetooth headphones and speakers follow the level
    /// Samsung sends them (OutputPickerModel.VetroSetsLevel), so the key still goes back to Samsung. Only Samsung's bar is kept away, and Vetro
    /// draws its own with Samsung's Bluetooth level.
    /// Read on a U8000F (Tizen 10) with an Echo Dot on 2026-12-18: connectivity-common-daemon takes the key, sends the AVRCP absolute volume,
    /// writes the level (0..100) to <see cref="LevelKey"/> once the speaker answers, and launches org.tizen.volume-app, which draws nothing
    /// while <see cref="BannerKey"/> is not 0. With the key at 1 the Echo Dot followed every press and no bar was drawn. Setting the level
    /// through AVRCP directly does not work: the daemon reads the speaker's answer as "remote device change its volume byself" and draws
    /// its bar anyway. Pure, so it is tested without a TV.
    /// </summary>
    internal static class BluetoothVolume
    {
        /// <summary>Samsung's Bluetooth level, 0..100 (a memory key: gone at reboot, written again by the daemon).</summary>
        public const string LevelKey = "memory/menu/network/screenmirroring/get_volume_level_bt";
        /// <summary>org.tizen.volume-app draws no banner while this is not 0 (BannerControl::CheckDisableMap; a memory key, 0 at boot).</summary>
        public const string BannerKey = "memory/volume-app/banner_disable";
        /// <summary>Samsung's bar is given back this long after the last Vol press: its banner opens within 0.1 s of the key, and again
        /// when the speaker answers with another level.</summary>
        public const double BannerHoldSeconds = 1.5;
        /// <summary>The bar first shows the level Samsung is about to set; this long after the press it shows the level Samsung wrote.</summary>
        public const double RereadSeconds = 0.3;
        /// <summary>A press this soon after the last one steps from the level the bar shows: Samsung may not have written the last one yet.</summary>
        public const double RepeatSeconds = 0.5;
        /// <summary>Present while Vetro holds <see cref="BannerKey"/> at 1. A launcher killed in the hold leaves it, and the next start puts
        /// Samsung's bar back (<see cref="LeftHeld"/>): without it the key stayed at 1, every volume and mute banner off, until a reboot.
        /// /tmp, like the key, is empty after a reboot.</summary>
        public const string HoldMarker = "/tmp/vetro-volume-banner.held";

        /// <summary>At start: Samsung's bar goes back to 0 only when an earlier launcher left the marker and the key still reads 1, so a
        /// banner another app turned off is left alone.</summary>
        public static bool LeftHeld(bool marker, bool keyRead, int key)
        {
            return marker && keyRead && key == 1;
        }

        /// <summary>Vetro keeps Samsung's bar away for this press: Vol up or down (mute keeps Samsung's banner) with the sound on Bluetooth and
        /// Samsung's Bluetooth level readable (older firmware may not write it: then Samsung's bar shows, as before).</summary>
        public static bool Applies(int selection, bool mute, bool levelKnown)
        {
            return OutputPickerModel.IsBluetoothSelection(selection) && !mute && levelKnown;
        }

        /// <summary>The level the bar shows right after the press: Samsung moves one step from the level it has (or from the level the bar
        /// showed, for a press within <see cref="RepeatSeconds"/> of the last).</summary>
        public static int Predicted(int read, int lastShown, double sinceLastPress, int dir)
        {
            int from = lastShown >= 0 && sinceLastPress >= 0 && sinceLastPress < RepeatSeconds ? lastShown : read;
            return VolumeModel.Next(from, dir, 1);
        }
    }

    /// <summary>Whether Vetro set <see cref="BluetoothVolume.BannerKey"/>: it is only put back when Vetro set it, so a banner another app turned
    /// off stays off.</summary>
    internal sealed class BannerHold
    {
        private bool _ours;

        public bool Held { get { return _ours; } }

        /// <summary>True when the key should be set to 1 now: it reads 0 and Vetro does not hold it already.</summary>
        public bool Take(int current)
        {
            if (_ours || current != 0) return false;
            _ours = true;
            return true;
        }

        /// <summary>The key could not be set: Vetro does not hold it.</summary>
        public void Failed() { _ours = false; }

        /// <summary>True when the key should be put back to 0 now: Vetro set it.</summary>
        public bool Release()
        {
            if (!_ours) return false;
            _ours = false;
            return true;
        }
    }
}
