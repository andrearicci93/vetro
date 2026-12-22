using System;
using System.Collections.Generic;
using System.Globalization;

namespace Tuner.Core
{
    /// <summary>
    /// The words the tuner puts on screen, in the language of the TV when there is a translation (today Brazilian Portuguese). English is what the
    /// code holds and what every text is without a translation. Off until <see cref="Select"/> finds a language it knows, which the tuner does
    /// only with IPTV settings: a tuner without them shows what it always showed. The date names are listed here because the tuner runs with
    /// invariant globalization, where a culture has no names of its own.
    /// </summary>
    internal static class UiText
    {
        private static Dictionary<string, string> _words;

        private static readonly Dictionary<string, string> Portuguese = new Dictionary<string, string>(StringComparer.Ordinal)
        {
            { "Loading…", "Carregando…" },
            { "Reading…", "Lendo…" },
            { "Buffering…", "Carregando…" },
            { "No signal", "Sem sinal" },
            { "No information", "Sem informações" },
            { "No programme information", "Sem informações da programação" },
            { "Watch", "Assistir" },
            { "Time", "Horário" },
            { "Channel", "Canal" },
            { "Page", "Página" },
            { "Close", "Fechar" },
            { "Delete", "Apagar" },
            { "Go", "Ir" },
            { "Next", "A seguir" },
            { "Channel number", "Número do canal" },
            { "Audio", "Áudio" },
            { "Subtitles", "Legendas" },
            { "Channels not loaded yet", "Canais ainda não carregados" },
            { "Channel not known yet", "Canal ainda desconhecido" },
            { "No such channel", "Canal inexistente" },
            { "Type a channel number", "Digite o número do canal" },
            { "No audio options on IPTV", "Sem opções de áudio no IPTV" },
            { "Added to favourites", "Adicionado aos favoritos" },
            { "Removed from favourites", "Removido dos favoritos" },
            { "Favourites", "Favoritos" },
            { "All channels", "Todos os canais" },
            { "No favourites yet: hold OK on a channel", "Nenhum favorito: segure OK sobre um canal" },
            { "Favourites are full", "Lista de favoritos cheia" },
            { " min left", " min restantes" }
        };

        private static readonly string[] PortugueseDays = { "domingo", "segunda-feira", "terça-feira", "quarta-feira", "quinta-feira", "sexta-feira", "sábado" };
        private static readonly string[] PortugueseMonths = { "janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro" };

        /// <summary>Picks the language from the TV's locale ("pt_BR.utf8"); a language without a translation leaves English.</summary>
        public static void Select(string locale)
        {
            _words = locale != null && locale.StartsWith("pt", StringComparison.OrdinalIgnoreCase) ? Portuguese : null;
        }

        public static bool Translated { get { return _words != null; } }

        /// <summary>The text in the selected language, or <paramref name="english"/> itself.</summary>
        public static string T(string english)
        {
            string text;
            return _words != null && english != null && _words.TryGetValue(english, out text) ? text : english;
        }

        /// <summary>The toast of a typed number that no channel has: "No channel 12".</summary>
        public static string NoChannel(int number)
        {
            return _words != null ? "Canal " + number.ToString(CultureInfo.InvariantCulture) + " não existe" : "No channel " + number.ToString(CultureInfo.InvariantCulture);
        }

        /// <summary>The weekday and date line of the info panel ("Tuesday 22 December"), or the guide's short one ("Tue 22 Dec") with <paramref name="shortForm"/>.</summary>
        public static string Date(DateTimeOffset local, bool shortForm)
        {
            if (_words == null) return local.ToString(shortForm ? "ddd d MMM" : "dddd d MMMM", CultureInfo.InvariantCulture);
            string day = PortugueseDays[(int)local.DayOfWeek], month = PortugueseMonths[local.Month - 1];
            if (shortForm) return day.Substring(0, 3) + " " + local.Day + " " + month.Substring(0, 3);
            return day + " " + local.Day + " de " + month;
        }
    }
}
