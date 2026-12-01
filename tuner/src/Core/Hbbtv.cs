namespace Tuner.Core
{
    /// <summary>
    /// HbbTV can own a channel's Up shortcut while the tuner window still has focus.
    /// A visible HbbTV app may only be a timed-out prompt: yield on Up, not merely on its visibility.
    /// </summary>
    internal static class Hbbtv
    {
        public const string AppId = "org.tizen.hbbtv";

        /// <summary>AUL reports 2 for focused and 3 for visible.</summary>
        public static bool IsUp(int status) { return status == 2 || status == 3; }

        /// <summary>Up while watching belongs to HbbTV; arrows inside an open Vetro panel remain navigation.</summary>
        public static bool YieldOnUp(int code, bool tunerShown, bool panelOpen, int status)
        {
            return code == 103 && tunerShown && !panelOpen && IsUp(status);
        }

        // Only for an explicit TV shortcut (CH+/-, Info, Guide), never for polling or arrows/OK.
        // HbbTV can keep focus even after changing channel; that must not prevent returning to Vetro.
        public static FrontApp.Kind TvShortcutFront(FrontApp.Kind front, string appId)
        {
            return front == FrontApp.Kind.Other && appId == AppId ? FrontApp.Kind.Tv : front;
        }
    }
}
