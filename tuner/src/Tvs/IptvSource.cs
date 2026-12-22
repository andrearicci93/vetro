using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Text;
using System.Threading;
using Tuner.Core;

namespace Tuner.Tvs
{
    /// <summary>
    /// Where the IPTV channels come from: the playlist, its XMLTV guide and the channel logos, fetched over HTTP. Everything here blocks, so it
    /// runs on the worker (the playlist, the guide) or on a pool thread (the logos), never on the UI thread. Nothing is written but the logos,
    /// into a folder under the temporary directory. The playlist's address comes from the settings file; no address is built into the tuner.
    /// </summary>
    internal sealed class IptvSource
    {
        private static readonly HttpClient Http = new HttpClient(new HttpClientHandler { AutomaticDecompression = DecompressionMethods.GZip | DecompressionMethods.Deflate }) { Timeout = Timeout.InfiniteTimeSpan };

        private const int PlaylistMaxBytes = 16 * 1024 * 1024, GuideMaxBytes = 48 * 1024 * 1024, LogoMaxBytes = 512 * 1024;
        private const long GuideBeforeSeconds = 6 * 3600, GuideAfterSeconds = GuideGrid.HorizonSeconds + 3600, GuideRefreshSeconds = 45 * 60, GuideRetrySeconds = 5 * 60;
        private const long LogoRetrySeconds = 600;
        private const int LogoFilesKept = 800;

        private readonly IptvSettings _settings;
        private readonly string _logos = Path.Combine(Path.GetTempPath(), "vetro-tuner-iptv-logos");
        private readonly ConcurrentDictionary<ulong, string> _logoFiles = new ConcurrentDictionary<ulong, string>();
        private readonly Dictionary<string, long> _logoRetry = new Dictionary<string, long>();   // pool thread only (one at a time)

        private volatile Dictionary<string, List<GuideEvent>> _guide = new Dictionary<string, List<GuideEvent>>(StringComparer.OrdinalIgnoreCase);
        private Uri _guideUrl;
        private HashSet<string> _guideIds = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        private long _guideNext;

        public IptvSource(IptvSettings settings) { _settings = settings; }

        /// <summary>Reads the playlist and notes which guide to read for it. Throws when it cannot be read or holds no live channel.</summary>
        public List<IptvEntry> ReadPlaylist()
        {
            Uri final;
            string text = ReadText(IptvPlaylist.HttpUri(_settings.Url), out final);
            Uri header;
            List<IptvEntry> entries = IptvPlaylist.Parse(text, final, out header);
            if (entries.Count == 0) throw new InvalidDataException("no live channel in the playlist");
            Uri guide = IptvPlaylist.HttpUri(_settings.Guide) ?? header;
            var ids = new HashSet<string>(entries.Where(e => e.GuideId.Length > 0).Select(e => e.GuideId), StringComparer.OrdinalIgnoreCase);
            if (guide != _guideUrl || !ids.SetEquals(_guideIds)) _guideNext = 0;
            _guideUrl = guide;
            _guideIds = ids;
            return entries;
        }

        /// <summary>True when there is a guide to read and it has not been read lately (or the last read failed, a few minutes ago).</summary>
        public bool GuideDue(long now) { return _guideUrl != null && _guideIds.Count > 0 && now >= _guideNext; }

        /// <summary>Reads the guide (gzip or plain XMLTV) into memory for the channels of the playlist. False when it could not: the last one stays, and it is tried again in a few minutes.</summary>
        public bool LoadGuide(long now, out string status)
        {
            _guideNext = now + GuideRetrySeconds;
            try
            {
                using (HttpResponseMessage response = Request(_guideUrl, 20))
                using (Stream body = response.Content.ReadAsStreamAsync().GetAwaiter().GetResult())
                using (MemoryStream bytes = ReadBytes(body, GuideMaxBytes, 40))
                {
                    byte[] raw = bytes.GetBuffer();
                    bool gzip = bytes.Length >= 2 && raw[0] == 0x1f && raw[1] == 0x8b;
                    using (Stream xml = gzip ? (Stream)new GZipStream(bytes, CompressionMode.Decompress) : bytes)
                    {
                        Dictionary<string, List<GuideEvent>> guide = IptvGuide.Parse(xml, now - GuideBeforeSeconds, now + GuideAfterSeconds, _guideIds);
                        int programmes = guide.Values.Sum(l => l.Count);
                        _guide = guide;
                        _guideNext = now + GuideRefreshSeconds;
                        status = "guide " + guide.Count + " channels, " + programmes + " programmes";
                        return true;
                    }
                }
            }
            catch (Exception ex)
            {
                status = "guide unavailable (" + ex.GetType().Name + ")";
                return false;
            }
        }

        /// <summary>The programmes of a guide id that overlap [from, from + seconds). Memory only.</summary>
        public List<GuideEvent> Schedule(string guideId, long from, long seconds, bool keepDescription)
        {
            List<GuideEvent> events;
            return IptvGuide.Slice(guideId != null && _guide.TryGetValue(guideId, out events) ? events : null, from, seconds, keepDescription);
        }

