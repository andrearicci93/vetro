using System;
using System.Collections.Generic;

namespace Launcher.Core
{
    internal static class BluetoothOutput
    {
        private const string Prefix = "memory/menu/network/screenmirroring/";
        internal delegate bool ReadSelection(out int selection);
        internal delegate int ReadInt(string key, out int value);

        // Some output lists fold dual audio into Bluetooth. Require the stored
        // route and the sound manager to agree before trusting the shared level.
        internal static BluetoothSample Read(ReadSelection selection, ReadInt read)
        {
            try
            {
                var sample = new BluetoothSample();
                int stored;
                if (selection(out sample.Selection) && sample.Selection == 5 &&
                    read("file/private/sound/feature/SpeakerSelection", out stored) == 0 && stored == sample.Selection &&
                    read(Prefix + "volume_support_bt", out sample.Support) == 0 &&
                    read(Prefix + "get_volume_level_bt", out sample.Level) == 0 &&
                    read(Prefix + "get_volume_mute_bt", out sample.Mute) == 0 && sample.Usable())
                    return sample;
            }
            catch (Exception) { }
            return default;
        }

        // Do not infer the active device from the order of the output picker.
        // An unknown device class could be a second speaker. Ignore known non-audio devices.
        internal static string SingleSpeaker(IEnumerable<BondedDevice> devices)
        {
            string address = null;
            foreach (var device in devices)
            {
                if (device == null) return null;
                if (!device.Connected || (device.MajorClass != 4 && device.MajorClass != 0)) continue;
                if (address != null || device.MajorClass == 0 || string.IsNullOrWhiteSpace(device.Address)) return null;
                address = device.Address;
            }
            return address;
        }
    }
}
