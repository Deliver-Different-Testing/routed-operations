namespace RoutedOperations.Core.Application.Utilities;

/// <summary>
/// The one search rule for list searches that accept <c>*</c> (BE1, Schedules
/// NEW). <c>*</c> stands for any run of characters; everything else is
/// literal and case-insensitive. A needle without <c>*</c> is a plain
/// substring test, so callers that already used Contains keep their results.
/// A list query is cut into words first (<see cref="Words"/>, BE2).
///
/// No regex and no backtracking: the needle is cut into literal pieces at
/// each <c>*</c> and the pieces are found left to right with IndexOf, which
/// is linear in the text for every needle.
/// </summary>
public static class WildcardMatcher
{
    public const char Wildcard = '*';

    /// <summary>True when the needle has at least one <c>*</c>.</summary>
    public static bool HasWildcard(string? needle) =>
        needle != null && needle.Contains(Wildcard);

    /// <summary>
    /// True when the needle is empty, blank or only <c>*</c>: no search.
    /// </summary>
    public static bool IsMatchAll(string? needle) =>
        string.IsNullOrWhiteSpace(needle) || needle.Trim().All(c => c == Wildcard);

    /// <summary>
    /// Does <paramref name="text"/> match <paramref name="needle"/>? The match
    /// is unanchored, like the substring search it extends: "pre*med" finds
    /// "Pre 8am Medical" and "Express premedical".
    /// </summary>
    public static bool Matches(string? text, string needle)
    {
        if (text == null)
        {
            return false;
        }

        if (!HasWildcard(needle))
        {
            return text.Contains(needle, StringComparison.OrdinalIgnoreCase);
        }

        var at = 0;
        foreach (var piece in Pieces(needle))
        {
            var found = text.IndexOf(piece, at, StringComparison.OrdinalIgnoreCase);
            if (found < 0)
            {
                return false;
            }

            at = found + piece.Length;
        }

        return true;
    }

    /// <summary>
    /// BE2 word rule: the search terms in a query. Without <c>*</c> the query
    /// splits on whitespace and every word must match. With <c>*</c> the whole
    /// trimmed query is one pattern. Blank or only <c>*</c> gives none.
    /// </summary>
    public static string[] Words(string? query)
    {
        if (IsMatchAll(query))
        {
            return [];
        }

        var text = query!.Trim();
        return HasWildcard(text)
            ? [text]
            : text.Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries);
    }

    /// <summary>
    /// True when every word of <paramref name="query"/> (see <see cref="Words"/>)
    /// is found by <paramref name="wordHit"/>. Words may hit different fields,
    /// in any order. No words means no search, so everything matches.
    /// </summary>
    public static bool MatchesAllWords(string? query, Func<string, bool> wordHit) =>
        Words(query).All(wordHit);

    /// <summary>
    /// <see cref="MatchesAllWords(string?, Func{string, bool})"/> over plain
    /// text fields: each word must match at least one field.
    /// </summary>
    public static bool MatchesAllWords(string? query, params string?[] fields) =>
        MatchesAllWords(query, word => fields.Any(f => Matches(f, word)));

    /// <summary>
    /// The same rule as a SQL LIKE pattern, for use with
    /// <c>EF.Functions.Like(column, pattern, LikeEscape)</c>. Each piece has
    /// LIKE's own wildcards (% _ [) escaped, so they stay literal.
    /// </summary>
    public static string ToLikePattern(string needle) =>
        "%" + string.Join("%", Pieces(needle).Select(EscapeLike)) + "%";

    /// <summary>Escape character for <see cref="ToLikePattern"/>.</summary>
    public const string LikeEscape = "\\";

    private static string[] Pieces(string needle) =>
        needle.Split(Wildcard, StringSplitOptions.RemoveEmptyEntries);

    private static string EscapeLike(string piece) =>
        piece.Replace("\\", "\\\\").Replace("%", "\\%").Replace("_", "\\_").Replace("[", "\\[");
}