        // ---- logos ----

        /// <summary>The picture file of a channel's logo once it has been fetched (UI thread; memory only, no disk access), else null.</summary>
        public string LogoPath(Channel c)
        {
            string path;
            return c != null && _logoFiles.TryGetValue(c.Id, out path) ? path : null;
        }

        /// <summary>Pool thread: fetches the logo of the channel unless it is known. True when a picture became available. A failed address is not asked again for ten minutes.</summary>
        public bool CacheLogo(Channel c)
        {
            Uri uri = c.Iptv == null ? null : IptvPlaylist.HttpUri(c.Iptv.Logo);
            if (uri == null || _logoFiles.ContainsKey(c.Id)) return false;
            string file = Path.Combine(_logos, c.Id.ToString("x16") + ".img");
            if (File.Exists(file)) { _logoFiles[c.Id] = file; return true; }
            long now = DateTimeOffset.UtcNow.ToUnixTimeSeconds();
            long retryAt;
            if (_logoRetry.TryGetValue(uri.AbsoluteUri, out retryAt) && retryAt > now) return false;
            _logoRetry[uri.AbsoluteUri] = now + LogoRetrySeconds;
            try
            {
                byte[] picture;
                using (HttpResponseMessage response = Request(uri, 3))
                using (Stream body = response.Content.ReadAsStreamAsync().GetAwaiter().GetResult())
                using (MemoryStream bytes = ReadBytes(body, LogoMaxBytes, 3)) picture = bytes.ToArray();
                if (!IsPicture(picture)) return false;
                Directory.CreateDirectory(_logos);
                File.WriteAllBytes(file + ".new", picture);
                File.Move(file + ".new", file, true);
                _logoFiles[c.Id] = file;
                return true;
            }
            catch (Exception) { return false; }
        }

        /// <summary>At start: pictures left by an earlier run are kept, unless there are so many that they would fill the temporary directory.</summary>
        public void TrimLogos()
        {
            try
            {
                if (!Directory.Exists(_logos)) return;
                string[] files = Directory.GetFiles(_logos);
                if (files.Length > LogoFilesKept) foreach (string f in files) File.Delete(f);
            }
            catch (Exception) { }
        }

        /// <summary>PNG, JPEG, GIF or WebP: what the picture loader of the TV can draw. Anything else (an error page) is not kept.</summary>
        public static bool IsPicture(byte[] b)
        {
            if (b == null || b.Length <= 16) return false;
            if (b[0] == 0x89 && b[1] == 'P' && b[2] == 'N' && b[3] == 'G') return true;
            if (b[0] == 0xFF && b[1] == 0xD8 && b[2] == 0xFF) return true;
            if (b[0] == 'G' && b[1] == 'I' && b[2] == 'F') return true;
            return b[0] == 'R' && b[1] == 'I' && b[2] == 'F' && b[3] == 'F' && b[8] == 'W' && b[9] == 'E' && b[10] == 'B' && b[11] == 'P';
        }

        // ---- HTTP ----

        private static HttpResponseMessage Request(Uri uri, int seconds)
        {
            if (uri == null) throw new InvalidDataException("no address");
            using (var cts = new CancellationTokenSource(TimeSpan.FromSeconds(seconds)))
            {
                HttpResponseMessage response = Http.GetAsync(uri, HttpCompletionOption.ResponseHeadersRead, cts.Token).GetAwaiter().GetResult();
                if (response.IsSuccessStatusCode) return response;
                int code = (int)response.StatusCode;
                response.Dispose();
                throw new IOException("HTTP " + code);
            }
        }

        private static string ReadText(Uri uri, out Uri final)
        {
            using (HttpResponseMessage response = Request(uri, 8))
            {
                final = response.RequestMessage.RequestUri;
                using (Stream body = response.Content.ReadAsStreamAsync().GetAwaiter().GetResult())
                using (MemoryStream bytes = ReadBytes(body, PlaylistMaxBytes, 9))
                using (var reader = new StreamReader(bytes, Encoding.UTF8)) return reader.ReadToEnd();
            }
        }

        /// <summary>The body, at most <paramref name="max"/> bytes and <paramref name="seconds"/> long: a server that never stops cannot fill the TV's memory or the worker's time.</summary>
        private static MemoryStream ReadBytes(Stream stream, int max, int seconds)
        {
            using (var cts = new CancellationTokenSource(TimeSpan.FromSeconds(seconds)))
            {
                var bytes = new MemoryStream();
                var buffer = new byte[32768];
                try
                {
                    int got;
                    while ((got = stream.ReadAsync(buffer, 0, buffer.Length, cts.Token).GetAwaiter().GetResult()) > 0)
                    {
                        if (bytes.Length + got > max) throw new InvalidDataException("too large");
                        bytes.Write(buffer, 0, got);
                    }
                    bytes.Position = 0;
                    return bytes;
                }
                catch { bytes.Dispose(); throw; }
            }
        }
    }
}
