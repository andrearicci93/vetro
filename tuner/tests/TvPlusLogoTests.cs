using System.Collections.Generic;
using Tuner.Core;

internal static partial class Tests
{
    // TV Plus (virtual) channels' logos: the channel list carries the address (OnTVJsonMeta), the slive daemon saves the picture
    // under its own name in its tvplus folder.
    private static void TvPlusLogoTests()
    {
        const string meta = "{\"adtimer\":\"Y\",\"genre\":{\"id\":\"CHG002\",\"name\":\"Entertainment\"},"
            + "\"logo_url\":\"https://tvpnlogopeu.samsungcloud.tv/platform/image/sourcelogo/vc/%02d/DEAJ3200004UF_20260210T035718.png\","
            + "\"provider_id\":\"USQU352137A\",\"service_id\":\"DEAJ3200004UF\",\"srv_major\":\"4170\"}";
        Check(TvPlusLogo.LogoUrl(meta) == "https://tvpnlogopeu.samsungcloud.tv/platform/image/sourcelogo/vc/%02d/DEAJ3200004UF_20260210T035718.png", "tvplus logo: the address out of the channel's metadata");
        Check(TvPlusLogo.LogoUrl("") == "" && TvPlusLogo.LogoUrl(null) == "", "tvplus logo: no metadata, no address");
        Check(TvPlusLogo.LogoUrl("not json") == "" && TvPlusLogo.LogoUrl("{}") == "", "tvplus logo: a column without an address is empty, not a throw");

        Check(TvPlusLogo.CacheFile(TvPlusLogo.LogoUrl(meta)) == "180x180_DEAJ3200004UF_20260210T035718.png", "tvplus logo: the file name the TV saves (180x180_ and the file of the address)");
        Check(TvPlusLogo.CacheFile("https://host/a/b/DE1000001CT_20250805T005041.png?x=1") == "180x180_DE1000001CT_20250805T005041.png", "tvplus logo: the query string does not reach the file name");
        Check(TvPlusLogo.CacheFile("") == null && TvPlusLogo.CacheFile(null) == null && TvPlusLogo.CacheFile("https://host/") == null, "tvplus logo: no address, no file name");
        Check(TvPlusLogo.CacheFile("https://host/a/bad name.png") == null && TvPlusLogo.CacheFile("https://host/a/..\\x.png") == null, "tvplus logo: a name with spaces or a backslash is refused");

        var index = new LogoIndex(new LogoRow[0], new KeyValuePair<ulong, string>[0]);
        Check(!index.Any, "tvplus logo: nothing to look up is not available");
        index.TvPlus = 1;
        Check(index.Any, "tvplus logo: a TV Plus channel with a logo address makes the logos available");
        Check(index.UrlFor(new Channel { Id = 1, Virtual = true }) == null, "tvplus logo: the gallery lookup stays for antenna channels (no row, no url)");
    }
}
