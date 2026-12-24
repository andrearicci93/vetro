using System;
using System.Collections.Generic;
using System.IO;
using System.Security.Cryptography;
using System.Text;

namespace VetroPhysmapProbe
{
    internal static class FirmwareKeyProbe
    {
        internal const string KEY_FILE = "/tmp/vetro-nikel-key.txt";
        internal const string FULL_FILE = "/tmp/vetro-nikel-key-full.txt";
        internal const string ITEMS_FILE = "/tmp/vetro-nikel-items-hex.txt";
        internal const string RAW_FILE = "/tmp/vetro-nikel-helper-raw.txt";

        private static string Hex(byte[] b)
        {
            var sb = new StringBuilder(b.Length * 2);
            for (int i = 0; i < b.Length; i++) sb.Append(b[i].ToString("x2"));
            return sb.ToString();
        }
        private static string Sha(byte[] b, int len)
        {
            using (var h = SHA256.Create())
            {
                byte[] r = h.ComputeHash(b, 0, Math.Min(len, b.Length));
                return Hex(r);
            }
        }
        private static bool LooksFormatted(byte[] b)
        {
            if (b == null || b.Length < 8) return false;
            for (int i = 0; i < Math.Min(4, b.Length); i++)
                if (b[i] != (byte)'0' && b[i] != (byte)'x' && b[i] != (byte)'X' && !(b[i] >= '0' && b[i] <= '9') && !(b[i] >= 'a' && b[i] <= 'f') && !(b[i] >= 'A' && b[i] <= 'F')) return false;
            return b[0] == (byte)'0' && (b[1] == (byte)'x' || b[1] == (byte)'X');
        }
        private static byte[] ParseTokens(byte[] b)
        {
            var r = new List<byte>();
            for (int i = 0; i + 3 < b.Length; i++)
            {
                if (b[i] == (byte)'0' && (b[i + 1] == (byte)'x' || b[i + 1] == (byte)'X') && Uri.IsHexDigit((char)b[i + 2]) && Uri.IsHexDigit((char)b[i + 3]))
                {
                    r.Add(Convert.ToByte(Encoding.ASCII.GetString(b, i + 2, 2), 16));
                    i += 3;
                }
            }
            return r.ToArray();
        }
        private static byte[] FormatPassphrase(byte[] raw)
        {
            if (raw == null || raw.Length != 80) return null;
            var sb = new StringBuilder(416);
            for (int i = 0; i < raw.Length; i++)
            {
                sb.Append("0x").Append(raw[i].ToString("x2"));
                if (i < raw.Length - 1) sb.Append(',');
                if ((i % 10) == 9) sb.Append('\n');
            }
            sb.Append('\n', 9);
            return Encoding.ASCII.GetBytes(sb.ToString());
        }
        private static string KeySection(string label, string hex)
        {
            var sb = new StringBuilder();
            sb.AppendLine("BLOB " + label);
            if (string.IsNullOrEmpty(hex) || hex.Length < 2) { sb.AppendLine("STATUS=NO_HEX"); return sb.ToString(); }
            byte[] raw;
            try { raw = new byte[hex.Length / 2]; for (int i = 0; i < raw.Length; i++) raw[i] = Convert.ToByte(hex.Substring(i * 2, 2), 16); }
            catch { sb.AppendLine("STATUS=BAD_HEX"); return sb.ToString(); }
            byte[] formatted = LooksFormatted(raw) ? raw : FormatPassphrase(raw);
            if (formatted == null)
            {
                sb.AppendLine("STATUS=RAW_PAYLOAD bytes=" + raw.Length);
                sb.AppendLine("SHA256_RAW=" + Sha(raw, raw.Length));
                if (raw.Length >= 406) sb.AppendLine("AES_KEY_SHA256_CANDIDATE=" + Sha(raw, 406));
                sb.AppendLine("PASSPHRASE_HEX=" + hex);
                return sb.ToString();
            }
            byte[] parsed = ParseTokens(formatted);
            int core = Math.Min(406, formatted.Length);
            string key = Sha(formatted, core);
            sb.AppendLine("STATUS=KEY_FOUND");
            sb.AppendLine("KEY_DERIVATION=sha256(first " + core + " bytes of formatted items passphrase)");
            sb.AppendLine("AES_KEY_SHA256=" + key);
            sb.AppendLine("SHA256_RAW=" + Sha(raw, raw.Length));
            sb.AppendLine("FORMATTED_SHA256=" + Sha(formatted, formatted.Length));
            sb.AppendLine("FORMATTED_BYTES=" + formatted.Length);
            sb.AppendLine("PARSED_BYTES=" + parsed.Length);
            if (parsed.Length > 0) sb.AppendLine("PARSED_HEX=" + Hex(parsed));
            sb.AppendLine("PASSPHRASE_HEX=" + Hex(formatted));
            return sb.ToString();
        }
        internal static string Run()
        {
            string[] files = { KEY_FILE, FULL_FILE, ITEMS_FILE, RAW_FILE };
            for (int i = 0; i < files.Length; i++) { try { if (File.Exists(files[i])) File.Delete(files[i]); } catch { } }
            var sw = new StringWriter();
            TextWriter old = Console.Out;
            int rc = -99; string ex = "";
            try
            {
                Console.SetOut(sw);
                rc = KeyHelper.Program.Run(new string[0]);
            }
            catch (Exception e) { ex = e.GetType().Name + ": " + e.Message; }
            finally { try { Console.SetOut(old); } catch { } }
            string rawOut = sw.ToString();
            try { File.WriteAllText(RAW_FILE, rawOut, new UTF8Encoding(false)); } catch { }
            var items = new StringBuilder();
            var all = new StringBuilder();
            string abi = null;
            var itemsAes = new List<string>();
            var itemsSub = new List<string>();
            var blobOrder = new List<string>();
            var blobHex = new Dictionary<string, string>();
            var seen = new HashSet<string>();
            foreach (string l0 in rawOut.Replace("\r", "").Split('\n'))
            {
                string l = l0.Trim();
                if (l.StartsWith("ABI ")) { abi = l; continue; }
                if (!l.StartsWith("HEX ")) continue;
                string hex = l.Substring(4).Trim().ToLowerInvariant();
                if (hex.Length < 2) continue;
                string a = abi ?? "";
                all.AppendLine(a); all.AppendLine("HEX " + hex);
                items.AppendLine("ABI " + a); items.AppendLine("PASSPHRASE_HEX=" + hex);
                string blobName = "";
                int bp = a.IndexOf("blob=", StringComparison.Ordinal);
                if (bp >= 0)
                {
                    int st = bp + 5, en = a.IndexOf(' ', st);
                    blobName = en < 0 ? a.Substring(st) : a.Substring(st, en - st);
                    if (blobName.EndsWith(".txt", StringComparison.OrdinalIgnoreCase))
                    {
                        if (!blobHex.ContainsKey(blobName)) { blobOrder.Add(blobName); blobHex[blobName] = hex; }
                    }
                }
                if (string.Equals(blobName, "itemsAESPassphraseEncrypted.txt", StringComparison.OrdinalIgnoreCase) && !seen.Contains("items:" + hex)) { seen.Add("items:" + hex); itemsAes.Add(hex); }
                if (string.Equals(blobName, "itemsSubModelAESPassphraseEncrypted.txt", StringComparison.OrdinalIgnoreCase) && !seen.Contains("sub:" + hex)) { seen.Add("sub:" + hex); itemsSub.Add(hex); }
                abi = null;
            }
            // Fallback for models whose items blob has a different filename.
            if (itemsAes.Count == 0 && blobOrder.Count > 0)
            {
                foreach (string bn in blobOrder)
                {
                    if (bn.StartsWith("OpenAPI", StringComparison.OrdinalIgnoreCase)) continue;
                    if (bn.IndexOf("SubModel", StringComparison.OrdinalIgnoreCase) >= 0) continue;
                    itemsAes.Add(blobHex[bn]);
                    break;
                }
            }
            try { File.WriteAllText(ITEMS_FILE, items.Length > 0 ? items.ToString() : "NO_ITEMS_HEX\n", new UTF8Encoding(false)); } catch { }
            string fw = ""; string build = "";
            try { foreach (string l in File.ReadAllLines("/etc/prd_info.ini")) { string t = l.Trim(); if (t.StartsWith("Version=")) fw = t.Substring(8).Trim().TrimEnd(';'); if (t.StartsWith("Build=")) build = t.Substring(6).Trim().TrimEnd(';'); } } catch { }
            var kb = new StringBuilder();
            kb.AppendLine("=== VETRO FIRMWARE KEY ===");
            kb.AppendLine("FW=" + fw + " BUILD=" + build);
            kb.AppendLine("HELPER_RC=" + rc + (ex.Length > 0 ? " EX=" + ex : ""));
            kb.AppendLine("BLOBS=" + blobOrder.Count + " ITEMS_HEX_COUNT=" + itemsAes.Count + " SUBMODEL_HEX_COUNT=" + itemsSub.Count);
            if (itemsAes.Count > 0)
            {
                kb.AppendLine();
                kb.Append(KeySection("itemsAESPassphraseEncrypted (firmware key)", itemsAes[0]));
            }
            else kb.AppendLine("itemsAES: NO_HEX (see helper_raw.txt)");
            if (itemsSub.Count > 0)
            {
                kb.AppendLine();
                kb.Append(KeySection("itemsSubModelAESPassphraseEncrypted", itemsSub[0]));
            }
            else kb.AppendLine("itemsSubModel: NO_HEX");
            foreach (string bn in blobOrder)
            {
                if (string.Equals(bn, "itemsAESPassphraseEncrypted.txt", StringComparison.OrdinalIgnoreCase)) continue;
                if (string.Equals(bn, "itemsSubModelAESPassphraseEncrypted.txt", StringComparison.OrdinalIgnoreCase)) continue;
                if (bn.StartsWith("OpenAPI", StringComparison.OrdinalIgnoreCase)) continue;
                kb.AppendLine();
                kb.Append(KeySection(bn, blobHex[bn]));
            }
            kb.AppendLine();
            kb.AppendLine("Download: /firmware-key.txt /firmware-key-full.txt /items_hex.txt /helper_raw.txt (while this screen is open)");
            string keyText = kb.ToString();
            try { File.WriteAllText(KEY_FILE, keyText, new UTF8Encoding(false)); } catch { }
            var full = new StringBuilder(keyText);
            full.AppendLine("=== HELPER OUTPUT ===");
            full.AppendLine(rawOut);
            try { File.WriteAllText(FULL_FILE, full.ToString(), new UTF8Encoding(false)); } catch { }
            if (itemsAes.Count > 0) return "KEY_FOUND (" + KeySection("items", itemsAes[0]).Length + "B)";
            return "NO_ITEMS_HEX (rc=" + rc + ")";
        }
    }
}
