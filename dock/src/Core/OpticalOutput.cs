using System;

namespace Launcher.Core
{
    internal static class OpticalOutput
    {
        public const int Speaker = 1;
        private const string Prefix = "memory/menu/network/screenmirroring/";
        private const string Status = "memory/org.tizen.bt-settings-external-controller/ext_bt_spp_spdif_status";

        // The level keys can outlive a controller connection. Reject a mixed
        // snapshot across a reconnect or a change to a combined output.
        internal static OpticalSample Read(ReadSelection selection, ReadInt read)
        {
            try
            {
                var sample = new OpticalSample();
                int stored, status;
                if (!selection(out sample.Selection) || sample.Selection != Speaker ||
                    read(Status, out sample.Status) != 0 ||
                    read(Prefix + "volume_support_optical", out sample.Support) != 0) return default;

                if (sample.Status == 0 && sample.Support == 0)
                {
                    if (read("memory/tv-viewer/ext_volume", out sample.External) != 0) return default;
                }
                else if (sample.Status == 2 && (sample.Support == 13 || sample.Support == 15))
                {
                    if (read(Prefix + "get_volume_level_optical", out sample.Level) != 0 ||
                        read(Prefix + "get_volume_mute_optical", out sample.Mute) != 0) return default;
                }
                else return default;

                if (read(Status, out status) == 0 && status == sample.Status &&
                    read("file/private/sound/feature/SpeakerSelection", out stored) == 0 && stored == Speaker)
                    return sample;
            }
            catch (Exception) { }
            return default;
        }
    }
}
