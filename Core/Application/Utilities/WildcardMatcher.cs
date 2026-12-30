namespace RoutedOperations.Core.Application.Utilities;

/// <summary>
/// The one search rule for list searches that accept <c>*</c> (BE1, Schedules
/// NEW). <c>*</c> stands for any run of characters; everything else is
/// literal and case-insensitive. A needle without <c>*</c> is a plain
/// substring test, so callers that already used Contains keep their results.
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
