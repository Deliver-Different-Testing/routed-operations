using RoutedOperations.API.Controllers;
using RoutedOperations.Core.Application.Utilities;
using static RoutedOperations.Tests.Controllers.ScheduleSummaryRows;

namespace RoutedOperations.Tests.Controllers;

/// <summary>
/// S2 + S1 (2026-11-10). The Schedules NEW list search only matched the
/// schedule name, and the depot filter ran in the browser over the 50 rows of
/// the current page, so a depot whose schedules sat on page 2 showed nothing.
/// Both now run in GET /api/v2/schedules before paging.
/// </summary>
public class SchedulesV2ListFilterTests
{
    private static readonly HashSet<int> NoLinks = [];

    // BE2 signature: the row, the query, linked clients per word, day-row owners.
    private static bool Hit(int id, string name, string? legacyCode, string? speed, string q, HashSet<int> linked) =>
        SchedulesV2Controller.MatchesSearch(
            Row(id, name) with { LegacyClientCode = legacyCode, SpeedName = speed },
            q,
            WildcardMatcher.Words(q).ToDictionary(w => w, _ => linked),
            NoLinks);

    [Fact]
    public void Search_still_matches_the_schedule_name()
    {
        Assert.True(Hit(1, "Auckland Metro", null, null, "metro", NoLinks));
    }

    [Fact]
    public void Search_matches_a_schedule_linked_to_a_client_whose_code_matches()
    {
        Assert.True(Hit(7, "Auckland Metro", null, null, "ACME", new HashSet<int> { 7 }));
        Assert.False(Hit(8, "Auckland Metro", null, null, "ACME", new HashSet<int> { 7 }));
    }

    [Fact]
    public void Search_matches_the_legacy_per_client_code()
    {
        Assert.True(Hit(1, "Auckland Metro", "ACME", null, "acm", NoLinks));
    }

    // #1119: "Morning Delivery" only found the schedule with it in the name.

    [Fact]
    public void Search_matches_the_speed_name_any_case_and_in_part()
    {
        Assert.True(Hit(1, "Auckland Metro", null, "Morning Delivery", "morning del", NoLinks));
        Assert.False(Hit(1, "Auckland Metro", null, "Overnight", "morning del", NoLinks));
        Assert.False(Hit(1, "Auckland Metro", null, null, "morning del", NoLinks));
    }

    // SP1 (Marcus, 10 Nov): he searched for #2746 and #2761 and got nothing,
    // because the box only matched names and client codes. An id is a key,
    // not text: "274" must not bring back #2746, #1274 and #12740.

    [Theory]
    [InlineData("2746", 2746)]
    [InlineData("#2746", 2746)]
    [InlineData(" #2761 ", 2761)]
    public void An_id_needle_is_digits_with_an_optional_hash(string needle, int expected)
    {
        Assert.Equal(expected, SchedulesV2Controller.ParseIdNeedle(needle));
    }

    [Theory]
    [InlineData("metro")]
    [InlineData("27a")]
    [InlineData("##2746")]
    [InlineData("# 2746")]
    [InlineData("#")]
    [InlineData("0")]
    [InlineData("99999999999")]
    public void Anything_else_is_not_an_id_needle(string needle)
    {
        Assert.Null(SchedulesV2Controller.ParseIdNeedle(needle));
    }

    [Fact]
    public void Search_matches_the_schedule_id_the_list_shows_exactly()
    {
        Assert.True(Hit(2746, "Auckland Metro", null, null, "#2746", NoLinks));
        Assert.True(Hit(2746, "Auckland Metro", null, null, "2746", NoLinks));
        // Exact, never a substring of the id.
        Assert.False(Hit(12746, "Auckland Metro", null, null, "2746", NoLinks));
        Assert.False(Hit(274, "Auckland Metro", null, null, "2746", NoLinks));
    }

    [Fact]
    public void A_number_in_the_name_still_matches_as_text()
    {
        Assert.True(Hit(1, "Route 2746 AM", null, null, "2746", NoLinks));
    }

    [Fact]
    public void Depot_filter_matches_origin_depot_or_delivery_region_by_name()
    {
        var wanted = SchedulesV2Controller.ParseDepots("Auckland|Hamilton");

        Assert.True(SchedulesV2Controller.MatchesDepots("auckland", null, wanted));
        Assert.True(SchedulesV2Controller.MatchesDepots(null, "Hamilton", wanted));
        Assert.False(SchedulesV2Controller.MatchesDepots("Wellington", "Napier", wanted));
    }

    [Fact]
    public void No_depot_filter_keeps_every_row()
    {
        Assert.True(SchedulesV2Controller.MatchesDepots(null, null, SchedulesV2Controller.ParseDepots(null)));
    }

    // SP2 (Nisa 2.2, 4 Nov): viewing as a client, the "All clients" schedules
    // still filled the list, so the client's own schedules were hard to find.
    // With hideAllClients the base default schedules drop out; shared ones and
    // overrides (even an override of a default) stay, because those are what
    // the client was set up with.

    [Fact]
    public void Client_view_can_hide_the_all_clients_base_schedules()
    {
        Assert.False(SchedulesV2Controller.KeepInClientView(isDefault: true, baseScheduleId: null, hideAllClients: true));
    }

    [Fact]
    public void Client_view_keeps_shared_schedules_and_overrides_when_hiding()
    {
        Assert.True(SchedulesV2Controller.KeepInClientView(isDefault: false, baseScheduleId: null, hideAllClients: true));
        Assert.True(SchedulesV2Controller.KeepInClientView(isDefault: true, baseScheduleId: 42, hideAllClients: true));
    }

    [Fact]
    public void Without_the_flag_every_row_stays()
    {
        Assert.True(SchedulesV2Controller.KeepInClientView(isDefault: true, baseScheduleId: null, hideAllClients: false));
    }

    // REVIEW3 C-7: hiding applies to a client view only, and never to the
    // "default" type filter, which would otherwise come back empty.
    [Theory]
    [InlineData(true, true, null, true)]
    [InlineData(true, true, "shared", true)]
    [InlineData(true, true, "default", false)]
    [InlineData(true, true, "Default", false)]
    [InlineData(false, true, null, false)]
    [InlineData(true, false, null, false)]
    public void Hiding_all_clients_applies_only_where_it_cannot_empty_the_list(
        bool clientView, bool hideAllClients, string? type, bool expected)
    {
        Assert.Equal(expected, SchedulesV2Controller.HidesAllClients(clientView, hideAllClients, type));
    }
}
