using System;
using System.Globalization;
using System.Text;

namespace Launcher.Core
{
    // The guard may close several Home windows, but choosing Home must retire every pending kill.
    internal static class HomeGuard
    {
        public static string[] Parse(string value)
        {
            if (value == null) return null;
            string[] ids = value.Split(',');
            return ids.Length > 0 && Array.TrueForAll(ids, Catalog.ValidAppId) ? ids : null;
        }

        public static bool ShouldCancel(string[] ids, string appId)
        {
            return ids != null && appId != null &&
                (Array.IndexOf(ids, appId) >= 0 || appId == "com.samsung.tv.coba.newhome");
        }

        public static string Command(string[] ids, string file, int generation)
        {
            if (ids == null || ids.Length == 0 || !Array.TrueForAll(ids, Catalog.ValidAppId))
                throw new ArgumentException("Invalid Home app ids");
            string quotedFile = "'" + file.Replace("'", "'\"'\"'") + "'";
            string gen = generation.ToString(CultureInfo.InvariantCulture);
            var command = new StringBuilder("(");
            foreach (string gap in new[] { "0.15", "0.3", "0.45", "0.7", "1.2" })
            {
                command.Append(" sleep ").Append(gap).Append(';');
                foreach (string id in ids)
                    command.Append(" [ \"$(cat ").Append(quotedFile).Append(")\" = ").Append(gen)
                        .Append(" ] || exit 0; /usr/bin/app_launcher -k ").Append(id).Append(';');
            }
            return command.Append(" ) >/dev/null 2>&1 &").ToString();
        }
    }

    // --home-launch APPID (custom launcher mode): the Home key opens this app and the dock is never drawn.
    internal static class HomeLaunch
    {
        // The entry the Home key launches, or null when the id is not plain id characters (it goes on a command line).
        public static AppEntry Parse(string appId)
        {
            return Catalog.ValidAppId(appId) ? new AppEntry("custom", appId, appId, null) : null;
        }

        /// <summary>The detached shell command the Home key runs in custom launcher mode (#334, found by a reporter on a Tizen 9 TV).
        /// <c>app_launcher -e</c> starts or resumes the app without Samsung's loader, so the four-dot animation is not drawn on every press
        /// even when the app is already running; the plain <c>-s</c> launch (through the loader) is the fallback when -e fails. Both return
        /// 255 for an app that is not installed. On the 2021 Q80A (Tizen 6.0), -e started a stopped app in about 0.5 s and resumed a running
        /// one in about 50 ms, the same as -s. The id is checked (Catalog.ValidAppId), so it is safe on a command line.
        /// Before launching, the service is asked whether the app waits for this press itself (api/home-press): with another app in
        /// front, a custom Home app can take the press and draw its bar over that app, which a launch would pause (the TV treats it as
        /// an app switch). Anything but {"taken":true} launches as before: no app waiting, the app declining (Home again over its own
        /// bar), no answer within the service's 1.2 s, or no service (curl gives up after 2 s). port 0 skips the question.</summary>
        public static string Command(string appId, int port)
        {
            if (!Catalog.ValidAppId(appId)) throw new ArgumentException("Invalid Home launch app id");
            string launch = "/usr/bin/app_launcher -e " + appId + " || /usr/bin/app_launcher -s " + appId;
            if (port <= 0 || port > 65535) return "( " + launch + " ) >/dev/null 2>&1 &";
            return "( /usr/bin/curl -sf -m 2 -X POST 'http://127.0.0.1:" + port + "/plugins/launcher/api/home-press' 2>/dev/null | grep -q '\"taken\":true' || "
                + launch + " ) >/dev/null 2>&1 &";
        }
    }

    // Decides whether the dock may ask the compositor for an exclusive XF86Home grab now, and whether to stop retrying after an attempt.
    internal static class HomeClaim
    {
        /// <summary>True when --claim-home is enabled, not already claimed or permanently tried, and either a raw Home press has been seen
        /// or the dock is already watching evdev input with a Home key code (so pre-map / showAtPowerOn can claim before the first Home press).</summary>
        public static bool CanAttempt(bool claimEnabled, bool alreadyClaimed, bool claimTried, bool rawHomeSeen, int homeCode, int inputDeviceCount)
        {
            if (!claimEnabled || alreadyClaimed || claimTried) return false;
            return rawHomeSeen || (homeCode > 0 && inputDeviceCount > 0);
        }

        /// <summary>A granted grab, a real Home press, or an exception ends further attempts; a refusal during pre-map leaves one retry for a real Home press.</summary>
        public static bool ShouldStopRetrying(bool claimed, bool rawHomeSeen, bool faulted)
        {
            return claimed || rawHomeSeen || faulted;
        }
    }
}
