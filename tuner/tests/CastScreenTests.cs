using Tuner.Core;

// AirPlay and screen mirroring over live TV: when the tuner leaves the screen to them, and when it may come back.
internal static partial class Tests
{
    private static void CastScreenTests()
    {
        const int Launching = 0, Focus = 2, Visible = 3, Background = 4, Service = 8, NotRunning = -1;

        var cast = new CastScreen();
        Check(!cast.On, "cast: nothing is up before the first reading");
        for (int i = 0; i < CastScreen.Apps.Length; i++) cast.Read(i, NotRunning);
        Check(!cast.On, "cast: apps that are not running are not up");

        // A cast read on the AU7199: not running, then visible, then background when the picture ended.
        cast.Read(1, Visible);
        Check(cast.On, "cast: AirPlay comes up: the tuner steps aside at once");
        cast.Read(0, NotRunning); cast.Read(2, Service);
        Check(cast.On, "cast: the other apps do not end it");
        cast.Read(1, NotRunning);
        Check(cast.On, "cast: one failed reading does not bring the tuner back over the picture");
        cast.Read(1, Focus);
        cast.Read(1, NotRunning);
        Check(cast.On, "cast: the count starts again when the app is seen up");
        cast.Read(1, Background);
        Check(!cast.On, "cast: two readings in a row not up, the cast is over");
        for (int i = 0; i < 5; i++) cast.Read(1, Background);
        Check(!cast.On, "cast: the app that goes on in the background after the cast does not count");
        cast.Read(1, NotRunning); cast.Read(1, Background);
        Check(!cast.On, "cast: nor after one failed reading there");
        cast.Read(1, Focus);
        Check(cast.On, "cast: the next cast counts from the background too");

        cast.Read(3, Visible);
        cast.Read(1, Background); cast.Read(1, Background);
        Check(cast.On, "cast: still on while another casting app is up");

        cast.Dismiss();
        Check(!cast.On, "cast: the viewer brought the tuner back");
        cast.Read(3, Visible);
        Check(!cast.On, "cast: an app that stays visible does not hide the tuner again");
        cast.Read(3, Background); cast.Read(3, Visible);
        Check(!cast.On, "cast: nor after a single reading not up");
        cast.Read(3, Background); cast.Read(3, Background); cast.Read(3, Visible);
        Check(cast.On, "cast: once it has gone, its next time counts");

        // Another one: launching, then background for its whole life, never visible.
        var start = new CastScreen();
        start.Read(1, NotRunning); start.Read(1, Launching);
        Check(start.On, "cast: AirPlay is starting: the tuner steps aside before it is visible");
        for (int i = 0; i < 30; i++) start.Read(1, Background);
        Check(start.On, "cast: and stays aside while the app runs without being visible");
        start.Read(1, NotRunning);
        Check(start.On, "cast: one failed reading does not end the start");
        start.Read(1, NotRunning);
        Check(!start.On, "cast: the app is gone, the tuner comes back");

        start.Read(1, Background);
        start.Dismiss();
        Check(!start.On, "cast: a TV key while the app is starting brings the tuner back");
        start.Read(1, Background);
        Check(!start.On, "cast: and it stays");
        start.Read(1, Visible);
        Check(start.On, "cast: until the picture really comes up");

        var stays = new CastScreen();
        stays.Read(3, NotRunning);
        for (int i = 0; i < CastScreen.StartLimit; i++) stays.Read(3, Background);
        Check(stays.On, "cast: a start counts up to its limit");
        stays.Read(3, Background);
        Check(!stays.On, "cast: an app that stays in the background does not lock the tuner out");

        var loaded = new CastScreen();
        loaded.Read(2, Visible); loaded.Read(2, Visible); loaded.Read(1, Background); loaded.Read(1, Background);
        Check(!loaded.On, "cast: apps that are up or running from the first reading (kept loaded) do not lock the tuner out");
        loaded.Read(2, Background); loaded.Read(2, Background); loaded.Read(2, Visible);
        Check(loaded.On, "cast: they count once they have been seen in another state");
    }
}
