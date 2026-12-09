namespace Launcher.Core
{
    internal enum DockWindowKind { None, Dock, Tasks }

    /// <summary>
    /// Tracks overlapping Wayland window transitions between the main Dock window and the Control center window.
    /// Keeping the outgoing (already transparent) window mapped until the incoming window has committed its first frame
    /// prevents Enlightenment from dropping keyboard focus back to the fullscreen app underneath mid-transition.
    /// </summary>
    internal sealed class WindowHandoff
    {
        public const double HandoffDelaySeconds = 0.08;

        public DockWindowKind Incoming { get; private set; }
        public DockWindowKind Outgoing { get; private set; }
        public bool Pending { get { return Incoming != DockWindowKind.None || Outgoing != DockWindowKind.None; } }

        public void BeginSwap(DockWindowKind incoming, DockWindowKind outgoing)
        {
            Incoming = incoming;
            Outgoing = outgoing == incoming ? DockWindowKind.None : outgoing;
        }

        public void BeginActivateOnly(DockWindowKind incoming)
        {
            if (Outgoing == incoming) Outgoing = DockWindowKind.None;
            Incoming = incoming;
        }

        public void Complete(out DockWindowKind reactivate, out DockWindowKind hide)
        {
            reactivate = Incoming;
            hide = Outgoing == Incoming ? DockWindowKind.None : Outgoing;
            Incoming = DockWindowKind.None;
            Outgoing = DockWindowKind.None;
        }

        public DockWindowKind CancelOnClose(DockWindowKind keepingVisible)
        {
            DockWindowKind toHide = Outgoing != DockWindowKind.None && Outgoing != keepingVisible
                ? Outgoing
                : DockWindowKind.None;
            Incoming = DockWindowKind.None;
            Outgoing = DockWindowKind.None;
            return toHide;
        }

        public void CancelForDestroyed(DockWindowKind destroyed)
        {
            if (Incoming == destroyed) Incoming = DockWindowKind.None;
            if (Outgoing == destroyed) Outgoing = DockWindowKind.None;
        }
    }
}
