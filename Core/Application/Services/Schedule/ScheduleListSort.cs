using RoutedOperations.Core.Application.Dtos.Schedule;

namespace RoutedOperations.Core.Application.Services.Schedule;

/// <summary>
/// BE2 (rule 9): server-side sort for GET /api/v2/schedules, run on the whole
/// filtered set before paging. Each key sorts by what the row shows. Empty
/// values go last in both directions. Ties break on name, then id, always
/// ascending, so paging is stable.
/// </summary>
public static class ScheduleListSort
{
    public static readonly string[] Keys =
        ["name", "days", "route", "window", "cutoff", "clients", "roster", "active", "autobook"];

    /// <summary>Null when <paramref name="sort"/> / <paramref name="dir"/> are
    /// valid (or absent), else the plain message for a 400.</summary>
    public static string? Validate(string? sort, string? dir)
    {
        if (!string.IsNullOrWhiteSpace(sort) && !Keys.Contains(sort.Trim().ToLowerInvariant()))
        {
            return "sort must be one of " + string.Join(", ", Keys) + ".";
        }

        return string.IsNullOrWhiteSpace(dir) || dir.Trim().ToLowerInvariant() is "asc" or "desc"
            ? null
            : "dir must be asc or desc.";
    }

    /// <summary>Rows in sorted order. No sort key: the rows as given.</summary>
    public static List<ScheduleGroupSummaryDto> Apply(List<ScheduleGroupSummaryDto> rows, string? sort, string? dir)
    {
        if (string.IsNullOrWhiteSpace(sort))
        {
            return rows;
        }

        var desc = string.Equals(dir?.Trim(), "desc", StringComparison.OrdinalIgnoreCase);
        Comparison<ScheduleGroupSummaryDto> primary = sort.Trim().ToLowerInvariant() switch
        {
            "name" => (a, b) => Text(a.Name, b.Name, desc),
            "days" => (a, b) => Days(a.ActiveDays, b.ActiveDays, desc),
            "route" => (a, b) => Then(Text(OriginLabel(a), OriginLabel(b), desc), Text(a.RegionName, b.RegionName, desc)),
            "window" => (a, b) => Then(Text(WindowStart(a), WindowStart(b), desc), Text(WindowEnd(a), WindowEnd(b), desc)),
            "cutoff" => (a, b) => Then(Value(CutoffFirst(a), CutoffFirst(b), desc), Value(CutoffSecond(a), CutoffSecond(b), desc)),
            "clients" => (a, b) => Value<int>(a.ClientCount, b.ClientCount, desc),
            "roster" => (a, b) => Then(Value<int>(a.RouteCount, b.RouteCount, desc), Text(a.LinehaulHint, b.LinehaulHint, desc)),
            "active" => (a, b) => Value<bool>(a.IsActive, b.IsActive, desc),
            // The row shows a null AutoBook as off, so it sorts as off.
            "autobook" => (a, b) => Value<bool>(a.AutoBook ?? false, b.AutoBook ?? false, desc),
            _ => throw new InvalidOperationException(Validate(sort, dir)),
        };

        var sorted = rows.ToList();
        sorted.Sort((a, b) => Then(Then(primary(a, b), Text(a.Name, b.Name, false)), a.ScheduleId.CompareTo(b.ScheduleId)));
        return sorted;
    }

    /// <summary>The Route cell's origin: depot name, else Direct or Client address.</summary>
    public static string OriginLabel(ScheduleGroupSummaryDto s) =>
        !string.IsNullOrEmpty(s.PickupDepotName) ? s.PickupDepotName
        : s.OriginType == "direct" ? "Direct" : "Client address";

    // The Window cell shows "-" unless both ends are set.
    private static string? WindowStart(ScheduleGroupSummaryDto s) => s.WindowStart != null && s.WindowEnd != null ? s.WindowStart : null;
    private static string? WindowEnd(ScheduleGroupSummaryDto s) => s.WindowStart != null && s.WindowEnd != null ? s.WindowEnd : null;

    // The Cut-off cell shows "mon/other h", "mon h" or "other h".
    private static int? CutoffFirst(ScheduleGroupSummaryDto s) => s.MonCutoffHours ?? s.OtherCutoffHours;
    private static int? CutoffSecond(ScheduleGroupSummaryDto s) => s.MonCutoffHours != null ? s.OtherCutoffHours : null;

    private static int Then(int first, int second) => first != 0 ? first : second;

    private static int Text(string? a, string? b, bool desc)
    {
        var aNull = string.IsNullOrWhiteSpace(a);
        var bNull = string.IsNullOrWhiteSpace(b);
        if (aNull || bNull)
        {
            return aNull == bNull ? 0 : aNull ? 1 : -1;
        }

        var c = StringComparer.OrdinalIgnoreCase.Compare(a, b);
        return desc ? -c : c;
    }

    private static int Value<T>(T? a, T? b, bool desc) where T : struct, IComparable<T>
    {
        if (a is null || b is null)
        {
            return a is null == b is null ? 0 : a is null ? 1 : -1;
        }

        var c = a.Value.CompareTo(b.Value);
        return desc ? -c : c;
    }

    // Fewer days first, then by the first differing day (Mon first). No days = empty, last.
    private static int Days(int[]? a, int[]? b, bool desc)
    {
        var aNull = a is null || a.Length == 0;
        var bNull = b is null || b.Length == 0;
        if (aNull || bNull)
        {
            return aNull == bNull ? 0 : aNull ? 1 : -1;
        }

        var c = a!.Length.CompareTo(b!.Length);
        for (var i = 0; c == 0 && i < a.Length; i++)
        {
            c = a[i].CompareTo(b[i]);
        }

        return desc ? -c : c;
    }
}
