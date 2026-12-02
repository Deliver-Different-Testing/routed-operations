using RoutedOperations.Core.Domain.Despatch;
using static RoutedOperations.Tests.Services.Schedule.OverrideRowsHarness;

namespace RoutedOperations.Tests.Services.Schedule;

/// <summary>BuildOverrideRows: schedule-scope label building.</summary>
public class ScheduleBuildOverrideRowsScopeTests
{
    [Fact]
    public void Cutoff_pair_differing_from_base_shows_both_sides()
        => Assert.Equal(new[] { "Cut-off Fri 17:30 (base Thu 16:00)" },
            Labels(new() { ClientId = 1, Scope = "schedule", CutoffDay = 5, CutoffTime = T("17:30") },
                cutoffDay: 4, cutoffTime: T("16:00")));

    [Fact]
    public void Cutoff_with_no_base_pair_shows_dash_base()
        => Assert.Equal(new[] { "Cut-off Mon 09:00 (base -)" },
            Labels(new() { ClientId = 1, Scope = "schedule", CutoffDay = 1, CutoffTime = T("09:00") }));

    [Fact]
    public void Cutoff_only_time_set_formats_missing_day_as_dash()
        => Assert.Equal(new[] { "Cut-off - 09:00 (base Mon 08:00)" },
            Labels(new() { ClientId = 1, Scope = "schedule", CutoffTime = T("09:00") },
                cutoffDay: 1, cutoffTime: T("08:00")));

    [Fact]
    public void Cutoff_out_of_range_day_formats_as_dash()
        => Assert.Equal(new[] { "Cut-off - 09:00 (base -)" },
            Labels(new() { ClientId = 1, Scope = "schedule", CutoffDay = 9, CutoffTime = T("09:00") }));

    [Fact]
    public void Cutoff_equal_to_base_is_suppressed()
        => Assert.Empty(Labels(new() { ClientId = 1, Scope = "schedule", CutoffDay = 4, CutoffTime = T("16:00") },
            cutoffDay: 4, cutoffTime: T("16:00")));

    [Fact]
    public void Weekdays_mask_differing_from_active_days_is_labelled()
        => Assert.Equal(new[] { "Days 1111111 (base 1111100)" },
            Labels(new() { ClientId = 1, Scope = "schedule", WeekDays = "1111111" }));

    [Fact]
    public void Weekdays_mask_ignores_out_of_range_active_days_and_matches_base()
        => Assert.Empty(Labels(new() { ClientId = 1, Scope = "schedule", WeekDays = "1000001" },
            activeDays: new[] { 1, 7, 0, 9 }));

    [Fact]
    public void Display_name_differing_uses_header_display_name_as_base()
        => Assert.Equal(new[] { "Display name Fast (base Shown)" },
            Labels(new() { ClientId = 1, Scope = "schedule", DisplayName = "Fast" }, Hdr("Raw", display: "Shown")));

    [Fact]
    public void Display_name_base_falls_back_to_schedule_name()
        => Assert.Equal(new[] { "Display name Fast (base Raw)" },
            Labels(new() { ClientId = 1, Scope = "schedule", DisplayName = "Fast" }, Hdr("Raw")));

    [Fact]
    public void Display_name_equal_to_header_is_suppressed()
        => Assert.Empty(Labels(new() { ClientId = 1, Scope = "schedule", DisplayName = "Same" }, Hdr("Raw", display: "Same")));

    [Fact]
    public void Display_description_differing_is_noted_without_text()
        => Assert.Equal(new[] { "Display description overridden" },
            Labels(new() { ClientId = 1, Scope = "schedule", DisplayDescription = "new" }, Hdr(desc: "old")));

    [Fact]
    public void Display_description_equal_is_suppressed()
        => Assert.Empty(Labels(new() { ClientId = 1, Scope = "schedule", DisplayDescription = "old" }, Hdr(desc: "old")));

    [Theory]
    [InlineData(false, true, "Active false (base true)")]
    [InlineData(true, false, "Active true (base false)")]
    public void Active_flag_differing_is_labelled(bool overrideValue, bool baseValue, string expected)
        => Assert.Equal(new[] { expected },
            Labels(new() { ClientId = 1, Scope = "schedule", IsActive = overrideValue }, Hdr(active: baseValue)));

    [Fact]
    public void Active_flag_equal_to_base_is_suppressed()
        => Assert.Empty(Labels(new() { ClientId = 1, Scope = "schedule", IsActive = true }, Hdr(active: true)));

    [Fact]
    public void Several_schedule_diffs_are_all_listed_in_order()
        => Assert.Equal(new[]
            {
                "Cut-off Mon 09:00 (base -)",
                "Days 1111111 (base 1111100)",
                "Display name Fast (base Raw)",
                "Display description overridden",
                "Active false (base true)",
            },
            Labels(new()
            {
                ClientId = 1, Scope = "schedule", CutoffDay = 1, CutoffTime = T("09:00"), WeekDays = "1111111",
                DisplayName = "Fast", DisplayDescription = "x", IsActive = false,
            }, Hdr("Raw")));
}
